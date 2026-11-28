/**
 * 记忆内核 —— 桌宠"长期影响"的载体。
 *
 * 设计原则（按重要度排序，全部来自实测有效的项目，不是拍脑袋）：
 *
 * 1. **原文是唯一真相**（Shitsuten/paramecium, MIT）
 *    逐字存档；向量/关键词只当索引（Key），命中后取回一字不差的原文（Value）。
 *    摘要只用来省钱，绝不能成为唯一载体——一旦摘要成了唯一载体，人格就会漂移。
 *
 * 2. **先落盘，再算 embedding**（P0luz/Ombre-Brain, MIT）
 *    写入先写原文，索引在后台队列补。网络/限流/重启都不会让已经说出口的记忆回滚。
 *
 * 3. **每条记忆都带"谁·对谁·在哪段对话·什么时候"**（mycyg/kin-mind, MIT）
 *    裸句子没有价值。"她说下周三去杭州出差" 只有在知道"这是她 2026-11-03 跟我说的"
 *    时才成为关系，否则只是一句话。
 *
 * 4. **检索要分层，且每层都有超时预算**（PC2005-cloud/dsh-pet, MIT）
 *    主题记忆（多轮沉淀的关系事实）+ 原子记忆（逐条细节），并行查，超时就放弃该层。
 *    任何一步失败只放弃那一步，**绝不阻塞对话**。
 *
 * 5. **上菜单不算被想起**（paramecium）
 *    access 只在真正被 recall 进上下文时 +1。
 *
 * 6. **遗忘是有形状的**（Ombre-Brain）
 *    情绪强度高的记忆衰减更慢；没被想起来的逐步下沉，但不会被硬删。
 *
 * @module deskpet-kit/core/memory
 */

const DAY = 86_400_000

/** 超时预算（直接抄 dsh-pet/src/host/memory/powercontext.ts，久经验证）。 */
export const TIMEOUTS = Object.freeze({
  crud: 1_000,
  search: 5_000,
  rewrite: 800,
  recall: 6_000,
})

export const RECALL_LIMIT = 3
export const TOPIC_RECALL_LIMIT = 2
export const EVIDENCE_HEADER =
  '以下是从长期记忆里检索到的相关信息，供你参考；与用户这次说的话冲突时，以用户为准：'
export const TOPIC_SECTION = '[主题记忆]'
export const ATOM_SECTION = '[原子记忆]'

/**
 * scope 标识必须幂等。
 * dsh-pet 的教训：scopeKey 换过一次，就会在存储里多出一份删不掉的旧 scope。
 * 版本号进 key，但**不许改**；要改就得写迁移。
 */
export function scopeTitleOf(petId) {
  return `deskpet:${petId}`
}
export function scopeKeyOf(petId) {
  return `deskpet:${petId}:v1`
}

/**
 * 创建记忆库。
 *
 * @param {object} [opts]
 * @param {number} [opts.halfLifeDays] 中性记忆的半衰天数，默认 30
 * @param {number} [opts.decayFloor] 衰减下限（永不硬删），默认 0.05
 */
export function createMemory(opts = {}) {
  const halfLifeDays = opts.halfLifeDays ?? 30
  const decayFloor = opts.decayFloor ?? 0.05
  return {
    /** id -> record */
    records: new Map(),
    /** 主题记忆：topic -> {id, text, updatedAt, weight} */
    topics: new Map(),
    halfLifeDays,
    decayFloor,
    seq: 0,
  }
}

/**
 * 编码一条记忆。**只写原文**，索引交给后台（原则 2）。
 *
 * @param {object} mem
 * @param {object} entry
 * @param {string} entry.text 逐字原文
 * @param {number} entry.t 发生时间
 * @param {string} [entry.who] 谁说的（'user' | 'self' | 具体名）
 * @param {string} [entry.to] 对谁说的
 * @param {string} [entry.sessionId] 在哪段对话里
 * @param {string[]} [entry.topics] 主题标签
 * @param {boolean} [entry.private] 私有念头：只有自己能 recall，永不送到用户（Persisto-Mate 的 mate_ponder）
 * @param {number} [entry.pad] 编码时的情绪（valence），决定衰减速度（原则 6）
 * @param {number} [entry.importance] 0..1 显式重要度，覆盖 pad 推断
 */
export function encode(mem, entry) {
  const id = `m${++mem.seq}`
  const who = entry.who ?? 'user'
  const rec = {
    id,
    text: entry.text,
    t: entry.t ?? Date.now(),
    who,
    to: entry.to ?? 'pet',
    sessionId: entry.sessionId,
    topics: entry.topics ?? [],
    private: !!entry.private,
    pad: Number.isFinite(entry.pad) ? entry.pad : 0,
    importance: Number.isFinite(entry.importance) ? entry.importance : null,
    /** 来源：self=它自己想、chat=对话里说、tool=工具落、其它可自定义。 */
    source: entry.source ?? defaultSource(who),
    /** 是否被用户修订过；修订时记录最早的那次来源（editedFrom）。 */
    corrected: false,
    correctedAt: null,
    /** recall 时才 +1（原则 5） */
    access: 0,
    lastAccessAt: null,
    /** 索引状态：pending -> indexed。原文在，索引只是还没来 */
    indexed: false,
  }
  mem.records.set(id, rec)
  return rec
}

/** source 缺省值的唯一出处：self 之外（user/具体名）一律算聊天里冒出来的。 */
function defaultSource(who) {
  return who === 'self' ? 'self' : 'chat'
}

/**
 * 用户修订一条记忆：改 `text`，打上「已修订」标记，并把最早的来源记进 `editedFrom`
 * （重复修订时保留第一次的来源）。`source` 传了非空字符串才覆盖 `rec.source`。
 *
 * @returns {object|null} 找不到记录时返回 null。
 */
export function correctRecord(mem, id, { text, source } = {}) {
  const rec = mem.records.get(id)
  if (!rec) return null
  // 先留档最早的来源，再允许覆盖当前 source —— 顺序不能反。
  if (rec.editedFrom == null) rec.editedFrom = rec.source
  rec.text = text
  rec.corrected = true
  rec.correctedAt = Date.now()
  if (typeof source === 'string' && source.trim() !== '') rec.source = source
  return rec
}

/**
 * 移除一条记忆。返回被删的记录（上层要用它的 id 去清忆起的派生索引）。
 *
 * 只删记录本身，不回填 topics 合并账（`mem.topics` 因 consolidate 未接线基本恒空，
 * 且其结构只记聚合结果、不记「哪些原子记录贡献了这个 topic」，没有可靠依据去删）。
 * 所以 topics 清理留给上层按它的知道的信息去处理。
 *
 * @returns {object|null} 找不到记录时返回 null。
 */
export function removeRecord(mem, id) {
  const rec = mem.records.get(id)
  if (!rec) return null
  mem.records.delete(id)
  return rec
}

/**
 * 计算一条记忆此刻的权重。
 *
 * 改进版艾宾浩斯（Ombre-Brain）：情绪强度高的衰减更慢。
 * 用 reinforcement = 1 + |pad| ，半衰期随之变长。
 */
export function weightOf(rec, now = Date.now(), mem) {
  const halfLifeDays = mem?.halfLifeDays ?? 30
  const floor = mem?.decayFloor ?? 0.05
  const ageDays = Math.max(0, (now - rec.t) / DAY)
  const boost = 1 + Math.abs(rec.pad) * 2 + Math.min(rec.access, 5) * 0.2
  const effectiveHalfLife = halfLifeDays * boost
  const base = Math.pow(0.5, ageDays / effectiveHalfLife)
  const explicit = rec.importance == null ? 1 : 0.5 + rec.importance
  return Math.max(floor, base * explicit)
}

/**
 * 检索。
 *
 * 注意这里刻意是**同步纯函数**的朴素实现：真实 DSH 插件里应替换成
 * `storageDomain` + FTS5/向量，但**接口签名保持不变**，这样换实现不用动上层。
 *
 * @param {object} mem
 * @param {object} query
 * @param {string} query.query 用户这句话
 * @param {number} [query.now]
 * @param {number} [query.limit]
 * @param {boolean} [query.includePrivate]
 */
export function recall(mem, query) {
  const now = query.now ?? Date.now()
  const limit = query.limit ?? RECALL_LIMIT
  const terms = tokenize(query.query)

  const scored = []
  for (const rec of mem.records.values()) {
    if (rec.private && !query.includePrivate) continue
    const overlap = similarity(terms, tokenize(rec.text))
    const w = weightOf(rec, now, mem)
    // 关键词命中是门槛，权重决定排序——不是反过来
    if (overlap <= 0) {
      // 没命中也允许极少数"一直很重要的事"浮现（Ombre-Brain 的权重池）
      if (w >= 0.9 && rec.importance != null && rec.importance >= 0.8) {
        scored.push({ rec, score: w * 0.5, overlap: 0 })
      }
      continue
    }
    scored.push({ rec, score: overlap * (0.4 + w * 0.6), overlap })
  }

  scored.sort((a, b) => b.score - a.score)
  const hits = scored.slice(0, limit)
  // 上菜单不算被想起：只有真的返回给调用方（会被塞进上下文）才 +1
  for (const h of hits) {
    h.rec.access++
    h.rec.lastAccessAt = now
  }
  return hits
}

/** 使用一次就强化（Persisto-Mate 的 rehearse）。 */
export function rehearse(mem, ids, now = Date.now()) {
  for (const id of ids) {
    const rec = mem.records.get(id)
    if (!rec) continue
    rec.access++
    rec.lastAccessAt = now
  }
}

/**
 * 把检索结果拼成证据块。**冲突时以用户为准**（dsh-pet 的硬规矩）。
 */
export function buildEvidence(hits, opts = {}) {
  if (!hits.length) return ''
  const topics = hits.filter((h) => h.rec.topics.length > 0 && h.overlap >= 0.35)
  const atoms = hits.filter((h) => !topics.includes(h))
  const lines = [opts.header ?? EVIDENCE_HEADER]

  if (topics.length) {
    lines.push('', TOPIC_SECTION)
    for (const h of topics.slice(0, TOPIC_RECALL_LIMIT)) lines.push(`- ${formatRec(h.rec, opts.now)}`)
  }
  if (atoms.length) {
    lines.push('', ATOM_SECTION)
    for (const h of atoms) lines.push(`- ${formatRec(h.rec, opts.now)}`)
  }
  return lines.join('\n')
}

/**
 * 一条记忆的呈现实例：
 *   `2026-11-03 周二 09:00（20 天前），她跟你说：下周三去杭州出差`
 * 时间必须绝对+相对都给：绝对时间防漂移，相对时间让模型有"多久以前"的直觉。
 */
export function formatRec(rec, now = Date.now()) {
  const d = new Date(rec.t)
  const week = '日一二三四五六'[d.getDay()]
  const pad = (n) => String(n).padStart(2, '0')
  const abs = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 周${week} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  const rel = relativeTime(rec.t, now)
  const who = rec.who === 'user' ? '她跟你说' : rec.who === 'self' ? '你自己想过' : `${rec.who}说`
  return `${abs}（${rel}），${who}：${rec.text}`
}

export function relativeTime(t, now = Date.now()) {
  const ms = now - t
  if (ms < 60_000) return '刚刚'
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`
  if (ms < DAY) return `${Math.floor(ms / 3_600_000)} 小时前`
  const days = Math.floor(ms / DAY)
  if (days < 30) return `${days} 天前`
  if (days < 365) return `${Math.floor(days / 30)} 个月前`
  return `${Math.floor(days / 365)} 年前`
}

/**
 * 巩固：把反复出现的原子记忆合并成一条主题记忆。
 * 对应 dsh-kin 的 mind_traits 每日合并，这里只做最小可用版。
 */
export function consolidate(mem, now = Date.now()) {
  const byTopic = new Map()
  for (const rec of mem.records.values()) {
    for (const t of rec.topics) {
      if (!byTopic.has(t)) byTopic.set(t, [])
      byTopic.get(t).push(rec)
    }
  }
  const merged = []
  for (const [topic, recs] of byTopic) {
    if (recs.length < 3) continue
    recs.sort((a, b) => a.t - b.t)
    const text = recs
      .slice(-3)
      .map((r) => r.text)
      .join('；')
    const existing = mem.topics.get(topic)
    if (existing && existing.updatedAt >= recs[recs.length - 1].t) continue
    mem.topics.set(topic, { id: `t:${topic}`, text, updatedAt: now, weight: 1, count: recs.length })
    merged.push(topic)
  }
  return merged
}

/** 序列化为可落盘形态（真实实现交给 DSH 的 storageDomain）。 */
export function serialize(mem) {
  return {
    v: 1,
    seq: mem.seq,
    records: [...mem.records.values()],
    topics: [...mem.topics.entries()],
  }
}

export function deserialize(data, opts = {}) {
  const mem = createMemory(opts)
  if (!data || data.v !== 1) return mem
  mem.seq = data.seq ?? 0
  for (const rec of data.records ?? []) {
    // 旧记录缺省回填：老数据没有 source/corrected/correctedAt 这类字段，
    // 落盘后再读回来要对齐新形状，否则 GET 列表里会拿到 undefined。
    if (rec.source == null) rec.source = defaultSource(rec.who)
    if (rec.corrected === undefined) rec.corrected = false
    if (rec.correctedAt === undefined) rec.correctedAt = null
    mem.records.set(rec.id, rec)
  }
  for (const [k, v] of data.topics ?? []) mem.topics.set(k, v)
  return mem
}

// ── 文本相似度：真实实现应换成向量；这里的朴素实现保证接口稳定 ──

function tokenize(s) {
  if (!s) return new Set()
  const out = new Set()
  // 中文按二元组切，英文按词切——中文单字切会丢语义
  const clean = String(s).toLowerCase()
  for (const w of clean.match(/[a-z0-9]+/g) ?? []) out.add(w)
  const cjk = clean.replace(/[^\u4e00-\u9fa5]/g, '')
  for (let i = 0; i + 1 < cjk.length; i++) out.add(cjk.slice(i, i + 2))
  return out
}

function similarity(a, b) {
  if (!a.size || !b.size) return 0
  let hit = 0
  for (const t of a) if (b.has(t)) hit++
  return hit / Math.sqrt(a.size * b.size)
}
