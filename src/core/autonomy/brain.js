/**
 * 自主行为引擎（Autonomy Brain）
 * ══════════════════════════════════════════════════════════════════════════
 * 没人理它的时候，桌宠自己也会动：走两步、挥挥手、打个小哈欠。
 *
 * 移植自：`lizhuangCoding/dsh-chicken-pet` 的 `src/client/brain.ts`
 *   仓库：https://github.com/lizhuangCoding/dsh-chicken-pet
 *   许可：MIT License
 *   版权：Copyright (c) 2026 dsh-chicken-pet contributors
 *   （MIT 要求保留版权声明 —— 上面这几行就是，删掉就违约了。）
 *
 * ── 职责边界（最重要的一条，先看这里）──────────────────────────────
 * 本引擎**只决定"演哪个动作、演多久、什么时候换"**。它：
 *   ✗ 不画任何一帧像素/立绘  → 画画是前端渲染器的事
 *   ✗ 不写任何一句台词        → 台词是"记忆 / 主动性"内核的事
 *   ✗ 不碰记忆、不碰情绪数值  → 情绪数值由服务端 `src/core/emotion.js` 管
 *   ✗ 不碰屏幕坐标、不拖动窗口 → 走多远、往哪边走是前端的事
 * 它是一颗**纯状态的调度器**：给触发器进去，出一个快照出来。
 * 所以它能在没有 DOM、没有服务端的 Node 里被测试跑完。
 *
 * ── 上游原样保留的部分（值得学的地方）──────────────────────────────
 *   1. `Clock` 接口（`setTimeout` / `now`）—— 时间是注入的，测试用假时钟推进。
 *   2. `pickWeighted(pool, roll)` —— 随机数由调用方传进去（`roll`），所以掷骰
 *      结果完全确定，测试不需要 mock 全局 Math.random。
 *   3. `AutonomyConfig` / `IdleBehaviour` —— 权重是**相对**的，引擎跨池归一化，
 *      新增一个行为不用重平衡别的。
 *   4. `liveliness` 作为**权重的缩放因子**，而不是"再抛一次硬币"。
 *      上游注释里写明了理由：抛硬币会让高 liveliness 仍然经常站在那儿，
 *      而且两次掷骰的间隔会随分支变化，"观察到的活跃度"就不再跟着设置走了。
 *      缩放权重则让**节奏固定**，只有"可见动作的比例"随设置变化。
 *   5. 一次性模式（celebrating / reacting）期间**不掷骰**。
 *   6. `dispose()` 清掉全部定时器与订阅者 —— 插件卸载时不会漏回调。
 *
 * ── 本地化改了什么（逐条，可对照上游 diff）────────────────────────
 *   1. TypeScript → 纯 ESM JavaScript（Node 18+，零依赖、零构建）。
 *   2. **触发器**换成 DeskPet 的真实信号（上游那套是给鸡的）：
 *        上游 idle-roll / agent-state / answer-finished / turn-failed /
 *             poked / celebration-over
 *        本地 idle-roll / poked / mood-changed / agent-state / answer-finished
 *      · 新增 `mood-changed`：本项目的情绪来自服务端 `GET /deskpet/status`
 *        的 `emotion.mood`（`src/core/emotion.js` 的 `moodKey()`），
 *        六个取值 `neutral|happy|excited|down|tired|hurt`。
 *      · 去掉 `turn-failed`：本项目没有"回合失败"这个对外信号。
 *      · `agent-state` **本轮只留接口不接线**（项目里有 `watchSessions`
 *        能力，但接线是另一件事，见 README 的"接入说明"）。
 *   3. **动画名**换成 DeskPet 真正能演的姿势（上游那 20 个是鸡的精灵表行）。
 *      上游叫 `animation`，本地化改叫 `action` —— 这些是"姿势"，不是行号。
 *   4. **行为池权重**按本项目的性格重排（见 IDLE_POOL 注释）。
 *   5. **新增 `available` 位**：暂时演不了的行为（姿势库还没落地）会被跳过，
 *      引擎继续在能演的行为里掷 —— 上游没有这个概念（它只有固定素材表）。
 *   6. **`say` 全部留空**：台词归主动性内核（`src/core/proactive.js`）。
 *      引擎可以在触发器里**接收**别人给好的台词，但它自己不编。
 *   7. **掷骰间隔的总长**落在 `idleMinMs..idleMaxMs` 之间。上游是把动画时长
 *      额外加在窗口**外面**（间隔 = 随机窗口 + 动画时长），本地化改成
 *      "动画时长从随机窗口里扣"（间隔 = 动画时长 + 窗口剩下的部分），
 *      于是"多久动一次"始终在配置的窗口内，不受这次演了哪个动作影响。
 *   8. **修掉上游一个自相矛盾**：上游写 `0.15 + liveliness * 1.85`，
 *      那个 `0.15` 常数在 liveliness=0 时不归零，所以上游在 liveliness=0 时
 *      **仍然可能掷出动作** —— 和它自己注释里"liveliness 为 0 时纯站立"
 *      说的不是一回事。本地化改成 `2 * liveliness`，在 0 处真正归零。
 *   9. 新增 `moodDebounceMs`：情绪每隔几秒就微抖一下，抖一下就演一个动作
 *      会非常烦人。这与本项目"主动但不烦人"的设定、以及情绪内核的确定性
 *      漂移特性都冲突，所以情绪反应必须防抖。
 *  10. 新增 `facing`：桌宠要"在电脑下面走来走去"，一直朝一个方向走看起来
 *      像个坏掉的程序。每次抽到 walk 就翻一次方向。
 */

// 刻意不 import 本项目的任何其它模块：这个引擎要能单独被拿走、单独被测。
// （clamp01 在 emotion.js 里没有导出，所以这里自带一份。）

/**
 * 把值夹到 [0, 1]。
 * @param {number} value
 * @returns {number}
 */
function clamp01(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  if (n < 0) return 0
  if (n > 1) return 1
  return n
}

// ══════════════════════════════════════════════════════════════════════
// 常量表
// ══════════════════════════════════════════════════════════════════════

/**
 * 桌宠能演的动作名全集。
 *
 * 这份清单是**契约**：前端渲染器（像素帧 / 立绘姿势）要能演这里的每一个。
 * 引擎不会发明清单以外的动作 —— 演不了的就标 `available: false`，跳过。
 */
export const ACTIONS = Object.freeze([
  'idle',    // 站着不动（idle_down 帧）
  'walk',    // 走两步（walk_down 帧）
  'look',    // 环顾四周（idle 变体）
  'wave',    // 挥手
  'point',   // 指向某处
  'cheer',   // 欢呼
  'sleep',   // 睡着
  'tired',   // 犯困
  'hurt',    // 委屈（hurt_down 帧）
  'attack',  // 挥爪反击（被点时用，attack_down 帧）
  'sit',     // 坐下
])

/**
 * 每个动作大致演多久（毫秒），用来决定"下一次掷骰排多远"。
 *
 * 这是**估算**，不是权威时长 —— 权威时长在前端的动画表里，本模块刻意不依赖
 * 它，好让引擎在没有素材、没有 DOM 的情况下也能测。估偏了只会让桌宠
 * 换动作的时机早/晚一点点，不会出错。
 */
export const ACTION_DURATION_MS = Object.freeze({
  idle: 1000,
  walk: 1400,
  look: 1200,
  wave: 1200,
  point: 1200,
  cheer: 1600,
  sleep: 2400,
  tired: 2000,
  hurt: 1400,
  attack: 1000,
  sit: 2000,
})

/** 每个持续模式对应哪个动作。 */
export const MODE_ACTION = Object.freeze({
  idle: 'idle',
  reacting: 'attack',
  celebrating: 'cheer',
  busy: 'sit',
  waiting: 'look',
})

/**
 * 每个持续模式的气泡文案。
 *
 * **全是空串，而且是故意的。** 上游在这里写死了"好球！""搬砖中…"这类台词，
 * 但本项目说话要走自己的记忆 / 主动性内核（`src/core/proactive.js`），
 * 那里的开口理由有四道闸门。这里编台词等于绕过闸门自己乱说话。
 * 空串 = 不显示气泡；真要说话，由调用方把已经想好的台词通过触发器
 * 的 `text` 字段传进来。
 */
export const MODE_TEXT = Object.freeze({
  idle: '',
  reacting: '',
  celebrating: '',
  busy: '',
  waiting: '',
})

/**
 * 情绪 → 动作。
 *
 * `mood` 来自服务端 `GET /deskpet/status` 的 `emotion.mood`
 * （`src/core/emotion.js` 的 `moodKey()`），取值范围：
 * `neutral | happy | excited | down | tired | hurt`。
 */
export const MOOD_ACTION = Object.freeze({
  neutral: 'idle',
  happy: 'wave',
  excited: 'cheer',
  down: 'sit',
  tired: 'tired',
  hurt: 'hurt',
})

/** 引擎默认配置。 */
export const DEFAULT_CONFIG = Object.freeze({
  /** 两次掷骰之间的最短间隔（毫秒）。 */
  idleMinMs: 12000,
  /** 两次掷骰之间的最长间隔（毫秒）。 */
  idleMaxMs: 45000,
  /** 活跃度 0~1：越高，可见动作占的比例越大。见 roll() 的注释。 */
  liveliness: 0.55,
  /** 庆祝（回答完成）持续多久。 */
  celebrateMs: 2200,
  /** 一次性反应（被点、情绪变化）持续多久。 */
  reactMs: 1600,
  /** 情绪反应的最小间隔：情绪抖动太快时只记状态、不再演。 */
  moodDebounceMs: 30000,
  /** 两次"回答完成"庆祝之间的最小间隔。 */
  answerDebounceMs: 6000,
})

// ══════════════════════════════════════════════════════════════════════
// 行为池
// ══════════════════════════════════════════════════════════════════════

/**
 * 空闲时的行为池。
 *
 * ── 权重是"主动但不烦人"的量化表达 ──────────────────────────────
 * 桌宠的性格设定是「主动但不烦人」：没人理它的时候它也得有点生命感，
 * 但不能一直在屏幕上蹦来蹦去抢注意力。这句话落到数字上就是：
 *
 *   · **idle 权重最高（30）** —— 大多数时候它就是站着。这不是"偷懒"，
 *     是"不打扰"：一个 70% 时间静止的桌宠，用户才会觉得它是在**陪**自己，
 *     而不是在自己面前表演。
 *   · **小动作次之（look 12 / wave 8 / walk 8 / point 5）** —— 这些是
 *     "它还活着"的信号：看一眼、挥挥手、走两步。偶尔出现才有意义。
 *   · **夸张动作极低（cheer 3 / sleep 4 / tired 3）** —— 欢呼犯困要珍惜，
 *     一旦常见就不叫惊喜了。
 *   · **hurt 最低（1）** —— "委屈"是低频情绪，不该被掷骰掷出来当表演。
 *
 * 对照上游鸡的池子（idle 26 / look 16 / peck 14 / ruffle 11 / pace 10 /
 * flap 8 / sleep 7 / spin-ball 5 / dribble 4 / wave 3，共 104）：
 * 鸡的 idle 占比 25%，本项目 idle 占比 **40%**（30/74）—— 同一个数量级
 * 的"克制"，但因为本项目的动作库更小、非 idle 动作更少，这个比例的实际
 * 观感还要更安静一点。相对比例关系（最重 : 最轻 ≈ 30 : 1）保持一致。
 *
 * ── `available` 的意思 ───────────────────────────────────────────
 * `available: false` = **这个姿势现在还演不了**（姿势库还在并行开发中），
 * 引擎会跳过它，继续在能演的行为里掷。姿势库落地后，接线方调用
 * `brain.setAvailable('wave', true)` 就能放出来，不用改引擎。
 *
 * ── `say` 为什么全是 null ────────────────────────────────────────
 * 气泡文案由桌宠自己的主动性内核产生（`src/core/proactive.js` 有四道闸门：
 * 免打扰 / 冷却 / 习惯化 / 困意）。引擎在这里编台词，等于绕过那四道闸门
 * 自己乱说话 —— 所以这里是 null，引擎只管**演什么动作**。
 */
export const IDLE_POOL = Object.freeze([
  { action: 'idle', weight: 30, loops: 1, available: true, say: null },
  { action: 'look', weight: 12, loops: 1, available: true, say: null },
  { action: 'wave', weight: 8, loops: 1, available: false, say: null },
  { action: 'walk', weight: 8, loops: 2, available: true, say: null },
  { action: 'point', weight: 5, loops: 1, available: false, say: null },
  { action: 'sleep', weight: 4, loops: 2, available: false, say: null },
  { action: 'cheer', weight: 3, loops: 1, available: false, say: null },
  { action: 'tired', weight: 3, loops: 1, available: false, say: null },
  { action: 'hurt', weight: 1, loops: 1, available: true, say: null },
  { action: 'sit', weight: 2, loops: 2, available: false, say: null },
].map((entry) => Object.freeze(entry)))

/** action → 池子条目。 */
const POOL_BY_ACTION = new Map(IDLE_POOL.map((b) => [b.action, b]))

// ══════════════════════════════════════════════════════════════════════
// 类型说明（纯注释，JS 没有类型）
// ══════════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} AutonomyConfig
 * @property {number} idleMinMs
 * @property {number} idleMaxMs
 * @property {number} liveliness
 * @property {number} celebrateMs
 * @property {number} reactMs
 * @property {number} moodDebounceMs
 * @property {number} answerDebounceMs
 */

/**
 * @typedef {Object} IdleBehaviour
 * @property {string} action          要演的动作名
 * @property {number} weight          相对权重（跨池归一化）
 * @property {number} loops           这个动作演几遍
 * @property {boolean} [available]    现在演不了就 false，引擎会跳过
 * @property {string|null} [say]      气泡文案（永远 null，见 IDLE_POOL 注释）
 */

/**
 * @typedef {Object} PetSnapshot
 * @property {'idle'|'reacting'|'celebrating'|'busy'|'waiting'} mode
 * @property {string} action      当前要演的动作
 * @property {string} text        气泡文案（引擎自己永远是空串）
 * @property {number} revision    每次动作变化 +1（渲染层用它判断要不要重画）
 * @property {string} mood        最近一次收到的情绪
 * @property {string|null} behaviour 最近一次掷骰命中的行为
 * @property {number} loops       这个动作要演几遍
 * @property {number} durationMs  这个动作预计持续多久
 * @property {'left'|'right'} facing 走动的朝向（每次抽到 walk 翻一次）
 */

/**
 * @typedef {Object} PetTrigger
 * @property {'idle-roll'} kind
 * @property {'poked'} kind
 * @property {'mood-changed'} kind
 * @property {string} mood
 * @property {'agent-state'} kind
 * @property {boolean} running
 * @property {number} toolsInFlight
 * @property {boolean} waiting
 * @property {'answer-finished'} kind
 */

// ══════════════════════════════════════════════════════════════════════
// 工具函数
// ══════════════════════════════════════════════════════════════════════

/**
 * 真实世界的时钟。生产环境用这个，测试用假时钟。
 * @returns {{ setTimeout: (fn: () => void, ms: number) => () => void, now: () => number }}
 */
export function systemClock() {
  return {
    setTimeout(fn, ms) {
      const handle = setTimeout(fn, ms)
      return () => clearTimeout(handle)
    },
    now() {
      return Date.now()
    },
  }
}

/**
 * 从加权池里挑一个。
 *
 * `roll` 由调用方传入（而不是在函数里调 Math.random），这样测试可以
 * 给定边界值来断言"这个 roll 一定落到哪一项"。
 *
 * @param {IdleBehaviour[]} pool 候选池
 * @param {number} roll [0, 1) 越小越靠前
 * @returns {IdleBehaviour|undefined} 空池 / 权重全 0 时返回 undefined
 */
export function pickWeighted(pool, roll) {
  if (!Array.isArray(pool) || pool.length === 0) return undefined
  const total = pool.reduce((sum, b) => sum + Math.max(0, b.weight ?? 0), 0)
  if (total <= 0) return undefined
  let target = roll * total
  for (const behaviour of pool) {
    target -= Math.max(0, behaviour.weight ?? 0)
    if (target < 0) return behaviour
  }
  // roll 恰好是 1（或浮点误差）时落到最后一个**有分量的**项。
  for (let i = pool.length - 1; i >= 0; i--) {
    if (Math.max(0, pool[i].weight ?? 0) > 0) return pool[i]
  }
  return undefined
}

/**
 * 只在满足条件的项里挑一个（跳过暂时不可用的行为）。
 *
 * 这就是"**跳过并重掷**"：把不可用的项从池里拿走再掷一次。在分布上
 * 它与"反复掷到中可用项为止"完全等价（条件分布），但只消耗**一次**
 * 随机数 —— 随机数的消耗量不随池子可用性变化，测试里的确定性序列
 * 才不会因为"这次多了几个姿势没落地"而整体错位。
 *
 * @param {IdleBehaviour[]} pool
 * @param {number} roll [0, 1)
 * @param {(b: IdleBehaviour) => boolean} predicate 过滤器
 * @returns {IdleBehaviour|undefined}
 */
export function pickWeightedWhere(pool, roll, predicate) {
  if (!Array.isArray(pool) || pool.length === 0) return undefined
  const eligible = pool.filter((b) => predicate(b))
  return pickWeighted(eligible, roll)
}

// ══════════════════════════════════════════════════════════════════════
// 引擎
// ══════════════════════════════════════════════════════════════════════

/**
 * 自主行为引擎。
 *
 * 调用方往里丢触发器、往外读快照；引擎持有全部时间安排。它最多只挂一个
 * 待掷骰定时器和一个待释放定时器，所以 `dispose()` 之后不可能漏回调。
 */
export class AutonomyBrain {
  /**
   * @param {Partial<AutonomyConfig>} [config]
   * @param {{ setTimeout: Function, now: Function }} [clock]
   * @param {() => number} [random] 均匀 [0,1) 源；注入即可确定
   */
  constructor(config = {}, clock = systemClock(), random = Math.random) {
    this.config = { ...DEFAULT_CONFIG, ...(config ?? {}) }
    this.clock = clock
    this.random = random

    /** @type {Set<(snapshot: PetSnapshot) => void>} */
    this.listeners = new Set()
    /** 运行期覆盖：action → 能不能演。 */
    this.availableOverrides = new Map()

    this.mode = 'idle'
    this.action = 'idle'
    this.text = ''
    this.revision = 0
    this.mood = 'neutral'
    this.behaviour = null
    this.loops = 1
    this.durationMs = ACTION_DURATION_MS.idle
    this.facing = 'right'

    /** @type {(() => void)|undefined} 待释放（一次性动作结束）定时器 */
    this.releaseTimer = undefined
    /** @type {(() => void)|undefined} 待掷骰定时器 */
    this.rollTimer = undefined
    /** agent 在忙 / 在等用户时为 true（此时不改动作）。 */
    this.busy = false
    /** 被 pause() 挂起时为 true。 */
    this.paused = false
    /** 上一次采样时 agent 是否在跑。 */
    this.wasRunning = false
    /** 上一次"回答完成"的时间（用于防抖）。 */
    this.lastAnswerAt = -Infinity
    /** 上一次"情绪反应"的时间（用于防抖）。 */
    this.lastMoodAt = -Infinity

    this.scheduleRoll()
  }

  /**
   * 订阅状态变化。
   * @param {(snapshot: PetSnapshot) => void} listener
   * @returns {() => void} 退订函数
   */
  subscribe(listener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * 读当前状态。
   * @returns {PetSnapshot}
   */
  snapshot() {
    return {
      mode: this.mode,
      action: this.action,
      text: this.text,
      revision: this.revision,
      mood: this.mood,
      behaviour: this.behaviour,
      loops: this.loops,
      durationMs: this.durationMs,
      facing: this.facing,
    }
  }

  /**
   * 标记某个动作当前能不能演。
   *
   * 姿势库落地之后接线方调这个就行，不用改引擎、不用改池子。
   * `idle` 永远可以演，忽略设置。
   *
   * @param {string} action
   * @param {boolean} available
   * @returns {this}
   */
  setAvailable(action, available) {
    if (action === 'idle') return this
    this.availableOverrides.set(action, Boolean(available))
    return this
  }

  /**
   * 当前能演的动作名清单。
   * @returns {string[]}
   */
  availableActions() {
    const names = new Set(['idle'])
    for (const behaviour of IDLE_POOL) {
      if (this.isAvailableAction(behaviour.action)) names.add(behaviour.action)
    }
    for (const action of this.availableOverrides.keys()) {
      if (this.availableOverrides.get(action)) names.add(action)
    }
    return [...names]
  }

  /**
   * 某个动作现在能不能演。
   * @param {string} action
   * @returns {boolean}
   */
  isAvailableAction(action) {
    if (action === 'idle') return true
    const override = this.availableOverrides.get(action)
    if (override !== undefined) return override
    const entry = POOL_BY_ACTION.get(action)
    if (entry) return entry.available !== false
    // 不在空闲池里的动作（例如被点时的 attack）默认能演。
    return true
  }

  /**
   * 处理一个触发器。
   *
   * 未知触发器**被忽略**而不是抛异常 —— 桌宠挂在屏幕上，一个拼错的事件名
   * 不该让它整个消失。
   *
   * @param {PetTrigger} trigger
   * @returns {void}
   */
  dispatch(trigger) {
    if (!trigger || typeof trigger !== 'object') return
    switch (trigger.kind) {
      case 'idle-roll':
        this.roll()
        return

      case 'poked': {
        // 被点一下 → 挥爪反击（attack_down 帧）。
        // 台词由调用方给；不给就不显示气泡，引擎不自己编。
        this.react(typeof trigger.text === 'string' ? trigger.text : '', 'attack', this.config.reactMs)
        return
      }

      case 'mood-changed': {
        const mood = typeof trigger.mood === 'string' ? trigger.mood : 'neutral'
        const changed = mood !== this.mood
        this.mood = mood
        if (!changed) return
        // 情绪每隔几秒就微抖一下。抖一下演一个动作会非常烦人 ——
        // 所以这里必须防抖：变了就记下来，但不一定演。
        const now = this.clock.now()
        if (now - this.lastMoodAt < this.config.moodDebounceMs) return
        this.lastMoodAt = now
        const action = MOOD_ACTION[mood] ?? 'idle'
        if (action === 'idle') return
        this.react(typeof trigger.text === 'string' ? trigger.text : '', action, this.config.reactMs)
        return
      }

      case 'agent-state': {
        // 本轮只留接口：项目里有 watchSessions 能拿到真实信号，但接线
        // 是客户端那一侧的事，引擎这层先把语义定好。
        this.applyAgentState(trigger)
        return
      }

      case 'answer-finished': {
        // agent 回答完一步 → 庆祝一下。
        // 但多步回合会每步都"完成"，所以这里要防抖。
        const now = this.clock.now()
        if (now - this.lastAnswerAt < this.config.answerDebounceMs) return
        this.lastAnswerAt = now
        if (this.mode === 'celebrating') return
        this.celebrate(typeof trigger.text === 'string' ? trigger.text : '', this.config.celebrateMs)
        return
      }

      default:
        // 未知触发器：忽略，不崩。
        return
    }
  }

  /**
   * 挂起调度但不丢状态（桌宠被隐藏时用）。
   * @returns {void}
   */
  pause() {
    this.releaseTimer?.()
    this.rollTimer?.()
    this.releaseTimer = undefined
    this.rollTimer = undefined
    this.paused = true
  }

  /**
   * 恢复调度。
   * @returns {void}
   */
  resume() {
    if (!this.paused) return
    this.paused = false
    if (this.mode === 'idle') this.scheduleRoll()
  }

  /**
   * 停掉所有定时器与订阅者。
   * @returns {void}
   */
  dispose() {
    this.releaseTimer?.()
    this.rollTimer?.()
    this.releaseTimer = undefined
    this.rollTimer = undefined
    this.listeners.clear()
  }

  // ── 内部 ──────────────────────────────────────────────────────────

  /**
   * 按 agent 的实时状态摆姿势。
   *
   * `running` 从消息发出那一刻就是真，所以桌宠能对"它在想事情"也有反应，
   * 不只是对工具调用有反应。工具数量只用来在"忙"和"等"之间选姿势。
   *
   * 上一次还在跑、这次不跑了 → 那是"做完了"的时刻，应该庆祝；不然用户
   * 盯着的那次完成会被静默地漏掉。
   *
   * @param {{ running?: boolean, toolsInFlight?: number, waiting?: boolean }} state
   * @returns {void}
   */
  applyAgentState(state) {
    // 一次性庆祝拥有桌宠直到自己放手。
    if (this.mode === 'celebrating') return

    if (state.waiting) {
      this.busy = true
      this.setMode('waiting')
      return
    }

    if (state.running) {
      this.busy = true
      this.wasRunning = true
      this.setMode('busy')
      return
    }

    if (this.wasRunning) {
      this.wasRunning = false
      this.busy = false
      this.celebrate('', this.config.celebrateMs)
      return
    }

    if (this.busy) {
      this.busy = false
      this.setMode('idle')
      this.scheduleRoll()
    }
  }

  /**
   * 掷骰，开始演抽中的行为。
   *
   * `liveliness` 是**权重的缩放因子**，不是另一次抛硬币。抛硬币会让高
   * liveliness 仍然经常停在"站着不动"，而且两次掷骰的间隔会随走哪个分支
   * 而变，用户看到的"活跃度"就不再跟着设置走了。缩放权重则让**节奏固定**，
   * 只有"可见动作所占的比例"随设置变化。
   *
   * @returns {void}
   */
  roll() {
    this.rollTimer = undefined

    // 一次性模式期间不掷骰：celebrating / reacting 自己会放手。
    if (this.mode === 'celebrating' || this.mode === 'reacting') return

    // agent 在忙/在等：不动，但骰子继续排着（忙完了还能接着掷）。
    if (this.busy) {
      this.scheduleRoll()
      return
    }

    const scaled = this.scaledPool()
    const choice = pickWeightedWhere(scaled, this.random(), (b) => this.isAvailableAction(b.action))
    if (!choice) {
      // 一个都演不了 —— 站着，等下次。
      this.behaviour = null
      this.loops = 1
      this.durationMs = ACTION_DURATION_MS.idle
      this.commit('idle', '')
      this.scheduleRoll()
      return
    }

    const loops = Math.max(1, choice.loops ?? 1)
    this.behaviour = choice.action
    this.loops = loops
    this.durationMs = this.durationOf(choice)
    this.commit(choice.action, '')
    // 动画时长从随机窗口里扣（而不是加在窗口外），这样"多久动一次"
    // 始终落在 idleMinMs..idleMaxMs 之间。
    this.scheduleRoll(this.durationMs)
  }

  /**
   * 把 liveliness 摊到池子的权重上。
   *
   * · idle（站着不动）保底：`weight + (1 - liveliness) * 200`
   *   liveliness=0 → idle 独占；liveliness=1 → idle 回到自己的原始权重。
   * · 其它动作：`weight * 2 * liveliness`
   *   liveliness=0 → 全部归零（纯站立）。
   *
   * 上游写的是 `0.15 + liveliness * 1.85`，那个 `0.15` 常数在 0 处不归零，
   * 于是 liveliness=0 时仍可能掷出动作 —— 和上游自己注释里"liveliness
   * 为 0 时纯站立"的说法矛盾。这里改成 `2 * liveliness` 修掉它。
   *
   * @returns {IdleBehaviour[]}
   */
  scaledPool() {
    const liveliness = clamp01(this.config.liveliness)
    return IDLE_POOL.map((behaviour) => ({
      ...behaviour,
      weight:
        behaviour.action === 'idle'
          ? behaviour.weight + (1 - liveliness) * 200
          : behaviour.weight * 2 * liveliness,
    }))
  }

  /**
   * 某个行为演完要多久。
   * @param {IdleBehaviour} behaviour
   * @returns {number} 毫秒
   */
  durationOf(behaviour) {
    const base = ACTION_DURATION_MS[behaviour.action] ?? 1000
    return base * Math.max(1, behaviour.loops ?? 1)
  }

  /**
   * 进入一个持续模式。
   * @param {'idle'|'reacting'|'celebrating'|'busy'|'waiting'} mode
   * @returns {void}
   */
  setMode(mode) {
    this.releaseTimer?.()
    this.releaseTimer = undefined
    this.rollTimer?.()
    this.rollTimer = undefined
    this.mode = mode
    this.behaviour = null
    this.loops = 1
    const action = MODE_ACTION[mode] ?? 'idle'
    this.durationMs = ACTION_DURATION_MS[action] ?? 1000
    this.commit(action, MODE_TEXT[mode] ?? '')
  }

  /**
   * 演一个一次性庆祝。
   * @param {string} text
   * @param {number} ms
   * @returns {void}
   */
  celebrate(text, ms) {
    this.releaseTimer?.()
    this.releaseTimer = undefined
    this.rollTimer?.()
    this.rollTimer = undefined
    this.mode = 'celebrating'
    this.behaviour = null
    this.loops = 1
    const action = this.resolveAction('cheer')
    this.durationMs = ACTION_DURATION_MS[action] ?? 1000
    this.commit(action, text)
    this.scheduleRelease(ms)
  }

  /**
   * 演一个一次性反应（不清 busy 标记）。
   * @param {string} text
   * @param {string} action
   * @param {number} ms
   * @returns {void}
   */
  react(text, action, ms) {
    this.releaseTimer?.()
    this.releaseTimer = undefined
    this.rollTimer?.()
    this.rollTimer = undefined
    this.mode = 'reacting'
    this.behaviour = null
    this.loops = 1
    const resolved = this.resolveAction(action)
    this.durationMs = ACTION_DURATION_MS[resolved] ?? 1000
    this.commit(resolved, text)
    this.scheduleRelease(ms)
  }

  /**
   * 演不了这个动作时的退路。
   * @param {string} action
   * @returns {string}
   */
  resolveAction(action) {
    return this.isAvailableAction(action) ? action : 'idle'
  }

  /**
   * 一次性动作结束 → 回到 idle 并重新开始掷骰。
   * @returns {void}
   */
  releaseToIdle() {
    this.busy = false
    this.setMode('idle')
    this.scheduleRoll()
  }

  /**
   * 排一次性动作的放手时间。
   * @param {number} ms
   * @returns {void}
   */
  scheduleRelease(ms) {
    this.releaseTimer = this.clock.setTimeout(() => {
      this.releaseTimer = undefined
      this.releaseToIdle()
    }, ms)
  }

  /**
   * 排下一次掷骰。
   *
   * 间隔 = `idleMinMs` + 动画占用 + 随机窗口剩下的部分。
   * 于是**总间隔恒落在 [idleMinMs, idleMaxMs]**：动画越长，随机的空档
   * 越短，但"多久动一次"永远在配置的窗口里。
   *
   * @param {number} [extraMs] 本次动画占用的时间（从随机窗口里扣）
   * @returns {void}
   */
  scheduleRoll(extraMs = 0) {
    if (this.paused) return
    this.rollTimer?.()
    const min = Math.max(0, this.config.idleMinMs)
    const max = Math.max(min, this.config.idleMaxMs)
    const span = max - min
    if (span <= 0) {
      this.rollTimer = this.clock.setTimeout(() => {
        this.rollTimer = undefined
        this.roll()
      }, min)
      return
    }
    const extra = Math.min(Math.max(0, extraMs), span)
    const room = span - extra
    const delay = min + extra + this.random() * room
    this.rollTimer = this.clock.setTimeout(() => {
      this.rollTimer = undefined
      this.roll()
    }, delay)
  }

  /**
   * 发布一次状态变化。
   * @param {string} action
   * @param {string} text
   * @returns {void}
   */
  commit(action, text = '') {
    // 走两步就换个方向：一直朝一个方向走看起来像个坏掉的程序。
    if (action === 'walk') this.facing = this.facing === 'right' ? 'left' : 'right'
    this.action = action
    this.text = text ?? ''
    this.revision += 1
    const snapshot = this.snapshot()
    // 复制一份再遍历：监听器里退订/订阅不该打乱正在进行的迭代。
    for (const listener of Array.from(this.listeners)) listener(snapshot)
  }
}
