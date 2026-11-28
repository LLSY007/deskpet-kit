/**
 * 忆起 —— 让它在没人说话的时候，自己想起一件事并主动讲出来。
 *
 * ── 为什么要单独一个模块 ─────────────────────────────────────────
 *
 * 现有的记忆检索是 **query-driven**：用户说了一句话，才拿这句话去关键词匹配
 * （见 memory.js 的 `recall`）。这没问题，但它只能在"用户开口"之后起作用。
 *
 * 真人不是这样。安静的下午你什么都没说，ta 会突然来一句：
 *   「对了，你上周说要去杭州出差，后来怎么样？」
 *   「想起来你上次说那家面馆汤太咸了。」
 *
 * 这两句话里没有任何"检索线索"——它们是被**时间、重量、和没说完的话**唤起的。
 * 把它们做成关键词匹配，等于要求用户先开口才能被关心，那就本末倒置了。
 *
 * ── 三种触发源（按价值排序，全部可解释）───────────────────────────
 *
 * A. **未了结的事**（open loop）——最强的一种，也是唯一"有后续"的一种。
 *    用户提过将来要做什么：「下周三去杭州出差」。到点了就该问「怎么样了」。
 *    这不是闲聊，这是真的关心；而且它天然带信息增益，正好喂给 proactive 闸门。
 *
 * B. **久没想起、但心里有重量的事**——情绪强度高的记忆衰减更慢（memory.weightOf），
 *    所以它们天然会浮上来。用它复述一件共同经历过的事：
 *    「你之前说那阵子特别难，现在还那样吗」
 *
 * C. **同一时段发生过的事**——"去年这时候"。刻意少用，因为很容易变成
 *    「三年前的今天你发了条朋友圈」那种机器味。只在周年级别、且记忆够重时才用。
 *
 * ── 反面教材（这个模块的主要设计动机）──────────────────────────
 *
 * 最省事的做法是「随机抽一条记忆，说一句」。那会立即得到两种失败：
 *   1. **像失忆的人翻相册**：「还记得那天你说你好累。」——只复述，没有用意。
 *      真人不复述，真人问、提、接。复述是播报，不是交流。
 *   2. **重复**：同一个事被反复提起三次，用户会觉得它卡住了。
 *
 * 所以这里每条忆起都必须带**意图**（ASK / FOLLOW_UP / REMIND / SHARE），
 * 并且有习惯化降权——同一件事说完就沉下去，不再提。
 *
 * @module deskpet-kit/core/reminisce
 */

const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

/** 这条忆起想做什么。**每条必须有一个**，不然就只是复述。 */
export const INTENT = {
  /** 问到点上了：用户说要做的事，现在问怎么样了。 */
  FOLLOW_UP: 'follow-up',
  /** 想起来了某件共同经历过的事，想聊聊。 */
  SHARE: 'share',
  /** 提醒：时间到了。 */
  REMIND: 'remind',
  /** 好奇：从记忆里长出来的一个问题。 */
  ASK: 'ask',
}

/** 三种触发源。 */
export const TRIGGER = {
  OPEN_LOOP: 'open-loop',
  WEIGHTED: 'weighted',
  ANNIVERSARY: 'anniversary',
}

export const DEFAULT_REMINISCE = Object.freeze({
  /** 一天最多主动忆起几次。比提问更克制 —— 忆起是"额外"的关怀。 */
  dailyBudget: 2,
  /** 两次忆起之间至少隔多久。 */
  minGapMs: 4 * HOUR,
  /** 同一件事在多长时间内不再提。 */
  sameThingCooldownMs: 14 * DAY,
  /** 一条记忆至少要多老才值得"忆起"（太新的还在上下文里）。 */
  minMemoryAgeMs: 3 * DAY,
  /** 权重低于这个值的事不值得提。 */
  minWeight: 0.35,
  /** 未了结的事：到点后多久之内算"该问了"。 */
  openLoopWindowMs: 3 * DAY,
  /** 未了结的事最多跟一次，不要变成催办。 */
  maxFollowUps: 1,
})

/**
 * 从文本里认出"将来要做的事"。
 *
 * 刻意保守：只认**明确的时间 + 明确要做**的组合。
 * 宁可漏掉十件，也不能把「我讨厌杭州」当成「要去杭州」然后到点追问——
 * 那种误判比不问伤人得多。
 *
 * @returns {null | {text, dueAt, kind}}
 */
export function detectOpenLoop(text, now = Date.now()) {
  const t = String(text ?? '').trim()
  if (!t) return null
  if (t.length > 120) return null // 长段落多半是在叙述，不是在约定

  // 已经说"做完了"的，就不是未了结
  if (/(已经|刚好|刚|昨天)?(做完|搞完|去完|回来了|结束了|弄好了|办好了)/.test(t)) return null

  // 未来时间表达。每条都要能算出 dueAt，算不出就不认。
  const patterns = [
    // 后天 / 大后天
    { re: /大后天/, days: 3 },
    { re: /后天/, days: 2 },
    { re: /明天/, days: 1 },
    // 下周X / 这周X
    { re: /(下|这|本)(?:周|星期)([一二三四五六日天])/, week: true },
    // N 天后 / N 天以后
    { re: /(\d+)\s*天(?:后|以后)/, days: null },
    // N 周后
    { re: /(\d+)\s*(?:周|个星期|星期)(?:后|以后)/, weeks: null },
    // N 月 X 号
    { re: /(\d{1,2})\s*月\s*(\d{1,2})\s*[号日]/, monthDay: true },
  ]

  for (const p of patterns) {
    const m = t.match(p.re)
    if (!m) continue
    const dueAt = computeDue(m, p, now)
    if (dueAt == null) continue
    return { text: t, dueAt, kind: 'scheduled' }
  }
  return null
}

function computeDue(m, p, now) {
  const d = new Date(now)
  if (p.days === 1) { d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); return d.getTime() }
  if (p.days === 2) { d.setDate(d.getDate() + 2); d.setHours(10, 0, 0, 0); return d.getTime() }
  if (p.days === 3) { d.setDate(d.getDate() + 3); d.setHours(10, 0, 0, 0); return d.getTime() }
  if (p.days === null) {
    const n = Number(m[1])
    if (!Number.isFinite(n) || n <= 0 || n > 90) return null
    d.setDate(d.getDate() + n); d.setHours(10, 0, 0, 0); return d.getTime()
  }
  if (p.weeks === null) {
    const n = Number(m[1])
    if (!Number.isFinite(n) || n <= 0 || n > 26) return null
    d.setDate(d.getDate() + n * 7); d.setHours(10, 0, 0, 0); return d.getTime()
  }
  if (p.week) {
    // 下周三 / 这周五
    const idx = '日一二三四五六'.indexOf(m[2])
    if (idx < 0) return null
    const target = idx === 0 ? 7 : idx // 周日算 7
    const cur = d.getDay() === 0 ? 7 : d.getDay()
    const isNext = m[1] === '下'
    let diff = target - cur
    if (isNext) diff += 7
    if (diff <= 0) diff += 7
    d.setDate(d.getDate() + diff)
    d.setHours(10, 0, 0, 0)
    return d.getTime()
  }
  if (p.monthDay) {
    const mo = Number(m[1]) - 1
    const day = Number(m[2])
    if (mo < 0 || mo > 11 || day < 1 || day > 31) return null
    const year = d.getFullYear() + (mo < d.getMonth() ? 1 : 0)
    const out = new Date(year, mo, day, 10, 0, 0, 0)
    if (Number.isNaN(out.getTime())) return null
    return out.getTime()
  }
  return null
}

/**
 * 维护"未了结的事"清单。
 *
 * 记录形状：`{id, text, dueAt, askedAt, followUps, sourceId}`
 * - 到点前不出现；
 * - 跟过一次就沉底（`maxFollowUps`），避免变成催办；
 * - 用户说"做完了"就移除（由调用方在收到消息时调 `closeLoop`）。
 */
export function createLoops() {
  return { items: new Map(), seq: 0 }
}

/** 记一件未了结的事。已经记过同样的话就不重复记。 */
export function rememberLoop(loops, loop, now = Date.now()) {
  for (const it of loops.items.values()) {
    if (it.text === loop.text) return it
  }
  const id = `l${++loops.seq}`
  const item = {
    id,
    text: loop.text,
    dueAt: loop.dueAt,
    createdAt: now,
    askedAt: null,
    followUps: 0,
    sourceId: loop.sourceId ?? '',
  }
  loops.items.set(id, item)
  return item
}

/** 用户说了"做完了"之类——把相关的事从我清单里去掉。 */
export function closeLoop(loops, text) {
  const t = String(text ?? '')
  const closed = []
  for (const [id, it] of loops.items) {
    // 拿这条 loop 里的实词去比对，命中两个以上就算在说同一件事
    const keys = t.match(/[\u4e00-\u9fa5]{2,4}/g) ?? []
    const hit = keys.filter((k) => it.text.includes(k)).length
    if (hit >= 2) {
      loops.items.delete(id)
      closed.push(it)
    }
  }
  return closed
}

/** 到点该问的未了结的事。 */
export function dueLoops(loops, now, cfg = DEFAULT_REMINISCE) {
  const out = []
  for (const it of loops.items.values()) {
    if (it.followUps >= cfg.maxFollowUps) continue
    if (now < it.dueAt) continue
    // 过了太久就别问了 —— 三个月后才想起"你不是说要去杭州吗"是别扭的
    if (now - it.dueAt > cfg.openLoopWindowMs * 3) continue
    out.push(it)
  }
  out.sort((a, b) => a.dueAt - b.dueAt)
  return out
}

/**
 * 建忆起引擎。
 *
 * @param {object} [opts]
 */
export function createReminisce(opts = {}) {
  return {
    cfg: { ...DEFAULT_REMINISCE, ...opts },
    loops: createLoops(),
    /** 今天/这一轮已经忆起过几次 */
    said: [],
    lastAt: 0,
    /** memoryId -> 上次提起的时间。习惯化用。 */
    seen: new Map(),
    /** 当天计数用的日子 */
    dayKey: '',
    dayCount: 0,
  }
}

/**
 * 挑一条值得现在提起的记忆。
 *
 * @param {object} engine   createReminisce 的产物
 * @param {object} input
 * @param {Array}  input.records   memory 里的记忆（`[...mem.records.values()]`）
 * @param {number} input.now
 * @param {number} [input.connection] 亲近度 0..1，影响能提多私密的事
 * @param {function} [input.weightOf] 传 memory.weightOf，按记忆权重排序
 * @returns {null | {intent, trigger, text, memoryId, entropy, resolution, why}}
 */
export function pickMemory(engine, input) {
  const cfg = engine.cfg
  const now = input.now ?? Date.now()
  const weightOf = input.weightOf ?? (() => 1)

  if (!serveBudget(engine, now, cfg)) return null
  if (engine.lastAt > 0 && now - engine.lastAt < cfg.minGapMs) return null

  // ── A. 未了结的事，优先级最高 ──
  const due = dueLoops(engine.loops, now, cfg)
  if (due.length) {
    const it = due[0]
    return {
      intent: INTENT.FOLLOW_UP,
      trigger: TRIGGER.OPEN_LOOP,
      text: it.text,
      memoryId: it.sourceId || it.id,
      loopId: it.id,
      // 熵高：这件事后来怎么了，我确实不知道。
      // 消解力也高：问一句就能知道。
      entropy: 0.85,
      resolution: 0.9,
      why: '用户提过这件事，时间到了',
    }
  }

  // ── B. 久没想起、但心里有重量的事 ──
  const records = (input.records ?? []).filter((r) => {
    if (r.private) return true // 自己的念头也可以提起，本来就是它自己的
    if (now - r.t < cfg.minMemoryAgeMs) return false // 太新的还在上下文里
    if (r.access > 3) return false // 已经被想起过好几次，别翻旧账
    const last = engine.seen.get(r.id) ?? 0
    if (last && now - last < cfg.sameThingCooldownMs) return false
    return true
  })

  if (!records.length) return null

  const scored = records
    .map((r) => {
      const w = weightOf(r, now)
      // 情绪强度：pad 是记这条记忆时的心情，绝对值越大越"有故事"
      const emotional = Math.abs(r.pad ?? 0)
      // 从没被想起过的，稍微加分 —— 这才配叫"突然想起来"
      const freshness = r.access === 0 ? 1.15 : 1
      return { rec: r, score: w * (1 + emotional * 0.8) * freshness, weight: w }
    })
    .filter((x) => x.weight >= cfg.minWeight)
    .sort((a, b) => b.score - a.score)

  if (!scored.length) return null
  const top = scored[0]

  // 情绪强烈的往事，更适合"问问近况"；平静的日常，更适合"聊聊当时"
  const emotional = Math.abs(top.rec.pad ?? 0) >= 0.4
  return {
    intent: emotional ? INTENT.ASK : INTENT.SHARE,
    trigger: TRIGGER.WEIGHTED,
    text: top.rec.text,
    memoryId: top.rec.id,
    // 熵低一档：我知道发生过什么，只是不知道现在如何
    entropy: emotional ? 0.6 : 0.4,
    resolution: emotional ? 0.75 : 0.45,
    why: `这条记忆在心里还有分量（权重 ${top.weight.toFixed(2)}）`,
    at: top.rec.t,
  }
}

function serveBudget(engine, now, cfg) {
  const key = new Date(now).toISOString().slice(0, 10)
  if (engine.dayKey !== key) {
    engine.dayKey = key
    engine.dayCount = 0
  }
  return engine.dayCount < cfg.dailyBudget
}

/**
 * 记下"这件事说过了"。习惯化：同一件事不再反复提。
 */
export function markSaid(engine, pick, now = Date.now()) {
  engine.lastAt = now
  engine.dayCount++
  engine.said.push({ id: pick.memoryId, at: now })
  if (engine.said.length > 40) engine.said = engine.said.slice(-40)
  if (pick.memoryId) engine.seen.set(pick.memoryId, now)
  if (pick.loopId) {
    const it = engine.loops.items.get(pick.loopId)
    if (it) {
      it.followUps++
      it.askedAt = now
    }
  }
}

/**
 * 把一条忆起写成"人会说出来的那句话"。
 *
 * 两条硬规则：
 *   1. **不改编事实**。memory 原文逐字引用，不改写、不补充。改写会把"你上次说"
 *      变成"我记得你当时特别难过"——用户没说过的话，不能由它替用户说。
 *   2. **带意图**。同一句原文，问和说是不一样的。
 *
 * 和 curiosity 的 renderAsk 一样，用日期做 salt 保证同一天同一件事说同样的话
 * （可复现、不吃缓存）。
 */
export function renderMemory(engine, pick, opts = {}) {
  const now = opts.now ?? Date.now()
  const day = Math.floor(now / DAY)
  const salt = hash(`${pick.memoryId ?? pick.text}|${day}`)
  const snippet = shorten(pick.text, opts.maxLen ?? 26)

  const pools = {
    [INTENT.FOLLOW_UP]: [
      `你之前说「${snippet}」，后来怎么样了？`,
      `对了，「${snippet}」这事，成了吗？`,
      `想起来了——你说过「${snippet}」。顺利吗？`,
    ],
    [INTENT.SHARE]: [
      `突然想起你说过「${snippet}」。`,
      `刚想到你那句「${snippet}」，还挺有画面的。`,
      `又想起「${snippet}」了。`,
    ],
    [INTENT.ASK]: [
      `你之前说「${snippet}」，现在呢？`,
      `想起你那会儿说「${snippet}」。后来好些了吗？`,
      `「${snippet}」——这事现在怎么样了？`,
    ],
    [INTENT.REMIND]: [
      `你不是说「${snippet}」吗，到日子了吧。`,
    ],
  }
  const pool = pools[pick.intent] ?? pools[INTENT.SHARE]
  return pool[salt % pool.length]
}

/** 截断到 maxLen，尽量不把一个词切成两半。 */
function shorten(text, maxLen) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ')
  if (t.length <= maxLen) return t
  const cut = t.slice(0, maxLen)
  // 退到最后一个完整的分句位置
  const m = cut.match(/^.*[，。！？、,.!?]/)
  return (m ? m[0] : cut).replace(/[，。！？、,.!?]$/, '') + '…'
}

function hash(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

/** 序列化（跟别的内核一样，交给 storageDomain 存）。 */
export function serialize(engine) {
  return {
    v: 1,
    loops: [...engine.loops.items.values()],
    loopSeq: engine.loops.seq,
    lastAt: engine.lastAt,
    dayKey: engine.dayKey,
    dayCount: engine.dayCount,
    seen: [...engine.seen.entries()].slice(-80),
    said: engine.said.slice(-40),
  }
}

export function deserialize(data, opts = {}) {
  const engine = createReminisce(opts)
  if (!data || data.v !== 1) return engine
  engine.loops.seq = data.loopSeq ?? 0
  for (const it of data.loops ?? []) engine.loops.items.set(it.id, it)
  engine.lastAt = data.lastAt ?? 0
  engine.dayKey = data.dayKey ?? ''
  engine.dayCount = data.dayCount ?? 0
  for (const [k, v] of data.seen ?? []) engine.seen.set(k, v)
  engine.said = data.said ?? []
  return engine
}

/** 给它自己看的：现在心里挂着几件事。 */
export function pendingCount(engine, now = Date.now()) {
  return dueLoops(engine.loops, now, engine.cfg).length
}
