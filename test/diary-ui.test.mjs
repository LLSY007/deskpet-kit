// 日记查看面板（DiaryPanel）的客户端逻辑测试。
//
// 覆盖会静默出错的地方：
//   - 首屏去读 /deskpet/diaries（只读，不提供编辑）
//   - 空日记的提示（不能画一排空按钮）
//   - 每条显示日期/标题/情绪/统计，点某天读 /deskpet/diary.md?date=..
//   - Markdown 全文原样摊开（pre 节点，不能 [object Object]）
//   - 读不到某天时报错不吞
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
const { DiaryPanel } = mod.internals
ok('DiaryPanel 已导出', typeof DiaryPanel === 'function')

// ── 假 fetch ──
let requests = []
let diariesResponder = () => ({
  status: 200,
  body: {
    diaries: [
      { date: '2026-11-24', title: '安静的一天', mood: { emoji: '🌫', label: '平静' }, narrative: '今天几乎没怎么说话。', highlights: [], stats: { turns: 0 } },
      { date: '2026-11-23', title: '聊到很晚', mood: { emoji: '😊', label: '开心' }, narrative: '聊了很多。', highlights: ['一句话'], stats: { turns: 12, memories: 3 } },
    ],
    count: 2,
    recent: '- 2026-11-24 安静的一天',
  },
})
let mdResponder = () => ({ status: 200, text: '# 2026-11-24 安静的一天\n\n今天几乎没怎么说话。' })
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET' })
  if (url === '/deskpet/diaries') {
    const r = diariesResponder(); return { status: r.status, ok: true, json: async () => r.body }
  }
  if (url.startsWith('/deskpet/diary.md')) {
    const r = mdResponder(); return { status: r.status, ok: r.status === 200, text: async () => r.text }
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

// ── 1. 首屏读列表 ──
hookState = []
requests = []
let tree = rerender(DiaryPanel)
await tick()
tree = rerender(DiaryPanel)
ok('首屏读了 /deskpet/diaries', requests.some((r) => r.url === '/deskpet/diaries'))
ok('标题正确', allText(tree).includes('日记'))
ok('说明是它自己记的', allText(tree).includes('不是写给你的话'))
ok('显示第一天日期标题', allText(tree).includes('2026-11-24') && allText(tree).includes('安静的一天'))
ok('显示情绪', allText(tree).includes('平静'))
ok('显示统计', allText(tree).includes('12 轮对话'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 2. 点某天读全文 ──
const dayBtn = buttons(tree).find((b) => (b.children ?? []).some((c) => typeof c === 'string' && c.includes('2026-11-23')))
ok('有第二天的按钮', !!dayBtn)
requests = []
dayBtn.props.onClick()
await tick()
await tick()
tree = rerender(DiaryPanel)
ok('点了读 /deskpet/diary.md?date=', requests.some((r) => r.url === '/deskpet/diary.md?date=2026-11-23'))
ok('显示选中那天的标题', allText(tree).includes('2026-11-23 的日记'))
ok('Markdown 全文原样摊开', allText(tree).includes('聊到很晚') || allText(tree).includes('今天几乎没怎么说话'))
const pre = find(tree, (n) => n.type === 'pre')
ok('全文用 pre 节点', !!pre)
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 3. 空日记提示 ──
hookState = []
diariesResponder = () => ({ status: 200, body: { diaries: [], count: 0, recent: '' } })
requests = []
tree = rerender(DiaryPanel)
await tick()
tree = rerender(DiaryPanel)
ok('空日记提示', allText(tree).includes('还没有日记'))
eq('空日记无日期按钮', buttons(tree).length, 0)

// ── 4. 读某天失败时报错不吞 ──
hookState = []
diariesResponder = () => ({ status: 200, body: { diaries: [{ date: '2026-11-24', title: '测试', mood: {}, narrative: '', highlights: [], stats: {} }], count: 1, recent: '' } })
mdResponder = () => ({ status: 404, text: '' })
tree = rerender(DiaryPanel)
await tick()
tree = rerender(DiaryPanel)
const btn = buttons(tree).find((b) => (b.children ?? []).some((c) => typeof c === 'string' && c.includes('2026-11-24')))
btn.props.onClick()
await tick()
await tick()
tree = rerender(DiaryPanel)
ok('读不到某天时报错', allText(tree).includes('读不到这一天的日记'))

summary('diary-ui')
