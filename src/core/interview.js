/**
 * Interview —— 让**朋友本人**填的那套问题。
 *
 * 和 intake.js 的区别不是格式，是**谁在回答**：
 *
 *   intake.js    用户回忆这个人  → 第三人称，靠记忆，会美化也会记错
 *   interview.js 朋友本人回答自己 → 第一人称，准确但要他愿意配合
 *
 * 这个区别决定了每一题怎么问、以及答案可信在哪：
 *
 *   | 维度 | 本人自述 | 旁人回忆 |
 *   |---|---|---|
 *   | 价值观、底线、在意什么 | 准，只有本人才知道 | 常常猜错 |
 *   | 口头禅、打字习惯 | **不准**，人听不见自己 | 准，别人反而更清楚 |
 *   | 生气时的反应 | 常被低估（觉得自己没那么大脾气） | 准，但可能有怨气 |
 *
 * 所以这套题刻意**不问口头禅**——问了得到的是一份理想自我描述。
 * 要语气，去问旁人，或者从聊天记录里统计（parsers.js 干这个）。
 *
 * 另一件事：这是三条渠道里**唯一能正当拿到 consent: 'granted' 的**。
 * 用户自己回忆出来的档案，授权状态永远是 unknown；
 * 朋友本人填的，授权是真的。
 *
 * 零依赖，纯函数，可独立测试。
 *
 * @module deskpet-kit/core/interview
 */

/**
 * 自述题。设计约束和 intake 一致——问事件不问标签——但多一条：
 *
 *   **每题的措辞必须是"能直接念给朋友听、不冒犯人"的。**
 *   这些字会出现在一个真实的人面前。写得像心理测评或者像审讯，
 *   对方就不填了，或者填假话。所以全部用平常说话的口气。
 */
export const INTERVIEW_QUESTIONS = Object.freeze([
  {
    id: 'name',
    field: 'identity.name',
    weight: 2,
    required: true,
    ask: '你想让 ta 怎么称呼你？',
    hint: '随便一个名字、昵称、网名都行。',
    privacy: 'low',
  },
  {
    id: 'selfIntro',
    field: 'identity.summary',
    weight: 3,
    required: false,
    ask: '用一句话介绍你自己，你会怎么说？',
    hint: '不用谦虚，也不用完整。想到什么说什么。',
    privacy: 'low',
  },
  {
    id: 'values',
    field: 'emotion.values',
    weight: 5,
    required: false,
    ask: '有什么事是你特别在意的？别人踩了你会真的不舒服的那种。',
    hint: '比如"答应的事做不到"、"拿我跟别人比"、"当众开玩笑"。',
    privacy: 'medium',
  },
  {
    id: 'whenAngry',
    field: 'emotion.whenAngry',
    weight: 5,
    required: false,
    ask: '你真的生气的时候，一般会怎么做？',
    hint: '摔门走人／一句话不说／当场说清楚／过两天自己好了——都行，照实说。',
    privacy: 'medium',
  },
  {
    id: 'whenSad',
    field: 'emotion.whenSad',
    weight: 4,
    required: false,
    ask: '你难过的时候，希望别人怎么对你？',
    hint: '陪着就行／别问／给我讲个笑话／让我一个人待着。',
    privacy: 'medium',
  },
  {
    id: 'comfort',
    field: 'relationship.notes',
    weight: 4,
    required: false,
    ask: '朋友找你聊心事，你通常是哪种？',
    hint: '出主意型／只听不评价型／先共情再给建议／转移话题型。',
    privacy: 'low',
  },
  {
    id: 'boundaries',
    field: 'relationship.boundaries.sensitiveTopics',
    weight: 4,
    required: false,
    ask: '有没有什么是你不希望被问起、或者不想聊的？',
    hint: '这道题可以不答。答了我们会记住，并且不主动提。',
    privacy: 'high',
  },
  {
    id: 'rhythm',
    field: 'relationship.rhythm',
    weight: 3,
    required: false,
    ask: '你平时几点最清醒？回消息一般是快还是慢？',
    hint: '比如"夜猫子，但回消息很慢"。',
    privacy: 'low',
  },
  {
    id: 'howToTalk',
    field: 'voice.notes',
    weight: 3,
    required: false,
    ask: '你希望对方跟你说话的时候注意点什么？',
    hint: '比如"别一上来就安慰我"、"可以直接说我".',
    privacy: 'low',
  },
])

/**
 * 辅助题：**旁人**回答的部分。和自述题配成一对。
 *
 * 为什么不合成一套：这两组问题必须问不同的人，混在一起发出去，
 * 填的人会看到"你的口头禅是什么"这种自己答不准的题，反而拉低整份质量。
 */
export const WITNESS_QUESTIONS = Object.freeze([
  {
    id: 'catchphrases',
    field: 'voice.catchphrases',
    weight: 5,
    ask: 'ta 有什么口头禅？那种一听就知道是 ta 会说的话。',
    hint: '原话最好，一个字也行（"害"、"行吧"）。',
  },
  {
    id: 'samples',
    field: 'voice.samples',
    weight: 5,
    ask: 'ta 具体说过什么话，让你印象特别深？两三句就够。',
    hint: '尽量原文，别转述。转述过的句子语气就没了。',
  },
  {
    id: 'typing',
    field: 'voice.punctuation',
    weight: 3,
    ask: 'ta 打字有什么习惯？',
    hint: '打不打句号／爱用不用 emoji／连发好几条还是一条说完／爱用语音。',
  },
  {
    id: 'tells',
    field: 'emotion.triggers',
    weight: 3,
    ask: 'ta 嘴上说没事、但其实不高兴的时候，是什么样子？',
    hint: '这道题最有用。人很少直接说"我生气了"，都是靠这些细节露出来的。',
  },
])

// ── 授权 ────────────────────────────────────────────────────────

/**
 * 授权状态。这是三条渠道里最重要的分野。
 *
 * `unknown` 不等于"不能用"——自己留着用没问题。
 * 它等于"**不能分享出去**"。
 */
export const CONSENT = Object.freeze({
  SELF: 'self',       // 我自己回忆的，对方不知情
  GRANTED: 'granted', // 对方本人知情并同意
  UNKNOWN: 'unknown', // 说不清
})

/**
 * 判断一次收集能不能把 consent 提到 granted。
 *
 * 只有在**对方本人亲手回答过**的情况下才算。用户替朋友转述的不算——
 * 哪怕转述得很准，授权这件事不能由第三方代劳。
 *
 * @param {{answeredBy: 'self'|'friend', submittedAt?: number, acknowledged?: boolean}} meta
 */
export function consentFromSubmission(meta) {
  if (meta?.answeredBy === 'friend' && meta?.acknowledged === true) {
    return { status: CONSENT.GRANTED, note: '由本人填写并确认' }
  }
  if (meta?.answeredBy === 'friend') {
    // 本人答了但没确认用途——不要替对方做决定
    return { status: CONSENT.UNKNOWN, note: '本人填写，但未确认授权用途' }
  }
  return { status: CONSENT.SELF, note: '本人以外的回忆，未经对方确认' }
}

/**
 * 分享前的检查。返回**能做什么、不能做什么**，不返回布尔值——
 * 用户需要知道为什么，否则只会觉得"这破功能不让用"。
 */
export function sharingPolicy(profile) {
  const status = profile?.meta?.consent?.status ?? CONSENT.UNKNOWN
  const hasSensitive = Boolean(profile?.relationship?.boundaries?.sensitiveTopics?.length)
  const out = { canShare: false, canPublish: false, reasons: [], warnings: [] }

  if (status === CONSENT.GRANTED) {
    out.canShare = true
    out.reasons.push('对方本人知情并同意，可以分享给朋友或用于个人用途。')
    out.canPublish = true
  } else if (status === CONSENT.SELF) {
    out.reasons.push('这是你自己的记忆，自己用没问题。')
    out.reasons.push('但对方并不知情，所以**不要**分享、发布或者发给别人。')
  } else {
    out.reasons.push('授权状态还没确认。自己留着用可以，别传出去。')
  }

  if (hasSensitive) {
    out.canPublish = false
    out.warnings.push('档案里有对方标记为不想被提起的话题，即使授权也不建议公开。')
  }
  return out
}

// ── 评分 ────────────────────────────────────────────────────────

/**
 * 一组答案够不够用。
 *
 * 和 intake 的 USABLE_WEIGHT 不同：自述没有"语气样本"这一类，
 * 所以门槛按**关系理解**算，不按"像不像"算。
 */
export function coverage(answers, questions = INTERVIEW_QUESTIONS) {
  const got = questions.filter((q) => {
    const v = answers?.[q.id]
    return Array.isArray(v) ? v.some((x) => String(x).trim()) : String(v ?? '').trim() !== ''
  })
  const weight = got.reduce((a, q) => a + q.weight, 0)
  const total = questions.reduce((a, q) => a + q.weight, 0)
  return {
    answered: got.map((q) => q.id),
    got: weight,
    total,
    ratio: total ? Math.round((weight / total) * 100) / 100 : 0,
    requiredOk: got.some((q) => q.required),
  }
}

/** 下一个要问的自述题。必填的先问。 */
export function nextInterviewQuestion(answers, questions = INTERVIEW_QUESTIONS) {
  const missing = questions.filter((q) => {
    const v = answers?.[q.id]
    return !(Array.isArray(v) ? v.some((x) => String(x).trim()) : String(v ?? '').trim())
  })
  return missing.find((q) => q.required) ?? missing[0] ?? null
}

// ── 应用答案 ────────────────────────────────────────────────────

function splitLines(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean)
  return String(value ?? '').split(/\n|；|;/).map((v) => v.trim()).filter(Boolean)
}

/**
 * 把自述答案写进 profile。
 *
 * 和 intake 的 applyDeterministic 一样：**只填空，不覆盖**。
 * 但这里多一层考虑——自述里的"我"要转成第三人称再落进 profile，
 * 否则模型会拿到"我希望别人怎么对我"这种句子，把用户当成了朋友本人。
 */
export function applyInterview(profile, answers) {
  const p = JSON.parse(JSON.stringify(profile ?? {}))
  p.identity ??= {}
  p.voice ??= {}
  p.emotion ??= {}
  p.relationship ??= { boundaries: {}, rhythm: {} }
  p.relationship.boundaries ??= {}
  p.relationship.rhythm ??= {}
  const put = (obj, key, value) => {
    if (value && !obj[key]) obj[key] = value
  }
  const text = (id) => String(answers?.[id] ?? '').trim()

  put(p.identity, 'name', text('name'))
  put(p.identity, 'summary', text('selfIntro'))
  put(p.emotion, 'whenAngry', text('whenAngry'))
  put(p.emotion, 'whenSad', text('whenSad'))
  put(p.emotion, 'values', text('values'))
  put(p.relationship, 'notes', text('comfort'))
  put(p.voice, 'notes', text('howToTalk'))

  const sensitive = splitLines(answers?.boundaries)
  if (sensitive.length && !p.relationship.boundaries.sensitiveTopics?.length) {
    p.relationship.boundaries.sensitiveTopics = sensitive
  }

  if (text('rhythm') && !p.relationship.rhythm.frequency) {
    p.relationship.rhythm.frequency = text('rhythm')
    // 顺带抠时段和速度——这两个有强关键词，纯函数就够
    const r = text('rhythm')
    // 「夜猫子」这种常见说法不带「深夜」两个字，得单独认。
    // 时段表第一版只列了 凌晨/深夜/晚上，实测漏掉最常见的那个说法。
    const hours = ['凌晨', '清晨', '上午', '中午', '下午', '傍晚', '晚上', '深夜', '半夜']
      .filter((h) => r.includes(h))
    if (/夜猫|熬夜|夜里|晚上才/.test(r) && !hours.includes('深夜')) hours.push('深夜')
    if (/早起|早上人|白天/.test(r) && !hours.includes('上午')) hours.push('上午')
    if (hours.length) p.relationship.rhythm.activeHours = hours.join('、')
    if (/快|秒回/.test(r) && !/不/.test(r)) p.relationship.rhythm.replySpeed = '快'
    else if (/慢|半天|不怎么看/.test(r)) p.relationship.rhythm.replySpeed = '慢'
  }
  return p
}

/**
 * 把**旁人**答案写进 profile，语气类字段。
 * 只填空，理由同 intake：用户原话里的口头禅不可再生。
 */
export function applyWitness(profile, answers) {
  const p = JSON.parse(JSON.stringify(profile ?? {}))
  p.voice ??= {}
  p.emotion ??= {}
  const put = (obj, key, value) => { if (value && !obj[key]) obj[key] = value }

  const phrases = splitLines(answers?.catchphrases)
  if (phrases.length && !p.voice.catchphrases?.length) p.voice.catchphrases = phrases

  const samples = splitLines(answers?.samples)
  if (samples.length && !p.voice.samples?.length) p.voice.samples = samples

  put(p.voice, 'punctuation', String(answers?.typing ?? '').trim())

  const tells = splitLines(answers?.tells)
  if (tells.length && !p.emotion.triggers?.length) p.emotion.triggers = tells
  else if (tells.length) p.emotion.triggers.push(...tells.filter((t) => !p.emotion.triggers.includes(t)))
  return p
}

/**
 * 生成一份可以发给朋友的表单文本。
 *
 * 为什么是纯文本而不是链接：用户和朋友可能不在同一个软件里，
 * 微信里能直接发的只有文字。做成链接要服务器、要身份、要过期管理，
 * 而这个功能一晚上就能用起来更值钱。
 *
 * 答案收回来可以是任意格式（聊天里回、填了发回来），
 * 由 `parseInterviewReply` 宽容解析。
 */
export function renderInterviewForm({ answeredBy = 'friend', purpose = '', questions = INTERVIEW_QUESTIONS } = {}) {
  const lines = []
  lines.push('我在做一个只给自己用的东西，想记得你说话和做事的习惯。')
  if (purpose) lines.push(purpose)
  lines.push('')
  lines.push('下面几个问题，挑愿意答的答，不想答的直接跳过。')
  lines.push('不回答完全没问题，我不会追问。')
  lines.push('')
  for (const q of questions) {
    lines.push(`【${q.ask}】`)
    if (q.hint) lines.push(`（${q.hint}）`)
    lines.push('')
  }
  lines.push('—')
  lines.push(
    answeredBy === 'friend'
      ? '你把这些发回给我，就表示同意我把它用在这个小工具里。'
      : '',
  )
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n').trim()
}

/**
 * 解析朋友回填的答案。
 *
 * 真人回填的格式必然是乱的：可能只答了三题、可能把问题原文抄了一遍、
 * 可能用「」包住答案也可能没有。**宽容解析，认不出的丢掉，不报错。**
 *
 * 策略：按问题原文找答案块，取下一个问题之前的全部内容当答案。
 */
export function parseInterviewReply(reply, questions = INTERVIEW_QUESTIONS) {
  const text = String(reply ?? '')
  const answers = {}
  // 定位每个问题在回复里出现的位置
  const hits = []
  for (const q of questions) {
    // 问题可能被抄得不完整，用前 8 个字匹配
    const key = q.ask.replace(/[【】]/g, '').slice(0, 8)
    const idx = text.indexOf(key)
    if (idx >= 0) hits.push({ q, idx })
  }
  hits.sort((a, b) => a.idx - b.idx)
  for (let i = 0; i < hits.length; i++) {
    const start = hits[i].idx + hits[i].q.ask.replace(/[【】]/g, '').length
    const end = i + 1 < hits.length ? hits[i + 1].idx : text.length
    let body = text.slice(start, end)
    // 去掉问题自带的提示行
    body = body.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '')
    body = body.replace(/^\s*[：:]\s*/, '').replace(/[【】]/g, '').trim()
    if (body) answers[hits[i].q.id] = body
  }
  return answers
}
