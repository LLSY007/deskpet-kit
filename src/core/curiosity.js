/**
 * 好奇心内核 —— "我还想知道什么"。
 *
 * 这一个模块把两件原本分开的事接上了：**主动性**和**资料收集**。
 *
 * 原来的分工是别扭的：录入是用户主动发起的（填表、点按钮），而主动性是桌宠主动的
 * （碎碎念气泡）。但真人之间不是这样——你想知道朋友的事，是在聊天里顺口问的，
 * 不是让对方填表。所以"它还缺什么信息"本身就是**最好的主动开口理由**，
 * 而且这个理由天然带信息增益，正好能喂给 proactive.js 的第二道闸门。
 *
 * 设计上的三条硬规则（每条都对应一个真实的失败方式）：
 *
 *   1. **问得像人，不像表单。**
 *      "relationship.conflict.trigger" 这种字段名不能出现在话里。每个问题都是
 *      一句人会在微信上打出来的话。字段名到人话的映射是手写的，不是模板拼的。
 *
 *   2. **不审问。**
 *      问一次就够，问两次是社交事故。所以有每日上限、最小间隔、以及"问过没答
 *      就降权"——用户不接这个话头，说明现在不合适，不是说明他忘了。
 *
 *   3. **越私密的问题越要熟。**
 *      "你的底线是什么"陌生人问是冒犯，老朋友问是关心。所以按 privacy 分级，
 *      门槛由 connection 决定。这一条是整个模块里唯一"越用越能问"的机制，
 *      也是长期关系的体现。
 *
 * @module deskpet-kit/core/curiosity
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** 问题类型：决定这句话该长什么样。 */
export const ASK_KIND = Object.freeze({
  /** 顺口一问，不期待长答案 */
  CASUAL: 'casual',
  /** 请对方讲讲发生过的事 */
  STORY: 'story',
  /** 确认一个我们拿不准的细节 */
  CONFIRM: 'confirm',
})

/**
 * 问题库。
 *
 * 每条的 `target` 是 profile 里的点号路径；`answerKey` 是喂给 intake.js
 * `applyDeterministic()` 的键——**复用已经测过的解析器**，而不是再写一套。
 *
 * `opens` 是这句话在对话里怎么起头。刻意保留口语，因为这是要发出去的话，
 * 不是要给模型看的指令。
 *
 * `privacy`：0 随便问 / 1 认识一阵 / 2 关系够近才问。
 * `weight`：这件事对"像不像那个人"的贡献。名字和说话方式最重要，
 * 星座和 MBTI 最不重要（这两样猜错了也几乎不影响像不像）。
 */
export const QUESTIONS = Object.freeze([
  {
    id: 'name',
    target: 'identity.name',
    answerKey: 'name',
    kind: ASK_KIND.CASUAL,
    privacy: 0,
    weight: 9,
    opens: ['对了，你还没告诉我ta叫什么', '我一直不知道该怎么称呼ta'],
  },
  {
    id: 'samples',
    target: 'voice.samples',
    answerKey: 'samples',
    kind: ASK_KIND.STORY,
    privacy: 0,
    weight: 8,
    opens: ['ta平时说话是什么样的，能给我看两句原话吗', '你印象最深的一句ta说过的话是什么'],
  },
  {
    id: 'voice',
    target: 'voice.catchphrases',
    answerKey: 'voice',
    kind: ASK_KIND.CASUAL,
    privacy: 0,
    weight: 7,
    opens: ['ta有没有什么口头禅', 'ta说话是不是有些习惯用的词'],
  },
  {
    id: 'summary',
    target: 'identity.summary',
    answerKey: 'summary',
    kind: ASK_KIND.CASUAL,
    privacy: 0,
    weight: 6,
    opens: ['如果用一句话介绍ta，你会怎么说'],
  },
  {
    id: 'role',
    target: 'identity.role',
    answerKey: 'role',
    kind: ASK_KIND.CASUAL,
    privacy: 0,
    weight: 5,
    opens: ['你们是怎么认识的'],
  },
  {
    id: 'emotion',
    target: 'emotion.whenAngry',
    answerKey: 'emotion',
    kind: ASK_KIND.STORY,
    privacy: 1,
    weight: 7,
    opens: ['ta生气的时候是什么样子', 'ta不开心的时候会表现出来吗'],
  },
  {
    id: 'conflict',
    target: 'relationship.conflict.trigger',
    answerKey: 'conflict',
    kind: ASK_KIND.STORY,
    privacy: 1,
    weight: 6,
    opens: ['你们上次闹别扭是因为什么', '你俩吵过架吗，怎么和好的'],
  },
  {
    id: 'comfort',
    target: 'emotion.loveLanguage',
    answerKey: 'emotion',
    kind: ASK_KIND.STORY,
    privacy: 1,
    weight: 6,
    opens: ['ta难过的时候，你一般怎么陪ta'],
  },
  {
    id: 'rhythm',
    target: 'relationship.rhythm.activeHours',
    answerKey: 'rhythm',
    kind: ASK_KIND.CASUAL,
    privacy: 0,
    weight: 5,
    opens: ['ta一般什么时候在线', 'ta是夜猫子吗'],
  },
  {
    id: 'triggers',
    target: 'emotion.triggers',
    answerKey: 'triggers',
    kind: ASK_KIND.CASUAL,
    privacy: 1,
    weight: 5,
    opens: ['有什么话题是最好不要跟ta提的'],
  },
  {
    id: 'boundaries',
    target: 'relationship.boundaries.unacceptable',
    answerKey: 'boundaries',
    kind: ASK_KIND.CASUAL,
    privacy: 2,
    weight: 5,
    opens: ['ta有什么是绝对不能接受的'],
  },
])

export const DEFAULT_CURIOSITY = Object.freeze({
  /** 每天最多问几个问题。审问感的上限比频次更致命。 */
  dailyBudget: 2,
  /** 两个问题之间至少隔多久。 */
  minGapMs: 3 * HOUR,
  /** 问过之后等多久算"没答"。 */
  answerWindowMs: 2 * HOUR,
  /** 没答的话，这个话题降权到这里（不是归零——过几天还能再问）。 */
  ignoredFactor: 0.25,
  /** 没答之后多久恢复。 */
  ignoreRecoveryMs: 3 * DAY,
  /** 问一个问题至少要有这么多信息增益，否则不如碎碎念。 */
  minGain: 0.18,
  /** privacy 各级需要的 connection 门槛。 */
  privacyGate: [0, 0.25, 0.55],
})

/** 读嵌套路径，拿不到返回 undefined。 */
function getPath(obj, path) {
  let cur = obj
  for (const key of String(path).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[key]
  }
  return cur
}

/** 这个字段算填过了吗。空串/空数组/空对象都算没填。 */
export function filled(profile, path) {
  const value = getPath(profile, path)
  if (value == null) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

/**
 * 字段的"我还不知道多少"。
 *
 * 不是简单的 0/1：有部分信息时仍然值得问（比如已经知道口头禅，但只有一条，
 * 再说一句样本就更有把握）。所以有一条 partial 的中间值。
 */
export function gapOf(profile, target, question) {
  const value = getPath(profile, target)
  if (!filled(profile, target)) return 1
  // 数组类字段有 1~2 条时算"半个"，问第二次仍然有意义
  if (Array.isArray(value) && value.length < 3) return 0.45
  if (typeof value === 'string' && value.trim().length < 6) return 0.4
  void question
  return 0
}

export function createCuriosity(opts = {}) {
  const cfg = { ...DEFAULT_CURIOSITY, ...opts }
  return {
    cfg,
    /** 问过哪些（id → {at, answeredAt}) */
    asked: new Map(),
    /** 今天问过几个（按自然日重置） */
    day: { key: '', count: 0 },
    /** 此刻挂着的那个问题（等用户回答） */
    pending: null,
    lastAskAt: 0,
  }
}

function dayKeyOf(now) {
  const d = new Date(now)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function budgetLeft(engine, now) {
  const key = dayKeyOf(now)
  if (engine.day.key !== key) { engine.day.key = key; engine.day.count = 0 }
  return engine.cfg.dailyBudget - engine.day.count
}

/**
 * 这个话题现在还有多值得问。
 *
 * 降权只针对"问过没答"，而且会恢复——用户那天在忙不代表永远不想说这件事。
 */
export function topicValue(engine, question, now) {
  const rec = engine.asked.get(question.id)
  if (!rec) return 1
  if (rec.answeredAt) return 0 // 答过了就不问了
  const since = now - rec.at
  if (since < engine.cfg.answerWindowMs) return 0 // 刚问完，还在等
  // 没答 —— 按时间慢慢恢复
  const t = Math.min(1, (since - engine.cfg.answerWindowMs) / engine.cfg.ignoreRecoveryMs)
  return engine.cfg.ignoredFactor + (1 - engine.cfg.ignoredFactor) * t
}

/**
 * 挑一个问题。返回 `null` 表示此刻没有值得问的。
 *
 * 排序不是简单取权重最高的：**问得越少的话题越优先**，否则每天都是同一个问题
 * 排第一，用户会觉得它卡住了。
 */
export function pickQuestion(engine, input) {
  const { profile, now = Date.now(), connection = 0, allowPrivacy = null } = input
  if (budgetLeft(engine, now) <= 0) return null
  // lastAskAt 为 0 表示"从没问过"，不是"刚问过"。
  // 直接做减法的话，全新档案要干等 minGapMs 才肯开口——静默地什么都不问。
  if (engine.lastAskAt > 0 && now - engine.lastAskAt < engine.cfg.minGapMs) return null
  // 上一个问题还没回答，不要叠着问
  if (engine.pending && now - engine.pending.at < engine.cfg.answerWindowMs) return null

  const candidates = []
  for (const q of QUESTIONS) {
    const maxPrivacy = allowPrivacy ?? engine.cfg.privacyGate.length - 1
    if (q.privacy > maxPrivacy) continue
    const gate = engine.cfg.privacyGate[q.privacy] ?? 0
    if (connection < gate) continue

    const gap = gapOf(profile, q.target, q)
    if (gap <= 0) continue

    const value = topicValue(engine, q, now)
    if (value <= 0) continue

    // 熵由"不知道多少 × 这件事多重要"决定；分辨率是"问一次能补上多少"。
    const entropy = gap * q.weight
    // 隐私越高的题，一次性问到的信息越少（人会绕），所以 resolution 打折
    const resolution = gap * (q.privacy === 2 ? 0.6 : q.privacy === 1 ? 0.8 : 0.95)
    const gain = entropy * resolution * value

    if (gain < engine.cfg.minGain) continue
    candidates.push({ question: q, gap, entropy, resolution, gain, value })
  }

  if (!candidates.length) return null
  // 按增益排；增益相同就挑问得少的（避免总问同一题）
  candidates.sort((a, b) => b.gain - a.gain || (engine.asked.get(a.question.id) ? 1 : 0) - (engine.asked.get(b.question.id) ? 1 : 0))
  return candidates[0]
}

/**
 * 把问题变成一句人话。
 *
 * `voice` 可选：`{prefixes: string[], seed}` —— 只允许加一个开头词（"诶，"），
 * **不允许改写问题本身，更不允许补充事实**。理由：改写版本由模型产出时会
 * 顺手把"你上次说的"编进去，而用户根本没说过，这在数字分身场景里是最致命的错。
 */
export function renderAsk(engine, pick, opts = {}) {
  const { now = Date.now(), voice = null } = opts
  const q = pick.question
  const opens = q.opens
  // 用问题 id 的字符和作种子，保证同一天同一题说同样的话（可复现，不吃缓存）
  const salt = [...q.id].reduce((a, c) => a + c.charCodeAt(0), 0)
  const pickIdx = Math.floor((now / DAY + salt) % opens.length)
  const body = opens[pickIdx % opens.length]

  let prefix = ''
  if (voice?.prefixes?.length) {
    const i = (salt + Math.floor(now / DAY)) % voice.prefixes.length
    prefix = voice.prefixes[i]
  }
  return `${prefix}${body}${/[？?]$/.test(body) ? '' : '？'}`
}

/** 记下"我问了"，并占掉今天的预算。 */
export function markAsked(engine, question, now = Date.now()) {
  engine.asked.set(question.id, { at: now })
  engine.lastAskAt = now
  const key = dayKeyOf(now)
  if (engine.day.key !== key) { engine.day.key = key; engine.day.count = 0 }
  engine.day.count += 1
  engine.pending = { id: question.id, at: now, question }
  return engine.pending
}

/**
 * 用户回话了 —— 判断这是不是在答我们刚才的问题。
 *
 * 判据刻意宽松：只要在回答窗口内说了话，就当是在答。理由：用户可能不正面回答
 * （"害，都过去了"），这也是信息；错过了更可惜。真正的解析交给 intake 的确定性解析器，
 * 抽不出东西也不影响——原文会照常进记忆。
 *
 * **这个宽松判据本身是不可靠的**：用户那句话可能压根是在跟主助手说话。
 * 所以调用方不能把结果直接当成事实写死——必须记进 provenance 账本，让用户能撤。
 * 判据调得再准也只是在猜；能撤销才是真的安全。
 */
export function captureAnswer(engine, text, now = Date.now()) {
  if (!engine.pending) return null
  if (now - engine.pending.at > engine.cfg.answerWindowMs) {
    engine.pending = null
    return null
  }
  // 纯命令、纯问题、明显是给助手的活儿，不当成回答。
  // 这不是为了"猜得更准"（做不到），而是别让最明显的误判进台账烦用户。
  if (looksLikeCommand(text)) return null
  const pending = engine.pending
  engine.pending = null
  const rec = engine.asked.get(pending.id)
  if (rec) rec.answeredAt = now
  return {
    question: pending.question,
    text: String(text ?? '').trim(),
    latencyMs: now - pending.at,
  }
}

/**
 * 判断一句话是不是明显在指挥助手干活，而不是在闲聊回答。
 *
 * 只挡最明显的几类：改文件、跑命令、问代码、贴路径。
 * **不追求准**——追求"少烦用户"，宁可漏挡也不误挡闲聊。
 */
function looksLikeCommand(text) {
  const t = String(text ?? '').trim()
  if (!t) return true
  if (/^(帮我|请你|麻烦|给我)(改|写|运行|跑|执行|安装|删除|编译|部署|查一下代码)/.test(t)) return true
  if (/[\\/][\w.-]+\.(js|ts|json|md|py|yaml|yml|toml|css|html)\b/.test(t)) return true
  if (/(npm|pnpm|yarn|git|curl|node|python)\s+\w/.test(t)) return true
  if (/^\s*(ls|cd|cat|grep|rm|mkdir|sed|awk)\b/.test(t)) return true
  return false
}

/** 用户完全没接这个话头。 */
export function expirePending(engine, now = Date.now()) {
  if (!engine.pending) return null
  if (now - engine.pending.at <= engine.cfg.answerWindowMs) return null
  const gone = engine.pending
  engine.pending = null
  return gone
}

/**
 * 进度：给界面和模型看的"它已经知道你朋友多少了"。
 *
 * 用权重加权而不是数星星：知道名字和说话方式就已经很像了，
 * 缺星座不该显示成"完成 10%"。
 */
export function progress(profile) {
  const total = QUESTIONS.reduce((a, q) => a + q.weight, 0)
  let got = 0
  const missing = []
  for (const q of QUESTIONS) {
    if (filled(profile, q.target)) got += q.weight
    else missing.push(q.id)
  }
  const ratio = total === 0 ? 0 : got / total
  return {
    ratio,
    percent: Math.round(ratio * 100),
    missing,
    // "能不能开始像了"的门槛：名字 + 说话方式
    usable: filled(profile, 'identity.name') && filled(profile, 'voice.samples'),
  }
}

export function serialize(engine) {
  return {
    asked: [...engine.asked.entries()],
    day: engine.day,
    pending: engine.pending ? { id: engine.pending.id, at: engine.pending.at } : null,
    lastAskAt: engine.lastAskAt,
  }
}

export function deserialize(data, opts = {}) {
  const engine = createCuriosity(opts)
  if (!data) return engine
  if (Array.isArray(data.asked)) engine.asked = new Map(data.asked)
  if (data.day) engine.day = data.day
  if (data.lastAskAt) engine.lastAskAt = data.lastAskAt
  if (data.pending) {
    const q = QUESTIONS.find((x) => x.id === data.pending.id)
    if (q) engine.pending = { id: q.id, at: data.pending.at, question: q }
  }
  return engine
}
