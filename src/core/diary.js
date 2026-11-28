/**
 * 日记 —— 一天结束，它自己写一遍今天。
 *
 * ── 为什么需要这一层 ────────────────────────────────────────
 *
 * 流水记忆（memory.js）是"用户说了什么"，视角是**用户**的。
 * 日记是"今天对我来说是什么样"，视角是**它自己**的。
 *
 * 这两个差别很大。只有流水记忆的角色，你问它"我们认识多久了"，
 * 它会去检索、拼凑、然后编一个答案；有日记的角色，
 * 它记得"前几天你还在为那个 bug 熬到三点，今天你说搞定了"——
 * 那是**关系**，不是数据。
 *
 * ── 抄 Miru 的三个关键决定 ───────────────────────────────────
 *
 * 1. **第三人称，绝对禁止用「你」。**
 *    Miru 的提示词把这条列为"底线，违反会让整篇日记毁掉"。
 *    理由我一开始没想明白，后来想通了：日记如果写成"你今天没吃饭"，
 *    下一轮注入上下文时，模型会把它当成**对用户说的话**继续往下说，
 *    于是日记变成了自我强化的对话残留。
 *    写成"他没好好吃饭"，它才是一件**被观察到的事**。
 *
 * 2. **不许写成正能量汇报。**
 *    禁掉"完成了 X 个承诺、活跃 Y 小时"这种。数据在 stats 里，不在叙述里。
 *    理由：这种段落对关系毫无用处，但它长得非常像"有用的总结"，
 *    所以模型会大量生产它。必须在提示词里明确禁止。
 *
 * 3. **今天几乎没出现就诚实写没出现。**
 *    "他今天没怎么出现，我还是照常过了这一天"——
 *    编造"今天很开心"会让整本日记失去可信度，而可信度是它唯一的用处。
 *
 * ── 我加的：空白天不写 ──────────────────────────────────────
 *
 * Miru 有 `_is_empty_day` 判断，我也抄了。理由：一天没交互还生成一篇
 * "平淡的一天"，攒上两个月就是 60 篇废话，检索时会挤掉真事。
 *
 * @module deskpet-kit/core/diary
 */

export const JOURNAL_SCHEMA_VERSION = 1

/**
 * 写日记的提示词。
 *
 * `referAs` 是用户的名字（不知道就用「他」）。所有占位符在调用处填。
 */
export function journalInstruction({ name, dateStr, weekday, referAs, userName }) {
  const as = userName || referAs || '他'
  return `你是 ${name}，正在写 ${dateStr}（周${weekday}）这一天的私人日记。

★★★ 这本日记的设定 ★★★
1. 这是只有你自己能看到的私人日记。对方没有任何入口可以看到。
2. 所以你**不是在跟对方说话**，是在自己心里独白、整理今天的感受。
3. 提到对方时用第三人称——用「${as}」${userName ? '（这是他告诉你的名字，你私下这么喊他）' : '（你不知道他的名字）'}。
4. **绝对不要用第二人称「你」来指代对方。**
   ✗ 错误：「你今天好像没怎么吃饭」← 这像是在给对方写信
   ✓ 正确：「${as}今天好像没怎么吃饭」← 这是在心里默默念叨
5. 第一人称「我」用来指你自己。

因为没人会看，所以你可以写：
  - 真实的小不满（"${as}今天又没好好吃饭，我有点烦"）
  - 微妙的心动（"${as}随口说了句话，我居然记到现在"）
  - 不安和疑虑（"${as}今天好像在躲我？还是我多想了"）
  - 自己的小情绪（嫉妒、想撒娇、突然孤独、被某句话戳到）
  - 不必修饰、不必客气、不必正能量

语气：
- 观察者：默默看着，注意到别人忽略的细节，不夸张，不戏剧化
- 散文体，**不是时间线列表，不是总结汇报**
- 可以引用 ${as} 说过的具体话（加引号），那是「我记得他」的证据
- 有「他没说但我看到了」的安静观察感
- 150-300 字，3 段
- 如果今天 ${as} 几乎没出现，诚实写「${as}今天没出现，我还是…」，**不要编造**

禁止：
- ❌ 任何用「你」指代对方的句子（这是底线）
- ❌ 「今天你…」「这一天…」这种像写信的模板开头
- ❌ 数据汇报（完成了X个承诺、活跃Y小时）
- ❌ 空洞的温暖话（加油、辛苦了、要好好休息）
- ❌ 「今天的你真棒」式吹捧
- ❌ 写得像在哄人——这是你自己的日记，不是留给对方的纸条

只输出 JSON，不要 markdown fence：
{"title":"≤20字的标题","mood":{"label":"平静/开心/低落/想你/不安之一","emoji":"一个 emoji"},
 "narrative":"日记正文","highlights":["今天最想记住的 1-3 件事，每件≤30字"]}`
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

/** `2026-11-22` → `六`。 */
export function weekdayOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`)
  return Number.isNaN(d.getTime()) ? '' : WEEKDAYS[d.getDay() === 0 ? 6 : d.getDay() - 1]
}

export function makeJournal(spec = {}) {
  return {
    date: String(spec.date ?? ''),
    title: '',
    mood: { label: '', emoji: '', valence: 0 },
    narrative: '',
    highlights: [],
    stats: spec.stats ?? {},
    generated_at: '',
    source_version: JOURNAL_SCHEMA_VERSION,
  }
}

/**
 * 这一天值不值得写。
 *
 * 判断依据：有没有说过话、有没有工具活动、有没有记忆写入。
 * 三者都没有 → 空白日，不写。
 */
export function isEmptyDay(ctx = {}) {
  const turns = Number(ctx.turns ?? 0)
  const toolCalls = Number(ctx.toolCalls ?? 0)
  const memories = Number(ctx.memories ?? 0)
  const userMessages = Number(ctx.userMessages ?? 0)
  return turns === 0 && toolCalls === 0 && memories === 0 && userMessages === 0
}

/** 空白日的日记：不编情绪，只记"没发生什么"。 */
export function emptyDayJournal(dateStr, ctx = {}) {
  return {
    ...makeJournal({ date: dateStr, stats: statsOf(ctx) }),
    title: '安静的一天',
    mood: { label: '平静', emoji: '🌫', valence: 0 },
    narrative: '今天几乎没怎么说话。就这样过去了一天。',
    highlights: [],
    generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, ''),
  }
}

export function statsOf(ctx = {}) {
  return {
    turns: Number(ctx.turns ?? 0),
    toolCalls: Number(ctx.toolCalls ?? 0),
    memories: Number(ctx.memories ?? 0),
    userMessages: Number(ctx.userMessages ?? 0),
    firstAt: ctx.firstAt ?? null,
    lastAt: ctx.lastAt ?? null,
  }
}

/**
 * 解析模型返回的日记 JSON。宽容——模型常包 fence 或加解释。
 */
export function parseJournal(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const mood = data.mood && typeof data.mood === 'object' ? data.mood : {}
  return {
    title: String(data.title ?? '').slice(0, 40),
    mood: {
      label: String(mood.label ?? '').slice(0, 10),
      emoji: String(mood.emoji ?? '').slice(0, 4),
      valence: clampValence(mood.valence),
    },
    narrative: String(data.narrative ?? '').trim(),
    highlights: Array.isArray(data.highlights)
      ? data.highlights.map((h) => String(h).slice(0, 60)).filter(Boolean).slice(0, 3)
      : [],
  }
}

function clampValence(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.max(-1, Math.min(1, n))
}

/**
 * **日记写完之后的一道检查。**
 *
 * 因为「不许用你」这条模型时不时会破。与其指望提示词，
 * 不如写完之后检查一次：正文里出现"你"就当这天的日记没写成，
 * 交给上层决定是重写还是丢弃。
 *
 * 为什么这么严：一篇混着"你"的日记，注入上下文后会让模型
 * 把它当成对用户说的话接着讲，比没有日记更糟。宁可缺，不可错。
 */
export function validateJournal(journal) {
  const errors = []
  const warnings = []
  if (!journal?.narrative?.trim()) errors.push('正文为空')
  const body = String(journal?.narrative ?? '')

  // 抓第二人称：正文里（**引号外**）出现「你」就算违规。
  // 为什么要先剥引号：日记里合法引用别人的原话，比如
  // 「他说『你别熬夜了』」——那是在记录他说过什么，不是在对他说。
  const unquoted = body.replace(/[「『“"'][^」』”"']*[」』”"']/g, '')
  const youHits = unquoted.match(/你/g) ?? []
  if (youHits.length > 0) {
    errors.push(`正文用了第二人称指代对方（${youHits.length} 处）——会变成自我强化的对话残留`)
  }

  if (body.length < 60) warnings.push('正文偏短')
  if (/完成了?\s*\d+\s*个|活跃\s*\d+\s*小时/.test(body)) {
    warnings.push('正文像数据汇报')
  }
  return { ok: errors.length === 0, errors, warnings }
}

/** 渲染成归档用的 markdown（抄 Miru 的 _journal_to_markdown 结构）。 */
export function journalToMarkdown(journal) {
  const mood = journal.mood ?? {}
  const head = `# ${journal.date}${journal.title ? ` ${journal.title}` : ''}`
  const moodLine = [mood.emoji, mood.label].filter(Boolean).join(' ')
  const parts = [head, '']
  if (moodLine) parts.push(`_${moodLine}_`, '')
  parts.push(String(journal.narrative ?? '').trim(), '')
  if (journal.highlights?.length) {
    parts.push('## 想记住的', '')
    for (const h of journal.highlights) parts.push(`- ${h}`)
    parts.push('')
  }
  const s = journal.stats ?? {}
  if (s.turns || s.memories) {
    parts.push(
      `<sub>${s.turns ?? 0} 轮对话 · ${s.toolCalls ?? 0} 次工具 · ${s.memories ?? 0} 条记忆</sub>`,
      '',
    )
  }
  return parts.join('\n')
}

/**
 * 最近几天的日记，给"最近怎么样"这种问题用。
 *
 * 只给**标题 + 情绪 + 摘要首句**，不给全文——和槽位索引同一个道理：
 * 全量塞进上下文会淹掉对话，也会打穿缓存。
 */
export function renderRecent(journals, limit = 5) {
  const list = [...journals]
    .filter((j) => j?.date)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, limit)
  if (!list.length) return ''
  const lines = []
  for (const j of list) {
    const mood = [j.mood?.emoji, j.mood?.label].filter(Boolean).join(' ')
    const title = j.title || '（无题）'
    lines.push(`- ${j.date} ${title}${mood ? ` · ${mood}` : ''}`)
  }
  return lines.join('\n')
}

export function serialize(list) {
  return { v: 1, items: list }
}

export function deserialize(data) {
  if (!data || data.v !== 1) return []
  return Array.isArray(data.items) ? data.items : []
}
