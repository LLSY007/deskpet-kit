// 长文本导入面板（ImportPanel）的客户端逻辑测试。
//
// 不引 jsdom：用假 react 让 h() 返回普通对象树，手动展开函数组件。
// 覆盖会静默出错的地方：
//   - 贴文本 + 填 target 后按钮才可用（缺 target 是硬要求，防把两人语气混在一起）
//   - 提交发的是 /deskpet/import，body 带 text / target / filename
//   - 提取结果（口头禅/活跃时段/说话样本）真的出现在预览里，不是 [object Object]
//   - 拖文件能把内容读进 textarea（用户要的「C 方案」）
//   - 后端报错如实显示，不装作成功
import { ok, eq, summary } from './harness.mjs'

// ── 假 react ──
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
  useEffect() {},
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
const { ImportPanel } = mod.internals
ok('ImportPanel 已导出', typeof ImportPanel === 'function')

// ── 假 fetch ──
let requests = []
let responder = () => ({ status: 200, body: { ok: true } })
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
  const { status = 200, body } = responder(url, opts)
  return { status, json: async () => body }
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
function findAll(node, pred) {
  const out = []
  walk(node, (n) => { if (pred(n)) out.push(n) })
  return out
}
const byType = (tree, type) => find(tree, (n) => n.type === type)
const buttonByText = (tree, text) => find(tree, (n) => n.type === 'button' && n.children?.includes(text))
const inputByPlaceholder = (tree, ph) => find(tree, (n) => n.type === 'input' && String(n.props?.placeholder ?? '').includes(ph))
const textOf = (node) => {
  const parts = []
  walk(node, (n) => { if (typeof n === 'string') parts.push(n); for (const c of n.children ?? []) {} })
  return parts.join(' ')
}

// ── 1. 初始形态 ──
hookState = []
let tree = rerender(ImportPanel)
const ta = byType(tree, 'textarea')
ok('有大文本框（贴长文本）', !!ta)
ok('textarea 有多行占位提示', String(ta?.props?.placeholder ?? '').includes('粘贴聊天记录'))
const who = inputByPlaceholder(tree, 'ta 在记录里叫什么')
ok('有 ta 名字输入框', !!who)
let btn = buttonByText(tree, '导入到档案')
ok('有导入按钮', !!btn)
ok('初始时按钮禁用（还没填）', btn?.props?.disabled === true)
const drop = find(tree, (n) => n.type === 'div' && typeof n.props?.onDrop === 'function')
ok('有拖文件区域', !!drop)

// ── 2. 贴文本 + 填名字 → 按钮可用 ──
ta.props.onChange({ target: { value: '小林 20:30\n害，行吧\n小林 21:00\n今天真的好累' } })
who.props.onChange({ target: { value: '小林' } })
tree = rerender(ImportPanel)
btn = buttonByText(tree, '导入到档案')
ok('填完 text+target 按钮可用', btn?.props?.disabled === false)

// ── 3. 提交 → 发 /deskpet/import，body 正确，预览显示提取结果 ──
requests = []
responder = () => ({
  status: 200,
  body: {
    ok: true, total: 40, theirs: 22, mine: 18,
    stats: {
      voice: { count: 22, avgLength: 6 },
      samples: ['害，行吧', '今天真的好累', '随便你'],
      catchphrases: ['害', '行吧', '随便你'],
      rhythm: { activeHours: '20点、21点', peakHour: 20 },
    },
  },
})
btn.props.onClick()
await tick()
eq('只发一个请求', requests.length, 1)
eq('请求地址是 /deskpet/import', requests[0].url, '/deskpet/import')
eq('方法是 POST', requests[0].method, 'POST')
ok('body 带贴进去的文本', String(requests[0].body?.text ?? '').includes('小林 20:30'))
eq('body 带 target', requests[0].body?.target, '小林')

tree = rerender(ImportPanel)
const preview = find(tree, (n) => n.props?.style === undefined ? false : String(n.props?.style?.background ?? '') === '#fffdf4' && n.props?.style?.marginTop === 12)
ok('出现提取预览区', !!preview)
ok('预览显示条数', JSON.stringify(tree).includes('共 40 条') && JSON.stringify(tree).includes('ta 说的 22 条'))
ok('预览显示口头禅', JSON.stringify(tree).includes('口头禅') && JSON.stringify(tree).includes('害'))
ok('预览显示活跃时段', JSON.stringify(tree).includes('活跃时段') && JSON.stringify(tree).includes('20点'))
ok('预览显示说话样本', JSON.stringify(tree).includes('说话样本') && JSON.stringify(tree).includes('今天真的好累'))
ok('样本不是 [object Object]', !JSON.stringify(tree).includes('[object Object]'))

// ── 4. 后端报错如实显示 ──
hookState = []
tree = rerender(ImportPanel)
byType(tree, 'textarea').props.onChange({ target: { value: '随便贴点什么' } })
inputByPlaceholder(tree, 'ta 在记录里叫什么').props.onChange({ target: { value: '小林' } })
// 关键：假 react 没有自动 rerender，必须重渲染一次，.submit 闭包才读得到刚填的值
tree = rerender(ImportPanel)
responder = () => ({ status: 422, body: { ok: false, errors: ['没找到叫「小林」的发送者'] } })
buttonByText(tree, '导入到档案').props.onClick()
await tick()
tree = rerender(ImportPanel)
ok('422 时显示后端原始错误', JSON.stringify(tree).includes('没找到叫「小林」的发送者'))
ok('报错时不显示成功预览', !JSON.stringify(tree).includes('这段记录里认出来的'))

// ── 5. 拖文件把内容读进 textarea（C 方案）──
hookState = []
tree = rerender(ImportPanel)
const dropZone = find(tree, (n) => n.type === 'div' && typeof n.props?.onDrop === 'function')
dropZone.props.onDrop({
  preventDefault() {},
  dataTransfer: { files: [{ name: 'chat.txt', text: async () => '2024-01-15 20:30:45 小林\n害，来了' }] },
})
await tick()
await tick()
tree = rerender(ImportPanel)
const ta2 = byType(tree, 'textarea')
ok('拖入文件后 textarea 装进文件内容', String(ta2?.props?.value ?? '').includes('2024-01-15 20:30:45'))
ok('拖入后显示文件名', JSON.stringify(tree).includes('已选文件：chat.txt'))

// ── 6. 文件太大（>20MB）拒绝并报错，不读内容 ──
hookState = []
tree = rerender(ImportPanel)
const dropZone2 = find(tree, (n) => n.type === 'div' && typeof n.props?.onDrop === 'function')
let fileRead = false
dropZone2.props.onDrop({
  preventDefault() {},
  dataTransfer: { files: [{ name: 'big.txt', size: 25 * 1024 * 1024, text: async () => { fileRead = true; return '不该读到' } }] },
})
await tick()
await tick()
tree = rerender(ImportPanel)
ok('超大文件被拒（未读内容）', fileRead === false)
ok('超大文件报明确错误', JSON.stringify(tree).includes('文件太大（上限 20MB）'))

// ── 7. 后端返回 applied/skipped：写入清单按 applied 显示，保留项按 skipped 显示 ──
hookState = []
tree = rerender(ImportPanel)
byType(tree, 'textarea').props.onChange({ target: { value: '小林 20:30\n害，行吧' } })
inputByPlaceholder(tree, 'ta 在记录里叫什么').props.onChange({ target: { value: '小林' } })
tree = rerender(ImportPanel)
requests = []
responder = () => ({
  status: 200,
  body: {
    ok: true, total: 2, theirs: 1, mine: 1,
    stats: { voice: { count: 1 }, samples: ['害，行吧'], catchphrases: ['害'], rhythm: { activeHours: '20点' } },
    applied: [{ field: 'identity.name' }, { field: 'voice.catchphrases' }],
    skipped: [{ field: 'voice.samples', reason: 'profile-first' }],
  },
})
buttonByText(tree, '导入到档案').props.onClick()
await tick()
tree = rerender(ImportPanel)
ok('applied 字段用中文名显示', JSON.stringify(tree).includes('名字') && JSON.stringify(tree).includes('口头禅'))
ok('不再显示旧的「谁说的更可信」假话', !JSON.stringify(tree).includes('谁说的更可信'))
ok('skipped 显示保留项中文名', JSON.stringify(tree).includes('说话样本') && JSON.stringify(tree).includes('保留原样'))

// ── 8. applied 为空数组时，即使有 stats 也不显示「已写入」 ──
hookState = []
tree = rerender(ImportPanel)
byType(tree, 'textarea').props.onChange({ target: { value: '小林 20:30\n害' } })
inputByPlaceholder(tree, 'ta 在记录里叫什么').props.onChange({ target: { value: '小林' } })
tree = rerender(ImportPanel)
requests = []
responder = () => ({
  status: 200,
  body: {
    ok: true, total: 2, theirs: 1, mine: 1,
    stats: { voice: { count: 30 }, samples: ['害'], catchphrases: ['害'], rhythm: { activeHours: '20点' } },
    applied: [],
    skipped: [{ field: 'identity.name', reason: 'profile-first' }],
  },
})
buttonByText(tree, '导入到档案').props.onClick()
await tick()
tree = rerender(ImportPanel)
ok('applied 为空时不显示已写入（阈值不作写入结论）', !JSON.stringify(tree).includes('已写入人物档案'))
ok('skipped 仍显示保留项', JSON.stringify(tree).includes('名字') && JSON.stringify(tree).includes('保留原样'))

summary()
