/**
 * 主动性内核 —— "该不该开口"。
 *
 * 这是桌宠长期影响用户的**唯一**出口。绝大多数桌宠失败在这里：要么一声不吭（纯装饰），
 * 要么每轮都刷一句（吵闹且立刻被关掉）。本模块把这件事拆成四道串联的闸门，
 * 每道闸门单独可测、单独可关：
 *
 *   闸门 0  工作态闸门   —— 有工具在跑 / 会话在跑 → 绝不开口（硬规则，不可配置）
 *   闸门 1  泊松闸门     —— 到了"该考虑"的时刻吗（不是每拍都掷骰子的那种骰子）
 *   闸门 2  信息增益闸门 —— 我这一句能消解掉多少不确定？值不值得花掉的注意力
 *   闸门 3  用户状态闸门 —— 用户此刻在干嘛（聊天中/在线空闲/忙/睡/不在/需要人）
 *   闸门 4  习惯化闸门   —— 同一个念头反复满强度回来会被打折（Groves & Thompson 1970）
 *
 * 数学出处：
 *   - pearthink123/revive-companion (MIT) src/revive_companion/core/engine.py  —— 泊松过程 + 时间裁决
 *   - 同仓 info_gain/core.py —— InformationGain(entropy, resolution_potential, decay)
 *   - 同仓 bayesian/core.py  —— 六态用户状态估计
 *   - m-rui001/Persisto-Mate (MIT) packages/mate —— habituation 习惯化
 *   - Sutera-Diffusus/dsh-whale-musume (223★) —— 工作态绝不打扰；两次之间至少隔 15 分钟；深夜不主动
 *
 * 设计取舍（重要）：
 *   本模块**不做**贝叶斯全套。原因：revive-companion 的六态贝叶斯需要 reply_speed /
 *   reply_length 这类"用户回应延迟"观测，而 DSH 桌宠能稳定拿到的只有"有没有在跑工具"、
 *   "轮次边界"、"最后一条用户消息时间"。硬套贝叶斯会得到一堆拍出来的先验。
 *   所以这里保留泊松+信息增益+习惯化的完整数学，用户状态改成**由宿主事件直接判定**的
 *   确定性有限状态机——它更准，而且可解释。
 *
 * @module deskpet-kit/core/proactive
 */

const MINUTE = 60_000

/** 用户状态（确定性判定，不做概率推断）。 */
export const USER_STATE = Object.freeze({
  WORKING: 'working', // 有工具在跑 / 会话在跑 —— 最高优先，任何主动行为都被禁
  CHATTING: 'chatting', // 刚说完话不久
  IDLE: 'idle', // 在线但没动
  AWAY: 'away', // 离开（>3 分钟无交互，whale-musume 的判据）
  SLEEPING: 'sleeping', // 深夜时段
})

/** 开口的四种结果。 */
export const DECISION = Object.freeze({
  SPEAK: 'speak',
  HOLD: 'hold', // 值得说，但现在不是时候 —— 攒着
  SKIP: 'skip', // 不值得说
})

export const DEFAULT_PROACTIVE = Object.freeze({
  /** 泊松强度（events/hour）。0.15 ≈ 平均 6.7 小时才有一次"考虑开口"的机会，很克制。 */
  lambdaRate: 0.15,
  /** 两次尝试之间的最小间隔（小时） */
  minIntervalHours: 1.0,
  /** 未命中时概率增长，防止永远不中（revive 的 _grow） */
  growthFactor: 0.05,
  maxProbability: 0.9,
  /** 每次检查的时长（分钟）—— 决定基础概率 1-exp(-λt) 里的 t */
  checkIntervalMinutes: 30,
  /** 免打扰时段（小时），左闭右开 */
  quietHours: [0, 8],
  /** 午休时段与其中的放行概率 */
  lunchHours: [12, 14],
  lunchChance: 0.3,
  /** 深夜判定（用户状态用） */
  deepNight: [23, 6],
  /** 信息增益阈值 */
  gainThreshold: 0.25,
  minGain: 0.1,
  gainDecay: 0.85,
  /** 两次主动开口之间的硬间隔 */
  cooldownMs: 15 * MINUTE,
  /** 每次开口后每小时的预算 */
  hourlyBudget: 2,
  /** 离开判定 */
  awayAfterMs: 3 * MINUTE,
})

/**
 * 创建一个主动性内核。
 * @param {object} [opts] 覆盖 DEFAULT_PROACTIVE 的任意字段
 * @param {() => number} [opts.random] 注入随机源，测试用
 */
export function createProactive(opts = {}) {
  const cfg = { ...DEFAULT_PROACTIVE, ...opts }
  return {
    cfg,
    // 随机源必须挂在 engine 上：evaluate 是模块级函数，闭包里的局部 const 它看不见。
    // （踩过：写成闭包变量 → 运行到泊松闸门才 ReferenceError，前面的闸门全测通了才发现。）
    random: opts.random ?? Math.random,
    /** 当前累积的考虑概率 */
    probability: baseProbability(cfg),
    missStreak: 0,
    lastAttemptAt: 0,
    lastSpeakAt: 0,
    sendCount: 0,
    /** 每次发言的时间戳，用于小时预算滑窗 */
    speaks: [],
    /** 习惯化表：topic -> {s, t}，s 为敏化强度 0..1 */
    habituation: new Map(),
  }
}

function baseProbability(cfg) {
  const lam = cfg.lambdaRate
  const t = cfg.checkIntervalMinutes / 60
  return 1 - Math.exp(-lam * t)
}

/**
 * 主判定。
 *
 * @param {object} engine createProactive 的返回值
 * @param {object} input
 * @param {number} input.now
 * @param {string} input.userState USER_STATE 之一
 * @param {Array<{entropy:number, resolution:number}>} [input.signals] 信息源
 * @param {string} [input.topic] 本次想说的主题（习惯化按它打折）
 * @param {number} [input.drowsiness] 0..1，>0.5 时不做主动表达（Persisto-Mate 的 IMPULSE_SUPPRESS）
 * @returns {{decision:string, reason:string, probability:number, gain:number, gainRatio:number, topicPenalty:number}}
 */
export function evaluate(engine, input) {
  const cfg = engine.cfg
  const now = input.now ?? Date.now()
  const userState = input.userState ?? USER_STATE.IDLE

  // ── 闸门 0：工作态。硬规则，不参与掷骰子，也不消耗概率预算 ──
  // 理由（whale-musume）：有工具在跑时弹话会盖住用户正在读的东西，而且它说的话必然过时。
  if (userState === USER_STATE.WORKING) {
    return result(engine, DECISION.HOLD, '正在干活，绝不打扰', 0, 0)
  }

  // ── 闸门 3（前置）：时间与状态。先判掉不必掷骰子的情况 ──
  const hour = new Date(now).getHours()
  if (inRange(hour, cfg.quietHours)) {
    return result(engine, DECISION.SKIP, '免打扰时段', 0, 0)
  }
  if (userState === USER_STATE.SLEEPING || inRange(hour, cfg.deepNight)) {
    return result(engine, DECISION.SKIP, '深夜不主动', 0, 0)
  }
  if (userState === USER_STATE.CHATTING) {
    // 正在对话里，插话毫无意义：用户刚说完，模型下一轮本来就会回应
    return result(engine, DECISION.HOLD, '正在对话中', 0, 0)
  }
  if (userState === USER_STATE.AWAY) {
    // 不在就不说，攒到回来再说（"回来打招呼"由上层事件驱动，不靠这里）
    return result(engine, DECISION.HOLD, '用户不在', 0, 0)
  }

  // 冷却与预算
  if (now - engine.lastSpeakAt < cfg.cooldownMs) {
    return result(engine, DECISION.HOLD, '冷却中', 0, 0)
  }
  pruneSpeaks(engine, now)
  if (engine.speaks.length >= cfg.hourlyBudget) {
    return result(engine, DECISION.HOLD, '本小时额度已用尽', 0, 0)
  }

  // ── 闸门 1：泊松。是否"到点考虑" ──
  const elapsedHours = (now - engine.lastAttemptAt) / 3_600_000
  if (engine.lastAttemptAt && elapsedHours < cfg.minIntervalHours) {
    return result(engine, DECISION.HOLD, '距上次尝试太近', 0, 0)
  }
  engine.lastAttemptAt = now
  const probability = engine.probability
  const hit = engine.random() < probability
  if (!hit) {
    // 未命中 → 概率增长，下次更容易中；返回 SKIP 而不是 HOLD：这一拍是真的不考虑
    engine.probability = Math.min(cfg.maxProbability, probability + cfg.growthFactor)
    engine.missStreak++
    return result(engine, DECISION.SKIP, '泊松未命中', probability, 0)
  }

  // 午休档：中了也大概率不发
  if (inRange(hour, cfg.lunchHours) && engine.random() > cfg.lunchChance) {
    engine.probability = Math.min(cfg.maxProbability, probability + cfg.growthFactor)
    engine.missStreak++
    return result(engine, DECISION.SKIP, '午休时段放行概率未中', probability, 0)
  }

  // ── 闸门 2：信息增益。值不值得说 ──
  const signals = input.signals ?? []
  const gain = informationGain(signals, engine.sendCount, cfg)
  if (!gain.worthSending) {
    // 注意：这里不退概率。因为"不值得说"是内容问题，不是时机问题——
    // 时机已经等到了，只是没什么可说的，所以概率保持在高位，等真有事时立刻能发。
    return result(engine, DECISION.SKIP, `信息增益不足(${gain.gainRatio.toFixed(2)})`, probability, gain.gain, gain.gainRatio)
  }

  // ── 闸门 4：习惯化。同一主题反复出现会被打折 ──
  const topicPenalty = habituationFactor(engine, input.topic, now)

  // ── 附加：困了就不硬撑（Persisto-Mate 的 IMPULSE_SUPPRESS = 0.5）──
  if (Number(input.drowsiness) > 0.5) {
    return result(engine, DECISION.HOLD, '困了，这次先不说', probability, gain.gain, gain.gainRatio, topicPenalty)
  }
  if (topicPenalty < 0.5) {
    return result(engine, DECISION.SKIP, '这个念头最近说过，淡了', probability, gain.gain, gain.gainRatio, topicPenalty)
  }

  return result(engine, DECISION.SPEAK, '通过全部闸门', probability, gain.gain, gain.gainRatio, topicPenalty)
}

function result(engine, decision, reason, probability, gain, gainRatio = 0, topicPenalty = 1) {
  return { decision, reason, probability, gain, gainRatio, topicPenalty }
}

/**
 * 记录一次真的开口了。
 *
 * 关键时序（照抄 revive 的 confirm_send）：**只有所有下游闸门都过了才调**，
 * 在此之前不改状态——否则一次被拦下的 HIT 会把 last_send_time 提前推掉，
 * 让下一次本该发的机会被白白跳过一个完整周期。
 */
export function confirmSpeak(engine, now = Date.now(), topic) {
  engine.lastSpeakAt = now
  engine.missStreak = 0
  engine.probability = baseProbability(engine.cfg)
  engine.sendCount++
  engine.speaks.push(now)
  if (topic) engine.habituation.set(topic, { s: 1, t: now })
  pruneSpeaks(engine, now)
}

function pruneSpeaks(engine, now) {
  const cut = now - 3_600_000
  engine.speaks = engine.speaks.filter((t) => t > cut)
}

function habituationFactor(engine, topic, now) {
  if (!topic) return 1
  const h = engine.habituation.get(topic)
  if (!h) return 1
  // 习惯化随时间恢复敏化：4 小时后恢复到满
  const age = (now - h.t) / (4 * 3_600_000)
  const s = Math.max(0, h.s * (1 - Math.min(1, age)))
  return 1 - s * 0.8 // 最狠打到 0.2，不会永久静音
}

/**
 * 信息增益评估（revive 的 InformationGain 原样数学）。
 * @param {Array<{entropy:number, resolution:number}>} signals
 */
export function informationGain(signals, sendCount, cfg = DEFAULT_PROACTIVE) {
  let totalEntropy = 0
  let totalResolution = 0
  for (const s of signals) {
    const e = clamp(s.entropy, 0, 1)
    const r = clamp(s.resolution, 0, 1)
    totalEntropy += e
    totalResolution += e * r
  }
  const decayFactor = Math.pow(cfg.gainDecay, sendCount)
  const gain = totalResolution * decayFactor
  const gainRatio = totalEntropy > 0 ? gain / totalEntropy : 0
  return {
    gain,
    gainRatio,
    totalEntropy,
    worthSending: totalEntropy > 0 && gainRatio >= cfg.gainThreshold && gain >= cfg.minGain,
  }
}

/**
 * 由宿主事件判定用户状态（确定性，不推断）。
 *
 * @param {object} input
 * @param {number} input.now
 * @param {number} input.lastUserMessageAt
 * @param {number} input.toolsInFlight 正在跑的工具数
 * @param {boolean} input.turnRunning 会话是否在跑
 * @returns {string} USER_STATE
 */
export function classifyUserState(input) {
  const { now, lastUserMessageAt = 0, toolsInFlight = 0, turnRunning = false } = input
  if (toolsInFlight > 0 || turnRunning) return USER_STATE.WORKING
  const hour = new Date(now).getHours()
  if (inRange(hour, DEFAULT_PROACTIVE.deepNight)) return USER_STATE.SLEEPING
  const since = now - lastUserMessageAt
  if (lastUserMessageAt && since < 60_000) return USER_STATE.CHATTING
  if (lastUserMessageAt && since > DEFAULT_PROACTIVE.awayAfterMs) return USER_STATE.AWAY
  return USER_STATE.IDLE
}

function inRange(hour, [from, to]) {
  if (from === to) return false
  return from < to ? hour >= from && hour < to : hour >= from || hour < to
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, Number(x) || 0))
}
