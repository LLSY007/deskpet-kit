/**
 * 自主漫游 —— 纯逻辑层。
 *
 * 桌宠偶尔自己溜达：走一段、贴着屏幕边缘探头、再走回来。
 * 这个模块**不碰 DOM、不 import Electron、不用 setTimeout**：
 * 所有时间推进都靠外部调用 `tick(dtMs)`，所有随机都靠注入的 `random()`，
 * 所以单元测试可以手动推进时间 + 固定随机序列，轨迹完全可复现。
 *
 * ── 出处（三个 MIT 仓库，完整声明见 THIRD-PARTY-NOTICES.md）────────────
 *
 * 1. Sunwood-ai-labs/desktop-pet-mitarashi
 *    MIT License — Copyright (c) 2026 Desktop Pet Mitarashi
 *    借鉴：沿屏幕边缘走 + 撞到边要处理的思路（其 index.html 里的
 *    `getTrackMetrics()` / `getMovementVector()` / `snapToNearestEdge()` /
 *    `setWindowPositionSafely()`）。
 *    本地化：它的模型是"沿四条边绕圈"，我们改成"整个桌面随机落点"；
 *    另外把它的"固定轮询 + 直接改坐标"改成"注入时钟 + 只输出位置，
 *    由适配层决定怎么挪窗口"。
 *
 * 2. chrislitality-svg/PixelPal
 *    MIT License — Copyright (c) 2025 chrislitality
 *    借鉴：`src/renderer/world/roamer.ts`（WorldRoamer）的落点选择、
 *    走向落点、到达阈值、探头边缘点；`src/shared/constants.ts` 里的
 *    `ROAM.arriveThreshold` / `ROAM.baseSpeed` / `ROAM.pauseMin|pauseMax`
 *    量级；`src/renderer/pet/fsm.ts`（PetFSM）的"状态 + 进入/退出 +
 *    合法转移表"写法；`src/shared/rng.ts` 的 `mulberry32` 可复现随机思路。
 *    本地化：改成"外部注入 bounds + 随机落点 + 最小停留距离"，
 *    并把边界处理分成"左右翻转朝向 / 上下换落点"两种，
 *    再加速度曲线（起步加速 / 停下减速）与方向抖动。
 *
 * 3. lizhuangCoding/dsh-chicken-pet
 *    MIT License — Copyright (c) 2025 lizhuangCoding
 *    借鉴：`src/client/brain.ts` 的 `interface Clock { now(): number }` 时间注入、
 *    `pickWeighted(pool, roll)` 的"把随机交出去、由调用方给 roll"思路、
 *    以及把 `liveliness` 当作"活跃度过滤器"（越大越常动）而不是开关的做法。
 *    本地化：那边 liveliness 调的是"动作权重"，这边调的是"多久动一次 / 动多快 /
 *    抖动多少"，并且加了 liveliness=0 → 永不移动的硬保证。
 *
 * 4. libgdx/gdx-ai
 *    Apache License 2.0 — Copyright 2011 See COPYING
 *    借鉴（只借机制，代码是我们自己写的 JS）：
 *    `steer/behaviors/Arrive.java` 的 `arrivalTolerance` + `decelerationRadius`
 *    两个半径（"到点容差"与"开始减速的半径"，两者之间线性收速）→
 *    本文件的 `arriveThreshold` 与 `decelRadius`；
 *    `steer/behaviors/Wander.java` 的 `wanderOffset` / `wanderRadius` /
 *    `wanderRate`（朝向每秒最多转多少弧度 rad/s）→
 *    本文件的 `stepJitterRatio` 与 `wanderRate`（漫游朝向按速率上限漂移，
 *    不再是每帧乱抖，走出来的是弧线而不是折线）。
 *    本地化：gdx-ai 是给"游戏角色在开阔场地里跑"用的；我们把"目标点"换成
 *    "桌面上的随机落点"，把"障碍物"换成"别的窗口矩形"，并额外加了
 *    撞墙反弹 + 弹开（`bounceBackMs`）。
 *
 * @module deskpet-kit/core/roam
 */

/** 漫游状态。 */
export const ROAM_STATE = Object.freeze({
  IDLE: 'idle', // 待命：大部分时间都待在这里
  WALKING: 'walking', // 走动中：朝着落点走
  PEEKING: 'peeking', // 探头中：停在屏幕边缘往外/往用户看
  RESTING: 'resting', // 歇一会儿：原地停一小段时间
})

/** 朝向。 */
export const ROAM_FACING = Object.freeze({
  LEFT: 'left',
  RIGHT: 'right',
  FRONT: 'front', // 面向用户（探头时）
})

/**
 * 落点策略。roam 只管"怎么走过去"，"要去干嘛"由 autonomy/brain 决定
 * （brain 说想过去看用户 ⇒ roam 用 SEEK；brain 说随便溜达 ⇒ roam 用 WANDER）。
 */
export const ROAM_STRATEGY = Object.freeze({
  /** 随机落点，到处溜达（默认）。 */
  WANDER: 'wander',
  /** 去一个指定点（seekTarget），适合"走到某个地方去"。 */
  SEEK: 'seek',
  /** 在给定的几个点之间来回走（patrolPoints），适合"沿着屏幕边缘巡逻"。 */
  PATROL: 'patrol',
})

/**
 * 默认参数。整体刻意偏安静：liveliness 0.22 ⇒ 平均两三分钟才溜达一次，
 * 每次走动 2~9 秒，其余时间老实待着（"主动但不烦人"）。
 */
export const DEFAULT_ROAM_PARAMS = Object.freeze({
  // —— 总体节奏 ——
  /** 活跃度 0~1：0 = 永远不动（硬保证）。越大越常动、动得越快、抖得越明显。 */
  liveliness: 0.22,
  /** 待命结束时"要不要溜达"的掷骰基础概率（再乘活跃度因子）。 */
  wanderChance: 0.45,
  /** 待命时长区间（ms），实际值会再乘活跃度缩放。 */
  idleMinMs: 12000,
  idleMaxMs: 40000,
  /** 走多久才允许中途歇脚（ms）。 */
  walkMinMs: 2200,
  /** 一段走动的硬上限（ms），到点就收工。 */
  walkMaxMs: 16000,
  /** 歇一会儿的时长区间（ms）。 */
  restMinMs: 1200,
  restMaxMs: 4000,
  /** 中途歇脚的概率（只 walkMinMs 之后才有机会）。 */
  pauseChance: 0.18,

  // —— 探头 ——
  /** 溜达时"这一趟去探头"的概率。 */
  peekChance: 0.12,
  /** 探头停留时长区间（ms）。 */
  peekMinMs: 900,
  peekMaxMs: 2200,
  /** 探头时往屏幕外探出的像素数（适配层用，纯逻辑不会越出 bounds）。 */
  peekOverhang: 28,

  // —— 移动 ——
  /** 基准速度（px/s）。 */
  speedPxPerSec: 26,
  /** 每段走动的速度抖动幅度（0.3 ≈ ±15%）。 */
  speedJitter: 0.3,
  /** 单帧最大位移（px），防止 dt 很大时瞬移。 */
  maxStepPx: 48,
  /** 每步方向发生抖动的概率。 */
  stepJitterChance: 0.4,
  /** 漫游朝向的最大偏角（弧度，0.16 ≈ 9°）。小于 90° 才有"越走越近"。 */
  stepJitterRatio: 0.16,
  /** 漫游朝向每秒最多转多少弧度（rad/s）：方向慢慢变，不是每帧乱抖。 */
  wanderRate: 0.9,
  /** 抖动重掷间隔（ms）：多久考虑一次"换个偏角"。 */
  jitterIntervalMs: 500,
  /** 起步加速时长（ms）：这段时间里速度从 0 线性升到全速。 */
  accelTimeMs: 420,
  /** 停下减速时长（ms）：按剩余距离反比减速，滑行着停。 */
  decelTimeMs: 520,
  /** 减速半径（px）：离落点这么近就开始减速。0 = 按速度与减速时长自动算。 */
  decelRadius: 0,
  /** 别的窗口（障碍物）周围留多少空当（px）。 */
  obstaclePadding: 8,
  /** 最小停留距离（px）：落点离当前位置太近就重挑，免得原地抖。 */
  minTravelDistance: 90,
  /**
   * 最大溜达半径（px）：落点离当前位置太远就重挑。
   * 溜达不是横穿屏幕 —— 思路参考 gdx-ai `Wander` 的 wanderRadius。
   * 实际还会再被"这一趟能走多远"（速度 × walkMaxMs）压一道。
   */
  maxTravelDistance: 420,
  /** 屏幕边缘留白（px）：桌宠不会贴到屏幕最边上，留一点空当。 */
  edgeMargin: 16,
  /** 到点判定（px）。 */
  arriveThreshold: 6,
  /** 走完一段后"再走回原位"的概率。 */
  returnHomeChance: 0.7,
  /** 撞到左右边之后"弹开"多久（ms）：这期间横向往外走，而不是贴着墙磨。 */
  bounceBackMs: 350,
})

/** 合法状态转移表（fsm.ts 的 canTransition 同款写法）。 */
const TRANSITIONS = Object.freeze({
  [ROAM_STATE.IDLE]: [ROAM_STATE.WALKING, ROAM_STATE.RESTING],
  [ROAM_STATE.WALKING]: [ROAM_STATE.PEEKING, ROAM_STATE.RESTING, ROAM_STATE.IDLE],
  [ROAM_STATE.PEEKING]: [ROAM_STATE.WALKING, ROAM_STATE.RESTING],
  [ROAM_STATE.RESTING]: [ROAM_STATE.IDLE, ROAM_STATE.WALKING],
})

const EPS = 1e-6

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function dist(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay)
}

/**
 * 可复现随机数（mulberry32）。
 * 移植自 chrislitality-svg/PixelPal 的 `src/shared/rng.ts`（MIT）里的 `mulberry32`，
 * 本地化：PixelPal 的是 TypeScript + `SeededRandom` 包装类，这里只要一个函数，
 * 并且把它接到"传 seed 就能复现"的用法上（测试与"回放同一段溜达"都靠它）。
 *
 * @param {number} seed
 * @returns {() => number} 返回 [0,1) 的随机数
 */
export function mulberry32(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 纯几何：把下一个位置夹回 region，并报告撞到了哪条边。
 *
 * @param {{x:number,y:number}} from 当前位置（只用来判断"起点是否已经在界外"）
 * @param {{x:number,y:number}} to   想去的下一个位置
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} region 可活动区域
 * @returns {{x:number,y:number,hitLeft:boolean,hitRight:boolean,hitTop:boolean,hitBottom:boolean,hit:string|null,outside:boolean}}
 */
export function resolveEdgeCrossing(from, to, region) {
  const x = clamp(to.x, region.minX, region.maxX)
  const y = clamp(to.y, region.minY, region.maxY)
  const hitLeft = x > to.x + EPS
  const hitRight = x < to.x - EPS
  const hitTop = y > to.y + EPS
  const hitBottom = y < to.y - EPS
  const outside =
    from.x < region.minX - EPS ||
    from.x > region.maxX + EPS ||
    from.y < region.minY - EPS ||
    from.y > region.maxY + EPS
  return {
    x,
    y,
    hitLeft,
    hitRight,
    hitTop,
    hitBottom,
    hit: hitLeft ? 'left' : hitRight ? 'right' : hitTop ? 'top' : hitBottom ? 'bottom' : null,
    outside,
  }
}

/** 屏幕可视区域（bounds）→ 桌宠窗口可活动的区域（region）。 */
export function computeRegion(bounds, size, edgeMargin = 0) {
  const m = Math.max(0, edgeMargin || 0)
  const w = Math.max(0, size?.width || 0)
  const h = Math.max(0, size?.height || 0)
  let minX = bounds.x + m
  let maxX = bounds.x + bounds.width - w - m
  let minY = bounds.y + m
  let maxY = bounds.y + bounds.height - h - m
  if (maxX < minX) {
    const c = bounds.x + (bounds.width - w) / 2
    minX = c
    maxX = c
  }
  if (maxY < minY) {
    const c = bounds.y + (bounds.height - h) / 2
    minY = c
    maxY = c
  }
  return { minX, minY, maxX, maxY }
}

/**
 * 造一个漫游器。
 *
 * @param {object} options
 * @param {{x:number,y:number,width:number,height:number}} [options.bounds] 屏幕可视区域（外部传入）
 * @param {{width:number,height:number}} [options.size] 桌宠窗口尺寸
 * @param {{x:number,y:number}} [options.position] 初始位置（缺省放在 region 左下角）
 * @param {() => number} [options.random] 随机源（注入固定序列即可做确定性测试）
 * @param {() => number} [options.now] 时间戳来源（只用于事件打戳，不影响推进）
 * @param {number} [options.liveliness] 活跃度 0~1
 * @param {object} [options.params] 覆盖默认参数
 * @param {(evt:object) => void} [options.onEvent] 事件回调
 * @param {(e:object) => void} [options.onStateChange] 状态切换回调
 */
export function createRoamer(options = {}) {
  const params = { ...DEFAULT_ROAM_PARAMS, ...(options.params || {}) }
  // 随机源：优先用注入的 random()，其次用 seed 起一个可复现的 PRNG，最后退化为 Math.random
  const rng =
    typeof options.random === 'function'
      ? options.random
      : Number.isFinite(options.seed)
        ? mulberry32(options.seed)
        : Math.random
  const nowFn = typeof options.now === 'function' ? options.now : null
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null
  const eventLimit = Number.isFinite(options.eventLimit) ? options.eventLimit : 200

  const bounds = {
    x: options.bounds?.x || 0,
    y: options.bounds?.y || 0,
    width: options.bounds?.width || 0,
    height: options.bounds?.height || 0,
  }
  const size = { width: options.size?.width || 0, height: options.size?.height || 0 }
  let liveliness = clamp(options.liveliness ?? params.liveliness, 0, 1)

  let region = computeRegion(bounds, size, params.edgeMargin)
  const start = options.position
    ? { x: options.position.x, y: options.position.y }
    : { x: region.minX, y: region.maxY }
  const position = {
    x: clamp(start.x, region.minX, region.maxX),
    y: clamp(start.y, region.minY, region.maxY),
  }
  const home = { x: position.x, y: position.y }

  let state = ROAM_STATE.IDLE
  let stateElapsed = 0
  let elapsed = 0
  let paused = false
  let pauseReason = null
  let facing = ROAM_FACING.RIGHT
  /** @type {{x:number,y:number}|null} 当前落点 */
  let target = null
  /** 落点类型：'random' | 'peek' | 'home' */
  let targetKind = null
  /** 探头贴的是哪条边 */
  let peekEdge = null
  /** 'free' = 随便逛；'home' = 这一趟得走回原位 */
  let leg = 'free'
  /** 当前落点策略：wander / seek / patrol */
  let strategy = Object.values(ROAM_STRATEGY).includes(options.strategy)
    ? options.strategy
    : ROAM_STRATEGY.WANDER
  /** SEEK 策略的目标点（谁要它去哪儿，外部说了算） */
  let seekTarget =
    options.seekTarget && Number.isFinite(options.seekTarget.x) && Number.isFinite(options.seekTarget.y)
      ? { x: options.seekTarget.x, y: options.seekTarget.y }
      : null
  /** PATROL 策略的巡逻点 */
  let patrolPoints = Array.isArray(options.patrolPoints) ? options.patrolPoints.slice() : []
  /** 巡逻点游标 */
  let patrolIndex = 0
  /** 当前正在播的动作名（外部喂进来；roam 不决定帧，只决定往哪儿走） */
  let animation = typeof options.animation === 'string' ? options.animation : ''
  /** 当前速度（px/s） */
  let speed = 0
  /** 上一拍实际走了多远（px）：给外部判断"有没有瞬移"用。 */
  let lastStepPx = 0
  /** 上一拍的等效移动速度（px/s）。 */
  let moveSpeed = 0
  /** 当前漫游朝向偏角（弧度）与目标偏角 */
  let wander = 0
  let wanderTarget = 0
  let jitterClock = 0
  /** 撞墙后"弹开"的截止时刻（相对 elapsed） */
  let bounceBackUntil = 0
  /** 当前正贴着哪面墙（'left'/'right'/null）：贴着走算滑行，不算反复撞墙 */
  let wallContact = null
  /** 这一趟已经撞过的墙：一趟里同一面墙只报一次撞边 */
  let bouncedEdges = new Set()
  /** 这一趟的时间预算（ms）：至少 walkMaxMs，路远会按"够走完"放宽 */
  let legBudgetMs = 0
  /** 别的窗口（障碍物）矩形：{x,y,width,height} */
  let obstacles = Array.isArray(options.avoidRegions || options.obstacles)
    ? (options.avoidRegions || options.obstacles).slice()
    : []
  /** 歇脚机会的检查计时 */
  let pauseClock = 0
  /** 这一趟（leg）已经走了多久（ms）：中途歇脚不会把它清零。 */
  let legElapsed = 0
  /** 当前状态的结束时刻（相对 elapsed） */
  let stateUntil = 0
  /** resting 结束后回到哪儿：'idle' | 'walk' */
  let restResume = 'idle'
  const events = []

  // ── 内部小工具 ────────────────────────────────────────────────

  function emit(type, data = {}) {
    const evt = { type, at: nowFn ? nowFn() : elapsed, ...data }
    events.push(evt)
    if (events.length > eventLimit) events.shift()
    if (onEvent) {
      try {
        onEvent(evt)
      } catch {
        /* 回调炸了也不能影响漫游 */
      }
    }
    return evt
  }

  function rand(min, max) {
    return min + rng() * (max - min)
  }

  function randInt(min, max) {
    return Math.floor(rand(min, max + 1))
  }

  /** 点 (x,y) 是否落在某个别的窗口（障碍物）里（含留空）。 */
  function inObstacle(x, y) {
    if (!obstacles.length) return false
    const pad = params.obstaclePadding > 0 ? params.obstaclePadding : 0
    for (const o of obstacles) {
      if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.y)) continue
      const w = Number.isFinite(o.width) ? o.width : 0
      const h = Number.isFinite(o.height) ? o.height : 0
      if (x > o.x - pad && x < o.x + w + pad && y > o.y - pad && y < o.y + h + pad) return true
    }
    return false
  }

  /** 活跃度对"待命时长"的缩放：越活泼，待命越短。 */
  function idleScale() {
    return 1.4 - 0.7 * liveliness
  }

  function idleDuration() {
    return rand(params.idleMinMs, params.idleMaxMs) * idleScale()
  }

  /** 活跃度对速度的缩放。 */
  function speedScale() {
    return 0.8 + 0.4 * liveliness
  }

  function setState(next, reason) {
    if (next === state) return
    const allowed = TRANSITIONS[state] || []
    if (!allowed.includes(next)) {
      emit('illegal-transition', { from: state, to: next, reason })
      return
    }
    const prev = state
    state = next
    stateElapsed = 0
    emit('state', { from: prev, to: next, reason })
    if (onStateChange) {
      try {
        onStateChange({ from: prev, to: next, reason })
      } catch {
        /* ignore */
      }
    }
  }

  // ── 落点选择 ──────────────────────────────────────────────────

  /**
   * 挑一个落点。
   * @returns {{x:number,y:number,kind:'random'|'peek'|'seek'|'patrol',peekEdge?:'left'|'right'}}
   */
  function pickLanding() {
    // —— SEEK：外部指定了去哪儿，就去那儿 ——
    if (strategy === ROAM_STRATEGY.SEEK && seekTarget) {
      return {
        x: clamp(seekTarget.x, region.minX, region.maxX),
        y: clamp(seekTarget.y, region.minY, region.maxY),
        kind: 'seek',
      }
    }
    // —— PATROL：按顺序走巡逻点，走完一轮再来一轮 ——
    if (strategy === ROAM_STRATEGY.PATROL && patrolPoints.length) {
      const p = patrolPoints[patrolIndex % patrolPoints.length]
      patrolIndex += 1
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        return {
          x: clamp(p.x, region.minX, region.maxX),
          y: clamp(p.y, region.minY, region.maxY),
          kind: 'patrol',
        }
      }
    }
    // 溜达不是横穿屏幕：落点要落在"离现在不太远"的环带里
    // （思路参考 gdx-ai `Wander` 的 wanderRadius）
    // 再被"这一趟能走多远"（速度 × walkMaxMs）压一道，免得走到一半超时
    const reachable = (speed * params.walkMaxMs) / 1000 * 0.75
    const maxTravel = Math.min(
      params.maxTravelDistance,
      Math.max(params.minTravelDistance, reachable),
    )
    // 先掷骰决定这一趟是不是去探头
    if (rng() < params.peekChance) {
      // 选近的那条边：太远的边这一趟走不到，探头就白搭了
      const distLeft = Math.abs(position.x - region.minX)
      const distRight = Math.abs(region.maxX - position.x)
      const right = distRight < distLeft
      const x = right ? region.maxX : region.minX
      // y 取"走得到"的范围内：横向差多少，纵向就还剩多少
      const dx = Math.abs(x - position.x)
      const dy = Math.sqrt(Math.max(0, maxTravel * maxTravel - dx * dx))
      const lo = Math.max(region.minY, position.y - dy)
      const hi = Math.min(region.maxY, position.y + dy)
      const y = lo >= hi
        ? clamp(position.y, region.minY, region.maxY)
        : lo + rng() * (hi - lo)
      // 别探头探到别人的窗口上
      if (!inObstacle(x, y)) {
        return { x, y, kind: 'peek', peekEdge: right ? 'right' : 'left' }
      }
    }
    // 普通落点：离当前位置在 [minTravelDistance, maxTravel] 环带内随机
    const spanX = Math.max(0, region.maxX - region.minX)
    const spanY = Math.max(0, region.maxY - region.minY)
    let best = { x: region.minX, y: region.minY }
    let bestDist = -1
    let fallback = null
    for (let i = 0; i < 12; i++) {
      const x = region.minX + rng() * spanX
      const y = region.minY + rng() * spanY
      const d = dist(position.x, position.y, x, y)
      if (d > bestDist) {
        bestDist = d
        best = { x, y }
      }
      // 落在别的窗口上 → 跳过（但留着当兜底，总比原地不动强）
      if (inObstacle(x, y)) {
        if (!fallback) fallback = { x, y }
        continue
      }
      if (d >= params.minTravelDistance && d <= maxTravel) {
        return { x, y, kind: 'random' }
      }
    }
    if (fallback) return { ...fallback, kind: 'random' }
    return { ...best, kind: 'random' }
  }

  /** 开始一趟走动。 */
  function beginWalk() {
    // 速度先定下来：落点范围要用它算（这一趟能走多远）
    const jitterAmt = params.speedJitter
    speed = params.speedPxPerSec * speedScale() * (1 - jitterAmt / 2 + rng() * jitterAmt)
    if (leg === 'home') {
      target = { x: home.x, y: home.y }
      targetKind = 'home'
      peekEdge = null
    } else {
      const picked = pickLanding()
      target = { x: picked.x, y: picked.y }
      targetKind = picked.kind
      peekEdge = picked.peekEdge || null
    }
    wander = 0
    wanderTarget = 0
    jitterClock = 0
    bounceBackUntil = 0
    wallContact = null
    bouncedEdges = new Set()
    pauseClock = 0
    legElapsed = 0
    // 这一趟的时间预算：路远就放宽（SEEK 指定的远点也得走得完），路近就按默认
    const tripMs = speed > 0 ? (dist(position.x, position.y, target.x, target.y) / speed) * 1000 : 0
    legBudgetMs = Math.max(params.walkMaxMs, tripMs * 1.4)
    emit('target', { kind: targetKind, x: target.x, y: target.y, peekEdge })
    if (state !== ROAM_STATE.WALKING) setState(ROAM_STATE.WALKING, 'wander')
  }

  /** 到了落点。 */
  function arrive() {
    const kind = targetKind
    target = null
    targetKind = null
    if (kind === 'peek') {
      // 探头：面向用户看一眼
      facing = ROAM_FACING.FRONT
      stateUntil = elapsed + rand(params.peekMinMs, params.peekMaxMs)
      emit('peek', { edge: peekEdge })
      setState(ROAM_STATE.PEEKING, 'peek')
      return
    }
    if (kind === 'random') {
      // 走了一段，接下来看心情要不要回原位
      leg = rng() < params.returnHomeChance ? 'home' : 'free'
    } else {
      leg = 'free'
    }
    restResume = 'idle'
    stateUntil = elapsed + rand(params.restMinMs, params.restMaxMs)
    emit('arrive', { kind })
    setState(ROAM_STATE.RESTING, 'arrive')
  }

  /** 原地歇一会儿（中途歇脚 / 到点后歇脚）。 */
  function rest(duration, resume) {
    restResume = resume
    stateUntil = elapsed + duration
    setState(ROAM_STATE.RESTING, resume === 'walk' ? 'pause' : 'rest')
  }

  // ── 各状态的推进 ──────────────────────────────────────────────

  function tickIdle(dt) {
    if (elapsed < stateUntil) return
    if (liveliness <= 0) {
      // 活跃度 0：永远不动，继续待命
      stateUntil = elapsed + idleDuration()
      return
    }
    // SEEK 策略下有人指定了去处 ⇒ 立刻动身，不掷骰
    if (strategy === ROAM_STRATEGY.SEEK && seekTarget) {
      beginWalk()
      return
    }
    const chance = params.wanderChance * (0.15 + 0.85 * liveliness)
    if (rng() < chance) {
      beginWalk()
    } else {
      stateUntil = elapsed + idleDuration()
    }
  }

  function tickWalking(dt) {
    if (!target) {
      beginWalk()
      return
    }
    const p = params
    const dx = target.x - position.x
    const dy = target.y - position.y
    const d = Math.hypot(dx, dy)
    if (d <= p.arriveThreshold) {
      arrive()
      return
    }

    // 中途歇脚的机会（按"这一趟走了多久"算，歇脚不会把它清零）
    legElapsed += dt
    pauseClock += dt
    if (legElapsed >= p.walkMinMs && pauseClock >= 700) {
      pauseClock = 0
      if (rng() < p.pauseChance) {
        rest(rand(p.pauseMinMs, p.pauseMaxMs), 'walk')
        return
      }
    }

    // 速度曲线：起步加速 + 临近减速
    // 减速半径 = gdx-ai `Arrive` 的 decelerationRadius：离落点这么近就开始收速。
    const accel = p.accelTimeMs > 0 ? Math.min(1, stateElapsed / p.accelTimeMs) : 1
    const decelRadius = p.decelRadius > 0 ? p.decelRadius : 0.5 * speed * (p.decelTimeMs / 1000)
    const decel = decelRadius > 0 ? Math.min(1, d / decelRadius) : 1
    const factor = Math.min(accel, decel)
    let step = speed * factor * (dt / 1000)
    step = Math.min(step, p.maxStepPx)
    if (step <= 0) return // 还在起步加速阶段

    // 漫游朝向：以不超过 wanderRate 的速率朝目标偏角转过去
    // （gdx-ai `Wander` 的思路：朝向漂移有速率上限，不是每帧乱抖）
    jitterClock += dt
    if (jitterClock >= p.jitterIntervalMs) {
      jitterClock = 0
      wanderTarget = rng() < p.stepJitterChance ? (rng() * 2 - 1) * p.stepJitterRatio : 0
    }
    const maxTurn = p.wanderRate * (dt / 1000)
    const turn = wanderTarget - wander
    wander += Math.max(-maxTurn, Math.min(maxTurn, turn))

    // 方向 = 把"指向落点"旋转 wander 角
    // |wander| < 90° ⇒ 径向推进量恒为正 ⇒ 到落点的距离严格递减
    const ux = dx / d
    const uy = dy / d
    const cosW = Math.cos(wander)
    const sinW = Math.sin(wander)
    let sx = ux * cosW - uy * sinW
    let sy = ux * sinW + uy * cosW

    // 撞墙后的"弹开"：这期间反方向走，别贴着墙原地磨
    if (elapsed < bounceBackUntil) sx = -sx

    const prevX = position.x
    const prevY = position.y
    const next = { x: position.x + sx * step, y: position.y + sy * step }

    // 别的窗口（障碍物）：先试着沿边滑一下，两条轴都滑不动就换个落点
    if (obstacles.length && inObstacle(next.x, next.y)) {
      const slideX = { x: position.x + sx * step, y: position.y }
      const slideY = { x: position.x, y: position.y + sy * step }
      if (!inObstacle(slideX.x, slideX.y)) {
        next.x = slideX.x
        next.y = position.y
      } else if (!inObstacle(slideY.x, slideY.y)) {
        next.x = position.x
        next.y = slideY.y
      } else {
        emit('obstacle', { x: next.x, y: next.y })
        target = null
        targetKind = null
        beginWalk()
        return
      }
    }

    const cross = resolveEdgeCrossing(position, next, region)
    position.x = cross.x
    position.y = cross.y
    lastStepPx = dist(prevX, prevY, position.x, position.y)
    moveSpeed = dt > 0 ? (lastStepPx / dt) * 1000 : 0

    if (Math.abs(sx) > 0.08 && !wallContact) {
      facing = sx > 0 ? ROAM_FACING.RIGHT : ROAM_FACING.LEFT
    }

    // 到点了吗？（贴墙到点也算到点，别误报撞边）
    const dAfter = dist(position.x, position.y, target.x, target.y)
    if (dAfter <= p.arriveThreshold) {
      arrive()
      return
    }

    // 撞边
    if (cross.hitLeft || cross.hitRight) {
      const edge = cross.hitLeft ? 'left' : 'right'
      // 一趟里同一面墙只报一次撞边（贴着墙滑行不算又撞了一次）
      if (!bouncedEdges.has(edge)) {
        bouncedEdges.add(edge)
        // 撞到左右边：掉头，朝向翻过去，朝外弹开一下
        facing = edge === 'left' ? ROAM_FACING.RIGHT : ROAM_FACING.LEFT
        bounceBackUntil = elapsed + p.bounceBackMs
        emit('bounce', { edge, newTarget: false, facing, x: position.x, y: position.y })
      }
      // 贴着墙走（滑行）时不算反复撞墙，别刷一串事件
      wallContact = edge
    } else {
      // 离墙 2px 以内还算贴着（迟滞一下，免得一离开就又算撞上）
      const nearLeft = position.x - region.minX <= 2
      const nearRight = region.maxX - position.x <= 2
      if (wallContact === 'left' && !nearLeft) wallContact = null
      else if (wallContact === 'right' && !nearRight) wallContact = null
    }
    if (cross.hitTop || cross.hitBottom) {
      const edge = cross.hitTop ? 'top' : 'bottom'
      // 撞到上下边：不硬顶，换个落点
      emit('bounce', { edge, newTarget: true, facing, x: position.x, y: position.y })
      target = null
      targetKind = null
      beginWalk()
      return
    }

    // 走太久了：收工歇着（这一趟的时间预算会按路程自动放宽，SEEK 远点也走得完）
    if (legElapsed >= legBudgetMs) {
      emit('walk-timeout', { kind: targetKind })
      leg = 'free'
      target = null
      targetKind = null
      rest(rand(p.restMinMs, p.restMaxMs), 'idle')
    }
  }

  function tickPeeking(dt) {
    if (elapsed < stateUntil) return
    // 探完头：转身 / 缩回，继续随便走走
    if (peekEdge) facing = peekEdge === 'left' ? ROAM_FACING.RIGHT : ROAM_FACING.LEFT
    peekEdge = null
    leg = 'free'
    beginWalk()
  }

  function tickResting(dt) {
    if (elapsed < stateUntil) return
    if (restResume === 'walk' && target) {
      setState(ROAM_STATE.WALKING, 'resume')
    } else {
      setState(ROAM_STATE.IDLE, 'idle')
      stateUntil = elapsed + idleDuration()
    }
  }

  // ── 对外 API ──────────────────────────────────────────────────

  return {
    /** 推进时间（ms）。唯一的时钟来源。 */
    tick(dtMs) {
      const dt = Number(dtMs)
      if (!Number.isFinite(dt) || dt <= 0) return this.snapshot()
      if (paused) {
        emit('paused-tick', { dt })
        return this.snapshot()
      }
      elapsed += dt
      stateElapsed += dt
      switch (state) {
        case ROAM_STATE.WALKING:
          tickWalking(dt)
          break
        case ROAM_STATE.PEEKING:
          tickPeeking(dt)
          break
        case ROAM_STATE.RESTING:
          tickResting(dt)
          break
        default:
          tickIdle(dt)
      }
      return this.snapshot()
    },

    /** 暂停（外部用：用户正在拖拽 / 正在聊天 / 窗口收起）。 */
    pause(reason = 'external') {
      if (paused) return this.snapshot()
      paused = true
      pauseReason = reason
      emit('pause', { reason })
      return this.snapshot()
    },

    /** 恢复。 */
    resume(reason = 'external') {
      if (!paused) return this.snapshot()
      paused = false
      pauseReason = null
      emit('resume', { reason })
      return this.snapshot()
    },

    /**
     * 外部直接改位置（用户拖了窗口 / 别的模块接管）。
     * @param {{x:number,y:number}} pos
     * @param {{updateHome?:boolean}} [opts] updateHome=true 时把新位置记成"原位"
     */
    setPosition(pos, opts = {}) {
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return this.snapshot()
      position.x = clamp(pos.x, region.minX, region.maxX)
      position.y = clamp(pos.y, region.minY, region.maxY)
      if (opts.updateHome) {
        home.x = position.x
        home.y = position.y
      }
      emit('set-position', { x: position.x, y: position.y, updateHome: !!opts.updateHome })
      return this.snapshot()
    },

    /** 换屏幕（多显示器）：重算可活动区域。 */
    setBounds(next) {
      bounds.x = next?.x || 0
      bounds.y = next?.y || 0
      bounds.width = next?.width || 0
      bounds.height = next?.height || 0
      region = computeRegion(bounds, size, params.edgeMargin)
      position.x = clamp(position.x, region.minX, region.maxX)
      position.y = clamp(position.y, region.minY, region.maxY)
      home.x = clamp(home.x, region.minX, region.maxX)
      home.y = clamp(home.y, region.minY, region.maxY)
      emit('set-bounds', { ...bounds })
      return this.snapshot()
    },

    /** 窗口尺寸变了（换素材 / 缩放）。 */
    setSize(next) {
      size.width = next?.width || size.width
      size.height = next?.height || size.height
      region = computeRegion(bounds, size, params.edgeMargin)
      position.x = clamp(position.x, region.minX, region.maxX)
      position.y = clamp(position.y, region.minY, region.maxY)
      emit('set-size', { ...size })
      return this.snapshot()
    },

    /** 改别的窗口（障碍物）列表：{x,y,width,height}[]。桌宠尽量不站在别人窗口上。 */
    setObstacles(list) {
      obstacles = Array.isArray(list) ? list.slice() : []
      emit('set-obstacles', { count: obstacles.length })
      return this.snapshot()
    },

    /** setObstacles 的别名（"避开某块区域"，比如 dock / 任务栏 / 用户窗口）。 */
    setAvoidRegions(list) {
      return this.setObstacles(list)
    },

    /** 换落点策略：wander（随机）/ seek（去指定点）/ patrol（按巡逻点轮走）。 */
    setStrategy(next) {
      if (!Object.values(ROAM_STRATEGY).includes(next)) return this.snapshot()
      strategy = next
      emit('set-strategy', { strategy })
      return this.snapshot()
    },

    /** SEEK 策略：告诉它去哪儿（谁要它去，外部说了算，比如 brain 说"去看用户"）。 */
    setSeekTarget(point) {
      seekTarget =
        point && Number.isFinite(point.x) && Number.isFinite(point.y)
          ? { x: point.x, y: point.y }
          : null
      emit('set-seek-target', { x: seekTarget?.x ?? null, y: seekTarget?.y ?? null })
      return this.snapshot()
    },

    /** PATROL 策略：设置巡逻点（按顺序循环走一圈）。 */
    setPatrolPoints(points) {
      patrolPoints = Array.isArray(points) ? points.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)) : []
      patrolIndex = 0
      emit('set-patrol-points', { count: patrolPoints.length })
      return this.snapshot()
    },

    /** 当前正在播的动作名（外部/motion 层喂进来；roam 不决定帧）。 */
    setAnimation(name) {
      animation = typeof name === 'string' ? name : ''
      emit('set-animation', { animation })
      return this.snapshot()
    },

    /** 改活跃度（0~1）。0 ⇒ 立刻不再动（若正在走，当前这一趟走完就停）。 */
    setLiveliness(value) {
      const next = clamp(Number(value), 0, 1)
      if (!Number.isFinite(next)) return this.snapshot()
      liveliness = next
      params.liveliness = next
      emit('set-liveliness', { liveliness: next })
      return this.snapshot()
    },

    /** 临时改几个参数。 */
    setParams(patch = {}) {
      Object.assign(params, patch)
      if (patch.edgeMargin !== undefined) {
        region = computeRegion(bounds, size, params.edgeMargin)
      }
      emit('set-params', { patch: { ...patch } })
      return this.snapshot()
    },

    /** 立刻来一趟（外部触发，比如用户点了"散散步"）。 */
    requestWander() {
      if (paused) return this.snapshot()
      if (state === ROAM_STATE.IDLE || state === ROAM_STATE.RESTING) {
        leg = 'free'
        beginWalk()
      }
      return this.snapshot()
    },

    /** 当前状态快照（纯数据，方便适配层 / 测试读）。 */
    snapshot() {
      return {
        state,
        elapsed,
        stateElapsed,
        paused,
        pauseReason,
        facing,
        position: { x: position.x, y: position.y },
        home: { x: home.x, y: home.y },
        target: target ? { x: target.x, y: target.y, kind: targetKind } : null,
        region: { ...region },
        bounds: { ...bounds },
        size: { ...size },
        obstacles: obstacles.map((o) => ({ ...o })),
        strategy,
        peeking: state === ROAM_STATE.PEEKING,
        animation,
        moveSpeed,
        lastStepPx,
        liveliness,
        speed,
        peekEdge,
        leg,
      }
    },

    get state() {
      return state
    },
    get position() {
      return { x: position.x, y: position.y }
    },
    get facing() {
      return facing
    },
    get target() {
      return target ? { x: target.x, y: target.y, kind: targetKind } : null
    },
    get paused() {
      return paused
    },
    get liveliness() {
      return liveliness
    },
    /** 当前落点策略（wander / seek / patrol）。 */
    get strategy() {
      return strategy
    },
    /** 现在是不是在探头。 */
    get peeking() {
      return state === ROAM_STATE.PEEKING
    },
    /** 当前正在播的动作名（外部喂进来的）。 */
    get animation() {
      return animation
    },
    /** 上一拍的等效移动速度（px/s）。 */
    get moveSpeed() {
      return moveSpeed
    },
    /** 上一拍实际位移（px）：外部可以拿它判断"有没有瞬移"。 */
    get lastStepPx() {
      return lastStepPx
    },
    /**
     * 建议播的动作名（只是给 motion 层的提示，roam 不决定帧）：
     * 走动时朝哪边走就走哪边的帧，探头时面向用户。
     */
    get suggestedAnimation() {
      if (state === ROAM_STATE.PEEKING) return 'idle-front'
      if (state === ROAM_STATE.WALKING) {
        return facing === ROAM_FACING.LEFT ? 'walk-left' : 'walk-right'
      }
      return 'idle'
    },
    get region() {
      return { ...region }
    },
    get params() {
      return { ...params }
    },
    /** 事件流水（bounce / state / target / arrive …），测试和调试用。 */
    get events() {
      return events.slice()
    },
    /** 当前时间戳（注入的 now 或内部模拟时钟）。 */
    now() {
      return nowFn ? nowFn() : elapsed
    },
  }
}

export default createRoamer
