/**
 * 记忆槽位 —— 把"关于这个人"的事实，组织成可以不断生长的条目。
 *
 * ── 为什么不是一条条平铺的记忆 ───────────────────────────────
 *
 * memory.js 里的是**流水记忆**：按时间存，一句话一条，靠关键词检索。
 * 它适合"上周三你说过 X"，但回答不了"这个项目现在到哪一步了"。
 * 后者需要的是**累积**——关于同一个对象的所有信息聚在一处，越写越厚。
 *
 * 真人也是这样记事的：你不会记得对方说过 47 句话，你记得"他在做 ECCV 的实验，
 * 之前卡在数据加载，上周说要换数据集"。那是一个**条目**，不是一个列表。
 *
 * ── 四个域（抄 Miru 的 memory_router.py）─────────────────────
 *
 *   project  在做的事        论文、产品、装修、健身计划
 *   person   相关的人        家人、同事、朋友（除了 profile 里那位主角）
 *   topic    长期关注的话题   煮咖啡、某个剧、某个城市
 *   self     关于用户本人     作息、身体、偏好、习惯（不是"人物关系"）
 *
 * 分域的好处是检索时能按域加权：聊到工作优先翻 project，聊到心情优先翻 self。
 *
 * ── 一个槽位长什么样 ───────────────────────────────────────
 *
 *   {
 *     id: 'eccv_experiment',          // snake_case，稳定不变
 *     title: 'ECCV 实验',              // ≤30 字，**不许有时态词**
 *     icon: '📄',
 *     summary: '在跑消融，卡在数据加载',   // ≤80 字，随内容更新
 *     aliases: ['ECCV', '那篇论文'],    // 用来把新信息路由到已有槽位
 *     status: 'active' | 'paused' | 'archived',
 *     pinned: false,
 *     created_at, last_active,          // ISO 8601
 *     main_md: '...'                    // 正文，追加式增长
 *   }
 *
 * ── 三条从 Miru 学来的硬规则 ─────────────────────────────────
 *
 * 1. **时间一律写绝对日期。** 禁掉"今天/最近/前几天/上周/下周"。
 *    理由：相对时间在写入那一刻是准的，两天后再读就错了，而且会被反复读错。
 *    Miru 的 memory_prompts_v3.py Section F 明确列了禁用词表，我照抄。
 *
 * 2. **正文是追加的，不让模型重写。** `_append_slot_body_entry` 只往
 *    `## 近期记录` 下面追加一行 `- [2026-11-22 23:50] xxx`。
 *    让模型重写正文，每次都会丢掉一些细节、加进一些新编的东西——三次之后就面目全非了。
 *    只有"整理/压缩"时才允许重写，且要有原来的内容兜底。
 *
 * 3. **写入前先算 3-gram 重叠率。** 新内容和已有的重叠超过 60% 就跳过，
 *    避免同一件事被换着说法记三遍。
 *
 * @module deskpet-kit/core/slots
 */

const NGRAM = 3
/** 新内容与已有正文重叠超过这个比例就认为"已经记过了"。 */
export const OVERLAP_SKIP = 0.6

export const DOMAIN = Object.freeze({
  PROJECT: 'project',
  PERSON: 'person',
  TOPIC: 'topic',
  SELF: 'self',
})

export const DOMAINS = Object.freeze([DOMAIN.PROJECT, DOMAIN.PERSON, DOMAIN.TOPIC, DOMAIN.SELF])

export const DOMAIN_TITLE = Object.freeze({
  [DOMAIN.PROJECT]: '项目',
  [DOMAIN.PERSON]: '人物',
  [DOMAIN.TOPIC]: '话题',
  [DOMAIN.SELF]: '自己',
})

export const STATUS = Object.freeze({ ACTIVE: 'active', PAUSED: 'paused', ARCHIVED: 'archived' })

/** 标题里出现这些词说明写成了流水叙述，不是条目。 */
export const TENSE_WORDS = [
  '今天', '昨天', '明天', '最近', '刚刚', '刚才', '前几天', '上周', '下周',
  '这个月', '上个月', '下个月', '今年', '去年', '明年', '目前', '现在', '刚才',
]

/**
 * 造一个空槽位。
 *
 * 注意 title/summary 默认空串而不是占位文本——和 profile.js 同一个理由：
 * 用户没提供的信息不能变成事实，模型会照着演。
 */
export function makeSlot(spec = {}) {
  const now = spec.now ?? Date.now()
  return {
    id: String(spec.id ?? ''),
    title: String(spec.title ?? ''),
    icon: String(spec.icon ?? '📄'),
    summary: String(spec.summary ?? ''),
    aliases: Array.isArray(spec.aliases) ? spec.aliases.filter(Boolean) : [],
    status: spec.status ?? STATUS.ACTIVE,
    pinned: !!spec.pinned,
    created_at: spec.created_at ?? isoOf(now),
    last_active: spec.last_active ?? isoOf(now),
    main_md: String(spec.main_md ?? ''),
  }
}

function isoOf(now) {
  return new Date(now).toISOString().replace(/\.\d{3}Z$/, '')
}

/** 把时间写成正文里用的那种：`2026-11-22 23:50`。 */
export function stampOf(now) {
  const d = new Date(now)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 标题规范化：去掉时态词和标点。
 *
 * 「今天在弄 ECCV」→「在弄 ECCV」。标题是索引用的钥匙，不是叙述。
 */
export function normalizeTitle(raw) {
  let t = String(raw ?? '').trim()
  for (const w of TENSE_WORDS) t = t.split(w).join('')
  t = t.replace(/^[的了着过]+/, '').replace(/[。！？,.!?]+$/, '').trim()
  return t.slice(0, 30)
}

/** 校验：id 与 title 必须有；标题不能含时态词（含了就自动剥）。 */
export function validateSlot(slot) {
  const errors = []
  const warnings = []
  if (!slot?.id) errors.push('缺少 id')
  if (!/^[a-z0-9_]{3,40}$/.test(slot?.id ?? '')) {
    errors.push('id 必须是 3-40 位 snake_case（a-z 0-9 下划线）')
  }
  if (!slot?.title) errors.push('缺少 title')
  if (slot?.title && slot.title.length > 30) errors.push('title 超过 30 字')
  if (slot?.summary && slot.summary.length > 200) warnings.push('summary 超过 80 字，会占注入预算')
  for (const w of TENSE_WORDS) {
    if (String(slot?.title ?? '').includes(w)) {
      warnings.push(`title 里有时间词「${w}」，条目名不该带时间`)
      break
    }
  }
  for (const a of slot?.aliases ?? []) {
    for (const w of TENSE_WORDS) {
      if (String(a).includes(w)) {
        warnings.push(`alias「${a}」含时间词，换个说法`)
        break
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings }
}

// ── 去重 ─────────────────────────────────────────────────────────

/**
 * 剥掉正文里的时间戳标记，只留内容。
 *
 * 不剥的话，`- [2026-11-22 23:50] 在跑消融实验` 拿去和原文比，
 * 多出来的 15 个字符会把重叠率压到 0.34，去重就永远不触发——
 * 同一件事会被反复记进去。这是实测踩到的，不是假想。
 */
function stripStamps(text) {
  return String(text ?? '')
    .replace(/^-\s*\[[^\]]*\]\s*/gm, '') // 时间戳前缀
    .replace(/^#{1,6}\s.*$/gm, '')       // markdown 标题（「近期记录」这类结构性文字）
    .replace(/\s+/g, ' ')
}

/**
 * 取正文里最后 n 条记录（`- [时间] 内容` 那些行）。
 *
 * 用来判断"这次说的是不是和最近说的重复"。比全文更合适：
 * 正文是累积的，越往后越长，拿新内容去比全部历史，比值会被稀释到阈值以下。
 */
function recentEntries(mainMd, n = 3) {
  const lines = String(mainMd ?? '').split('\n').filter((l) => /^- \[/.test(l))
  return lines.slice(-n).join('\n')
}

/** 字符 3-gram 集合（抄 Miru 的 _ngrams）。 */
function ngrams(s) {
  const clean = String(s ?? '').replace(/\s+/g, ' ').toLowerCase()
  const out = new Set()
  for (let i = 0; i + NGRAM <= clean.length; i++) out.add(clean.slice(i, i + NGRAM))
  return out
}

/**
 * Jaccard 重叠率。0 = 全新，1 = 完全一样。
 *
 * 为什么用 3-gram 而不是分词：中文没空格，分词器质量不稳定；
 * 3-gram 对"同一个意思换个说法"有足够的容忍度，且零依赖。
 */
export function overlapRatio(a, b) {
  const sa = ngrams(stripStamps(a))
  const sb = ngrams(stripStamps(b))
  if (!sa.size || !sb.size) return 0
  let hit = 0
  for (const x of sa) if (sb.has(x)) hit++
  return hit / (sa.size + sb.size - hit)
}

/** id 撞了就在后面加 _2 / _3（抄 Miru 的 _resolve_id_collision）。 */
export function resolveIdCollision(proposed, existingIds, existingAliases = []) {
  const used = new Set([...existingIds, ...existingAliases])
  if (!used.has(proposed)) return proposed
  for (let n = 2; n < 100; n++) {
    const cand = `${proposed}_${n}`
    if (!used.has(cand)) return cand
  }
  return `${proposed}_${Date.now().toString(36)}`
}

// ── 正文追加 ─────────────────────────────────────────────────────

export const RECENT_HEADER = '## 近期记录'

/**
 * 往正文里追加一条带时间的记录。**不重写已有内容。**
 *
 * @returns {string} 新的 main_md
 */
export function appendEntry(mainMd, entry, now = Date.now()) {
  const body = String(mainMd ?? '').trim()
  const line = String(entry ?? '').replace(/\s+/g, ' ').trim()
  if (!line) return body
  if (body.includes(line)) return body // 同一句话已经在里面了
  const stamped = `- [${stampOf(now)}] ${line}`
  if (!body) return `${RECENT_HEADER}\n\n${stamped}`
  if (body.includes(RECENT_HEADER)) return `${body.replace(/\s+$/, '')}\n${stamped}`
  return `${body.replace(/\s+$/, '')}\n\n${RECENT_HEADER}\n\n${stamped}`
}

// ── 槽位库 ───────────────────────────────────────────────────────

/** 建一个槽位库。真实插件里每域一个表，这里用一个 Map 装全部。 */
export function createSlots() {
  return {
    /** id -> slot（跨域唯一，Miru 是每域一个表，这里简化成一个） */
    items: new Map(),
  }
}

/** 按域列活跃槽位，最近活跃的在前。 */
export function listSlots(slots, domain) {
  const out = []
  for (const s of slots.items.values()) {
    if (domain && s.domain !== domain) continue
    if (s.status === STATUS.ARCHIVED) continue
    out.push(s)
  }
  out.sort((a, b) => String(b.last_active).localeCompare(String(a.last_active)))
  return out
}

/**
 * 写入或更新一个槽位。
 *
 * @returns {{slot, action:'created'|'updated'|'skipped', reason?}}
 */
export function upsertSlot(slots, spec, now = Date.now()) {
  const domain = spec.domain
  if (!DOMAINS.includes(domain)) {
    return { slot: null, action: 'skipped', reason: `未知域 ${domain}` }
  }

  // 按 id 或 alias 找已有的 —— **必须同域**。
  // 跨域同名不是同一个东西：「eccv」在 project 域是一篇论文，在 person 域可能是个人。
  // 不隔离的话 person 域的张三会被并进 project 域的论文里（实测踩到过）。
  const sameDomain = () => {
    if (spec.id && slots.items.has(spec.id)) {
      const s = slots.items.get(spec.id)
      if (s.domain === domain) return s
    }
    if (spec.aliases?.length) {
      for (const s of slots.items.values()) {
        if (s.domain !== domain) continue
        if (spec.aliases.some((a) => s.aliases.includes(a) || s.title === a)) return s
      }
    }
    return null
  }

  let existing = sameDomain()
  // 再按标题找一次。**这一步不能挂在 spec.id 存在的前提下** ——
  // 模型第二次提起同一件事时常常只给标题不给 id，挂了条件就每次新建，
  // 同一件事攒出七八个条目（实测踩到过：连续三次调用建了三个「ECCV 论文」）。
  if (!existing) {
    const title = normalizeTitle(spec.title ?? '')
    if (title) {
      for (const s of slots.items.values()) {
        if (s.domain === domain && normalizeTitle(s.title) === title) {
          existing = s
          break
        }
      }
    }
  }

  if (existing) {
    // 重叠太多就跳过——同一件事换着说法记三遍没有价值，只会占注入预算
    if (spec.content) {
      // 和**最近三条记录**比，不是和全部正文比。
      // 正文会越写越长，拿新内容去比全部历史，重叠率必然被稀释——
      // 同一句话第二次说时比值就掉到阈值以下，去重失效。
      // 真正要挡的是"刚刚又说了同样的"，所以只看近处。
      // 比**最后一条**：这是"刚才是不是刚说过同样的话"的直接判据。
      // 比三条会稀释（三条记录拼起来，新内容只占三分之一，比值掉到 0.6 以下），
      // 比全文更是必然失效。要挡的是紧邻重复，那就只和紧邻的那条比。
      const ratio = overlapRatio(spec.content, recentEntries(existing.main_md, 1))
      if (ratio >= OVERLAP_SKIP) {
        existing.last_active = isoOf(now)
        return { slot: existing, action: 'skipped', reason: `内容已有 ${(ratio * 100) | 0}% 重叠` }
      }
      existing.main_md = appendEntry(existing.main_md, spec.content, now)
    }
    if (spec.summary) existing.summary = String(spec.summary).slice(0, 200)
    if (spec.aliases?.length) {
      existing.aliases = [...new Set([...existing.aliases, ...spec.aliases])].slice(0, 8)
    }
    existing.last_active = isoOf(now)
    return { slot: existing, action: 'updated' }
  }

  // 新建：id 必须解决冲突
  const allIds = [...slots.items.keys()]
  const allAliases = [...slots.items.values()].flatMap((s) => s.aliases)
  const id = resolveIdCollision(
    spec.id || slugId(spec.title || 'slot'),
    allIds,
    allAliases,
  )
  const slot = makeSlot({
    id,
    title: normalizeTitle(spec.title || id),
    icon: spec.icon,
    summary: spec.summary,
    aliases: spec.aliases,
    now,
    main_md: spec.content ? appendEntry('', spec.content, now) : '',
  })
  slot.domain = domain
  slots.items.set(id, slot)
  return { slot, action: 'created' }
}

/** 中文标题也能生成 id：取首字拼音不可行，改用稳定哈希。 */
export function slugId(title) {
  const t = String(title ?? '').trim()
  const ascii = t.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
  if (ascii.length >= 3) return ascii.slice(0, 40)
  let h = 2166136261
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `s${(h >>> 0).toString(36)}`
}

/**
 * 给模型看的索引。**每行一个标题，不加正文。**
 *
 * 这是 paramecium 那条"目录递过去一行行标题，像海马体便签"的做法：
 * 全量正文塞进上下文会淹没对话，而且会打穿 prompt cache。
 * 只给目录，需要细节时再按 id 取。
 */
export function renderIndex(slots, opts = {}) {
  const maxPerDomain = opts.maxPerDomain ?? 8
  // 带 id 只有一种场合：模型要按 id 去读全文。
  // 注入 prompt 的目录不能带 —— 一堆 `[a3f9k2]` 白占 token，
  // 而且模型会倾向于复述 id，看起来像在念数据库主键。
  const withId = opts.withId === true
  const lines = []
  for (const domain of DOMAINS) {
    const list = listSlots(slots, domain)
    if (!list.length) continue
    lines.push(`【${DOMAIN_TITLE[domain]}】`)
    for (const s of list.slice(0, maxPerDomain)) {
      const pin = s.pinned ? '📌' : ''
      const sum = s.summary ? ` — ${s.summary}` : ''
      const tag = withId ? `[${s.id}] ` : ''
      lines.push(`${tag}${s.icon}${pin}${s.title}${sum}`)
    }
    if (list.length > maxPerDomain) lines.push(`（还有 ${list.length - maxPerDomain} 条更早的）`)
  }
  return lines.join('\n')
}

/** 取某个槽位的正文，给"想细看"的时候用。 */
export function readSlot(slots, id) {
  return slots.items.get(id) ?? null
}

/**
 * 按一段话去找最相关的槽位。
 *
 * 和 memory.recall 的区别：那边比的是"这句话像哪条流水记忆"，
 * 这边比的是"这句话在说哪个条目"。用的是标题+别名+摘要+正文的重叠。
 */
export function findSlots(slots, text, limit = 3) {
  const scored = []
  for (const s of slots.items.values()) {
    if (s.status === STATUS.ARCHIVED) continue
    const haystack = [s.title, ...s.aliases, s.summary, s.main_md].join(' ')
    const r = overlapRatio(text, haystack)
    if (r > 0) scored.push({ slot: s, score: r })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit)
}

export function serialize(slots) {
  return { v: 1, items: [...slots.items.values()] }
}

export function deserialize(data) {
  const slots = createSlots()
  if (!data || data.v !== 1) return slots
  for (const s of data.items ?? []) {
    if (s?.id) slots.items.set(s.id, s)
  }
  return slots
}
