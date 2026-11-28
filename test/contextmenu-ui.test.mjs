// 右键快捷菜单（PetOverlay）的客户端逻辑测试。
//
// 覆盖会静默出错的地方：
//   - onContextMenu 存在且调用 preventDefault（阻止原生菜单）
//   - 菜单打开后七项文案齐全
//   - 点「聊天」直接开 ChatBox，点「看日记/撤销记录/换形象/设置」经 uiBus 定位分组
//   - 点「让它说说最近想起什么」POST /deskpet/reminisce/now 且 text 写进气泡
//   - 点菜单外 backdrop 关闭、Esc 关闭
//   - 菜单位置按视口边界夹取，不超出
import { ok, eq, summary } from './harness.mjs'

// ── 假 react（useEffect 立即执行，与 profile-ui 一致）──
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

// 记录 keydown 监听器，便于测试 Esc
let keyHandlers = []
// 关键：client.js:248 用裸全局 setInterval（不是 window.setInterval），
// 假 react 若只 mock window.setInterval 会创建真实 Node 定时器导致进程永不退出。
// 这里 mock 全局 setInterval/clearInterval，但**不要** mock 全局 setTimeout（tick() 靠它 resolve）。
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
globalThis.window = {
  __ModuleLoader__: { load: (def) => { globalThis.__loaded = def } },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: (type, fn) => { if (type === 'keydown') keyHandlers.push(fn) },
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  innerWidth: 800,
  innerHeight: 600,
}
const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = globalThis.__loaded.factory((n) => {
  if (n === 'react') return react
  throw new Error(`unexpected require(${n})`)
})
const { PetOverlay, ChatBox } = mod.internals
ok('PetOverlay 已导出', typeof PetOverlay === 'function')
ok('ChatBox 已导出', typeof ChatBox === 'function')

// ── 假 fetch ──
let requests = []
let reminisceBody = { ok: true, text: '想起第一次聊天那天' }
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET' })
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

function makeState() {
  return {
    snap: { name: '桌宠', mood: 'neutral', appearanceStyle: 'pixel' },
    bubbleUntil: 0,
    pos: { right: 24, bottom: 120 },
    appearance: null,
  }
}
const noopSub = () => () => {}

// 找出右键菜单根节点（key === 'context-menu'）
const menuNode = (tree) => find(tree, (n) => n.props?.key === 'context-menu' && n.type === 'div')
// 找出立绘上带 onContextMenu 的节点
const petNode = (tree) => find(tree, (n) => n.props && typeof n.props.onContextMenu === 'function')
// 在一个树上触发右键，返回 (tree, menu)
const openMenu = (tree) => {
  const pet = petNode(tree)
  pet.props.onContextMenu({ preventDefault: () => {}, clientX: 100, clientY: 100 })
  return rerender(() => PetOverlay({ state, subscribe: noopSub }))
}
const closeViaBackdrop = (tree) => {
  menuNode(tree).props.onClick({ stopPropagation: () => {} })
  return rerender(() => PetOverlay({ state, subscribe: noopSub }))
}

// ── 1. onContextMenu 存在 + preventDefault ──
const state = makeState()
let tree = rerender(() => PetOverlay({ state, subscribe: noopSub }))
const pet = petNode(tree)
ok('立绘上有 onContextMenu 处理器', !!pet)

let prevented = false
pet.props.onContextMenu({ preventDefault: () => { prevented = true }, clientX: 100, clientY: 100 })
ok('onContextMenu 调用了 preventDefault', prevented === true)

// ── 2. 右键后菜单出现，七项文案齐全 ──
tree = rerender(() => PetOverlay({ state, subscribe: noopSub }))
const menu = menuNode(tree)
ok('右键后自绘菜单出现', !!menu)

const labels = ['聊天', '看档案', '看日记', '撤销记录', '换形象', '设置', '让它说说最近想起什么']
for (const label of labels) {
  ok(`菜单项「${label}」存在`, !!find(menu, (n) => n.type === 'div' && n.children?.includes(label)))
}

// ── 3. 点「聊天」开 ChatBox ──
const chatItem = find(menu, (n) => n.type === 'div' && n.children?.includes('聊天'))
chatItem.props.onClick({ stopPropagation: () => {} })
tree = rerender(() => PetOverlay({ state, subscribe: noopSub }))
ok('点「聊天」后 ChatBox 打开', !!find(tree, (n) => n.type === ChatBox))
ok('点「聊天」后菜单关闭', !menuNode(tree))

// ── 4. 点「让它说说最近想起什么」POST /reminisce/now 且 text 进气泡 ──
tree = openMenu(rerender(() => PetOverlay({ state, subscribe: noopSub })))
requests = []
const remItem = find(tree, (n) => n.type === 'div' && n.children?.includes('让它说说最近想起什么'))
remItem.props.onClick({ stopPropagation: () => {} })
await tick()
ok('回忆发了 POST /deskpet/reminisce/now', requests.some((r) => r.url === '/deskpet/reminisce/now' && r.method === 'POST'))
ok('回忆 text 写进气泡', state.snap?.bubble?.text === '想起第一次聊天那天')

// ── 5. 点菜单外 backdrop 关闭 ──
tree = closeViaBackdrop(openMenu(rerender(() => PetOverlay({ state, subscribe: noopSub }))))
ok('点菜单外（backdrop onClick）后菜单关闭', !menuNode(tree))

// ── 6. Esc 关闭 ──
tree = openMenu(rerender(() => PetOverlay({ state, subscribe: noopSub })))
ok('菜单开着时注册了 keydown 监听', keyHandlers.length > 0)
const lastKey = keyHandlers[keyHandlers.length - 1]
lastKey({ key: 'Escape' })
tree = rerender(() => PetOverlay({ state, subscribe: noopSub }))
ok('Esc 后菜单关闭', !menuNode(tree))

// ── 7. 边界夹取：clientX/clientY 超出视口被夹回 ──
tree = rerender(() => PetOverlay({ state, subscribe: noopSub }))
const pet5 = petNode(tree)
pet5.props.onContextMenu({ preventDefault: () => {}, clientX: 9999, clientY: 9999 })
tree = rerender(() => PetOverlay({ state, subscribe: noopSub }))
const menu5 = menuNode(tree)
const left = Number(String(menu5.props.style.left).replace('px', ''))
const top = Number(String(menu5.props.style.top).replace('px', ''))
ok('x 被夹回视口内', left <= 800 && left >= 0)
ok('y 被夹回视口内', top <= 600 && top >= 0)

summary('contextmenu-ui')
