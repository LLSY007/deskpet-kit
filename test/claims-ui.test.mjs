// 撤销面板（ClaimsPanel）的客户端逻辑测试。
//
// 假 react：h() 返回对象树，useEffect 立刻执行回调（好让首屏 GET /claims 真的发出），
// 手动 rerender 展开函数组件。覆盖会静默出错的地方：
//   - 首屏真的去读 /deskpet/claims，并把每条的 label/原话/值/状态摆出来
//   - pending 的显示"待你确认"，dropped 的不再给按钮
//   - 留着/撤掉分别 POST 到正确路由、body 带 id
//   - drop 的两种回执（清掉值 / 只标状态没动手改）文案不同，不谎报
//   - 404（记录已不在）如实报错并刷新，不假装成功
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
const { ClaimsPanel } = mod.internals
ok('ClaimsPanel 已导出', typeof ClaimsPanel === 'function')

// ── 假 fetch ──
let requests = []
let claimsResponder = () => ({ status: 200, body: { claims: [], pending: 0 } })
let actionResponder = () => ({ status: 200, body: { ok: true, removed: true, reason: 'dropped', pending: 0 } })
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
  const r = url.includes('/claims/') ? actionResponder(url, opts) : claimsResponder(url, opts)
  return { status: r.status, json: async () => r.body }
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
const buttonByText = (tree, text) => find(tree, (n) => n.type === 'button' && n.children?.includes(text))

// ── 1. 首屏读 /deskpet/claims，摊开每条记录 ──
claimsResponder = () => ({
  status: 200,
  body: {
    pending: 1,
    claims: [
      { id: 'c1', path: 'identity.name', value: '小林', text: '叫我小林就好', origin: 'ask', at: 1700000000000, state: 'pending', label: '名字：从「叫我小林就好」里记下的' },
      { id: 'c2', path: 'voice.catchphrases', value: ['害'], text: '害，行吧', origin: 'chatlog', at: 1700000100000, state: 'confirmed', label: '口头禅：从「害，行吧」里记下的' },
      { id: 'c3', path: 'identity.summary', value: '爱熬夜', text: '我天天两点睡', origin: 'ask', at: 1700000200000, state: 'dropped', label: '一句话介绍：从「我天天两点睡」里记下的' },
    ],
  },
})
hookState = []
requests = []
let tree = rerender(ClaimsPanel)
await tick()
tree = rerender(ClaimsPanel)
eq('首屏发了一个 GET', requests[0]?.url, '/deskpet/claims')
eq('方法是 GET', requests[0]?.method, 'GET')
ok('显示条数与待确认数', JSON.stringify(tree).includes('共 3 条记录') && JSON.stringify(tree).includes('1 条等你过目'))
ok('显示 label', JSON.stringify(tree).includes('名字：从「叫我小林就好」里记下的'))
ok('显示原话', JSON.stringify(tree).includes('原话：「叫我小林就好」'))
ok('显示写进档案的值', JSON.stringify(tree).includes('小林'))
ok('没有 [object Object]', !JSON.stringify(tree).includes('[object Object]'))
ok('pending 显示待你确认', JSON.stringify(tree).includes('待你确认'))
ok('dropped 显示已撤掉', JSON.stringify(tree).includes('已撤掉'))
ok('confirmed 显示已留着', JSON.stringify(tree).includes('已留着'))

// ── 2. 留着 → POST /claims/keep，body 带 id ──
const keepBtn = buttonByText(tree, '留着')
ok('有「留着」按钮', !!keepBtn)
requests = []
actionResponder = () => ({ status: 200, body: { ok: true, removed: false, reason: 'confirmed', pending: 0 } })
keepBtn.props.onClick()
await tick()
await tick()
eq('留着 POST 到 /claims/keep', requests.find((r) => r.method === 'POST')?.url, '/deskpet/claims/keep')
eq('body 带 id', requests.find((r) => r.method === 'POST')?.body?.id, 'c1')
tree = rerender(ClaimsPanel)
ok('显示已确认提示', JSON.stringify(tree).includes('已确认留着'))

// ── 3. 撤掉且清掉值 → 文案说"清掉了" ──
hookState = []
tree = rerender(ClaimsPanel)
await tick()
tree = rerender(ClaimsPanel)
const dropBtn = buttonByText(tree, '撤掉')
ok('有「撤掉」按钮', !!dropBtn)
requests = []
actionResponder = () => ({ status: 200, body: { ok: true, removed: true, reason: 'dropped', pending: 0 } })
dropBtn.props.onClick()
await tick()
await tick()
eq('撤掉 POST 到 /claims/drop', requests.find((r) => r.method === 'POST')?.url, '/deskpet/claims/drop')
tree = rerender(ClaimsPanel)
ok('清掉值的文案', JSON.stringify(tree).includes('写进档案的那一项也清掉了'))

// ── 4. 撤掉但用户手改过 → 文案说"没动你的编辑" ──
hookState = []
tree = rerender(ClaimsPanel)
await tick()
tree = rerender(ClaimsPanel)
requests = []
actionResponder = () => ({ status: 200, body: { ok: true, removed: false, reason: 'field-changed-since', pending: 0 } })
buttonByText(tree, '撤掉').props.onClick()
await tick()
await tick()
tree = rerender(ClaimsPanel)
ok('手改过的文案（没动你的编辑）', JSON.stringify(tree).includes('没动你的编辑'))

// ── 5. dropped 的不再给按钮 ──
hookState = []
tree = rerender(ClaimsPanel)
await tick()
tree = rerender(ClaimsPanel)
// 找最内层那行：包含"我天天两点睡"文本节点的最小 div。
let c3row = null
walk(tree, (n) => {
  if (n.type !== 'div') return
  const directText = (n.children ?? []).some((c) => typeof c === 'string' && c.includes('我天天两点睡'))
  if (directText && !c3row) c3row = n
})
ok('dropped 那行还在', !!c3row)
const c3buttons = c3row ? findAll(c3row, (n) => n.type === 'button' && (n.children?.includes('撤掉') || n.children?.includes('留着'))) : []
eq('dropped 那行没有留/撤按钮', c3buttons.length, 0)

// ── 6. 404（记录已不在）如实报错并刷新 ──
hookState = []
tree = rerender(ClaimsPanel)
await tick()
tree = rerender(ClaimsPanel)
requests = []
actionResponder = () => ({ status: 404, body: { ok: false, error: 'unknown-claim' } })
buttonByText(tree, '撤掉').props.onClick()
await tick()
await tick()
tree = rerender(ClaimsPanel)
ok('404 时显示记录已不在', JSON.stringify(tree).includes('这条记录已经不在了'))
ok('404 后重新读了一次 /claims', requests.filter((r) => r.url === '/deskpet/claims').length >= 1)

summary('claims-ui')
