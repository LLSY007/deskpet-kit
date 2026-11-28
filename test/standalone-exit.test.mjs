// 独立版"怎么把桌宠关掉 / 收起来"的行为测试。
//
// 背景：窗口是 frame:false（没有关闭按钮），Info.plist 里 LSUIElement=true
// （没有 Dock 图标、没有 ⌘Q），所以退出/收起必须有**用户自己找得到的**入口。
// 这份测试把三段都真跑一遍（都不需要真起 Electron）：
//
//   1. preload：hideToTray / quitApp 这两座桥，桥到了对的 IPC 通道上。
//   2. 主进程：单实例锁、deskpet:hide / deskpet:quit 两条通道、托盘菜单三项、
//      「显示桌宠」能把藏起来的窗口叫回来、"第二个实例"也会把窗口叫回来。
//   3. 渲染层：右键菜单里有「收起桌宠」「退出桌宠」；收起真的调 hideToTray；
//      退出先弹确认再调 quitApp；工作台设置页里也有这两个按钮。
//
// 为什么值得单独写：这几条路以前**一条都没有自动化覆盖**，全靠人肉点。
// 退出路径恰恰是最不该靠人肉点的 —— 用户找不到它，就等于没有它。
import { ok, eq, summary } from './harness.mjs'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const electronDir = path.join(here, '..', 'standalone', 'electron')

// ═══════════════════════════════════════════════════════════════════════
// 1. preload：桥
// ═══════════════════════════════════════════════════════════════════════
let exposed = null
const preloadInvoked = []
const preloadSrc = await fs.readFile(path.join(electronDir, 'preload.js'), 'utf8')
new Function('require', preloadSrc)(() => ({
  contextBridge: { exposeInMainWorld: (_key, api) => { exposed = api } },
  ipcRenderer: {
    invoke: (channel, ...args) => { preloadInvoked.push({ channel, args }); return Promise.resolve(true) },
    send: () => {},
    on: () => {},
    removeListener: () => {},
  },
}))
ok('preload 暴露了 hideToTray', typeof exposed?.hideToTray === 'function')
ok('preload 暴露了 quitApp', typeof exposed?.quitApp === 'function')
preloadInvoked.length = 0
await exposed.hideToTray()
ok('hideToTray 桥到 deskpet:hide', preloadInvoked[0]?.channel === 'deskpet:hide')
preloadInvoked.length = 0
await exposed.quitApp()
ok('quitApp 桥到 deskpet:quit', preloadInvoked[0]?.channel === 'deskpet:quit')

// ═══════════════════════════════════════════════════════════════════════
// 2. 主进程：假 electron 加载 main.js
// ═══════════════════════════════════════════════════════════════════════
const realSetTimeout = globalThis.setTimeout

/** 假 electron + 假进程，跑一遍 main.js，把发生过的事都记下来。 */
function loadMain({ lockResult = true } = {}) {
  const state = {
    quitCalls: 0,
    exitCalls: 0,
    lockCalls: 0,
    handles: new Map(),
    ipcOn: new Map(),
    appEvents: new Map(),
    window: null,
    tray: null,
    readyResolve: null,
  }

  class FakeWindow {
    constructor(opts) {
      this.opts = opts
      this.visible = true
      this.destroyed = false
      this.minimized = false
      this.bounds = { x: 100, y: 100, width: 260, height: 300 }
      this.webContents = {
        send: () => {},
        on: () => {},
        once: () => {},
        isLoading: () => false,
      }
      state.window = this
    }
    setAlwaysOnTop() {}
    loadFile() {}
    on() {}
    once() {}
    isDestroyed() { return this.destroyed }
    isMinimized() { return this.minimized }
    isVisible() { return this.visible }
    show() { this.visible = true }
    hide() { this.visible = false }
    focus() {}
    restore() { this.minimized = false }
    getBounds() { return this.bounds }
    setBounds(b) { this.bounds = { ...this.bounds, ...b } }
    setMinimumSize() {}
    setResizable() {}
    getPosition() { return [this.bounds.x, this.bounds.y] }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y }
    destroy() { this.destroyed = true }
  }

  class FakeTray {
    constructor(image) {
      this.image = image
      this.destroyed = false
      this.handlers = new Map()
      this.menu = null
      this.bounds = { x: 1200, y: 0, width: 22, height: 22 }
      state.tray = this
    }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu }
    on(ev, fn) { this.handlers.set(ev, fn) }
    getBounds() { return this.bounds }
    isDestroyed() { return this.destroyed }
  }

  const fakeElectron = {
    app: {
      requestSingleInstanceLock: () => { state.lockCalls++; return lockResult },
      on: (ev, fn) => {
        const list = state.appEvents.get(ev) ?? []
        list.push(fn)
        state.appEvents.set(ev, list)
      },
      quit: () => { state.quitCalls++ },
      exit: () => { state.exitCalls++ },
      whenReady: () => new Promise((resolve) => { state.readyResolve = resolve }),
    },
    BrowserWindow: FakeWindow,
    ipcMain: {
      handle: (channel, fn) => { state.handles.set(channel, fn) },
      on: (channel, fn) => { state.ipcOn.set(channel, fn) },
    },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    },
    Tray: FakeTray,
    Menu: {
      buildFromTemplate: (template) => ({
        items: template.map((t) => (t.type === 'separator' ? { type: 'separator' } : { ...t })),
      }),
    },
    nativeImage: {
      createFromPath: (p) => ({
        path: p,
        isEmpty: () => false,
        addRepresentation: () => {},
        setTemplateImage: () => {},
        getSize: () => ({ width: 22, height: 22 }),
      }),
    },
  }

  const fakeProcess = {
    env: { DESKPET_BASE_URL: 'http://127.0.0.1:7340/' },
    execPath: process.execPath,
    on: () => {},
    exit: () => {},
  }

  const fakeRequire = (name) => {
    if (name === 'electron') return fakeElectron
    if (name === 'node:fs') return fsSync
    if (name === 'node:path') return path
    if (name === 'node:url') return { pathToFileURL: (p) => new URL(`file://${p}`) }
    if (name === 'node:child_process') return { spawn: () => { throw new Error('不该 spawn 任何子进程') } }
    throw new Error(`不该 require ${name}`)
  }

  const mainSrc = fsSync.readFileSync(path.join(electronDir, 'main.js'), 'utf8')
  // setTimeout 换成不落地的假货：main.js 里那几个自测定时器（托盘位置复查等）
  // 不该让测试进程挂着等 1.2 秒。真正要等的地方用下面的 realSetTimeout。
  globalThis.setTimeout = () => ({ unref() {}, ref() {} })
  new Function('require', 'process', '__dirname', mainSrc)(fakeRequire, fakeProcess, electronDir)
  return state
}

const tick = () => new Promise((r) => realSetTimeout(r, 0))

const main = loadMain()
ok('main.js 申请了单实例锁', main.lockCalls === 1)

// 让 whenReady 的回调跑完（resolveBaseUrl 走的是外部地址覆盖，不会 spawn 任何东西）
main.readyResolve()
await tick()
await tick()
await tick()

ok('注册了 deskpet:hide 通道', typeof main.handles.get('deskpet:hide') === 'function')
ok('注册了 deskpet:quit 通道', typeof main.handles.get('deskpet:quit') === 'function')
ok('窗口建起来了', !!main.window)
ok('托盘建起来了', !!main.tray)

// ── 收起：窗口真的藏起来，但进程还活着 ──
const hideHandler = main.handles.get('deskpet:hide')
const sender = main.window.webContents
main.window.visible = true
const hideResult = await hideHandler({ sender }, null)
ok('deskpet:hide 把窗口藏起来了', main.window.visible === false)
ok('deskpet:hide 返回 true', hideResult === true)
ok('deskpet:hide 没有退出进程', main.quitCalls === 0)
const foreignResult = await hideHandler({ sender: { other: true } }, null)
ok('deskpet:hide 拒绝别的窗口发来的请求', foreignResult === false)

// ── 退出：真的走 app.quit() ──
const quitHandler = main.handles.get('deskpet:quit')
const quitBefore = main.quitCalls
await quitHandler({ sender }, null)
ok('deskpet:quit 真的退出了进程', main.quitCalls === quitBefore + 1)
ok('deskpet:quit 拒绝别的窗口发来的请求', (await quitHandler({ sender: {} }, null)) === false)

// ── 托盘菜单：三项齐全，且「显示桌宠」能把窗口叫回来 ──
const trayLabels = main.tray.menu.items.map((i) => i.label)
ok('托盘菜单有「显示桌宠」', trayLabels.includes('显示桌宠'))
ok('托盘菜单有「打开设置」', trayLabels.includes('打开设置'))
ok('托盘菜单有「退出」', trayLabels.includes('退出'))

main.window.visible = false
main.tray.menu.items.find((i) => i.label === '显示桌宠').click()
ok('托盘「显示桌宠」把藏起来的窗口叫回来了', main.window.visible === true)

main.window.visible = false
main.tray.handlers.get('click')()
ok('点托盘图标也能把窗口叫回来', main.window.visible === true)

// ── 第二个实例：第一个实例把窗口叫出来（这条是托盘不可见时的兜底）──
main.window.visible = false
for (const fn of main.appEvents.get('second-instance') ?? []) fn()
ok('第二个实例启动会把第一个实例的窗口叫出来', main.window.visible === true)

// ── 没拿到锁的实例：自己退出 ──
const second = loadMain({ lockResult: false })
ok('拿不到单实例锁时自己退出了', second.quitCalls + second.exitCalls > 0)

// 主进程这段查完了，把真的 setTimeout 还回去（下面的 tick 用的是 realSetTimeout，
// 但渲染层可能自己要用 setTimeout）。
globalThis.setTimeout = realSetTimeout

// ═══════════════════════════════════════════════════════════════════════
// 3. 渲染层：假 React 加载 renderer.js
// ═══════════════════════════════════════════════════════════════════════
let hookIndex = 0
const hookState = []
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

const panel = () => null
function PixelPet() { return null }
const internals = {
  PixelPet,
  ChatBox: panel,
  AppearanceEditor: panel,
  StatusPanel: panel,
  Workbench: panel,
  WorkbenchPet: panel,
  ProfilePanel: panel,
  ClaimsPanel: panel,
  ImportPanel: panel,
  InterviewPanel: panel,
  GrowthPanel: panel,
  DiaryPanel: panel,
  MemoryPanel: panel,
  BackupPanel: panel,
  moodColor: () => '#fff',
  clamp: (v) => v,
  speak: () => {},
  getPixelAppearance: () => ({ image: null }),
}

const bridgeCalls = []
const keyHandlers = []
let capturedElement = null
const fakeWindow = {
  React: react,
  ReactDOM: { createRoot: () => ({ render: (el) => { capturedElement = el } }) },
  __ModuleLoader__: { deskpet: { internals } },
  __DESKPET__: {
    baseUrl: Promise.resolve('http://127.0.0.1:7340'),
    moveBy: () => {},
    setWorkshopOpen: async () => true,
    onOpenSettings: () => () => {},
    hideToTray: async () => { bridgeCalls.push('hideToTray') },
    quitApp: async () => { bridgeCalls.push('quitApp') },
  },
  addEventListener: (type, fn) => { if (type === 'keydown') keyHandlers.push(fn) },
  removeEventListener: () => {},
  innerWidth: 800,
  innerHeight: 600,
  location: { protocol: 'file:', href: 'file:///deskpet/renderer.html' },
  setInterval: () => 0,
  clearInterval: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}

globalThis.document = { getElementById: () => ({}) }
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
globalThis.fetch = async (url) => {
  if (String(url).startsWith('/deskpet/config')) {
    return { ok: true, status: 200, json: async () => ({ hasKey: true, baseURL: '', model: '' }) }
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({ name: '桌宠', mood: 'happy', appearanceStyle: 'pixel', bubble: null, enableTTS: false }),
  }
}

const rendererSrc = await fs.readFile(path.join(electronDir, 'renderer.js'), 'utf8')
new Function('window', rendererSrc)(fakeWindow)

const Shell = capturedElement?.type
ok('renderer 渲染出了 Shell', typeof Shell === 'function')
const rerender = () => { hookIndex = 0; return Shell({}) }

function walk(node, fn) {
  if (!node || typeof node !== 'object') return
  fn(node)
  for (const c of node.children ?? []) walk(c, fn)
  // Workshop 的各个分页是 props.pages 里的对象，不是 children —— 得一起走。
  const pages = node.props?.pages
  if (pages && typeof pages === 'object') {
    for (const key of Object.keys(pages)) walk(pages[key], fn)
  }
}
function find(node, pred) {
  let found = null
  walk(node, (n) => { if (!found && pred(n)) found = n })
  return found
}
const byLabel = (label, type) => (n) => n.type === type && (n.children ?? []).includes(label)

// ── 右键菜单：多了「收起桌宠」「退出桌宠」──
const openMenu = () => {
  const t0 = rerender()
  find(t0, (n) => n.type === PixelPet).props.onContextMenu({
    preventDefault: () => {}, stopPropagation: () => {}, clientX: 100, clientY: 100,
  })
  return rerender()
}
let tree = openMenu()
const pet = find(tree, (n) => n.type === PixelPet)
ok('立绘上有 onContextMenu', !!pet?.props?.onContextMenu)

for (const label of ['聊天', '让它说说最近想起什么', '打开设置', '收起桌宠', '退出桌宠']) {
  ok(`右键菜单有「${label}」`, !!find(tree, byLabel(label, 'div')))
}
ok('右键菜单底部写了"收起后怎么叫回来"的提示', !!find(tree, (n) => (n.children ?? []).some((c) => typeof c === 'string' && c.includes('收起后'))))

// ── 点「收起桌宠」：真的调 hideToTray ──
bridgeCalls.length = 0
tree = openMenu()
find(tree, byLabel('收起桌宠', 'div')).props.onClick({ stopPropagation: () => {} })
await tick()
ok('点「收起桌宠」调了 hideToTray', bridgeCalls.includes('hideToTray'))
ok('点「收起桌宠」没有退出进程', !bridgeCalls.includes('quitApp'))
tree = rerender()
ok('点完菜单就关掉了', !find(tree, byLabel('收起桌宠', 'div')))

// ── 点「退出桌宠」：先弹确认，确认后才真的退 ──
bridgeCalls.length = 0
tree = openMenu()
find(tree, byLabel('退出桌宠', 'div')).props.onClick({ stopPropagation: () => {} })
tree = rerender()
ok('点「退出桌宠」先弹确认', !!find(tree, (n) => (n.children ?? []).includes('要下线吗？')))
ok('确认之前没有退出进程', !bridgeCalls.includes('quitApp'))

const quitButton = find(tree, byLabel('退出桌宠', 'button'))
ok('确认框里有「退出桌宠」按钮', !!quitButton)
quitButton.props.onClick()
await tick()
ok('确认之后调了 quitApp', bridgeCalls.includes('quitApp'))

// ── 确认框里点「算了」：什么都不发生 ──
bridgeCalls.length = 0
tree = openMenu()
find(tree, byLabel('退出桌宠', 'div')).props.onClick({ stopPropagation: () => {} })
tree = rerender()
find(tree, byLabel('算了', 'button')).props.onClick()
tree = rerender()
await tick()
ok('点「算了」不会退出进程', !bridgeCalls.includes('quitApp'))
ok('点「算了」之后确认框关掉了', !find(tree, (n) => (n.children ?? []).includes('要下线吗？')))

// ── Esc 关菜单 ──
tree = openMenu()
ok('菜单开着', !!find(tree, byLabel('收起桌宠', 'div')))
keyHandlers[keyHandlers.length - 1]({ key: 'Escape' })
tree = rerender()
ok('Esc 之后菜单关了', !find(tree, byLabel('收起桌宠', 'div')))

// ── 工作台设置页里也有这两个按钮 ──
// Workshop 只在工作台打开时才在树里，所以先点「工作台」把它开出来。
tree = rerender()
const workbenchBtn = find(tree, byLabel('工作台', 'button'))
ok('有「工作台」按钮', !!workbenchBtn)
workbenchBtn.props.onClick()
await tick()
tree = rerender()
const workshopEl = find(tree, (n) => n.type?.name === 'Workshop')
ok('Shell 里能拿到 Workshop 元素', !!workshopEl)
let onQuitCalled = 0
let onHideCalled = 0
const workshopTree = workshopEl.type({
  onClose: () => {},
  error: '',
  pet: { name: '桌宠', mood: 'happy', appearanceStyle: 'pixel', pixelSkin: '#fff', pixelHair: '#000', pixelCloth: '#0f0' },
  isPixel: true,
  onPixel: () => {},
  tab: '设置',
  setTab: () => {},
  config: { hasKey: true },
  onEditConfig: () => {},
  connectVerified: true,
  connectVerifyDetail: '',
  connecting: false,
  onTestConnection: () => {},
  onQuit: () => { onQuitCalled++ },
  onHide: () => { onHideCalled++ },
})
ok('设置页里有「收起桌宠」按钮', !!find(workshopTree, byLabel('收起桌宠', 'button')))
ok('设置页里有「退出桌宠」按钮', !!find(workshopTree, byLabel('退出桌宠', 'button')))
find(workshopTree, byLabel('收起桌宠', 'button')).props.onClick()
find(workshopTree, byLabel('退出桌宠', 'button')).props.onClick()
ok('设置页的「收起桌宠」接上了 onHide', onHideCalled === 1)
ok('设置页的「退出桌宠」接上了 onQuit', onQuitCalled === 1)

// ── 旧的硬编码菜单数组不许再出现（改一处忘一处就会出现"点了没反应"）──
ok('renderer.js 里不再有第二份硬编码菜单数组', !/\[\s*'聊天',\s*'让它说说最近想起什么'/.test(rendererSrc))
ok('菜单只有 MENU_ITEMS 一个来源', (rendererSrc.match(/'让它说说最近想起什么'/g) ?? []).length === 2) // 定义 + 分支判断

summary('standalone-exit')
