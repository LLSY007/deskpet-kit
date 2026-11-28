// 记忆管理面板（MemoryPanel）的客户端逻辑测试。
//
// 覆盖会静默出错的地方：
//   - 首屏去读 /deskpet/memory（offset/limit 分页）
//   - 列表渲染摘要 + 本地时间 + 来源小标签（chat/tool/self 映射中文）
//   - 空态（无记忆）、搜索带 q 的请求
//   - 点开详情：完整 text / 时间 / 来源 /「已由你修订」徽标
//   - 纠正：内联文本框预填原文，POST /deskpet/memory/correct 带 id+text
//   - 移除：先弹确认（明确后果），勾选确认才 POST /deskpet/memory/remove 带 id+confirm
//   - 移除成功后从列表消失 + 显示受影响范围
//   - 全程无 [object Object]
import { ok, eq, summary } from './harness.mjs'

// ── 假 react（useEffect 立刻执行，触发首屏 load）──
let hookIndex = 0
let hookState = []
const react = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.flat().filter((c) => c !== null && c !== undefined && c !== false),
  }),
  useState(initial) {
    const i = hookIndex++
    if (!(i in hookState)) hookState[i] = typeof initial === 'function' ? initial() : initial
    return [hookState[i], (next) => { hookState[i] = typeof next === 'function' ? next(hookState[i]) : next }]
  },
  useEffect(fn) { fn() },
  useReducer: (fn, init) => [init, () => {}],
  useRef: (v) => ({ current: v }),
}
const rerender = (Comp) => { hookIndex = 0; return Comp() }

globalThis.window = {
  __ModuleLoader__: { load: (def) => { globalThis.__loaded = def } },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}
const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = globalThis.__loaded.factory((n) => {
  if (n === 'react') return react
  throw new Error(`unexpected require(${n})`)
})
const { MemoryPanel } = mod.internals
ok('MemoryPanel 已导出', typeof MemoryPanel === 'function')

// ── 假 fetch ──
let requests = []
const MEMORY_ITEMS = [
  {
    id: 'm1',
    text: '用户喜欢喝燕麦拿铁，周末常去城西那家咖啡馆一坐一下午。',
    t: 1732536000000,
    who: 'user',
    private: false,
    topics: ['口味', '咖啡馆'],
    source: 'chat',
    corrected: false,
    correctedAt: null,
  },
  {
    id: 'm2',
    text: '它自己冒出过一个念头：想学会吹口哨。',
    t: 1732622400000,
    who: 'self',
    private: false,
    topics: ['念头'],
    source: 'self',
    corrected: true,
    correctedAt: 1732700000000,
  },
]
let memoryResponder = () => ({ status: 200, body: { total: 2, offset: 0, limit: 20, items: MEMORY_ITEMS } })
let correctResponder = () => ({ status: 200, body: { ok: true, corrected: true } })
let removeResponder = () => ({ status: 200, body: { ok: true, removed: true, affected: { loops: 2, seen: 5 } } })

globalThis.fetch = async (url, opts = {}) => {
  const body = opts.body ? JSON.parse(opts.body) : null
  requests.push({ url, method: opts.method ?? 'GET', body })
  if (url.startsWith('/deskpet/memory/correct')) {
    const r = correctResponder(); return { status: r.status, ok: r.status === 200, json: async () => r.body }
  }
  if (url.startsWith('/deskpet/memory/remove')) {
    const r = removeResponder(); return { status: r.status, ok: r.status === 200, json: async () => r.body }
  }
  if (url.startsWith('/deskpet/memory')) {
    const r = memoryResponder(); return { status: r.status, ok: r.status === 200, json: async () => r.body }
  }
  return { status: 200, ok: true, json: async () => ({}) }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

// ── 树遍历助手 ──
function walk(node, fn) {
  if (!node || typeof node !== 'object') return
  fn(node)
  for (const c of node.children ?? []) walk(c, fn)
}
function find(node, pred) {
  let found = null
  walk(node, (n) => { if (!found && pred(n)) found = n })
  return found
}
const allText = (tree) => JSON.stringify(tree)
const buttons = (tree) => {
  const out = []
  walk(tree, (n) => { if (n.type === 'button') out.push(n) })
  return out
}
const inputs = (tree) => {
  const out = []
  walk(tree, (n) => { if (n.type === 'input') out.push(n) })
  return out
}
const contentText = (node) => typeof node === 'string' ? node : (node?.children ?? []).map(contentText).join('')
const btnByText = (tree, text) => buttons(tree).find((button) => contentText(button).includes(text))

// ── 1. 首屏读列表 + 摘要/日期/来源 ──
hookState = []
requests = []
let tree = rerender(MemoryPanel)
await tick()
tree = rerender(MemoryPanel)
ok('首屏读了 /deskpet/memory', requests.some((r) => r.url.startsWith('/deskpet/memory') && !r.url.includes('/correct') && !r.url.includes('/remove')))
ok('首屏请求带 offset+limit', requests.some((r) => r.url.includes('offset=0') && r.url.includes('limit=20')))
ok('标题正确', allText(tree).includes('记忆'))
ok('显示摘要', allText(tree).includes('用户喜欢喝燕麦拿铁'))
ok('显示本地时间', allText(tree).includes(new Date(1732536000000).toLocaleString()))
ok('来源 chat 映射对话', allText(tree).includes('对话'))
ok('来源 self 映射它自己的念头', allText(tree).includes('它自己的念头'))
ok('显示总数', allText(tree).includes('共 2 条记忆'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 2. 点开详情 ──
const m1Btn = btnByText(tree, '用户喜欢喝燕麦拿铁')
ok('有第一条摘要按钮', !!m1Btn)
requests = []
m1Btn.props.onClick()
tree = rerender(MemoryPanel)
const detail = find(tree, (n) => n.props?.['aria-label'] === '记忆详情')
ok('详情展示完整时间', contentText(detail).includes(new Date(1732536000000).toLocaleString()))
ok('详情展示来源', contentText(detail).includes('对话'))
ok('详情有纠正和移除', !!btnByText(tree, '纠正') && !!btnByText(tree, '移除'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 3. 纠正：内联预填 + POST id+text ──
requests = []
btnByText(tree, '纠正').props.onClick()
tree = rerender(MemoryPanel)
const textarea = find(tree, (n) => n.type === 'textarea')
ok('纠正框预填原文', textarea && String(textarea.props.value).includes('燕麦拿铁'))
textarea.props.onChange({ target: { value: '用户改喝美式了。' } })
tree = rerender(MemoryPanel)
btnByText(tree, '保存修订').props.onClick()
await tick()
const correctReq = requests.find((r) => r.url.startsWith('/deskpet/memory/correct'))
ok('纠正 POST 到 /correct', !!correctReq)
ok('纠正带 id', correctReq && correctReq.body && correctReq.body.id === 'm1')
ok('纠正带改后的 text', correctReq && correctReq.body && correctReq.body.text === '用户改喝美式了。')
tree = rerender(MemoryPanel)
ok('纠正后提示已修订', allText(tree).includes('已修订'))

// ── 4. 修正徽标 ──
const m2Btn = btnByText(tree, '它自己冒出过一个念头')
m2Btn.props.onClick()
tree = rerender(MemoryPanel)
ok('corrected 显示已由你修订徽标', allText(tree).includes('已由你修订'))

// ── 5. 移除：需勾选确认才 POST ──
requests = []
btnByText(tree, '移除').props.onClick()
tree = rerender(MemoryPanel)
ok('弹确认文案', allText(tree).includes('不影响聊天记录、日记、承诺和备份'))
const confirmBtn = btnByText(tree, '确认移除')
ok('未勾选时确认按钮禁用', confirmBtn && confirmBtn.props.disabled === true)
// 未勾选点击不应发移除请求（doRemove 直接 return）
confirmBtn.props.onClick()
await tick()
ok('未勾选不发移除请求', !requests.some((r) => r.url.startsWith('/deskpet/memory/remove')))
// 勾选确认框
const checkbox = inputs(tree).find((i) => i.props.type === 'checkbox')
ok('有确认勾选框', !!checkbox)
checkbox.props.onChange({ target: { checked: true } })
tree = rerender(MemoryPanel)
btnByText(tree, '确认移除').props.onClick()
await tick()
const removeReq = requests.find((r) => r.url.startsWith('/deskpet/memory/remove'))
ok('移除 POST 到 /remove', !!removeReq)
ok('移除带 id', removeReq && removeReq.body && removeReq.body.id === 'm2')
ok('移除带 confirm:true', removeReq && removeReq.body && removeReq.body.confirm === true)
tree = rerender(MemoryPanel)
ok('移除后从列表消失', !allText(tree).includes('它自己冒出过一个念头'))
ok('移除后显示影响范围', allText(tree).includes('已同步清理心里的挂念'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 6. 搜索触发带 q 的请求 ──
hookState = []
requests = []
tree = rerender(MemoryPanel)
await tick()
tree = rerender(MemoryPanel)
const search = inputs(tree).find((i) => i.props.type === 'text')
ok('有搜索框', !!search)
requests = []
search.props.onChange({ target: { value: '猫' } })
await tick()
ok('搜索带 q 请求', requests.some((r) => r.url.includes('q=') && decodeURIComponent(r.url).includes('猫')))
tree = rerender(MemoryPanel)
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 7. 空态 ──
hookState = []
requests = []
memoryResponder = () => ({ status: 200, body: { total: 0, offset: 0, limit: 20, items: [] } })
tree = rerender(MemoryPanel)
await tick()
tree = rerender(MemoryPanel)
ok('无记忆空态提示', allText(tree).includes('还没有记忆'))
eq('空态无摘要按钮', buttons(tree).filter((b) => (b.children ?? []).some((c) => typeof c === 'string' && c.includes('记忆'))).length, 0)

summary('memory-ui')
