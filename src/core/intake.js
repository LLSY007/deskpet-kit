/**
 * Intake —— 访谈式录入：把用户记得的东西，变成一份 profile。
 *
 * 为什么是访谈而不是表单（这个决定来自用户 m00889 的原话
 * "让用户填入他收集的关于他的这个朋友的信息"）：
 *   - 表单问「依恋类型：□安全 □焦虑 □回避」——大多数人不知道自己在选什么，
 *     会随便选，或者照着 MBTI 那种流行心理学填，结果是一份通用人格。
 *   - 访谈问「上次你们闹别扭，ta 是怎么反应？」——用户答的是**具体发生过的事**，
 *     这些事本身就是行为证据，能直接翻译成 profile 字段。
 * 一句话：**问事件，不问标签。** 标签由我们从事件里推。
 *
 * 三条设计约束：
 *   1. **信息密度排序。** 第一题问示例对话——它一题就能决定语气准不准。
 *      用户只答三题就走，拿到的 profile 也该能用。
 *   2. **每题都能跳。** 这里是凭记忆写字，逼太紧会劝退。跳过就是 `[信息不足]`。
 *   3. **确定性优先。** 能从答案直接抠出来的字段（名字、城市、口头禅）
 *      用纯函数解析，不交给模型——模型会顺手美化。
 *
 * 零依赖，纯函数，可独立测试。
 *
 * @module deskpet-kit/core/intake
 */

import { emptyProfile, slugify, ROLE, ATTACHMENT } from './profile.js'

/**
 * 问题序列。**按信息密度排序**，不是按 profile 字段顺序。
 *
 * `parses` 说明这题能不能纯函数解析（能的话就不必再走模型）。
 * `weight` 用于估算"答完这些够不够用"。
 */
export const QUESTIONS = Object.freeze([
  {
    id: 'name',
    field: 'identity.name',
    weight: 3,
    required: true,
    ask: '这个人，你怎么称呼？',
    hint: '昵称、备注名、外号都行。不用真名。',
    parses: 'literal',
  },
  {
    id: 'samples',
    field: 'voice.samples',
    weight: 5,
    required: false,
    ask: '还记得 ta 具体说过的话吗？两三句就够，原话最好。',
    hint: '比如那种你一看就知道是 ta 才会说的话。这一题最有用，尽量别跳。',
    parses: 'lines',
  },
  {
    id: 'voice',
    field: 'voice.catchphrases',
    weight: 4,
    required: false,
    ask: 'ta 有什么口头禅？或者打字上的习惯——爱用什么语气词、标点、emoji？',
    hint: '比如"害"、"行吧"、从来不打句号、句尾爱加"啊"。',
    parses: 'list',
  },
  {
    id: 'summary',
    field: 'identity.summary',
    weight: 3,
    required: false,
    ask: '用一句话说说 ta 是谁？',
    hint: '你们怎么认识的、ta 是做什么的、在哪个城市，想到什么说什么。',
    parses: 'literal',
  },
  {
    id: 'role',
    field: 'identity.role',
    weight: 2,
    required: false,
    ask: '你们是什么关系？认识多久了？',
    hint: '朋友 / 恋人 / 家人 / 同事，以及大概多久。',
    parses: 'role',
  },
  {
    id: 'conflict',
    field: 'relationship.conflict',
    weight: 4,
    required: false,
    ask: '上一次你们闹别扭，是因为什么？ta 当时是什么反应？后来怎么和好的？',
    hint: '这一题问的是具体发生过的事，越具体越好。冷战多久也可以说。',
    parses: 'conflict',
  },
  {
    id: 'emotion',
    field: 'emotion',
    weight: 4,
    required: false,
    ask: 'ta 高兴、难过、生气的时候分别是什么样？',
    hint: '会说出来，还是会憋着？会找人，还是会消失一阵？',
    parses: 'emotion',
  },
  {
    id: 'rhythm',
    field: 'relationship.rhythm',
    weight: 3,
    required: false,
    ask: '你们平时联系的节奏是怎样的？',
    hint: '多久聊一次、谁更主动、ta 回消息快不快、一般几点还醒着。',
    parses: 'rhythm',
  },
  {
    id: 'boundaries',
    field: 'relationship.boundaries',
    weight: 3,
    required: false,
    ask: '有什么是 ta 不能接受的？或者不太愿意聊的话题？',
    hint: '这条很重要——它决定了 ta 会不会在某个时刻突然沉默。',
    parses: 'list',
  },
  {
    id: 'triggers',
    field: 'emotion.triggers',
    weight: 2,
    required: false,
    ask: '什么事会让 ta 突然变脸，或者情绪一下子就不一样了？',
    hint: '比如被放鸽子、被拿来比较、说起某个人的时候。',
    parses: 'list',
  },
])

/**
 * 答完这些权重就算"够用"。
 *
 * 8 = name(3) + samples(5)。这个下限是刻意的：只要知道"叫什么"和
 * "ta 具体怎么说话"，就能跑起来一个勉强像的分身；其余字段决定像不像，
 * 但不决定有没有。把下限设高会让人以为非填不可，反而劝退。
 */
export const USABLE_WEIGHT = 8

/** 换算成 0-1 的完成度，用于 UI 显示。 */
export function completeness(answers) {
  const total = QUESTIONS.reduce((sum, q) => sum + q.weight, 0)
  const got = QUESTIONS.reduce((sum, q) => {
    const value = answers?.[q.id]
    if (!hasContent(value)) return sum
    return sum + q.weight
  }, 0)
  return { got, total, ratio: total ? got / total : 0, usable: got >= USABLE_WEIGHT }
}

function hasContent(value) {
  if (value == null) return false
  if (Array.isArray(value)) return value.some((v) => String(v ?? '').trim())
  if (typeof value === 'object') return Object.values(value).some(hasContent)
  return String(value).trim().length > 0
}

/**
 * 下一个该问的问题。已答过的跳过；全答完返回 null。
 *
 * @param {Record<string, unknown>} answers 到目前为止的答案，键是 question.id
 */
export function nextQuestion(answers = {}) {
  for (const q of QUESTIONS) {
    if (q.required && !hasContent(answers[q.id])) return q
  }
  for (const q of QUESTIONS) {
    if (!hasContent(answers[q.id])) return q
  }
  return null
}

/**
 * 把一轮答案**确定性**地塞进 profile 里能直接塞的部分。
 *
 * 只做不需要理解语义的字段。需要理解的（比如"上次闹别扭"→冲突模式）
 * 交给 `extractInstruction()` 让模型抽，因为纯函数抠不出来。
 *
 * 返回新的 profile，不改入参。
 */
export function applyDeterministic(profile, answers = {}) {
  const next = emptyProfile(profile ?? {})

  const name = firstText(answers.name)
  if (name) {
    next.identity.name = name
    if (!next.id) next.id = slugify(name)
  }

  const summary = firstText(answers.summary)
  if (summary) next.identity.summary = summary

  const samples = toLines(answers.samples)
  if (samples.length) next.voice.samples = samples

  const voiceParts = toLines(answers.voice)
  if (voiceParts.length) {
    const { catchphrases, particles } = splitVoice(voiceParts)
    if (catchphrases.length) next.voice.catchphrases = catchphrases
    if (particles.length) next.voice.particles = particles
  }

  const bounds = toLines(answers.boundaries)
  if (bounds.length) next.relationship.boundaries.unacceptable = bounds

  const triggers = toLines(answers.triggers)
  if (triggers.length) next.emotion.triggers = triggers

  const roleText = firstText(answers.role)
  if (roleText) {
    const role = detectRole(roleText)
    if (role) next.identity.role = role
    const since = detectSince(roleText)
    if (since) next.identity.since = since
  }

  const rhythmText = firstText(answers.rhythm)
  if (rhythmText) {
    const r = next.relationship.rhythm
    // 注意「回得挺慢」：得、挺、很、比较 这几层副词都要能吃进正则，
    // 少一个就会漏掉最常见的口语说法（第一版就漏了「挺」）。
    const speed = /回[得地的]?(?:很|挺|比较|特别|超)?快|秒回/.test(rhythmText)
      ? '快，基本是秒回'
      : /回[得地的]?(?:很|挺|比较|特别|超)?慢|半天|很久才|不怎么看手机/.test(rhythmText)
        ? '慢，常常隔一阵才回'
        : ''
    if (speed) r.replySpeed = speed
    const hours = /凌晨|半夜|夜里|深夜|(\d{1,2})\s*点后/.exec(rhythmText)
    if (hours) r.activeHours = hours[0]
    if (/我(更|比较)?主动/.test(rhythmText)) r.initiative = 'me'
    else if (/ta(更|比较)?主动|都是ta/.test(rhythmText)) r.initiative = 'them'
  }

  next.meta.updatedAt = Date.now()
  return next
}

/** 第一个非空文本。 */
function firstText(value) {
  if (Array.isArray(value)) {
    for (const v of value) {
      const t = String(v ?? '').trim()
      if (t) return t
    }
    return ''
  }
  return String(value ?? '').trim()
}

/** 多行或多值 → 去空的字符串数组。 */
function toLines(value) {
  if (Array.isArray(value)) {
    return value.map((v) => String(v ?? '').trim()).filter(Boolean)
  }
  const text = String(value ?? '').trim()
  if (!text) return []
  return text
    .split(/\n|[；;]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 口头禅题的答案里，混着口头禅和语气词。分开它们。
 *
 * 判据：语气词是单个字且落在常见集合里；其余当口头禅。
 * 不做过度切分——用户写"害 行吧"这种带空格的，空格就是分隔符。
 */
function splitVoice(lines) {
  const PARTICLES = new Set([
    '啊', '哦', '嗯', '诶', '唉', '呀', '嘛', '咯', '啦', '哈', '嘿', '呃', '唔', '喔',
  ])
  const catchphrases = []
  const particles = []
  for (const raw of lines) {
    for (const piece of raw.split(/[\s、,，]+/)) {
      const token = piece.replace(/^["'「『]|["'」』]$/g, '').trim()
      if (!token) continue
      if (token.length === 1 && PARTICLES.has(token)) {
        if (!particles.includes(token)) particles.push(token)
      } else if (/^[^\u4e00-\u9fa5A-Za-z0-9]+$/.test(token)) {
        // 纯标点/emoji 不算口头禅，跳过
        continue
      } else if (!catchphrases.includes(token)) {
        catchphrases.push(token)
      }
    }
  }
  return { catchphrases, particles }
}

function detectRole(text) {
  if (/恋人|对象|男朋友|女朋友|老公|老婆|在一起|谈恋爱/.test(text)) return ROLE.LOVER
  if (/家人|爸|妈|哥|姐|弟|妹|父母|亲人/.test(text)) return ROLE.FAMILY
  if (/同事|老板|领导|搭档|合作/.test(text)) return ROLE.COLLEAGUE
  if (/老师|导师|前辈|学长|学姐|师父/.test(text)) return ROLE.MENTOR
  if (/朋友|同学|发小|闺蜜|兄弟/.test(text)) return ROLE.FRIEND
  return ''
}

/**
 * 中文数字 → 阿拉伯数字。只处理 0-99，够用了。
 *
 * 为什么必须有：用户口述时几乎不会敲 "8 年"，
 * 而是"八年""十几个年头""两年多"。只认 digit 的正则会漏掉绝大多数真实回答。
 */
const CN_DIGITS = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
  五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

function cnToNumber(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw)
  if (raw === '十') return 10
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(raw)
  if (m) {
    const tens = m[1] ? CN_DIGITS[m[1]] : 1
    const ones = m[2] ? CN_DIGITS[m[2]] : 0
    return tens * 10 + ones
  }
  if (raw.length === 1 && raw in CN_DIGITS) return CN_DIGITS[raw]
  return null
}

function detectSince(text) {
  // 「认识八年」「在一起两年多」「十二年」
  const cn = /([零〇一二两三四五六七八九十]{1,3})\s*年/.exec(text)
  if (cn) {
    const n = cnToNumber(cn[1])
    if (n != null) return `${n} 年`
  }
  const digit = /(\d+)\s*年/.exec(text)
  if (digit) return `${digit[1]} 年`

  const cnMonth = /([零〇一二两三四五六七八九十]{1,3}|\d+)\s*个?月/.exec(text)
  if (cnMonth) {
    const n = cnToNumber(cnMonth[1])
    if (n != null) return `${n} 个月`
  }
  if (/从小|发小|幼儿园|小学|穿开裆裤/.test(text)) return '很久'
  return ''
}

/**
 * 让模型抽取结构化字段的指令。**只在需要语义理解的题上用**。
 *
 * 关键约束写在指令里，因为模型最容易犯的三个错：
 *   1. 把用户的话改写得更好听（美化）
 *   2. 补全用户没说的细节（编造）
 *   3. 输出标签而不是行为（"闷骚"）
 */
export function extractInstruction(answers = {}) {
  const provided = QUESTIONS.filter((q) => hasContent(answers[q.id]))
    .map((q) => `【${q.ask}】\n${flatten(answers[q.id])}`)
    .join('\n\n')

  return [
    '你在帮一个人整理他关于某位真实朋友的记忆。下面是他的逐条回答。',
    '',
    provided || '（没有回答）',
    '',
    '请把这些回答整理成 JSON，只输出 JSON，不要解释。字段如下，没有提到的字段留空字符串或空数组：',
    '{',
    '  "identity": {"summary":"","age":"","occupation":"","city":"","mbti":"","zodiac":"","howMet":""},',
    '  "voice": {"punctuation":"","emoji":"","notes":""},',
    '  "emotion": {"attachment":"","loveLanguage":[],"whenHappy":"","whenSad":"","whenAngry":"","whenJealous":""},',
    '  "relationship": {"notes":"","conflict":{"trigger":"","reaction":"","coldWar":"","reconcile":""}}',
    '}',
    '',
    '规则（违反任何一条都会让这份资料变得没用）：',
    '1. **不要美化。** 用户说有缺点就保留缺点，不要改成"虽然...但..."的句式。',
    '2. **不要补全。** 用户没说的，留空。宁可空着也不要写一个听起来合理的答案。',
    '3. **写行为，不写标签。** "嘴硬"要写成"嘴上说没事、过两小时自己来找你说话"。',
    '4. attachment 只能是 secure / anxious / avoidant / disorganized 之一，判断不了就留空。',
    '5. 用户用的是口语，保留他的措辞，不要转成书面语。',
  ].join('\n')
}

function flatten(value) {
  if (Array.isArray(value)) return value.map((v) => String(v ?? '')).filter(Boolean).join('\n')
  if (value && typeof value === 'object') return JSON.stringify(value)
  return String(value ?? '')
}

/**
 * 把模型的抽取结果并进 profile。
 *
 * **只填空字段，不覆盖已有值。** 理由：确定性解析出来的东西（用户原话里的口头禅）
 * 一定比模型转述的更可信；让模型覆盖它等于把真话换成转述。
 */
export function mergeExtraction(profile, extracted) {
  const next = emptyProfile(profile ?? {})
  if (!extracted || typeof extracted !== 'object') return next

  fill(next.identity, pickObject(extracted.identity))
  fill(next.voice, pickObject(extracted.voice))
  fill(next.emotion, pickObject(extracted.emotion))
  fill(next.relationship, pickObject(extracted.relationship), {
    // relationship 里有嵌套对象，要递归
    conflict: (target, source) => fill(target, pickObject(source)),
  })

  next.meta.updatedAt = Date.now()
  return next
}

function pickObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/**
 * 只填空。嵌套对象递归，数组非空且目标为空才写入。
 * `handlers` 给需要特殊处理的键留口子。
 */
function fill(target, source, handlers = {}) {
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && !value.trim()) continue
    if (Array.isArray(value) && value.length === 0) continue
    if (!(key in target)) continue

    if (handlers[key]) {
      handlers[key](target[key], value)
      continue
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (target[key] && typeof target[key] === 'object') fill(target[key], value)
      continue
    }
    if (typeof target[key] === 'string' && target[key].trim()) continue
    if (Array.isArray(target[key]) && target[key].length) continue
    target[key] = value
  }
}

/** 依恋类型的中文答案 → 枚举。用在模型没抽对、但用户明说了的场合。 */
export function normalizeAttachment(text) {
  const value = String(text ?? '')
  if (!value) return ''
  if (/安全/.test(value)) return ATTACHMENT.SECURE
  if (/焦虑|黏人|粘人|害怕被抛弃/.test(value)) return ATTACHMENT.ANXIOUS
  if (/回避|爱消失|需要空间|不粘/.test(value)) return ATTACHMENT.AVOIDANT
  if (/混乱|忽冷忽热/.test(value)) return ATTACHMENT.DISORGANIZED
  return ''
}
