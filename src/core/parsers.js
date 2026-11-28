/**
 * Parsers —— 把各种聊天记录导出物，归一化成统一的 message 流。
 *
 * 为什么需要这一层：微信 / QQ / 抖音 / 手工复制粘贴，每家导出的格式都不一样，
 * 而且同一家还有好几种（WeChatMsg 的 txt / csv / html，留痕的 json，PyWxDump 的 db）。
 * 如果让下游的"特征提取"直接面对这些格式，每加一个来源就要改一遍提取逻辑。
 *
 * 所以这里只做一件事：**任何输入 → `{ts, sender, text, kind}[]`**。
 * 下游永远只看见这一种形状。
 *
 * 三条硬规则：
 *   1. **认不出格式不抛异常**，返回 `{format:'unknown', messages:[]}`。
 *      用户手里的导出文件千奇百怪，抛异常等于告诉他"你的资料没用了"。
 *   2. **纯文本永远是兜底**。哪怕整个文件没有任何时间戳，也能按行切出对话——
 *      总比丢掉强。用户手动从微信复制粘贴是最常见的路径。
 *   3. **不猜发送者身份**。谁是我、谁是 ta，交给调用方传 `target` 判定，
 *      这里只忠实记录原文里的名字。猜错会把两个人的语气混成一个人。
 *
 * 零依赖，纯函数，可独立测试。
 *
 * @module deskpet-kit/core/parsers
 */

/** 支持的导出格式。`unknown` 表示没认出来，会回落到纯文本。 */
export const FORMAT = Object.freeze({
  WECHATMSG_TXT: 'wechatmsg-txt',
  WECHATMSG_CSV: 'wechatmsg-csv',
  WECHATMSG_HTML: 'wechatmsg-html',
  LIUHEN_JSON: 'liuhen-json',
  PLAINTEXT: 'plaintext',
  UNKNOWN: 'unknown',
})

/**
 * 一条归一化消息。
 * @typedef {{ts: number, sender: string, text: string, kind: 'text'|'image'|'system'}} Message
 */

// ── 时间戳 ──────────────────────────────────────────────────────

/**
 * 解析各种时间戳写法，返回毫秒。认不出返回 0（表示"未知时间"，不是"1970年"）。
 *
 * 为什么返回 0 而不是 NaN/抛错：下游要用它排序和算间隔，
 * 一个 0 只是排在最前，一个 NaN 会让整个排序变成随机。
 */
export function parseTime(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // 分界用 1e10，而不是 1e12 或 1e11。
    // 聊天记录里的时间戳只有两种现实形态：
    //   · 秒：10 位（1e9 秒 = 2001-09-09，1e10 秒 = 2286 年，现实 ~1.7e9 = 2024 年，都 ≤ 10 位）
    //   · 毫秒：13 位（现实 ~1.7e12 = 2024 年），或「前导 0 被吃掉」的 11~12 位异常毫秒
    //          （正常 13 位毫秒 0123456789012 → 12345678901，是 1970 年的毫秒）。
    // 所以 ≥1e10（11 位数起）按秒算就是 2286 年之后（未来，聊天记录里不存在），
    // 只可能是毫秒，一律原样保留；1e9~1e10 之间的 10 位数按秒 ×1000。
    // 原代码用 1e12 会把 11~12 位毫秒误当「秒×1000」→ 推到 2286/5138 年。
    return raw >= 1e10 ? raw : raw > 1e9 ? raw * 1000 : 0
  }
  const text = String(raw ?? '').trim()
  if (!text) return 0
  // 2024-01-15 20:30:45 / 2024/01/15 20:30 / 2024年1月15日 20:30
  const m = text.match(
    /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})[日]?\s*(?:(\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  )
  if (!m) return 0
  const [, y, mo, d, h, mi, sec] = m
  // 必须用本地时间构造，不能用 Date.UTC。
  //
  // 聊天记录里的「2026-11-19 20:14:03」是**发送者所在时区**的墙上时间，
  // 也就是本机时区的时间。用 Date.UTC 会把它当成 UTC 20:14，
  // 换算到东八区就成了次日 04:14 —— 算出来的「活跃时段」整整偏 8 小时，
  // 一个晚上聊天的人会被记成凌晨四点活跃（实测：输入 20:14 得到「4点」）。
  // 下游 rhythmStats() 用 getHours() 取本地小时，所以这里必须配套用本地。
  const t = new Date(
    Number(y), Number(mo) - 1, Number(d),
    Number(h ?? 0), Number(mi ?? 0), Number(sec ?? 0),
  ).getTime()
  return Number.isFinite(t) ? t : 0
}

// ── 消息清洗 ────────────────────────────────────────────────────

/** 系统提示行（撤回、拍一拍、进群）。这些不是 ta 说的话，进训练集只会污染语气。 */
const SYSTEM_LINE = /^(?:\[?图片\]?|\[?表情\]?|\[?语音\]?|\[?视频\]?|\[?文件\]?|\[?链接\]?|\[?动画表情\]?)$|撤回了一条消息|拍了拍|加入了群聊|邀请.*加入|领取了.*红包|以上是打招呼的内容|——以上是.*——/i

/**
 * 判断一行是不是系统提示。
 * 注意：`[图片]` 这类占位符本身还是有信息量的（ta 爱发表情包），
 * 但它是 kind:'image' 而不是文本，不能混进"说话方式"的样本里。
 */
export function classifyLine(text) {
  const t = String(text ?? '').trim()
  if (!t) return 'empty'
  if (/^\[图片\]$|^\[图片\]\s/.test(t) || /^\[动画表情\]$/.test(t)) return 'image'
  if (SYSTEM_LINE.test(t)) return 'system'
  return 'text'
}

// ── 各格式解析 ──────────────────────────────────────────────────

/**
 * WeChatMsg 的 txt 导出。典型形状：
 *
 *   2024-01-15 20:30:45 张三
 *   今天好累啊
 *
 *   2024-01-15 20:31:02 我
 *   怎么了？
 *
 * 关键点：**头行和正文是分开的**，一条消息可能跨多行（用户真的会发多行）。
 * 所以不能按行当消息，必须按"时间戳开头的行"切块。
 */
export function parseWechatMsgTxt(text, opts = {}) {
  const lines = String(text ?? '').split(/\r?\n/)
  const head = /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?)\s+(.+?)\s*$/
  const messages = []
  let current = null

  const flush = () => {
    if (!current) return
    const body = current.body.join('\n').trim()
    if (body) messages.push({ ts: current.ts, sender: current.sender, text: body, kind: 'text' })
    current = null
  }

  for (const line of lines) {
    const m = line.match(head)
    if (m) {
      flush()
      current = { ts: parseTime(m[1]), sender: m[2].trim(), body: [] }
    } else if (current) {
      current.body.push(line)
    }
    // 头行之前的孤儿行直接丢弃：那是导出工具的页眉
  }
  flush()
  return messages
}

/**
 * CSV 导出。列名各家不同，所以按**表头名字**找列，不按位置。
 * 找不到时间/发送者/内容三列就返回空，交给调用方回落。
 */
export function parseCsv(text) {
  const rows = parseCsvRows(String(text ?? ''))
  if (rows.length < 2) return []
  const header = rows[0].map((h) => h.trim().toLowerCase())
  const find = (...names) => header.findIndex((h) => names.some((n) => h.includes(n)))
  const ti = find('time', '时间', 'date', '日期')
  const si = find('sender', '发送', '昵称', 'nickname', 'talker', 'from')
  const ci = find('content', '内容', 'message', '消息', 'text', 'strcontent')
  if (ti < 0 || ci < 0) return []
  const messages = []
  for (const row of rows.slice(1)) {
    const content = String(row[ci] ?? '').trim()
    if (!content) continue
    const kind = classifyLine(content)
    if (kind === 'system' || kind === 'empty') continue
    messages.push({
      ts: parseTime(row[ti]),
      sender: si >= 0 ? String(row[si] ?? '').trim() : '',
      text: content,
      kind: kind === 'image' ? 'image' : 'text',
    })
  }
  return messages
}

/** 极简 CSV 行切分，支持双引号包裹与转义引号。不引入依赖。 */
function parseCsvRows(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ }
        else quoted = false
      } else cell += ch
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell); cell = ''
    } else if (ch === '\n') {
      row.push(cell); cell = ''
      if (row.some((c) => c.trim())) rows.push(row)
      row = []
    } else if (ch !== '\r') {
      cell += ch
    }
  }
  row.push(cell)
  if (row.some((c) => c.trim())) rows.push(row)
  return rows
}

/**
 * HTML 导出。不引 DOM 库，只用正则抠出微信网页版那种气泡结构。
 * 抠不出来就交给纯文本兜底——HTML 里的文本量通常比标签多得多。
 */
export function parseHtml(text) {
  const html = String(text ?? '')
  const messages = []
  // WeChatMsg html：<div class="message ..."><div class="time">...</div><div class="sender">...</div><div class="content">...</div>
  const block = /<div[^>]*class="[^"]*message[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?=<div[^>]*class="[^"]*message|<$)/gi
  let m
  while ((m = block.exec(html))) {
    const inner = m[1]
    const time = inner.match(/class="[^"]*time[^"]*"[^>]*>([^<]+)</i)?.[1] ?? ''
    const sender = inner.match(/class="[^"]*sender[^"]*"[^>]*>([^<]+)</i)?.[1] ?? ''
    const content = inner.match(/class="[^"]*content[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? ''
    const body = stripTags(content).trim()
    if (!body) continue
    const kind = classifyLine(body)
    if (kind === 'system' || kind === 'empty') continue
    messages.push({ ts: parseTime(time), sender: sender.trim(), text: body, kind: kind === 'image' ? 'image' : 'text' })
  }
  if (messages.length) return messages
  // 抠不到结构就退化成纯文本
  return parsePlaintext(stripTags(html))
}

function stripTags(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
}

/**
 * 留痕等工具的 JSON 导出。字段名各异，所以做**惰性字段嗅探**：
 * 一条记录里只要有时间/发送者/内容三个语义字段就认。
 */
export function parseJson(raw) {
  let data
  try { data = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return [] }
  const list = Array.isArray(data) ? data
    : Array.isArray(data?.messages) ? data.messages
    : Array.isArray(data?.data) ? data.data
    : Array.isArray(data?.list) ? data.list
    : []
  const messages = []
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const ts = parseTime(row.timestamp ?? row.time ?? row.createTime ?? row.CreateTime ?? row.StrTime ?? row.date)
    const sender = String(row.sender ?? row.talker ?? row.nickname ?? row.senderName ?? row.FromUserName ?? row.from ?? '').trim()
    const content = String(row.content ?? row.text ?? row.message ?? row.StrContent ?? row.msg ?? '').trim()
    if (!content) continue
    const kind = classifyLine(content)
    if (kind === 'system' || kind === 'empty') continue
    messages.push({ ts, sender, text: content, kind: kind === 'image' ? 'image' : 'text' })
  }
  return messages
}

/**
 * 纯文本兜底：用户从微信里手动复制粘贴的对话。
 *
 * 两种常见形状都要认：
 *   A) 「张三 20:30」换行「内容」   ← 微信复制出来就是这个
 *   B) 「张三：内容」单行           ← 手打或者别的工具
 *
 * A 的好处是有时间，B 的好处是 sender 明确。都不完美，但都能用。
 */
export function parsePlaintext(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const messages = []

  // 形状 B：sender：content
  const colonCount = lines.filter((l) => /^[^\s：:]{1,20}[：:]\s*\S/.test(l.trim())).length
  const nonEmpty = lines.filter((l) => l.trim()).length
  if (nonEmpty > 0 && colonCount / nonEmpty > 0.5) {
    for (const line of lines) {
      const m = line.trim().match(/^([^\s：:]{1,20})[：:]\s*(.+)$/)
      if (!m) continue
      const kind = classifyLine(m[2])
      if (kind === 'system' || kind === 'empty') continue
      messages.push({ ts: 0, sender: m[1].trim(), text: m[2].trim(), kind: kind === 'image' ? 'image' : 'text' })
    }
    if (messages.length) return messages
  }

  // 形状 A：sender + 时间 单独一行，下一行起是内容
  const head = /^(.{1,30}?)\s+(\d{1,2}:\d{2}(?::\d{2})?|\d{4}[-/]\d{1,2}[-/]\d{1,2}.*)$/
  let current = null
  const flush = () => {
    if (!current) return
    const body = current.body.join('\n').trim()
    if (body) {
      const kind = classifyLine(body)
      if (kind !== 'system' && kind !== 'empty') {
        messages.push({ ts: current.ts, sender: current.sender, text: body, kind: kind === 'image' ? 'image' : 'text' })
      }
    }
    current = null
  }
  for (const line of lines) {
    const m = line.trim().match(head)
    if (m) {
      flush()
      current = { ts: parseTime(m[2]), sender: m[1].trim(), body: [] }
    } else if (current) {
      current.body.push(line)
    }
  }
  flush()
  return messages
}

// ── 入口 ────────────────────────────────────────────────────────

/**
 * 自动判定格式并解析。
 *
 * 判定顺序是**从最具体到最兜底**：先看扩展名/首字符的强特征，
 * 都不中才落纯文本。绝不因为"没认出来"就返回空——那等于丢资料。
 *
 * @param {string} raw 文件内容
 * @param {{filename?: string}} [opts]
 * @returns {{format: string, messages: Message[]}}
 */
export function parseChatLog(raw, opts = {}) {
  const text = String(raw ?? '')
  const ext = String(opts.filename ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  const trimmed = text.trimStart()

  if (ext === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const messages = parseJson(text)
    if (messages.length) return { format: FORMAT.LIUHEN_JSON, messages }
  }
  if (ext === 'html' || ext === 'htm' || /^\s*<(!doctype|html)/i.test(trimmed)) {
    const messages = parseHtml(text)
    if (messages.length) return { format: FORMAT.WECHATMSG_HTML, messages }
  }
  if (ext === 'csv' || (trimmed.includes(',') && trimmed.split('\n')[0].includes(','))) {
    const messages = parseCsv(text)
    if (messages.length) return { format: FORMAT.WECHATMSG_CSV, messages }
  }
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}/m.test(text)) {
    const messages = parseWechatMsgTxt(text)
    if (messages.length) return { format: FORMAT.WECHATMSG_TXT, messages }
  }

  const messages = parsePlaintext(text)
  return { format: messages.length ? FORMAT.PLAINTEXT : FORMAT.UNKNOWN, messages }
}

/**
 * 按 target 名字把消息分成"ta 说的"和"我说的"。
 *
 * **必须显式给 target。** 猜不出谁是谁时宁可全部当成"未区分"，
 * 也不要把两个人的话混在一起——那会造出一个谁都不像的中间人格。
 */
export function splitBySender(messages, target, selfLabels = ['我', '自己', 'me', 'Me']) {
  const wanted = String(target ?? '').trim()
  const theirs = []
  const mine = []
  const unclear = []
  for (const m of messages) {
    const s = m.sender.trim()
    if (!s) { unclear.push(m); continue }
    if (wanted && (s === wanted || s.includes(wanted) || wanted.includes(s))) theirs.push(m)
    else if (selfLabels.some((l) => s === l || s.toLowerCase() === l.toLowerCase())) mine.push(m)
    else unclear.push(m)
  }
  return { theirs, mine, unclear }
}

/**
 * 从一段对话里提取"ta 的说话方式"的可量化特征。
 *
 * 这不是给模型看的 summary，是**统计事实**——模型会美化，统计不会。
 * 这些数字直接喂给 profile.voice，比让模型读聊天记录再描述更准。
 */
export function voiceStats(messages) {
  const texts = messages.filter((m) => m.kind === 'text').map((m) => m.text.trim()).filter(Boolean)
  if (!texts.length) {
    return { count: 0, avgLength: 0, shortRatio: 0, questionRatio: 0, emojiRatio: 0, exclaimRatio: 0, ellipsisRatio: 0, periodRatio: 0 }
  }
  const lengths = texts.map((t) => t.length)
  const avgLength = lengths.reduce((a, b) => a + b, 0) / lengths.length
  const ratio = (re) => texts.filter((t) => re.test(t)).length / texts.length
  return {
    count: texts.length,
    avgLength: Math.round(avgLength * 10) / 10,
    /** 短句率：<=10 字的比例。微信里高短句率 = 连发多条而不是长段落。 */
    shortRatio: Math.round(ratio(/^[\s\S]{0,10}$/) * 100) / 100,
    questionRatio: Math.round(ratio(/[?？]\s*$/) * 100) / 100,
    emojiRatio: Math.round(ratio(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u) * 100) / 100,
    exclaimRatio: Math.round(ratio(/[!！]/) * 100) / 100,
    ellipsisRatio: Math.round(ratio(/\.{3,}|。{3,}|…/) * 100) / 100,
    /** 句号率：微信里发短句还打句号的人，通常语气偏正式或年纪偏大。 */
    periodRatio: Math.round(ratio(/。/) * 100) / 100,
  }
}

/**
 * 挑出最能代表 ta 语气的原话样本。
 *
 * 挑选标准（都是可解释的，不是玄学）：
 *   - 有口头禅的优先（跟 context 里高频 n-gram 重合）
 *   - 长度 4~30 字（太短没有语气，太长不像微信）
 *   - 去重
 */
export function pickSamples(messages, limit = 8) {
  const texts = messages
    .filter((m) => m.kind === 'text')
    .map((m) => m.text.trim().replace(/\s+/g, ' '))
    .filter((t) => t.length >= 4 && t.length <= 30)
  const seen = new Set()
  const out = []
  for (const t of texts) {
    if (seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= limit) break
  }
  return out
}

/**
 * 找出高频短语（口癖候选）。
 *
 * 用 2~4 字的 n-gram 频次找，但**必须跨多条消息出现**才算口癖——
 * 同一条消息里重复的词是内容，不是习惯。
 */
/**
 * 单字里最常见的虚词。这些不是口癖，是语言本身。
 *
 * 为什么必须列出来：把 n-gram 起点降到 1 之后（为了抓到「害」这种单字口癖），
 * 实测 40 条消息里排前面的全是「算」「了」「我」「不」「困」——
 * 它们是句子结构，不是这个人的特征。不滤掉的话，
 * 一个说话毫无特点的人也会被总结出一堆"口癖"。
 */
const SINGLE_CHAR_NOISE = new Set([
  '的', '了', '我', '你', '他', '她', '它', '是', '在', '有', '和', '就', '都', '也', '还',
  '不', '没', '要', '会', '能', '这', '那', '个', '上', '下', '去', '来', '说', '算',
  '一', '二', '三', '好', '得', '着', '过', '把', '被', '让', '给', '对', '从', '到',
  '啊', '吧', '呢', '吗', '呀', '哦', '嗯', '哈', '么', '嘛',
])

export function findCatchphrases(messages, { minCount = 3, limit = 8 } = {}) {
  // 先按内容去重：同一条消息被发了很多次（复制的段子、粘贴的公告），
  // 算 8 次出现是假证据。口癖是一个人稳定的用词，不是复读。
  const texts = [...new Set(messages.filter((m) => m.kind === 'text').map((m) => m.text.trim()).filter(Boolean))]
  if (texts.length < minCount) return []
  // 消息少的时候，要求"出现 3 次"太严——只有 5 条消息也要求 3 次，
  // 等于永远抓不到。按比例放宽，但至少 2 次（1 次不是习惯）。
  const threshold = Math.max(2, Math.min(minCount, Math.ceil(texts.length / 10)))
  const counts = new Map()
  const docs = new Map() // 出现过的消息条数
  const edge = new Map() // 出现在句首或句尾的条数
  for (const t of texts) {
    const seenInMsg = new Set()
    const edgeInMsg = new Set() // 句首句尾按「消息」去重，和 docs 同口径
    // 从 1 开始：单字口癖（"害""嗯""哦"）在微信里极常见，
    // 起点写 2 会一个都找不到。中文单字是能独立成词的，英文不行，
    // 所以过滤条件要按中文来设，而不是照搬英文 n-gram 的习惯。
    for (let n = 1; n <= 4; n++) {
      for (let i = 0; i + n <= t.length; i++) {
        const gram = t.slice(i, i + n)
        // 口癖是「说得出来的词」，不是带空格的片段。
        // 不过滤的话「害 算了」会把 '害 '（带尾空格）当成口癖找出来。
        if (/[\s，。！？、,.!?~…]/.test(gram)) continue
        // 单字只认汉字，且必须不是虚词。
        // 英文单字母、数字都是噪声；「了」「我」「算」「不」是语法结构不是特征。
        if (n === 1 && (!/[\u4e00-\u9fff]/.test(gram) || SINGLE_CHAR_NOISE.has(gram))) continue
        counts.set(gram, (counts.get(gram) ?? 0) + 1)
        // edge 和 docs 一样按消息去重：同一条消息里句首句尾各出现一次，
        // 不该算成「两句」的证据。否则 edge/docs 会 >1，排序权重被夸大。
        if (i === 0 || i + n === t.length) {
          if (!edgeInMsg.has(gram)) { edgeInMsg.add(gram); edge.set(gram, (edge.get(gram) ?? 0) + 1) }
        }
        if (!seenInMsg.has(gram)) { seenInMsg.add(gram); docs.set(gram, (docs.get(gram) ?? 0) + 1) }
      }
    }
  }
  const candidates = [...docs.entries()]
    // 至少出现在 3 条不同消息里，且总频次够
    .filter(([gram, d]) => d >= threshold && (counts.get(gram) ?? 0) >= threshold && !/^(.+)\1+$/.test(gram))

  // 去掉「同一个词切出来的碎片」。
  //
  // 子串枚举会把「我先睡了」同时产出为「我先睡了 / 我先睡 / 先睡了 / 先睡 / 睡了」，
  // 这些不是五个口癖，是同一个口癖的五种长度。不合并的话，
  // 8 个名额会被一个词占满，真正不同的口头禅全被挤掉（实测：导入 10 条聊天记录，
  // 抽出的 8 条里有 7 条是「我先睡了」的碎片）。
  //
  // 判据：如果更长的形式出现在**至少同样多的消息**里，
  // 那么短形式的每一次出现都被长形式解释了，它只是碎片。
  // 反过来，若短形式明显更常见（「算了」出现在 10 条，而「真的算了」只有 2 条），
  // 短形式本身就是一个独立的习惯，要留着。
  const kept = []
  for (const [gram] of [...candidates].sort((a, b) => b[0].length - a[0].length || b[1] - a[1])) {
    const covered = kept.some(([longer, longerDocs]) => longer.includes(gram) && longerDocs >= (docs.get(gram) ?? 0))
    if (!covered) kept.push([gram, docs.get(gram) ?? 0])
  }

  return kept
    // 排序：**先看出现在句首句尾的比例**，再看待条数。
    // 为什么：句中的高频短语通常是话题内容（"今天真的累"），
    // 而口癖是一个人挂在句子两端的口头禅（"害""行吧"）。
    .sort((a, b) => {
      const edgeA = (edge.get(a[0]) ?? 0) / a[1]
      const edgeB = (edge.get(b[0]) ?? 0) / b[1]
      return edgeB - edgeA || b[1] - a[1] || b[0].length - a[0].length
    })
    .slice(0, limit)
    .map(([gram]) => gram)
}

/**
 * 统计对话的时间节奏：ta 通常在哪些时段活跃。
 *
 * 这个信息对"像一个真人"很关键——半夜三点秒回的人，
 * 白天也秒回就不像了。
 */
export function rhythmStats(messages) {
  const hours = new Array(24).fill(0)
  let known = 0
  for (const m of messages) {
    if (!m.ts) continue
    const h = new Date(m.ts).getHours()
    hours[h]++
    known++
  }
  if (!known) return { known: 0, activeHours: '', peakHour: null, hours }
  const peak = hours.indexOf(Math.max(...hours))
  // 找出贡献了 60% 消息的那几个时段
  const total = hours.reduce((a, b) => a + b, 0)
  const sorted = hours.map((c, h) => ({ h, c })).sort((a, b) => b.c - a.c)
  const picked = []
  let acc = 0
  for (const { h, c } of sorted) {
    picked.push(h)
    acc += c
    if (acc / total >= 0.6 || picked.length >= 6) break
  }
  picked.sort((a, b) => a - b)
  return {
    known,
    peakHour: peak,
    activeHours: picked.map((h) => `${h}点`).join('、'),
    hours,
  }
}
