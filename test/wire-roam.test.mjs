// 自主漫游「接线」测试：用假 electron 真跑一遍 standalone/electron/main.js。
//
// 覆盖的是 "roam.js / roam-window.js 已经各自有测试，但接进 main.js 这一步没人验" 的缝隙：
//   1. whenReady + createWindow() 之后真的启动了漫游控制器（动态 import，CJS 兼容）
//   2. 每一拍的 tick 走的是 roam 纯逻辑：窗口位置真的被 setPosition 改写
//   3. 状态/朝向通过 deskpet:roam-anim 推给渲染层（建议动画名，roam 不碰 DOM）
//   4. 拖拽 / 收起 / 设置面板 / 退出 / 关窗 都会按 reason 暂停或停掉定时器
//   5. 没破坏原有的 hide / quit / 托盘 / single-instance 闭环
//
// 假 electron 的范式参考 test/standalone-exit.test.mjs；这里额外把 setInterval 和
// Date.now 换成可控替身，这样能手动一拍一拍驱动漫游，而不用真等 12 秒待命。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const electronDir = path.join(here, '..', 'standalone', 'electron')
const mainSrc = fs.readFileSync(path.join(electronDir, 'main.js'), 'utf8')
const preloadSrc = fs.readFileSync(path.join(electronDir, 'preload.js'), 'utf8')

const realSetTimeout = globalThis.setTimeout
const realSetInterval = globalThis.setInterval
const realDateNow = Date.now

/** 假 electron + 假时钟，跑一遍 main.js，把发生过的事都记下来。 */
function loadMain({ lockResult = true } = {}) {
  const state = {
    lockCalls: 0,
    quitCalls: 0,
    exitCalls: 0,
    handles: new Map(),
    ipcOn: new Map(),
    appEvents: new Map(),
    window: null,
    tray: null,
    readyResolve: null,
    animSends: [],
    positions: [],
    intervals: [],
    windowHandlers: new Map(),
    clock: 1_000_000,
    disposed: false,
  }

  class FakeWindow {
    constructor(opts) {
      this.opts = opts
      this.visible = true
      this.destroyed = false
      this.minimized = false
      this.bounds = { x: 100, y: 100, width: 260, height: 300 }
      this.webContents = {
        send: (channel, payload) => {
          if (channel === 'deskpet:roam-anim') state.animSends.push(payload)
        },
        on: () => {},
        once: () => {},
        isLoading: () => false,
      }
      state.window = this
    }
    setAlwaysOnTop() {}
    loadFile() {}
    on(ev, fn) {
      const list = state.windowHandlers.get(ev) ?? []
      list.push(fn)
      state.windowHandlers.set(ev, list)
    }
    once() {}
    isDestroyed() { return this.destroyed }
    isMinimized() { return this.minimized }
    isVisible() { return this.visible }
    show() { this.visible = true }
    hide() { this.visible = false }
    focus() {}
    restore() { this.minimized = false }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...this.bounds, ...b } }
    setMinimumSize() {}
    setResizable() {}
    getPosition() { return [this.bounds.x, this.bounds.y] }
    setPosition(x, y) {
      this.bounds.x = x
      this.bounds.y = y
      state.positions.push({ x, y })
    }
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

  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }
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
      getPrimaryDisplay: () => ({ workArea }),
      getDisplayMatching: () => ({ workArea }),
      getAllDisplays: () => [{ workArea, bounds: workArea }],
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
    if (name === 'node:fs') return fs
    if (name === 'node:path') return path
    if (name === 'node:url') return { pathToFileURL }
    if (name === 'node:child_process') return { spawn: () => { throw new Error('不该 spawn 任何子进程') } }
    throw new Error(`不该 require ${name}`)
  }

  // 自测定时器不该让测试进程挂着等 1.2 秒；漫游的 setInterval 要抓住回调手动驱动。
  globalThis.setTimeout = () => ({ unref() {}, ref() {} })
  globalThis.setInterval = (fn, ms) => {
    state.intervals.push({ fn, ms })
    return { unref() {}, ref() {} }
  }
  Date.now = () => state.clock
  // 保持假定时器直到 dispose()：whenReady 的回调（含 startRoamingDriver →
  // controller.start()）是在 ready() 里才跑的，加载期间还没注册 setInterval。
  new Function('require', 'process', '__dirname', mainSrc)(fakeRequire, fakeProcess, electronDir)

  state.tickMs = 33 // roam-window.js 的 DEFAULT_TICK_MS
  state.roamInterval = () => state.intervals.find((i) => i.ms === state.tickMs)?.fn ?? null
  state.advance = (ms) => { state.clock += ms }
  state.drive = (ticks, dt = 200) => {
    const fn = state.roamInterval()
    assert.ok(fn, '漫游控制器没有注册 setInterval')
    for (let i = 0; i < ticks; i += 1) {
      state.advance(dt)
      fn()
    }
  }
  state.status = async () => state.handles.get('deskpet:roam-control')({ sender: state.window.webContents }, 'status')
  state.ready = async () => {
    state.readyResolve()
    // 让 whenReady 里的 await import() / startRoaming() 微任务跑完。
    await new Promise((r) => realSetTimeout(r, 0))
    await new Promise((r) => realSetTimeout(r, 0))
  }
  state.dispose = () => {
    if (state.disposed) return
    state.disposed = true
    globalThis.setTimeout = realSetTimeout
    globalThis.setInterval = realSetInterval
    Date.now = realDateNow
  }
  return state
}

// ═══════════════════════════════════════════════════════════════════════
// 1. 启动 + tick 真的走 roam 逻辑 + 状态/朝向 IPC
// ═══════════════════════════════════════════════════════════════════════
test('启动漫游：createWindow 之后控制器 running，并推了一帧 anim', async () => {
  const h = loadMain()
  try {
    await h.ready()
    assert.equal(h.lockCalls, 1)
    assert.ok(h.window, '窗口没建起来')
    const status = await h.status()
    assert.equal(status.running, true, `漫游没启动：${JSON.stringify(status)}`)
    assert.equal(status.paused, false)
    assert.ok(h.animSends.length >= 1, '启动时没有推 deskpet:roam-anim')
    const first = h.animSends[0]
    assert.ok(typeof first.animation === 'string', 'anim 没有建议动画名')
    assert.ok(typeof first.state === 'string' && typeof first.facing === 'string', 'anim 没带状态/朝向')
    assert.ok(Number.isFinite(first.position?.x) && Number.isFinite(first.position?.y))
  } finally {
    h.dispose()
  }
})

test('位置更新走 roam 纯逻辑：驱动 tick 后窗口真的移动，状态变化会推 anim', async () => {
  const h = loadMain()
  try {
    await h.ready()
    const animBefore = h.animSends.length
    const posBefore = { ...h.window.bounds }
    // 默认节奏很安静，这里用可控时钟快进：4000 拍 × 200ms = 800 秒。
    h.drive(4000, 200)
    assert.ok(h.positions.length > 0, '漫游从未写过窗口位置')
    const moved = h.positions.some(
      (p) => p.x !== posBefore.x || p.y !== posBefore.y,
    )
    assert.ok(moved, '窗口位置始终没变，漫游逻辑没接上')
    assert.ok(h.animSends.length > animBefore, '状态变化后没有再推 anim')
    // 纯逻辑保证不越出 workArea（探头 overhang 也还在 16px 边距内）。
    for (const p of h.positions) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y))
      assert.ok(p.x >= 0 && p.x <= 1920 && p.y >= 0 && p.y <= 1080, `位置越界：${JSON.stringify(p)}`)
    }
    const status = await h.status()
    assert.equal(status.running, true)
    assert.ok(['idle', 'walking', 'peeking', 'resting'].includes(status.state))
    assert.ok(['left', 'right', 'front'].includes(status.facing))
  } finally {
    h.dispose()
  }
})

test('roam-control 通道：sender 校验 + pause/resume/wander', async () => {
  const h = loadMain()
  try {
    await h.ready()
    const handler = h.handles.get('deskpet:roam-control')
    assert.ok(handler, '没有注册 deskpet:roam-control')
    assert.equal(handler({ sender: { other: true } }, 'status'), null, '拒绝别的窗口的控制请求')

    assert.equal(await handler({ sender: h.window.webContents }, 'pause'), true)
    assert.equal((await h.status()).paused, true)
    assert.equal((await h.status()).pauseReason, 'external')
    // paused 期间快进也不会动（roam 层硬保证）。
    const before = h.positions.length
    h.drive(50, 200)
    assert.equal(h.positions.length, before, 'paused 期间还在改窗口位置')

    assert.equal(await handler({ sender: h.window.webContents }, 'resume'), true)
    assert.equal((await h.status()).paused, false)
    assert.equal(await handler({ sender: h.window.webContents }, 'wander'), true)
    assert.equal(await handler({ sender: h.window.webContents }, 'unknown'), false)
  } finally {
    h.dispose()
  }
})

// ═══════════════════════════════════════════════════════════════════════
// 2. 拖拽 / 收起 / 设置面板：按 reason 暂停与恢复
// ═══════════════════════════════════════════════════════════════════════
test('deskpet:hide → pause(hidden)，托盘「显示桌宠」→ resume', async () => {
  const h = loadMain()
  try {
    await h.ready()
    assert.equal((await h.status()).paused, false)

    const hide = h.handles.get('deskpet:hide')
    assert.equal(await hide({ sender: h.window.webContents }), true)
    assert.equal(h.window.visible, false)
    const hidden = await h.status()
    assert.equal(hidden.paused, true)
    assert.equal(hidden.pauseReason, 'hidden')

    const showItem = h.tray.menu.items.find((i) => i.label === '显示桌宠')
    assert.ok(showItem)
    showItem.click()
    assert.equal(h.window.visible, true)
    assert.equal((await h.status()).paused, false)
    assert.equal(h.quitCalls, 0, '收起不该退出进程')
  } finally {
    h.dispose()
  }
})

test('deskpet:moveBy → notifyUserDrag：暂停不抢位置，安静期后自动恢复', async () => {
  const h = loadMain()
  try {
    await h.ready()
    const before = { ...h.window.bounds }
    h.ipcOn.get('deskpet:moveBy')({}, { dx: 40, dy: -20 })
    assert.equal(h.window.bounds.x, before.x + 40)
    assert.equal(h.window.bounds.y, before.y - 20)
    const dragged = await h.status()
    assert.equal(dragged.paused, true)
    assert.equal(dragged.pauseReason, 'user-drag')

    // 安静期（2500ms）内不动；快进超过之后自动 resume('idle')。
    const posCount = h.positions.length
    h.drive(5, 200) // 1000ms
    assert.equal((await h.status()).paused, true)
    h.drive(10, 200) // 再 2000ms，累计 3000ms > 2500ms
    assert.equal((await h.status()).paused, false, 'user-drag 安静期后没恢复')
    assert.ok(h.positions.length >= posCount)
  } finally {
    h.dispose()
  }
})

test('deskpet:workshop 切尺寸时 pause，关掉时 resume', async () => {
  const h = loadMain()
  try {
    await h.ready()
    const workshop = h.handles.get('deskpet:workshop')
    assert.equal(await workshop({ sender: h.window.webContents }, true), true)
    assert.equal((await h.status()).pauseReason, 'workshop')
    assert.equal(await workshop({ sender: h.window.webContents }, false), true)
    assert.equal((await h.status()).paused, false)
  } finally {
    h.dispose()
  }
})

// ═══════════════════════════════════════════════════════════════════════
// 3. 退出 / 关窗：停定时器；原有 hide/quit/托盘不破坏
// ═══════════════════════════════════════════════════════════════════════
test('deskpet:roam-control stop 幂等，停后 tick 不再写位置', async () => {
  const h = loadMain()
  try {
    await h.ready()
    const ctl = h.handles.get('deskpet:roam-control')
    assert.equal((await h.status()).running, true)

    assert.equal(await ctl({ sender: h.window.webContents }, 'stop'), true)
    assert.equal((await h.status()).running, false)
    // stop 幂等
    assert.equal(await ctl({ sender: h.window.webContents }, 'stop'), true)
    assert.equal((await h.status()).running, false)
    // 停掉后即使再驱动 tick 回调也不再改窗口位置
    const posBefore = h.positions.length
    h.drive(20, 200)
    assert.equal(h.positions.length, posBefore, 'stop 之后 tick 还在写窗口位置')
  } finally {
    h.dispose()
  }
})

test('窗口 closed 时停漫游并清掉 win 引用', async () => {
  const h = loadMain()
  try {
    await h.ready()
    assert.equal((await h.status()).running, true)
    const closedFns = h.windowHandlers.get('closed') ?? []
    assert.ok(closedFns.length > 0, '窗口没有 closed 处理')
    const posBefore = h.positions.length
    for (const fn of closedFns) fn()
    // closed 回调把 main.js 内部的 win 置空 ⇒ roam-control 拒绝服务（返回 null）。
    assert.equal(await h.status(), null, 'closed 之后 win 引用没被清掉')
    // 再驱动 tick 也不该继续写位置（stopRoaming 已停定时器）。
    h.drive(20, 200)
    assert.equal(h.positions.length, posBefore, 'closed 之后漫游还在写窗口位置')
  } finally {
    h.dispose()
  }
})

test('shutdown（before-quit）停漫游；quit/hide 老闭环仍然成立', async () => {
  const h = loadMain()
  try {
    await h.ready()
    const sender = h.window.webContents
    // 收起仍然只藏窗、不退出
    assert.equal(await h.handles.get('deskpet:hide')({ sender }), true)
    assert.equal(h.window.visible, false)
    assert.equal(h.quitCalls, 0)
    // 叫回来
    h.tray.menu.items.find((i) => i.label === '显示桌宠').click()
    assert.equal(h.window.visible, true)

    // 退出仍然走 app.quit()
    assert.equal(await h.handles.get('deskpet:quit')({ sender }), true)
    assert.equal(h.quitCalls, 1)
    assert.equal(await h.handles.get('deskpet:quit')({ sender: { other: true } }), false)

    // before-quit → shutdown() 应该把漫游停掉
    const beforeQuit = (h.appEvents.get('before-quit') ?? [])[0]
    assert.ok(beforeQuit, '没有 before-quit 钩子')
    beforeQuit({ preventDefault() {} })
    await new Promise((r) => realSetTimeout(r, 0))
    assert.equal((await h.status()).running, false, 'shutdown 没停掉漫游')
    assert.ok(h.quitCalls >= 2, 'shutdown 完成后应调用 app.quit()')

    // 托盘四项 + second-instance 照旧
    const labels = h.tray.menu.items.map((i) => i.label)
    assert.ok(labels.includes('显示桌宠'))
    assert.ok(labels.includes('打开设置'))
    assert.ok(labels.includes('退出'))
    h.window.visible = false
    for (const fn of h.appEvents.get('second-instance') ?? []) fn()
    assert.equal(h.window.visible, true)
  } finally {
    h.dispose()
  }
})

// ═══════════════════════════════════════════════════════════════════════
// 4. preload 桥
// ═══════════════════════════════════════════════════════════════════════
test('preload 暴露 roamControl / onRoamMove，桥到对的 IPC 通道', () => {
  const invoked = []
  const listeners = new Map()
  const removed = []
  let exposed = null
  new Function('require', preloadSrc)(() => ({
    contextBridge: { exposeInMainWorld: (_key, api) => { exposed = api } },
    ipcRenderer: {
      invoke: (channel, ...args) => { invoked.push({ channel, args }); return Promise.resolve(true) },
      send: () => {},
      on: (channel, fn) => { listeners.set(channel, fn) },
      removeListener: (channel, fn) => { removed.push({ channel, fn }) },
    },
  }))

  assert.equal(typeof exposed?.roamControl, 'function')
  assert.equal(typeof exposed?.onRoamMove, 'function')
  void exposed.roamControl('pause')
  assert.equal(invoked.at(-1)?.channel, 'deskpet:roam-control')
  assert.deepEqual(invoked.at(-1)?.args, ['pause'])

  const got = []
  const off = exposed.onRoamMove((payload) => got.push(payload))
  assert.ok(listeners.has('deskpet:roam-anim'))
  const anim = { animation: 'walk-left', state: 'walking', facing: 'left' }
  listeners.get('deskpet:roam-anim')({}, anim)
  assert.deepEqual(got, [anim])
  off()
  assert.equal(removed.length, 1)
  assert.equal(removed[0].channel, 'deskpet:roam-anim')

  // 原有桥没被破坏
  for (const key of ['hideToTray', 'quitApp', 'moveBy', 'setWorkshopOpen']) {
    assert.equal(typeof exposed[key], 'function', `原有桥 ${key} 丢了`)
  }
})
