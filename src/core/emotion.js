/**
 * 情绪内核 —— 确定性漂移，零依赖，纯函数。
 *
 * 合并了两份可复用实现的数学：
 *   A. ClaraShafiq/jiwen (MIT) jiwen.js
 *      —— "确定性漂移替代概率骰子"：不给情绪掷骰子，一律按速率朝基线回归。
 *      —— 五轴 connection/pride/valence/arousal/immersion；Russell 环状模型（valence 与 arousal 正交）。
 *      —— tick 内 `mins = Math.min(minutesElapsed, 60)` 防一次跳太多（关机一天回来不会被一次性灌满）。
 *      —— 可注入 getSagaBias() / getCircadianBias()，两者失败都静默回退不阻断 tick。
 *   B. bvsden/emotion-system (MIT) src/engine.js
 *      —— 半衰期指数衰减：baseline + (current - baseline) * exp(-ln2 / halfLife * speed)
 *      —— 步长上限 stepCap 与 strong 模式 cap 0.40
 *      —— 差值的 kappa：strong 0.8 / 上升 0.6 / 下降 0.3（情绪涨得快、落得慢）
 *      —— 敏感度 sensitivity 逐维不同（信任对一句夸奖无动于衷，被伤一下很疼）
 *
 * 为什么不直接抄 emotion-system 全套：它依赖 Jev 概率分类器（另一套 LLM 服务）。
 * 这里保留它的**数学**，把"这一步该涨多少"改成由调用方（自己的 mate_feel 工具 / 小模型观察）
 * 提供的结构化观测，从而不引入外部服务。
 *
 * 设计底线（来自 Sutera-Diffusus/dsh-whale-musume 与 Persisto-Mate）：
 *   任何动画/台词都只读这里算出的状态，情绪本身**绝不**直接决定"要不要说话"——
 *   说话时机归 proactive.js，这里只回答"我现在是什么感受"。
 *
 * @module deskpet-kit/core/emotion
 */

const LN2 = Math.log(2)
const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0))
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, Number(x) || 0))
const round = (x) => Math.round((Number(x) || 0) * 1e6) / 1e6

/**
 * 轴定义。数组含义沿用 emotion-system 的 [baseline, sensitivity, stepCap, halfLifeHours]：
 *   baseline      回归目标（不是 0 —— 默认心情本来就偏暖，见 warmth/trust）
 *   sensitivity   该轴对一次观测的敏感度
 *   stepCap       单次观测的最大位移（防一条消息把好感拉满）
 *   halfLifeHours 半衰期：降到基线差额的一半要多久
 */
export const DEFAULT_AXES = Object.freeze({
  // —— 来自 jiwen 的五轴（范围 0..1 或 -1..1，见 RANGE） ——
  connection: [0.0, 0.10, 0.08, 48], // 亲近感：慢，一次聊天几乎不动，靠重复累积
  pride: [0.0, 0.08, 0.10, 12],
  valence: [0.0, 0.12, 0.15, 6], // 心情好坏：快，一场对话就能翻转
  arousal: [0.0, 0.12, 0.15, 3], // 唤醒度：最快，睡一觉就平
  immersion: [0.0, 0.10, 0.10, 2], // 沉浸感：60 分钟基本归零（jiwen 的 immersionDecay 0.01/min）
  // —— 来自 emotion-system 的补充轴（这些轴让"被伤到"与"被夸到"不对称） ——
  warmth: [0.68, 0.10, 0.12, 16],
  trust: [0.78, 0.06, 0.06, 30], // 信任：极慢极钝，1 句话改不动，这是对的
  longing: [0.08, 0.10, 0.12, 16], // 想念：随缺席时间由别处推高，不靠观测
  hurt: [0.0, 0.14, 0.14, 24], // 受伤：留得久
  curiosity: [0.45, 0.12, 0.12, 6],
  fatigue: [0.0, 0.10, 0.12, 5], // 精力/倦意：由作息与工作时长推，不靠聊天
})

/** 各轴的值域。jiwen 用 -1..1，emotion-system 用 0..1，这里统一显式声明，免得混用出错。 */
export const RANGE = Object.freeze({
  connection: [0, 1],
  pride: [-1, 1],
  valence: [-1, 1],
  arousal: [-1, 1],
  immersion: [0, 1],
  warmth: [0, 1],
  trust: [0, 1],
  longing: [0, 1],
  hurt: [0, 1],
  curiosity: [0, 1],
  fatigue: [0, 1],
})

/** 负向轴：recoverySpeed 只对它们生效（emotion-system 的 NEGATIVE 集合）。 */
const NEGATIVE = new Set(['hurt', 'fatigue', 'longing'])

/**
 * 造一个空白情绪状态。
 * @param {object} [opts]
 * @param {Record<string, number[]>} [opts.axes] 覆盖轴定义
 * @param {number} [opts.now] 起始时间戳
 */
export function createEmotionState(opts = {}) {
  const axes = opts.axes ?? DEFAULT_AXES
  const now = opts.now ?? Date.now()
  const values = {}
  for (const key of Object.keys(axes)) values[key] = clampTo(key, axes[key][0])
  return {
    version: 'emotion-1.0',
    axes,
    values,
    lastTickAt: now,
    /** 最近一次被观测的时间，用于"多久没人理我"这类推导 */
    lastObservedAt: 0,
    /** 记录最近 N 条观测，供前端画曲线、以及 replay 时重算（emotion-system 的做法：原始答案永不改写） */
    log: [],
  }
}

function clampTo(axis, value) {
  const [lo, hi] = RANGE[axis] ?? [0, 1]
  return round(clamp(value, lo, hi))
}

/**
 * 确定性地把状态推到 now。
 *
 * 与 jiwen 的 tick 对齐：一次最多推进 60 分钟；超出部分由调用方按天补算（catchUp）。
 * 与 emotion-system 的 recoverDimension 对齐：精确的指数半衰，而不是每拍乘一个系数
 * ——后者在任意节拍下结果都不同，等于让"多久 tick 一次"决定了性格。
 *
 * @param {object} state createEmotionState 的返回值（原地修改）
 * @param {number} now
 * @param {object} [env]
 * @param {(axis: string, at: number) => number} [env.circadianBias] 昼夜节律对设定点的引力
 * @param {(axis: string, at: number) => number} [env.sagaBias] 长期叙事弧线对基线的引力
 * @returns {{from: number, to: number, minutes: number}}
 */
export function tick(state, now = Date.now(), env = {}) {
  // 用 ?? 而不是 ||：lastTickAt 可能是 0（测试/首次启动用 0 作纪元），
  // 写成 || 会让它退化成 now，把整段时间静默吞掉——这类 bug 不会报错，只会让情绪"不动"。
  const from = state.lastTickAt ?? now
  const minutes = Math.max(0, (now - from) / 60000)
  if (minutes <= 0) return { from, to: now, minutes: 0 }

  // 关键：一次推进最多 60 分钟（jiwen 的 mins = Math.min(minutesElapsed, 60)），
  // 但**不能因此把长缺席吞掉**——必须分多拍走完。直接夹取会让"睡一夜"只衰减一小时，
  // 于是"半衰期 6 小时"这个数字在真实使用中永远不成立。这里分片推进，结果与逐拍真跑完全一致
  // （正因为是确定性的指数衰减，才允许这样补算）。
  let cursor = from
  const step = 60 * 60000
  let guard = 0
  while (cursor < now) {
    cursor = Math.min(now, cursor + step)
    advanceOneStep(state, cursor, env)
    if (++guard > 100000) break
  }
  state.lastTickAt = now
  return { from, to: now, minutes }
}

/** 单拍推进（≤60 分钟），内部函数。 */
function advanceOneStep(state, cursor, env) {
  const from = state.lastTickAt
  const hours = Math.max(0, (cursor - from) / 3600000)
  state.lastTickAt = cursor
  if (hours <= 0) return

  for (const [axis, spec] of Object.entries(state.axes)) {
    const [baseline, , , halfLife] = spec
    let target = baseline
    // 两个 bias 都必须静默容错：它们的实现属于别处，崩了不能连带情绪停摆（jiwen 的做法）
    target += safeBias(env.sagaBias, axis, cursor)
    target += safeBias(env.circadianBias, axis, cursor)
    target = Number.isFinite(target) ? target : baseline

    const current = state.values[axis] ?? baseline
    const speed = Number.isFinite(env.recoverySpeed) ? env.recoverySpeed : 1
    const factor = Math.exp((-LN2 / Math.max(0.1, halfLife)) * hours * speed)
    state.values[axis] = clampTo(axis, target + (current - target) * factor)
  }
}

function safeBias(fn, axis, now) {
  if (typeof fn !== 'function') return 0
  try {
    const v = fn(axis, now)
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

/**
 * 施加一次观测。
 *
 * 数学来自 emotion-system 的 integrateDimension：
 *   gap    = target - current
 *   kappa  = strong ? 0.8 : (gap > 0 ? 0.6 : 0.3)     ← 涨得比落得快
 *   raw    = sensitivity * kappa * gap * mentioned
 *   cap    = strong ? 0.40 : stepCap
 *   after  = current + clamp(raw, -cap, cap)
 * 然后再按半衰期衰减到本次 tick 的终点（即"事件发生后已经过了多久"）。
 *
 * @param {object} state
 * @param {{axis: string, target: number, mode?: 'normal'|'strong', mentioned?: number, source?: string}} obs
 * @param {number} [now]
 * @returns {{axis: string, gap: number, effective: number, before: number, after: number, accepted: boolean}}
 */
export function observe(state, obs, now = Date.now()) {
  tick(state, now)
  const axis = obs.axis
  const spec = state.axes[axis]
  if (!spec) return { axis, gap: 0, effective: 0, before: 0, after: 0, accepted: false }

  const [baseline, sensitivity, stepCap, halfLife] = spec
  const current = state.values[axis] ?? baseline
  const gap = clamp(Number(obs.target), -1, 1) - current
  const strong = obs.mode === 'strong' && axis !== 'trust'
  const kappa = strong ? 0.8 : gap > 0 ? 0.6 : 0.3
  const mentioned = Number.isFinite(obs.mentioned) ? clamp(obs.mentioned, 0, 1) : 1
  const raw = sensitivity * kappa * gap * mentioned
  const cap = strong ? 0.4 : stepCap
  const effective = clamp(raw, -cap, cap)
  const after = current + effective

  // 事件发生后到本拍之间也有时间流逝：这里直接结算到 now。
  // 注意 halfLife 是小时，而这里的事件"刚刚发生"，所以衰减因子≈1；写出来是为了
  // 让 catchUp（补算离线时段）能复用同一段代码路径。
  const factor = Math.exp((-LN2 / Math.max(0.1, halfLife)) * 0)
  state.values[axis] = clampTo(axis, baseline + (after - baseline) * factor)
  state.lastObservedAt = now

  const entry = {
    t: now,
    axis,
    target: round(obs.target),
    gap: round(gap),
    effective: round(effective),
    before: round(current),
    after: state.values[axis],
    mode: obs.mode ?? 'normal',
    source: obs.source ?? 'unknown',
  }
  state.log.push(entry)
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200)

  return { ...entry, accepted: true }
}

/**
 * 把缺失的时间一次补完。
 *
 * 直接照抄 Persisto-Mate 的 catchUp 思路：闭式积分整个离线时段，而不是循环一秒一秒走。
 * 因为 tick 本身是确定性的指数函数，"补算"与"真跑"结果完全相同——这正是选定
 * 确定性漂移而非逐拍随机的原因。
 *
 * @param {object} state
 * @param {number} now
 * @param {number} [maxChunkMinutes] 每次推进的上限（默认 60，与 jiwen 一致）
 */
export function catchUp(state, now = Date.now(), maxChunkMinutes = 60) {
  let cursor = state.lastTickAt || now
  if (now <= cursor) return 0
  let rounds = 0
  while (cursor < now) {
    cursor = Math.min(now, cursor + maxChunkMinutes * 60000)
    tick(state, cursor)
    rounds++
    if (rounds > 10000) break // 硬保险：年为单位也不要卡死
  }
  return rounds
}

/**
 * 缺席把"想念"推高。
 *
 * emotion-system 的 missing.js 是确定性挂钟（不掷骰子、纯函数），这里只借它的
 * 阈值形状：15 分钟宽限，之后按时间爬到阈值，而不是每次 tick 加一点。
 *
 * @param {object} state
 * @param {number} now
 * @param {number} lastSeenAt 用户最后一次说话的时间戳
 * @param {object} [opts]
 * @returns {{longing: number, crossed: boolean}}
 */
export function missingTick(state, now = Date.now(), lastSeenAt = 0, opts = {}) {
  const graceMs = opts.graceMs ?? 15 * 60 * 1000
  const fullMs = opts.fullMs ?? 8 * 60 * 60 * 1000 // 8 小时不在 = 想念达顶
  if (!lastSeenAt) return { longing: state.values.longing ?? 0, crossed: false }
  const away = now - lastSeenAt
  if (away < graceMs) return { longing: state.values.longing ?? 0, crossed: false }
  const t = clamp01((away - graceMs) / Math.max(1, fullMs - graceMs))
  const target = (state.axes.longing?.[0] ?? 0.08) + ((RANGE.longing?.[1] ?? 1) - (state.axes.longing?.[0] ?? 0.08)) * t
  const before = state.values.longing ?? 0
  observe(state, { axis: 'longing', target, mode: 'normal', mentioned: 1, source: 'absence' }, now)
  return { longing: state.values.longing, crossed: state.values.longing > 0.6 && before <= 0.6 }
}

/**
 * 给模型的自然语言描述。
 *
 * 刻意**不**把分数翻译成规矩（dsh-kin 的关键设计："不把分数硬翻译成活规矩"）。
 * 只描述"我此刻是什么感受"，让模型自己决定怎么说。
 *
 * @param {object} state
 * @param {object} [labels] 自定义词表 {axis: {high, mid, low}}
 * @returns {string} 空串表示没什么可说（心情没变就不啰嗦）
 */
export function describe(state, labels = {}) {
  const v = state.values
  const parts = []
  const say = (axis, word) => parts.push(word)

  if (v.valence > 0.35) say('valence', '心情不错')
  else if (v.valence < -0.35) say('valence', '心里有点沉')
  if (v.arousal > 0.45) say('arousal', '有点兴奋')
  else if (v.arousal < -0.35) say('arousal', '有点犯困')
  // 只报"偏离常态"的状态。默认值就是常态 —— 刚建好的桌宠不该开口就说"还有点生分"，
  // 那会让每一轮都注入非空文本，直接打穿"心情没变就不啰嗦"的规矩（也打穿 prompt cache）。
  if (v.connection > 0.55) say('connection', '觉得跟你挺近的')
  if (v.hurt > 0.35) say('hurt', '刚才那句话有点扎人')
  if (v.longing > 0.55) say('longing', '有点想你')
  if (v.curiosity > 0.65) say('curiosity', '对这件事挺好奇')
  if (v.fatigue > 0.7) say('fatigue', '有点累了')
  // trust 基线本就是 0.78（信任极钝），阈值必须明显高于基线才叫"变化"
  if (v.trust > 0.92) say('trust', '很放心')

  if (parts.length === 0) return ''
  return `（你此刻的状态：${parts.join('、')}。）`
}

/**
 * 视角导出：只读快照，供前端渲染（气泡、立绘表情）。
 * @param {object} state
 */
export function snapshot(state) {
  return {
    version: state.version,
    values: { ...state.values },
    lastTickAt: state.lastTickAt,
    lastObservedAt: state.lastObservedAt,
    recent: state.log.slice(-12),
  }
}

/**
 * 由情绪挑一个表情/姿态的 key（前端只认 key，不认分数）。
 * 判定顺序即优先级：受伤 > 累 > 兴奋 > 心情差 > 心情好 > 平静。
 * @param {object} state
 * @returns {'hurt'|'tired'|'excited'|'down'|'happy'|'neutral'}
 */
export function moodKey(state) {
  const v = state.values
  if (v.hurt > 0.4) return 'hurt'
  if (v.fatigue > 0.7) return 'tired'
  if (v.arousal > 0.5 && v.valence > 0.2) return 'excited'
  if (v.valence < -0.3) return 'down'
  if (v.valence > 0.3) return 'happy'
  return 'neutral'
}
