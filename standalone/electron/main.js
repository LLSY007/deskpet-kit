// main.js —— Electron 主进程（CommonJS）。
//
// 为什么是 CJS 而不是 ESM：standalone/electron/package.json 里没有 "type": "module"，
// 所以本文件在真实的 Electron 31 / Node 20 下会被当作 CJS 解析。写成 ESM 会在
// 启动那一刻直接抛 "Cannot use import statement outside a module"——而 `node --check`
// 在 Node 24 上靠语法自动检测仍会放过它，等于把问题藏到用户面前。ESM 的 runtime
// 用下面那个动态 import() 装进来。
//
// 职责只有三件：
//   1. 按优先级决定 BASE_URL（外部覆盖 > mock > 自己起真实 runtime）
//   2. 开一个无边框透明悬浮窗，通过 preload 把 BASE_URL 和 fetch 交出去
//   3. 退出时把 HTTP 服务和存储收干净
//
// 关于"怎么关掉它"：窗口是 frame:false（没有关闭按钮），Info.plist 里 LSUIElement=true
// （没有 Dock 图标、没有应用菜单），所以退出/收起必须至少有一条**用户自己找得到**的路。
// 现在有三条：右键桌宠 →「收起」/「退出桌宠」；菜单栏小人 →「显示桌宠」/「退出」；
// 设置面板里也放了一个「退出桌宠」。托盘是功能，不是装饰，但它不能是唯一一条路 ——
// 实测过 macOS 菜单栏图标太多时会把靠左的折叠进 « 里，那时候托盘就看不见了。
//
// 真正"怎么把 index.js 的 apply() 跑起来"全在 runtime-host.mjs 里，这里不重复。

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawn } = require('node:child_process')
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage } = require('electron')

const WIN_W = 260
const WIN_H = 300
const WORKSHOP_W = 540
const WORKSHOP_H = 780

// 本地网络白名单：渲染层只能通过 preload 桥访问本机 runtime。
// 只接受字面量回环地址——不解析 DNS，避免 127.0.0.1.nip.io 这类绕过。
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/** @type {BrowserWindow | null} */
let win = null
let petBounds = null
/** @type {import('electron').Tray | null} 菜单栏图标；销毁后置 null，避免再被调用 */
let tray = null
/** @type {import('electron').MenuItem | null} 「退出」那一项，自测时要按它，而不是绕过它 */
let trayQuitItem = null
/** @type {import('electron').MenuItem | null} 「显示桌宠」那一项：窗口被收起后靠它叫回来 */
let trayShowItem = null
/** @type {import('electron').MenuItem | null} 「打开设置」那一项，同上 */
let traySettingsItem = null
/** @type {window.__runtime?.close | null} runtime-host 返回的句柄 */
let runtime = null
/** @type {import('node:child_process').ChildProcess | null} */
let mockProc = null
/** @type {import('node:child_process').ChildProcess | null} 原生听写子进程（dictate） */
let dictationProc = null
/** @type {string | null} 实际生效的 BASE_URL，window 起来前必须已确定 */
let baseUrl = null
let shuttingDown = false
/**
 * 自主漫游控制器（standalone/electron/roam-window.js）。
 * 漫游是增强项：启动失败不能影响桌宠主体，所以全程 try/catch 兜住。
 * 所有"暂停原因"用 reason 标记，谁暂停谁恢复，互不覆盖错乱。
 * @type {{roam:object, controller:object, stop:() => void} | null}
 */
let roaming = null

const log = (msg) => console.log(msg)
const warn = (msg) => console.error(msg)

// ── 单实例锁 ────────────────────────────────────────────────────────────
//
// 之前没有锁，双击两次桌宠就会跑起两个实例：两个宠物、两个托盘图标、两个
// runtime，谁也不认识谁（实测确实同时跑着两个，端口 7340 和 56270 各占一个）。
//
// 这个锁顺带解决了另一个更要紧的问题：桌宠被「收起」之后窗口没了，如果托盘
// 图标又恰好没被摆进菜单栏（macOS 菜单栏图标太多时会折叠进 «），用户就再也
// 找不回来。有了单实例锁，再点一次「桌宠」图标就能把窗口叫出来 —— 第二个
// 进程自己退出，第一个进程的窗口重新出现。
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  log('[deskpet] 已经有一个桌宠在运行，这个实例自己退出（第一个实例会把窗口叫出来）')
  app.quit()
} else {
  app.on('second-instance', () => {
    log('[deskpet] 收到第二个实例的启动请求：把窗口叫出来')
    showPet()
  })
}

/** 去掉末尾斜杠，避免拼出 '//deskpet/state'。 */
function normalizeBase(url) {
  return String(url).replace(/\/+$/, '')
}

/** 是否是允许转发回环地址。端口不写死——runtime 可能落在任意端口上。 */
function isLoopbackTarget(raw) {
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) return false
  // runtime 起失败（baseUrl 为 null）时直接拒绝代理：渲染层此时走内置 MOCK_STATE，
  // 不需要真实网络。早先这里放宽成"任意回环端口"反而扩大了本地 SSRF 面。
  if (!baseUrl) return false
  // 端口必须和当前 BASE_URL 一致：换了端口的服务（比如别人起的 8080）不予转发。
  try {
    const allowed = new URL(baseUrl)
    return parsed.port === allowed.port
  } catch {
    return false
  }
}

/**
 * 决定 BASE_URL。三种情况互斥，顺序不能换：
 *   DESKPET_BASE_URL  —— 自测/调试，指哪打哪，自己不服务
 *   DESKPET_MOCK=1    —— 起一个假服务（回归测试用）
 *   默认              —— 起真实 runtime
 */
async function resolveBaseUrl() {
  const override = process.env.DESKPET_BASE_URL
  if (override) {
    // 有外部地址就不自己起服务：否则两个进程抢 7340，还分不清谁在答话。
    const url = normalizeBase(override)
    log(`[deskpet] 使用外部服务：${url}（不自起 runtime）`)
    return url
  }

  if (process.env.DESKPET_MOCK === '1') {
    return await startMock()
  }

  try {
    const hostPath = path.join(__dirname, 'runtime-host.mjs')
    const { startRuntime } = await import(pathToFileURL(hostPath).href)
    runtime = await startRuntime()
    return runtime.baseUrl
  } catch (error) {
    // runtime 起不来也不能让窗口黑在那里——渲染层拿不到 /deskpet/state 会退回
    // 内置 MOCK_STATE，至少还能看见那只宠物。这里只报错，不静默。
    warn(`[deskpet] runtime 启动失败：${error?.stack ?? error}`)
    return null
  }
}

/** 起 mock-server.mjs，返回它监听的地址。 */
async function startMock() {
  const script = path.join(__dirname, 'mock-server.mjs')
  const port = Number(process.env.DESKPET_PORT || 7340)
  mockProc = spawn(process.execPath, [script], {
    stdio: 'inherit',
    env: { ...process.env, DESKPET_PORT: String(port) },
  })
  mockProc.on('error', (error) => warn(`[deskpet] mock 启动失败：${error?.message ?? error}`))

  // 等端口真的能连上再开窗，否则第一轮轮询必然失败、界面闪一下 MOCK_STATE。
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 50; i += 1) {
    try {
      await fetch(`${url}/deskpet/state`)
      log(`[deskpet] 使用 mock 服务：${url}`)
      return url
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  warn(`[deskpet] mock 服务 5 秒内没起来，界面退回内置状态`)
  return url
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay()
  win = new BrowserWindow({
    width: WIN_W,
    height: WIN_H,
    // 默认落在右下角，避开大半个桌面。
    x: workArea.x + workArea.width - WIN_W - 40,
    y: workArea.y + workArea.height - WIN_H - 80,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  // 比普通窗口高一层，免得被编辑器全屏盖住（DSH 主窗口就是全屏的）。
  win.setAlwaysOnTop(true, 'floating')
  win.loadFile(path.join(__dirname, 'renderer.html'))
  win.on('closed', () => {
    // 窗口没了定时器别空转：显式停掉漫游，避免悬挂 setInterval。
    stopRoaming()
    win = null
    petBounds = null
  })
}

// ── 自主漫游：主进程只做编排，坐标计算全在 roam-window.js / roam.js ──────
//
// 接线原则（见 docs/自主漫游-实现说明.md）：所有"暂停原因"用 reason 标记，
// 谁暂停谁恢复；漫游是增强项，任何一步失败都不能影响桌宠主体（全程 try/catch）。

/** 停掉漫游并清句柄，幂等。 */
function stopRoaming() {
  if (!roaming) return
  try { roaming.stop() } catch (error) { warn(`[deskpet] 停漫游失败：${error?.message ?? error}`) }
  roaming = null
}

/**
 * 把漫游的当前建议动作 / 状态 / 朝向推给渲染层。
 * 这是"建议式"联动：roam 不碰 DOM，渲染层拿到后可以切帧，也可以忽略。
 */
function pushRoamState() {
  if (!roaming || !roaming.roam || !win || win.isDestroyed()) return
  try {
    const roam = roaming.roam
    win.webContents.send('deskpet:roam-anim', {
      animation: roam.suggestedAnimation,
      state: roam.state,
      facing: roam.facing,
      position: roam.position,
    })
  } catch (error) {
    warn(`[deskpet] 推漫游状态失败：${error?.message ?? error}`)
  }
}

/**
 * 动态载入 roam-window.js（CJS；它内部再用 import() 装 ESM 的 roam.js）并启动。
 * createWindow() 成功之后再调，确保 win 已就绪、初始位置能作为 home。
 */
async function startRoamingDriver() {
  if (roaming || shuttingDown || !win || win.isDestroyed()) return
  const modulePath = path.join(__dirname, 'roam-window.js')
  const mod = await import(pathToFileURL(modulePath).href)
  // 动态 import 一个 CJS 文件时，exports 挂在 mod.default 上（Node 实测）；
  // 同时也兼容 ESM 风格的具名导出，避免将来 roam-window.js 改成 ESM 时这里断掉。
  const source = mod.startRoaming ? mod : (mod.default || {})
  const startRoaming = source.startRoaming || (source.default && source.default.startRoaming)
  if (typeof startRoaming !== 'function') throw new Error('roam-window.js 没有导出 startRoaming')
  // 用户要求：只在屏幕右侧 1/4 溜达，别满屏乱跑打扰人。
  // 同一个规则也交给控制器：窗口被挪到别的显示器、resolveArea() 重算范围时同样收缩。
  const rightQuarterArea = typeof source.rightQuarterArea === 'function'
    ? source.rightQuarterArea
    : (area) => area && {
        x: area.x + area.width * 3 / 4,
        y: area.y,
        width: area.width / 4,
        height: area.height,
      }
  const workArea = screen.getPrimaryDisplay().workArea
  const quarter = rightQuarterArea(workArea) || workArea
  const bounds = typeof win.getBounds === 'function' ? win.getBounds() : null
  // 初始位置：窗口若还停在左 3/4，就放到右侧区域里，别从区域外起步。
  // （控制器启动时会用 setPosition 把窗口 clamp 进 region；这里给 roam 的 home 也用区域内的点。）
  const position = quarter && bounds &&
    (bounds.x < quarter.x || bounds.x > quarter.x + quarter.width)
    ? { x: Math.round(quarter.x + quarter.width / 2), y: Math.round(quarter.y + quarter.height / 4) }
    : (bounds ? { x: bounds.x, y: bounds.y } : undefined)
  roaming = await startRoaming({
    window: win,
    screen,
    regionTransform: rightQuarterArea,
    onPause: (reason) => log(`[deskpet] 漫游暂停：${reason}`),
    onResume: () => pushRoamState(),
    roamOptions: {
      bounds: quarter,
      size: { width: WIN_W, height: WIN_H },
      position,
      seed: 20261128,
      // 状态变了 / 撞边翻朝向了 / 外部喂了动作名：推一帧建议给渲染层。
      onStateChange: () => pushRoamState(),
      onEvent: (evt) => {
        if (evt.type === 'bounce' || evt.type === 'set-animation') pushRoamState()
      },
    },
  })
  pushRoamState()
  log('[deskpet] 自主漫游已启动')
}

function registerIpc() {
  // preload 里是 invoke，渲染层拿到的是 Promise，renderer.html 已经按 Promise 处理。
  // 窗口在 runtime 之后才创建，所以这里 baseUrl 一定已经定了；null 表示起失败了，
  // 渲染层据此走内置 MOCK_STATE。
  ipcMain.handle('deskpet:baseUrl', () => baseUrl)

  ipcMain.handle('deskpet:fetch', async (_event, url, init = {}) => {
    if (!isLoopbackTarget(url)) {
      throw new Error(`拒绝代理非本机地址：${url}`)
    }
    const options = { method: init.method || 'GET' }
    if (init.headers) options.headers = init.headers
    if (init.body !== undefined && init.body !== null) options.body = init.body
    const response = await fetch(url, options)
    const text = await response.text()
    // 注意：不能在这里放函数（如 json: () => ...）——Electron IPC 走结构化克隆，
    // 函数无法被克隆，会导致 "An object could not be cloned." 使每次代理请求都失败。
    // 只返回可克隆的纯数据；渲染层 renderer.html 会在缺少 json 时回落解析 text。
    return {
      ok: response.ok,
      status: response.status,
      text,
    }
  })

  ipcMain.on('deskpet:moveBy', (_event, { dx, dy } = {}) => {
    if (!win || win.isDestroyed() || petBounds) return
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
    const [x, y] = win.getPosition()
    win.setPosition(Math.round(x + dx), Math.round(y + dy))
    // 告诉漫游控制器"用户在拖"：它立刻 pause('user-drag') 并设安静期，
    // 不会跟用户抢位置；轮询 getBounds 兜底即使漏了这条通知也不会被抢。
    // 把实际落点一并发给渲染层，方便它把位置画到正确的地方 / 调试。
    if (roaming?.controller) {
      try { roaming.controller.notifyUserDrag() } catch (error) { warn(`[deskpet] 漫游拖拽通知失败：${error?.message ?? error}`) }
      pushRoamState()
    }
  })

  // 漫游控制（开关 / 散步一次 / 读状态）：渲染层的可选增强入口。
  // 永远返回可克隆的纯数据，sender 必须是本窗口，失败不影响桌宠主体。
  ipcMain.handle('deskpet:roam-control', (event, action = 'status') => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return null
    switch (action) {
      case 'status':
        return roaming
          ? {
              running: !!roaming.controller?.running,
              paused: !!roaming.controller?.paused,
              pauseReason: roaming.controller?.pauseReason ?? null,
              state: roaming.roam?.state ?? null,
              facing: roaming.roam?.facing ?? null,
              position: roaming.roam?.position ?? null,
            }
          : { running: false, paused: false, pauseReason: null }
      case 'pause':
        roaming?.controller?.pause('external')
        return true
      case 'resume':
        roaming?.controller?.resume('external')
        return true
      case 'wander':
        roaming?.roam?.requestWander && roaming.roam.requestWander()
        return true
      case 'stop':
        stopRoaming()
        return true
      default:
        return false
    }
  })

  ipcMain.handle('deskpet:dictation:start', (_event) => startDictation())
  ipcMain.on('deskpet:dictation:stop', () => stopDictation())
  ipcMain.on('deskpet:dictation:cancel', () => cancelDictation())

  ipcMain.handle('deskpet:workshop', (event, open) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents || typeof open !== 'boolean') return false
    // 设置面板切换尺寸期间暂停漫游，避免按 260×300 算出来的 region 在放大后失效。
    if (roaming?.controller) {
      if (open) roaming.controller.pause('workshop')
      else roaming.controller.resume('workshop')
    }
    if (open && !petBounds) {
      const bounds = win.getBounds()
      const area = screen.getDisplayMatching(bounds).workArea
      const width = Math.min(WORKSHOP_W, area.width)
      const height = Math.min(WORKSHOP_H, area.height)
      win.setResizable(true)
      win.setMinimumSize(Math.min(320, width), Math.min(400, height))
      win.setBounds({
        x: area.x + Math.round((area.width - width) / 2),
        y: area.y + Math.round((area.height - height) / 2),
        width,
        height,
      })
      petBounds = bounds
    }
    if (!open && petBounds) {
      win.setMinimumSize(WIN_W, WIN_H)
      win.setBounds(petBounds)
      win.setResizable(false)
      petBounds = null
    }
    return true
  })

  // ── 收起 / 退出：这两条是"用户自己找得到的路" ──────────────────────
  //
  // 窗口 frame:false 没有关闭按钮，Info.plist LSUIElement 没有 Dock 图标，
  // 所以右键菜单里的「收起」「退出桌宠」必须真的能把窗口藏起来、把进程停掉，
  // 而不是点一下没反应。
  //
  // sender 校验不能省：这两个通道能改窗口的生死，谁发来的都得是这扇窗口。
  ipcMain.handle('deskpet:hide', (event) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false
    win.hide()
    // 收起时暂停漫游：窗口不可见时定时器空转没意义。
    // 用 reason 标记，showPet() 里按同一个 reason 恢复，互不覆盖。
    roaming?.controller?.pause('hidden')
    // 收起不是关掉：进程还活着，菜单栏图标（或再点一次 app 图标）能叫醒它。
    log('[deskpet] 右键「收起」：窗口藏起来了（进程还在，菜单栏图标能叫醒它）')
    return true
  })

  ipcMain.handle('deskpet:quit', (event) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false
    quitFromTray()
    return true
  })
}

// ── 原生听写（macOS SFSpeechRecognizer on-device 子进程） ───────────────
//
// 为什么不用 window.webkitSpeechRecognition：Electron 31 里它是永远回 not-allowed 的
// 空桩（无 Chromium 云端 speech 后端）。macOS 自带 on-device 普通话转录模型
// （com.apple.speech.asr.transcription.cmn），用 Swift 打成二叉（dictation/dictate），
// 主进程 spawn 它，stdin/stdout 走行 JSON 协议，事件转发给渲染层。

/** 找到已编译的 dictate 二进制（无论 dev 还是打包进 app 都一样）。 */
function dictateBinaryPath() {
  return path.join(__dirname, 'dictation', 'dictate')
}

/** 子进程吐出的每行 JSON 都转给渲染层。 */
function emitDictation(msg) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('deskpet:dictation:event', msg)
  }
}

function cancelDictation() {
  if (dictationProc) {
    try { dictationProc.kill() } catch { /* 已退出 */ }
    dictationProc = null
  }
  // 结束信号也要发，让渲染层把「正在录音」态收掉。
  emitDictation({ type: 'exit' })
}

function stopDictation() {
  if (dictationProc) {
    try { dictationProc.stdin.write('STOP\n') } catch { /* 已退出 */ }
    // 不在这里 kill：等子进程收 FINAL、吐 final、自己 exit，最后一段文字才不丢。
  } else {
    emitDictation({ type: 'exit' })
  }
}

function startDictation() {
  if (dictationProc) {
    // 已在录：直接返回 ok，渲染层会当作「已开始」继续显示计时。
    return Promise.resolve({ ok: true })
  }
  const bin = dictateBinaryPath()
  if (!fs.existsSync(bin)) {
    return Promise.resolve({ ok: false, error: '听写组件未打包（找不到 dictate 二进制）' })
  }
  return new Promise((resolve) => {
    let proc
    try {
      proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, error: String(error?.message ?? error) || '听写组件启动失败' })
      return
    }
    dictationProc = proc

    let buf = ''
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        let msg = null
        try { msg = JSON.parse(line) } catch { continue }
        emitDictation(msg)
        // 子进程输出 final 后会 exit(0)；这里以 exit 事件为准收尾，别提前清指针。
      }
    })

    const settle = (code) => {
      if (dictationProc !== proc) return
      dictationProc = null
      if (code !== 0) {
        emitDictation({ type: 'status', state: 'error', detail: `听写进程异常退出（码 ${code}）` })
      }
      emitDictation({ type: 'exit' })
    }
    proc.on('exit', settle)
    proc.on('error', (error) => {
      if (dictationProc !== proc) return
      dictationProc = null
      emitDictation({ type: 'status', state: 'error', detail: String(error?.message ?? error) })
      emitDictation({ type: 'exit' })
    })

    resolve({ ok: true })
  })
}

// ── 托盘 ────────────────────────────────────────────────────────────────
//
// 这是本应用唯一一个"不靠活动监视器也能退出"的入口：
//   frame:false  → 窗口没有关闭按钮
//   LSUIElement  → 没有 Dock 图标，也没有应用菜单（⌘Q 用不上）
// 所以托盘不是加分项，是必需品。

/** 托盘图标：template image，菜单栏在浅色/深色下自动反色。 */
function loadTrayImage() {
  // 文件名以 Template.png 结尾 —— macOS 见到这个后缀就按模板图处理。
  const templatePath = path.join(__dirname, 'assets', 'trayTemplate.png')
  const template2xPath = path.join(__dirname, 'assets', 'trayTemplate@2x.png')

  let image = nativeImage.createFromPath(templatePath)
  if (!image.isEmpty()) {
    // createFromPath 只读单张图。Retina 上要有第二份表示，否则菜单栏图标会被
    // 放大成糊的；显式挂上 @2x 比依赖 Electron 的"自己找同名兄弟文件"稳。
    try {
      const twoX = nativeImage.createFromPath(template2xPath)
      if (!twoX.isEmpty()) {
        image.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(template2xPath) })
      }
    } catch (error) {
      warn(`[deskpet] @2x 托盘图标没挂上：${error?.message ?? error}`)
    }
    // 再显式标一次：文件名被裁掉、或将来改名了，也仍然按模板处理。
    image.setTemplateImage(true)
    const { width, height } = image.getSize()
    log(`[deskpet] 托盘图标 ${width}x${height}pt（template）`)
    return image
  }

  // 资源没打进包里的兜底：彩色 PNG 也能显示，只是不随菜单栏反色。
  const colorPath = path.join(__dirname, 'assets', 'tray.png')
  image = nativeImage.createFromPath(colorPath)
  if (image.isEmpty()) {
    warn('[deskpet] 托盘图标读不到，跳过菜单栏图标')
    return null
  }
  warn('[deskpet] 用彩色托盘图标兜底（template 图缺失）')
  return image
}

/**
 * 把桌宠窗口叫出来。托盘「显示桌宠」、第二个实例、app.on('activate') 都走这里。
 *
 * 窗口被「收起」之后它还活着（只是 hide 了），所以这条是它唯一的唤醒路径；
 * 万一托盘图标没上菜单栏，还有"再点一次 app 图标"这条兜底（单实例锁会把
 * 第二次启动转成第一个实例的 second-instance 事件）。
 */
function showPet() {
  if (!win || win.isDestroyed()) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) {
    win.show()
    // 和 deskpet:hide 里的 pause('hidden') 配对；没有 roaming 时是空操作。
    roaming?.controller?.resume('hidden')
  }
  win.focus()
}

/**
 * 「打开设置」由渲染层切换到工作台设置页，和右键入口使用同一流程。
 */
function openSettingsFromTray() {
  if (!win || win.isDestroyed()) {
    // runtime 还在起、窗口还没建：托盘里点一下不该崩，也不该静默得让人以为坏了。
    log('[deskpet] 托盘：窗口尚未就绪，忽略「打开设置」')
    return
  }
  showPet()

  const send = () => {
    if (win && !win.isDestroyed()) win.webContents.send('deskpet:open-settings')
  }
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
  else send()
}

/** 退出走 app.quit()，和 ⌘Q 同一条路：before-quit → shutdown() → 真正退出。 */
function quitFromTray() {
  log('[deskpet] 退出桌宠')
  app.quit()
}

/** 建菜单栏图标。必须在 app ready 之后调用；window 是不是已经建好都行。 */
function createTray() {
  if (tray && !tray.isDestroyed()) return tray
  const image = loadTrayImage()
  if (!image) return null

  try {
    tray = new Tray(image)
  } catch (error) {
    warn(`[deskpet] 托盘创建失败：${error?.message ?? error}`)
    tray = null
    return null
  }

  tray.setToolTip('桌宠')
  const menu = Menu.buildFromTemplate([
    { label: '显示桌宠', click: () => showPet() },
    { label: '打开设置', click: () => openSettingsFromTray() },
    { type: 'separator' },
    { label: '退出', click: () => quitFromTray() },
  ])
  tray.setContextMenu(menu)
  trayShowItem = menu.items.find((item) => item.label === '显示桌宠') ?? null
  traySettingsItem = menu.items.find((item) => item.label === '打开设置') ?? null
  trayQuitItem = menu.items.find((item) => item.label === '退出') ?? null
  // macOS 上设了 context menu 之后左键就是弹菜单（这正合我们意：菜单里第一项
  // 就是「显示桌宠」），click 事件不会再来抢一次。Windows/Linux 上左键不弹菜单，
  // 这里补一条让「点图标 = 显示桌宠」在那边也成立。
  tray.on('click', () => showPet())
  // 窗口关掉时 Tray 还活着，不能让它引用一个已销毁的 win —— 上面所有回调都
  // 先判 win 是否 destroyed，这里再兜一层：托盘自己销毁时不抛。
  tray.on('destroyed', () => { tray = null })

  log('[deskpet] tray created')

  reportTrayState('刚建好')
  // macOS 的菜单栏布局是异步的：刚 new 完 Tray 时它可能还没被摆进去。
  // 过一会儿再看一次，才能区分"排版还没完成"和"真的没显示"。
  setTimeout(() => reportTrayState('1.2s 后'), 1200)
  return tray
}

/**
 * 报一次托盘的位置，并说清"它到底在不在菜单栏里"。
 *
 * getBounds() 是 macOS 回给这个 status item 的菜单栏矩形：有宽高就说明它真的被
 * 摆进了菜单栏，而不只是"对象 new 出来了"。实测踩到过 height=0 的情况
 * （菜单栏图标太多时 macOS 会把靠左的折叠进 « 里），所以这里把两种情况都说
 * 人话，而不是只打一行坐标让人自己猜。
 */
function reportTrayState(tag) {
  if (!tray || tray.isDestroyed()) return
  let b
  try {
    b = tray.getBounds()
  } catch (error) {
    warn(`[deskpet] 读不到托盘位置：${error?.message ?? error}`)
    return
  }
  log(`[deskpet] tray bounds ${tag} x=${b.x} y=${b.y} ${b.width}x${b.height}`)
  if (b.width === 0 || b.height === 0) {
    warn('[deskpet] 托盘图标没被摆进菜单栏（宽高为 0）。'
      + 'macOS 菜单栏图标太多时会把靠左的折叠进 « 里 —— 点菜单栏最左边的双箭头展开看看。'
      + '找不到也不要紧：右键桌宠小人 →「退出桌宠」，这条路不依赖菜单栏。')
  }
}

/** 收尾：先关窗（不再有新请求），再关服务和存储。幂等。 */
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  if (mockProc) {
    try { mockProc.kill() } catch { /* 已经退了 */ }
    mockProc = null
  }
  cancelDictation()
  // 漫游定时器也是资源：退出前先停掉，别让 setInterval 悬挂到进程退出。
  stopRoaming()
  if (runtime) {
    try {
      await runtime.close()
    } catch (error) {
      warn(`[deskpet] 关闭 runtime 失败：${error?.message ?? error}`)
    }
    runtime = null
  }
  // 这行是「端口确实交出去了」的外部证据：它之后进程才真正退出。
  log('[deskpet] 清理完成，准备退出')
}

app.whenReady().then(async () => {
  // 没拿到单实例锁 = 已经有另一个桌宠在跑，这个实例该退。
  // app.quit() 通常已经把它关掉了；这里再兜一道，免得它继续抢端口。
  if (!gotTheLock) {
    app.exit(0)
    return
  }
  baseUrl = await resolveBaseUrl()
  registerIpc()
  // 先建托盘再开窗：反过来的话，窗口起来那一刻之前用户没有任何退出入口，
  // 而 resolveBaseUrl 失败也只是少了界面，不该连"能关掉它"都没有。
  createTray()
  createWindow()

  // createWindow() 成功后才启动漫游：win 已就绪，初始位置能作为 home。
  // 动态 import 是异步的，用 try/catch 兜住——漫游失败绝不影响桌宠主体。
  try {
    await startRoamingDriver()
  } catch (error) {
    roaming = null
    warn(`[deskpet] 漫游启动失败，桌宠仍可手动拖动：${error?.message ?? error}`)
  }

  // 点 dock 图标（macOS）时窗口已经被关了就再开一个。
  app.on('activate', () => { showPet() })

  // 自测钩子：验证「退出后端口是否真的释放」需要走一遍真实退出路径。
  // 只在设了环境变量时生效，平时完全不存在（默认 undefined 直接跳过）。
  // 注意这里按的是菜单里那个 MenuItem 的 click 本身，不是绕过它去调 app.quit()，
  // 否则测的是「app.quit() 好用吗」，而不是「菜单项接对了吗」。
  // 同理按「打开设置」那个菜单项，验证它真的把 workshop 面板点亮了。
  const selftestSettings = Number(process.env.DESKPET_SELFTEST_SETTINGS_MS || 0)
  if (selftestSettings > 0) {
    log(`[deskpet] 自测：${selftestSettings}ms 后按托盘菜单的「打开设置」`)
    setTimeout(() => {
      if (!traySettingsItem) { warn('[deskpet] 自测：菜单里没有「打开设置」项'); return }
      traySettingsItem.click()
    }, selftestSettings)
  }

  const selftestQuit = Number(process.env.DESKPET_SELFTEST_QUIT_MS || 0)
  if (selftestQuit > 0) {
    log(`[deskpet] 自测：${selftestQuit}ms 后按托盘菜单的「退出」`)
    setTimeout(() => {
      if (!trayQuitItem) { warn('[deskpet] 自测：菜单里没有「退出」项'); return }
      trayQuitItem.click()
    }, selftestQuit)
  }

  // 自测：收起 → 叫回来。
  // 这条闭环以前没人验过：窗口藏起来之后，能不能被菜单栏那项「显示桌宠」叫回，
  // 是"收起"这个功能成立与否的关键。中间那步用 IPC 通道走真实路径，
  // 最后一步按的是菜单项本身（trayShowItem.click()），不是绕过菜单直接调 showPet()。
  const selftestHide = Number(process.env.DESKPET_SELFTEST_HIDE_MS || 0)
  if (selftestHide > 0) {
    log(`[deskpet] 自测：${selftestHide}ms 后收起窗口，1.2s 后按托盘菜单的「显示桌宠」`)
    setTimeout(() => {
      if (!win || win.isDestroyed()) { warn('[deskpet] 自测：窗口不在，收起这步跳过'); return }
      win.hide()
      log(`[deskpet] 自测：窗口已收起，visible=${win.isVisible()}`)
      setTimeout(() => {
        if (!trayShowItem) { warn('[deskpet] 自测：菜单里没有「显示桌宠」项'); return }
        trayShowItem.click()
        log(`[deskpet] 自测：已按「显示桌宠」，visible=${win && !win.isDestroyed() ? win.isVisible() : 'n/a'}`)
      }, 1200)
    }, selftestHide)
  }
})

// 桌宠没有"后台驻留"的语义：窗口没了就该退出，连服务一起收掉。
app.on('window-all-closed', () => { app.quit() })

// before-quit 会先于 will-quit；这里拦住一次，等异步清理跑完再真正退出。
// 没有 preventDefault 的话 app.quit() 不会等 await。
app.on('before-quit', (event) => {
  if (shuttingDown) return
  event.preventDefault()
  shutdown().finally(() => app.quit())
})

// Electron 正常退出走 before-quit；被信号打断时补一条，免得端口留在那儿。
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { shutdown().finally(() => process.exit(0)) })
}
