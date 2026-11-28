// 成长面板（GrowthPanel）的客户端逻辑测试。
//
// 覆盖会静默出错的地方：
//   - 首屏真的读 /deskpet/growth
//   - 有数据时画 SVG 折线（polyline 存在、connection 映射到 y）
//   - days / 首日 / 最新亲密度百分比显示
//   - 里程碑 title/detail/日期显示
//   - 空态显示「还没有足够的相处记录」
//   - 「让它说说最近想起什么」POST /deskpet/reminisce/now 且显示 text
//   - 无 [object Object]
import { ok, eq, summary } from './harness.mjs'

// ── 假 react（useEffect 立即执行，触发首屏 fetch）──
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

globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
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
const { GrowthPanel } = mod.internals
ok('GrowthPanel 已导出', typeof GrowthPanel === 'function')

// ── 假 fetch ──
let requests = []
let growthBody = null
let reminisceBody = { ok: true, text: '想起我们第一次聊天' }
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET' })
  if (url === '/deskpet/growth') return { status: 200, json: async () => growthBody }
  if (url === '/deskpet/reminisce/now') return { status: 200, json: async () => reminisceBody }
  return { status: 404, json: async () => ({}), text: async () => '' }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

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
const allText = (tree) => JSON.stringify(tree)

// ── 1. 首屏读 /deskpet/growth，空态 ──
hookState = []
requests = []
growthBody = { days: 0, curve: [], milestones: [], latest: null, first: null }
let tree = rerender(GrowthPanel)
await tick()
tree = rerender(GrowthPanel)
ok('首屏读了 /deskpet/growth', requests.some((r) => r.url === '/deskpet/growth'))
ok('空态显示', allText(tree).includes('还没有足够的相处记录'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 2. 有数据：days/首日/最新亲密度 + SVG polyline + connection 映射 ──
hookState = []
growthBody = {
  days: 7,
  curve: [
    { date: '2026-11-01', connection: 0.1 },
    { date: '2026-11-02', connection: 0.4 },
    { date: '2026-11-07', connection: 0.9 },
  ],
  milestones: [
    { id: 'first-chat', at: '2026-11-01', title: '第一次聊天', detail: '那天它主动跟你搭话' },
    { id: 'days-30', at: '2026-11-30', title: '认识 30 天', detail: '它把这件事记在心里' },
  ],
  latest: { date: '2026-11-07', connection: 0.9 },
  first: { date: '2026-11-01', connection: 0.1 },
}
tree = rerender(GrowthPanel)
await tick()
tree = rerender(GrowthPanel)
ok('显示天数', allText(tree).includes('已经认识 7 天'))
ok('显示首日', allText(tree).includes('从 2026-11-01 开始'))
ok('显示最新亲密度', allText(tree).includes('最新亲密度 90%'))
ok('画了 SVG 折线', !!find(tree, (n) => n.type === 'polyline'))
ok('折线 points 含连接度映射', (() => {
  const pl = find(tree, (n) => n.type === 'polyline')
  return typeof pl?.props?.points === 'string' && pl.props.points.includes(',')
})())
ok('里程碑标题显示', allText(tree).includes('第一次聊天') && allText(tree).includes('认识 30 天'))
ok('里程碑详情显示', allText(tree).includes('那天它主动跟你搭话'))
ok('里程碑日期显示', allText(tree).includes('2026-11-01'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 3. 回忆按钮 POST /reminisce/now 且显示 text ──
requests = []
const remBtn = find(tree, (n) => n.type === 'button' && n.children?.includes('让它说说最近想起什么'))
ok('有回忆按钮', !!remBtn)
remBtn.props.onClick()
await tick()
tree = rerender(GrowthPanel)
ok('回忆发了 POST /deskpet/reminisce/now', requests.some((r) => r.url === '/deskpet/reminisce/now' && r.method === 'POST'))
ok('回忆 text 显示', allText(tree).includes('想起我们第一次聊天'))

// ── 4. 回忆失败时显示后端 text（ok:false）──
hookState = []
reminisceBody = { ok: false, text: '暂时没什么想说的' }
growthBody = { days: 1, curve: [{ date: '2026-11-01', connection: 0.5 }], milestones: [], latest: { date: '2026-11-01', connection: 0.5 }, first: { date: '2026-11-01', connection: 0.5 } }
tree = rerender(GrowthPanel)
await tick()
tree = rerender(GrowthPanel)
const remBtn2 = find(tree, (n) => n.type === 'button' && n.children?.includes('让它说说最近想起什么'))
remBtn2.props.onClick()
await tick()
tree = rerender(GrowthPanel)
ok('ok:false 时也显示后端 text', allText(tree).includes('暂时没什么想说的'))

// ── 5. 曲线只有一个点时（span=1）也能渲染不报错 ──
hookState = []
growthBody = { days: 1, curve: [{ date: '2026-11-01', connection: 0.5 }], milestones: [], latest: { date: '2026-11-01', connection: 0.5 }, first: { date: '2026-11-01', connection: 0.5 } }
tree = rerender(GrowthPanel)
await tick()
tree = rerender(GrowthPanel)
ok('单点曲线也画 polyline', !!find(tree, (n) => n.type === 'polyline'))

summary('growth-ui')
