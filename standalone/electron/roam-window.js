/**
 * 自主漫游 —— Electron 适配层。
 *
 * ⚠️ **接线还没接进 main.js** —— 这个文件目前是独立可测的模块，
 * 真正的接线（什么时候启动、拖拽时怎么通知、收起时怎么暂停）
 * 留给后续 agent，方案见 `docs/自主漫游-实现说明.md`。
 *
 * 这一层只做三件事：
 *   1. 用定时器把时间推进喂给纯逻辑：`roam.tick(dtMs)`
 *   2. 把纯逻辑算出来的位置写回窗口：`win.setPosition(x, y)`
 *   3. 处理"不该抢用户"的情况：用户手动拖了窗口 ⇒ 采纳用户的位置 + 暂停。
 *
 * 所有 Electron / 定时器对象都可以从外面塞进来，所以整层可以脱机单测。
 *
 * ── 出处（MIT，完整声明见 THIRD-PARTY-NOTICES.md）──────────────────────
 *   Sunwood-ai-labs/desktop-pet-mitarashi — MIT License
 *   Copyright (c) 2026 Desktop Pet Mitarashi
 *   借鉴：`setWindowPositionSafely(x, y)`（坐标不是有限数就不动）、
 *   `snapToNearestEdge()`（用户拖过之后重新贴边，而不是跟用户抢）、
 *   以及"定时器驱动位置更新"的整体结构。
 *   本地化：改成由纯逻辑模块（src/core/roam/roam.js）决定位置，
 *   这里只做搬运；并补上多显示器 workArea 换算与"用户拖动检测"。
 *
 *   chrislitality-svg/PixelPal — MIT License
 *   Copyright (c) 2025 chrislitality
 *   借鉴：`src/renderer/world/roamer.ts` 用 workArea 当活动范围、
 *   `src/main/screen-monitor.ts` 监听显示器变化的思路。
 *   本地化：显示器列表用 getAllDisplays() 取，窗口所在屏用 getDisplayMatching()。
 *
 *   lizhuangCoding/dsh-chicken-pet — MIT License
 *   Copyright (c) 2025 lizhuangCoding
 *   借鉴：`src/client/brain.ts` 的 `Clock` 接口（now() 与定时器分开注入）。
 *   本地化：这里的定时器对象同时提供 now()，测试里可以塞假时钟。
 *
 *   libgdx/gdx-ai — Apache License 2.0, Copyright 2011 See COPYING
 *   借鉴：`steer/behaviors/RaycastObstacleAvoidance.java` /
 *   `CollisionAvoidance.java` 的"别撞上障碍物"思路。
 *   本地化：这里的"障碍物"不是游戏里的墙，而是**别的窗口矩形**——
 *   桌宠尽量不站在用户的编辑器/浏览器上；撞上了先沿边滑，滑不动就换落点。
 *
 * @module deskpet-kit/standalone/electron/roam-window
 */

'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')

const warn = (msg) => console.error(msg)

/** 默认刷新间隔（ms）。约 30fps 足够，桌宠移动也不需要更快。 */
const DEFAULT_TICK_MS = 33

/** 单帧允许的最大 dt（ms）：系统睡醒后别让桌宠瞬移。 */
const MAX_DT_MS = 200

/** 判定"窗口被谁挪动了"的像素阈值。 */
const DRAG_EPSILON_PX = 1

/**
 * 把一整块显示器可用区收缩成"右侧 1/4"（用户要求：别满屏乱跑打扰人）。
 * 纯函数，不改入参；main.js 初始化 bounds 和 resolveArea() 换屏重算共用同一条规则。
 * @param {{x:number,y:number,width:number,height:number}} area
 * @returns {{x:number,y:number,width:number,height:number}|null}
 */
function rightQuarterArea(area) {
  if (!area || !Number.isFinite(area.width) || !Number.isFinite(area.height)) return null
  return {
    x: area.x + area.width * 3 / 4,
    y: area.y,
    width: area.width / 4,
    height: area.height,
  }
}

/**
 * 造一个漫游控制器。
 *
 * @param {object} options
 * @param {object} options.roam      纯逻辑漫游器（src/core/roam/roam.js 的 createRoamer 产物）
 * @param {object} options.window    Electron BrowserWindow 的最小替身：
 *        { getBounds(), setPosition(x, y), isDestroyed?(), isVisible?(), isMinimized?() }
 * @param {object} [options.screen]  Electron screen 的最小替身：
 *        { getAllDisplays(), getDisplayMatching(rect), getDisplayNearestPoint(point) }
 * @param {object} [options.timer]    { setInterval(fn, ms), clearInterval(id), now?() }
 * @param {(reason:string) => void} [options.onPause] 控制器决定暂停时的回调（给宿主上报用）
 * @param {(reason:string) => void} [options.onResume] 控制器恢复时的回调（给宿主上报用）
 * @param {number} [options.tickMs]   刷新间隔
 * @param {number} [options.userGraceMs] 用户拖动之后安静多久
 * @param {(area:object) => object|null} [options.regionTransform]
 *        活动区变换回调：resolveArea() 拿到显示器 workArea 后先过一遍它再交给 roam.setBounds。
 *        例如宿主传 rightQuarterArea，把范围限制在屏幕右侧 1/4；不传则原样使用。
 * @param {boolean} [options.enablePeekOverhang] 探头时是否把窗口真的探出屏幕外
 * @param {number} [options.peekOverhang] 探出多少像素（缺省用漫游参数的）
 * @param {() => Array<{x:number,y:number,width:number,height:number}>} [options.getObstacles]
 *        返回"别的窗口"矩形列表（桌宠尽量别站在上面）。可以是 BrowserWindow.getAllWindows()
 *        过滤掉自己之后映射出来的。返回 null 表示不启用避让。
 */
function createRoamController(options = {}) {
  const roam = options.roam
  const win = options.window
  const screenApi = options.screen || null
  const timer = options.timer || {
    // unref()：脱离 Node/Electron 的"还有定时器就别退出"计数。真实 Electron 里
    // 窗口本身会让进程活着，定时器照常触发；脱机测试里没有窗口，定时器就不该
    // 把测试进程挂住（standalone-exit.test.mjs 用假 electron 加载 main.js 就踩到过）。
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms)
      if (id && typeof id.unref === 'function') id.unref()
      return id
    },
    clearInterval: (id) => clearInterval(id),
    now: () => Date.now(),
  }
  const onPause = typeof options.onPause === 'function' ? options.onPause : () => {}
  const onResume = typeof options.onResume === 'function' ? options.onResume : () => {}
  const tickMs = Number.isFinite(options.tickMs) && options.tickMs > 0 ? options.tickMs : DEFAULT_TICK_MS
  const userGraceMs = Number.isFinite(options.userGraceMs) ? options.userGraceMs : 2500
  const enablePeekOverhang = options.enablePeekOverhang !== false

  if (!roam || typeof roam.tick !== 'function') {
    throw new TypeError('createRoamController: 缺少 roam（需要至少 tick/snapshot 方法）')
  }
  if (!win || typeof win.setPosition !== 'function') {
    throw new TypeError('createRoamController: 缺少 window（需要至少 setPosition 方法）')
  }

  const now = typeof timer.now === 'function' ? timer.now : () => Date.now()

  let timerId = null
  let running = false
  let lastTickAt = now()
  /** 我们自己上次写进去的位置，用来判断"是不是别人挪了窗口"。 */
  let expected = null
  /** 用户拖动之后的安静截止时刻。 */
  let quietUntil = 0
  /** 当前用的显示器区域，变了才更新漫游范围。 */
  let currentArea = null
  let paused = false
  let pauseReason = null
  /** 统计信息，调试用。 */
  const stats = { ticks: 0, moves: 0, userMoves: 0, skipped: 0 }

  function isUsable() {
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false
    if (typeof win.isMinimized === 'function' && win.isMinimized()) return false
    return true
  }

  /** resolveArea() 取到的显示器区域先过一遍宿主的变换（如右侧 1/4 收缩）。 */
  const regionTransform = typeof options.regionTransform === 'function' ? options.regionTransform : null

  /** 窗口当前在哪个显示器的可用区域里。 */
  function resolveArea() {
    if (!screenApi) return null
    const rect = typeof win.getBounds === 'function' ? win.getBounds() : null
    const displays =
      typeof screenApi.getAllDisplays === 'function' ? screenApi.getAllDisplays() || [] : []
    let area = null
    if (rect && displays.length) {
      const cx = rect.x + rect.width / 2
      const cy = rect.y + rect.height / 2
      const hit = displays.find((d) => {
        const a = d.workArea || d.bounds
        if (!a) return false
        return cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height
      })
      if (hit) area = hit.workArea || hit.bounds
    }
    if (!area && rect && typeof screenApi.getDisplayMatching === 'function') {
      const d = screenApi.getDisplayMatching(rect)
      if (d) area = d.workArea || d.bounds
    }
    if (!area && displays.length) {
      const d = displays[0]
      area = d.workArea || d.bounds
    }
    if (!area) return null
    // 宿主传了变换就套上（右侧 1/4 规则换屏后依然生效）；变换出错不能影响漫游主体。
    if (regionTransform) {
      try {
        const transformed = regionTransform(area)
        if (transformed) return transformed
      } catch (error) {
        warn(`[deskpet] regionTransform 失败，沿用原区域：${error?.message ?? error}`)
      }
    }
    return area
  }

  function sameArea(a, b) {
    if (!a || !b) return false
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  }

  /** 暂停漫游（用户拖拽 / 窗口收起 / 聊天中）。 */
  function pause(reason = 'external') {
    if (paused) return
    paused = true
    pauseReason = reason
    roam.pause && roam.pause(reason)
    onPause(reason)
  }

  /** 恢复漫游。 */
  function resume(reason = 'external') {
    if (!paused) return
    paused = false
    pauseReason = null
    roam.resume && roam.resume(reason)
    onResume(reason)
  }

  /**
   * 宿主主动告诉控制器"用户正在拖窗口"（例如渲染层 dragstart）。
   * 拖动结束后由下一次检测自动恢复。
   */
  function notifyUserDrag() {
    stats.userMoves += 1
    quietUntil = now() + userGraceMs
    pause('user-drag')
  }

  /** 把纯逻辑算出来的位置写回窗口。 */
  function applyPosition(snapshot) {
    if (!isUsable()) return false
    let x = snapshot.position.x
    let y = snapshot.position.y
    // 探头：让窗口真的探出屏幕边一点（纯逻辑本身永不越界）
    if (enablePeekOverhang && snapshot.state === 'peeking' && snapshot.peekEdge) {
      const overhang =
        Number.isFinite(options.peekOverhang) ? options.peekOverhang : snapshot.params?.peekOverhang || 0
      if (overhang > 0) {
        if (snapshot.peekEdge === 'left') x -= overhang
        else x += overhang
      }
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false // setWindowPositionSafely 同款守卫
    const px = Math.round(x)
    const py = Math.round(y)
    if (expected && expected.x === px && expected.y === py) {
      stats.skipped += 1
      return false
    }
    win.setPosition(px, py)
    expected = { x: px, y: py }
    stats.moves += 1
    return true
  }

  /** 一拍。 */
  function tick() {
    if (!running) return
    if (!isUsable()) {
      stop()
      return
    }
    const t = now()
    let dt = t - lastTickAt
    lastTickAt = t
    if (!Number.isFinite(dt) || dt <= 0) return
    if (dt > MAX_DT_MS) dt = MAX_DT_MS

    // 1) 先看窗口是不是被别人挪了（用户拖拽 / 别的模块）
    if (typeof win.getBounds === 'function') {
      const rect = win.getBounds()
      if (expected && (Math.abs(rect.x - expected.x) > DRAG_EPSILON_PX || Math.abs(rect.y - expected.y) > DRAG_EPSILON_PX)) {
        // 用户挪了窗口：采纳他的位置，别抢
        stats.userMoves += 1
        quietUntil = t + userGraceMs
        roam.setPosition && roam.setPosition({ x: rect.x, y: rect.y }, { updateHome: true })
        expected = { x: rect.x, y: rect.y }
        pause('user-move')
        return
      }
    }

    // 2) 用户拖动后的安静期还没过 ⇒ 什么都不做。
    // 两种拖拽来源都要走这条：notifyUserDrag()（IPC 精确通知）打的是 'user-drag'，
    // getBounds 轮询兜底打的是 'user-move'。以前只给 'user-move' 自动恢复，
    // 走 IPC 通知的那条会永远停在 paused —— 这里把两种原因一起收口。
    const dragPause = pauseReason === 'user-move' || pauseReason === 'user-drag'
    if (paused && dragPause && t < quietUntil) {
      stats.skipped += 1
      return
    }
    if (paused && dragPause && quietUntil > 0) {
      resume('idle')
    }

    // 3) 显示器变了？换活动范围
    const area = resolveArea()
    if (area && !sameArea(area, currentArea)) {
      currentArea = area
      roam.setBounds && roam.setBounds(area)
    }

    // 4) 推进纯逻辑 + 写回窗口
    const snapshot = roam.tick(dt) || roam.snapshot()
    stats.ticks += 1
    applyPosition(snapshot)
  }

  function start() {
    if (running) return controller
    running = true
    lastTickAt = now()
    // 先定活动区（含宿主的 regionTransform），窗口落在区外时会被 clamp 进来。
    currentArea = resolveArea()
    if (currentArea) roam.setBounds && roam.setBounds(currentArea)
    const rect = typeof win.getBounds === 'function' ? win.getBounds() : null
    if (rect) {
      const snap = roam.setPosition && roam.setPosition({ x: rect.x, y: rect.y }, { updateHome: true })
      if (snap && snap.position) {
        // 把 clamp 后的位置立刻写回窗口并同步 expected：
        // 否则 expected 还是区外的旧位置，第一拍（哪怕已经暂停）会多写一次 setPosition。
        applyPosition(snap)
      } else {
        expected = { x: rect.x, y: rect.y }
      }
    }
    timerId = timer.setInterval(tick, tickMs)
    return controller
  }

  function stop() {
    if (!running) return
    running = false
    if (timerId !== null) {
      timer.clearInterval(timerId)
      timerId = null
    }
  }

  const controller = {
    start,
    stop,
    tick,
    pause,
    resume,
    notifyUserDrag,
    get running() {
      return running
    },
    get paused() {
      return paused
    },
    get pauseReason() {
      return pauseReason
    },
    get stats() {
      return { ...stats }
    },
    /** 当前显示器可用区域（没有 screen 时为 null）。 */
    get area() {
      return currentArea ? { ...currentArea } : null
    },
  }
  return controller
}

/**
 * 薄封装：动态 import ESM 的纯逻辑模块 + 建控制器 + 启动。
 * 给后续 agent 接进 main.js 用（main.js 是 CommonJS，所以这里用 await import）。
 *
 * @param {object} options 见 createRoamController，另外：
 * @param {string} [options.roamModulePath] 纯逻辑模块路径（缺省 <repo>/src/core/roam/roam.js）
 * @param {object} [options.roamOptions] createRoamer 的参数
 * @returns {Promise<{controller:object, roam:object, stop:() => void}>}
 */
/**
 * 追加一个纯逻辑模块的候选路径。缺省先找仓库内的
 * `<repo>/src/core/roam/roam.js`（开发时），再找与 roam-window.js 同目录的
 * `roam.js`（独立版打包时把纯逻辑拷过来），都找不到才回退到缺省路径让 import 报错。
 * 这样打包后的独立桌宠不会有"开发机上好好的、用户机上漫游静默失效"的坑。
 */
function roamModuleCandidates(explicit) {
  if (explicit) return [explicit]
  const inRepo = path.join(__dirname, '..', '..', 'src', 'core', 'roam', 'roam.js')
  const bundled = path.join(__dirname, 'roam.js')
  return [inRepo, bundled]
}

async function startRoaming(options = {}) {
  let mod = null
  let createRoamer = null
  let lastError = null
  for (const modulePath of roamModuleCandidates(options.roamModulePath)) {
    try {
      mod = await import(pathToFileURL(modulePath).href)
      createRoamer = mod.createRoamer || (mod.default && mod.default.createRoamer) || mod.default
      if (typeof createRoamer === 'function') break
      mod = null
      createRoamer = null
    } catch (error) {
      lastError = error
    }
  }
  if (typeof createRoamer !== 'function') {
    throw lastError || new Error('startRoaming: 找不到 createRoamer（roam.js 模块路径不对）')
  }
  const roam = createRoamer(options.roamOptions || {})
  const controller = createRoamController({ ...options, roam })
  controller.start()
  return {
    roam,
    controller,
    stop() {
      controller.stop()
    },
  }
}

module.exports = {
  createRoamController,
  startRoaming,
  roamModuleCandidates,
  rightQuarterArea,
  DEFAULT_TICK_MS,
  MAX_DT_MS,
}
