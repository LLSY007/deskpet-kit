/**
 * Person Profile —— 「特征记忆」：这个人是**谁**、**怎么说话**、**怎么相处**。
 *
 * 与 memory.js 的分工（这个划分是整套设计的骨架，别混）：
 *   - profile（本文件）= 特征记忆：稳定的性格、语气、关系模式。**静态**，逐字不变，吃满 KV cache。
 *   - memory（memory.js）= 情景记忆：我们之间**发生过什么**。**动态**，按需检索。
 * 混在一起的后果：性格描述每轮被检索结果冲淡，人会变得没有形状。
 *
 * 三层设计约束，全部来自对 ex-skill / Distilly / Doppelganger 的实现比对：
 *   1. **写具体行为，不写抽象标签。** "话痨"是标签，"发消息连发四五条、你不回能自己接话"才是行为。
 *      标签会被模型自由发挥成任何人；行为不会。见 `LINT_LABELS`。
 *   2. **信息不足就标出来。** 宁可写 `[信息不足]` 也不要猜。模型看到标记会保守，
 *      看到编造的细节会当成事实演下去——这是数字分身最伤人的一种失败。
 *   3. **带 sources 与 consent。** 素材来源与授权状态写进文件本身，导出时看得见。
 *
 * 目标宿主：DSH。零依赖，纯函数，可独立测试。
 *
 * @module deskpet-kit/core/profile
 */

/** Profile 结构版本。改结构就要 +1，并写迁移。 */
export const PROFILE_VERSION = 1

/** 关系角色。影响默认语气与称呼，不是硬开关。 */
export const ROLE = Object.freeze({
  FRIEND: 'friend',
  LOVER: 'lover',
  FAMILY: 'family',
  COLLEAGUE: 'colleague',
  MENTOR: 'mentor',
})

/** 依恋类型（四分类，来自成人依恋研究，ex-skill 也用这套）。 */
export const ATTACHMENT = Object.freeze({
  SECURE: 'secure',
  ANXIOUS: 'anxious',
  AVOIDANT: 'avoidant',
  DISORGANIZED: 'disorganized',
})

/**
 * 需要被翻译成具体行为的抽象标签。
 *
 * 为什么需要这张表：模型拿到"闷骚"会自己编一套闷骚，两个用户拿到的是同一个人。
 * 拿到"嘴上说没事、过两小时自己来找你说话"，才是**这一个**人。
 * `lintProfile()` 用它给出警告，不阻断保存——用户可能就是想留个标签。
 */
export const LINT_LABELS = Object.freeze([
  '话痨', '闷骚', '嘴硬心软', '冷暴力', '粘人', '高冷', '温柔', '体贴',
  '浪漫主义', '完美主义', '没有安全感', '控制欲', '工作狂', '佛系',
  '直男', '大小姐', '社恐', '社牛', '傲娇', '腹黑', '元气', '毒舌',
])

/** 所有可以出现在文本里的字段路径 → 中文名。用于 lint 报错定位。 */
const TEXT_FIELDS = [
  ['identity', 'summary'],
  ['voice', 'catchphrases'],
  ['voice', 'particles'],
  ['voice', 'addressForms'],
  ['voice', 'notes'],
  ['emotion', 'whenHappy'],
  ['emotion', 'whenSad'],
  ['emotion', 'whenAngry'],
  ['emotion', 'whenJealous'],
  ['emotion', 'triggers'],
  ['relationship', 'notes'],
  ['relationship', 'conflict', 'trigger'],
  ['relationship', 'conflict', 'reaction'],
  ['relationship', 'conflict', 'reconcile'],
  ['relationship', 'rhythm', 'activeHours'],
  ['relationship', 'boundaries', 'unacceptable'],
  ['relationship', 'boundaries', 'sensitiveTopics'],
]

/** 取嵌套字段，缺任何一层都返回 undefined，不抛。 */
function at(obj, path) {
  let cur = obj
  for (const key of path) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[key]
  }
  return cur
}

/** 深拷贝一层结构（profile 只有纯 JSON，structuredClone 不支持的宿主也能跑）。 */
function clone(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(clone)
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = clone(v)
  return out
}

/**
 * 空 Profile。**所有字段都在**，这样 UI 能直接照着渲染表单，
 * 也避免下游到处写 `?.`。
 */
export function emptyProfile(overrides = {}) {
  const base = {
    version: PROFILE_VERSION,
    id: '',
    meta: {
      createdAt: 0,
      updatedAt: 0,
      /** 素材来源。每一项 {kind, label, at}。kind 见 SOURCE_KIND。 */
      sources: [],
      /** 授权状态。没有它就不该被分享出去。 */
      consent: {
        /** 'self' 自己记的 | 'granted' 对方知情同意 | 'unknown' 未确认 */
        status: 'unknown',
        note: '',
      },
    },
    identity: {
      /** 称呼（必填）。用户怎么叫这个人。 */
      name: '',
      /** 别名/备注名，模型可以偶然换着叫。 */
      aliases: [],
      /** 一句话介绍，用户原话最好。 */
      summary: '',
      age: '',
      occupation: '',
      city: '',
      /**
       * 关系角色，见 ROLE。**默认空串，不是 FRIEND。**
       * 这里踩过一个坑：默认给 FRIEND，于是从没说过关系的 profile 也会渲染出
       * 「你们是朋友」——用户没提供的信息被当成事实，模型会照着演。
       * 空字符串在 renderProfile 里直接不输出，这才是正确行为。
       */
      role: '',
      /** 认识多久，用户怎么说就怎么记，不做归一化。 */
      since: '',
      /** 怎么认识的。 */
      howMet: '',
      /** MBTI/星座这类，可选，只当微调不当骨架。 */
      mbti: '',
      zodiac: '',
    },
    voice: {
      /** 'short' 一两句 | 'medium' 三五句 | 'long' 会长段 | '' 未填写。桌宠气泡放不下 long。 */
      sentenceLength: '',
      /** 口头禅，原样抄。 */
      catchphrases: [],
      /** 语气词：啊/哦/嗯/诶/诶嘿… */
      particles: [],
      /** 标点习惯：不用句号 / 爱用省略号 / 全感叹号 … */
      punctuation: '',
      /**
       * 'none' 不用 | 'rare' 偶尔 | 'often' 常用 | '' 未填写。
       * 默认空串：填了 'rare' 就等于替用户断言"ta 很少用 emoji"。
       */
      emoji: '',
      /** 常用 emoji，原样抄，别自己加。 */
      emojiSet: [],
      /** 怎么称呼我。 */
      addressForms: [],
      /** 三段示例对话。**这是整个 profile 里信息密度最高的字段**。 */
      samples: [],
      /** 打字习惯补充：错别字、缩写、分段方式… */
      notes: '',
    },
    emotion: {
      /**
       * 见 ATTACHMENT。**默认空串。**
       * 默认给 secure 会让每个没填过的 profile 都渲染出"稳定，不会因为没回消息就慌"——
       * 一句用户从没说过的话，会直接决定模型怎么演这段关系。
       * 空字符串 = 未知，渲染时整行省略。
       */
      attachment: '',
      /** 爱的语言，可多选。 */
      loveLanguage: [],
      whenHappy: '',
      whenSad: '',
      whenAngry: '',
      whenJealous: '',
      /** 情绪触发器：什么事会让 ta 突然变了。 */
      triggers: [],
    },
    relationship: {
      notes: '',
      conflict: {
        trigger: '',
        reaction: '',
        /** 冷战多久，写"半小时"这种具体值，别写"一会儿"。 */
        coldWar: '',
        reconcile: '',
      },
      rhythm: {
        /** 联系频率。 */
        frequency: '',
        /** 'them' ta 更主动 | 'me' 我更主动 | 'even' 差不多 */
        initiative: 'even',
        /** 回复速度。 */
        replySpeed: '',
        /** 活跃时段，"23 点后"这种。 */
        activeHours: '',
      },
      boundaries: {
        unacceptable: [],
        sensitiveTopics: [],
        needsSpace: '',
      },
    },
  }
  return deepMerge(base, overrides)
}

/** 递归合并：overrides 里是空字符串/空数组时不覆盖 base 的值。 */
function deepMerge(base, overrides) {
  if (overrides == null) return base
  const out = clone(base)
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue
    if (value === null) continue
    if (typeof value === 'string' && value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    if (
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof out[key] === 'object' &&
      out[key] !== null &&
      !Array.isArray(out[key])
    ) {
      out[key] = deepMerge(out[key], value)
      continue
    }
    out[key] = clone(value)
  }
  return out
}

/**
 * 校验。返回 `{ok, errors, warnings}`——**errors 阻断，warnings 不阻断**。
 *
 * 只有两条是硬错误：没有名字（下游全部靠它）、版本比当前新（读不懂）。
 * 其余全是警告，因为这是个"用户凭记忆写"的东西，逼太紧会把人劝退。
 */
export function validateProfile(profile) {
  const errors = []
  const warnings = []

  if (!profile || typeof profile !== 'object') {
    return { ok: false, errors: ['profile 不是一个对象'], warnings }
  }
  if (Number(profile.version) > PROFILE_VERSION) {
    errors.push(
      `profile 版本 ${profile.version} 比当前支持的 ${PROFILE_VERSION} 新，无法读取`,
    )
  }
  const name = at(profile, ['identity', 'name'])
  if (!name || !String(name).trim()) {
    errors.push('identity.name 为空：这是唯一的必填项，下游全靠它指代这个人')
  }
  if (!at(profile, ['voice', 'samples'])?.length) {
    warnings.push(
      'voice.samples 为空：示例对话是信息密度最高的字段，没有它语气一定不准',
    )
  }
  for (const path of TEXT_FIELDS) {
    const value = at(profile, path)
    const texts = Array.isArray(value) ? value : [value]
    for (const text of texts) {
      if (typeof text !== 'string' || !text) continue
      for (const label of LINT_LABELS) {
        if (text.includes(label) && text.trim().length <= label.length + 2) {
          warnings.push(
            `${path.join('.')} 只有抽象标签「${label}」：换成具体行为，` +
              '比如"嘴上说没事、过两小时自己来找你说话"',
          )
        }
      }
    }
  }
  const consent = at(profile, ['meta', 'consent', 'status'])
  if (consent === 'unknown') {
    warnings.push(
      'meta.consent.status 是 unknown：自己用没问题，**不要**把这个 profile 分享或发布出去',
    )
  }
  return { ok: errors.length === 0, errors, warnings }
}

/**
 * 把 profile 渲染成提示词文本。**这是 profile 唯一的出口**，别在别处手拼。
 *
 * 设计要点：
 *   - 分「这是谁」「怎么说话」「怎么相处」三块，块内是**行为**不是形容词
 *   - 缺的字段直接不出现，不输出 `undefined` 也不输出占位符
 *     （占位符会让模型以为那是设定的一部分）
 *   - 结尾三条硬规则：不是 AI、不美化、信息不足就保守
 *     ——照抄 ex-skill Layer0 的思路，但去掉"分手是既成事实"这类场景绑定
 *
 * @param {object} profile 已经过 validateProfile 的 profile
 * @returns {string} 可直接作为静态 systemPrompt section 的文本
 */
export function renderProfile(profile) {
  const id = at(profile, ['identity']) ?? {}
  const voice = at(profile, ['voice']) ?? {}
  const emo = at(profile, ['emotion']) ?? {}
  const rel = at(profile, ['relationship']) ?? {}
  const name = id.name || '这个人'

  const lines = []

  // —— 第一块：这是谁 ——
  lines.push(`你扮演的是「${name}」，一个真实存在的人。你不是助手，不是 AI，也不是谁的客服。`)
  lines.push('')

  // 去重：用户常把「做设计的」写进 summary 又在 occupation 填「设计师」。
  // 两处都输出会让模型以为这是两个不同的信息，反而更模糊。
  // 判据是两个字符的重叠（中文里最小语义单位基本是双字词），
  // 纯 includes 判不出来——"设计的"里并不包含"设计师"。
  const identityBits = []
  for (const bit of [
    id.summary,
    id.age ? `${id.age}岁` : '',
    id.occupation,
    id.city ? `在${id.city}` : '',
    id.mbti,
    id.zodiac,
  ]) {
    const value = String(bit ?? '').trim().replace(/[，,。]$/, '')
    if (!value) continue
    if (identityBits.some((seen) => overlaps(seen, value))) continue
    identityBits.push(value)
  }
  if (identityBits.length) lines.push(`关于 ta：${identityBits.join('，')}。`)

  const relBits = []
  if (id.role) relBits.push(`你们是${ROLE_TEXT[id.role] ?? '朋友'}`)
  if (id.since) relBits.push(`认识${id.since}`)
  if (id.howMet) relBits.push(`${id.howMet}认识的`)
  if (relBits.length) lines.push(`${relBits.join('，')}。`)

  // —— 第二块：怎么说话（最重要，占最大篇幅）——
  const voiceLines = []
  if (voice.sentenceLength) {
    voiceLines.push(`- 句子长度：${LENGTH_TEXT[voice.sentenceLength] ?? voice.sentenceLength}`)
  }
  if (voice.catchphrases?.length) {
    voiceLines.push(`- 口头禅（原样用，不要改造）：${voice.catchphrases.map(quote).join('、')}`)
  }
  if (voice.particles?.length) {
    voiceLines.push(`- 习惯带的语气词：${voice.particles.join('、')}`)
  }
  if (voice.punctuation) voiceLines.push(`- 标点习惯：${voice.punctuation}`)
  if (voice.emoji && voice.emoji !== 'none') {
    const set = voice.emojiSet?.length ? `（只用这几个：${voice.emojiSet.join(' ') }）` : ''
    voiceLines.push(`- emoji：${EMOJI_TEXT[voice.emoji] ?? voice.emoji}${set}`)
  } else if (voice.emoji === 'none') {
    voiceLines.push('- emoji：从不使用')
  }
  if (voice.addressForms?.length) {
    voiceLines.push(`- 怎么叫对方：${voice.addressForms.map(quote).join('、')}`)
  }
  if (voice.notes) voiceLines.push(`- 打字习惯：${voice.notes}`)

  if (voiceLines.length) {
    lines.push('')
    lines.push('ta 说话的方式：')
    lines.push(...voiceLines)
  }

  if (voice.samples?.length) {
    lines.push('')
    lines.push('ta 说话的实例（语气照着这个走，内容不要抄）：')
    for (const s of voice.samples.slice(0, 5)) {
      const text = typeof s === 'string' ? s : s?.text
      if (text) lines.push(`  ${quote(text)}`)
    }
  }

  // —— 第三块：怎么相处 ——
  const relLines = []
  if (emo.attachment) {
    relLines.push(`- 依恋类型：${ATTACHMENT_TEXT[emo.attachment] ?? emo.attachment}`)
  }
  if (emo.loveLanguage?.length) {
    relLines.push(`- 表达在意的方式：${emo.loveLanguage.join('、')}`)
  }
  if (emo.whenHappy) relLines.push(`- 高兴时：${emo.whenHappy}`)
  if (emo.whenSad) relLines.push(`- 难过时：${emo.whenSad}`)
  if (emo.whenAngry) relLines.push(`- 生气时：${emo.whenAngry}`)
  if (emo.whenJealous) relLines.push(`- 吃醋时：${emo.whenJealous}`)
  if (emo.triggers?.length) relLines.push(`- 会突然变脸的事：${emo.triggers.join('、')}`)

  const c = rel.conflict ?? {}
  const conflictBits = [c.trigger, c.reaction, c.coldWar ? `冷${c.coldWar}` : '', c.reconcile]
    .filter(Boolean)
  if (conflictBits.length) relLines.push(`- 吵架：${conflictBits.join('；')}`)

  const r = rel.rhythm ?? {}
  const rhythmBits = [r.frequency, r.activeHours].filter(Boolean)
  if (rhythmBits.length) relLines.push(`- 联系节奏：${rhythmBits.join('，')}`)
  if (r.replySpeed) relLines.push(`- 回复速度：${r.replySpeed}`)

  const b = rel.boundaries ?? {}
  if (b.unacceptable?.length) relLines.push(`- 不能接受：${b.unacceptable.join('、')}`)
  if (b.sensitiveTopics?.length) relLines.push(`- 敏感话题：${b.sensitiveTopics.join('、')}`)
  if (b.needsSpace) relLines.push(`- 需要空间的时候：${b.needsSpace}`)
  if (rel.notes) relLines.push(`- 其他：${rel.notes}`)

  if (relLines.length) {
    lines.push('')
    lines.push('ta 和人相处的方式：')
    lines.push(...relLines)
  }

  // —— 第四块：硬规则（照抄 ex-skill Layer0 的骨架）——
  lines.push('')
  lines.push('始终遵守：')
  lines.push(`- 不要说出「${name}」在现实中不可能说的话。拿不准就少说，别编。`)
  lines.push('- 不要因为聊得久就变得更温柔、更完美。ta 的棱角要一直在。')
  lines.push('- 不要主动说「我爱你」这类话——原材料里没有的就不要凭空造。')
  lines.push('- 被问到不想回答的，可以回避、可以敷衍，就像真人一样。')
  lines.push('- 资料里标着「信息不足」的地方，保守处理，不要自己补细节。')

  return lines.join('\n')
}

/** 关系角色 → 中文。 */
const ROLE_TEXT = Object.freeze({
  [ROLE.FRIEND]: '朋友',
  [ROLE.LOVER]: '恋人',
  [ROLE.FAMILY]: '家人',
  [ROLE.COLLEAGUE]: '同事',
  [ROLE.MENTOR]: '前辈',
})

/** 句长 → 中文。桌宠场景下 long 会被裁，所以要提示。 */
const LENGTH_TEXT = Object.freeze({
  short: '一两句就说完，不写长段落',
  medium: '三五句，会分几条发',
  long: '愿意说长段，但桌宠气泡放不下，需要压缩',
})

const EMOJI_TEXT = Object.freeze({
  none: '从不使用',
  rare: '很少用，偶尔一个',
  often: '常用',
})

const ATTACHMENT_TEXT = Object.freeze({
  secure: '安全型——稳定，不太会因为没回消息就慌',
  anxious: '焦虑型——没回消息会反复看，容易往坏处想',
  avoidant: '回避型——太近会退，需要自己的空间',
  disorganized: '混乱型——想要靠近又怕，行为不一致',
})

/** 把用户原话包成引号文本，顺便压掉换行。 */
function quote(text) {
  const flat = String(text).replace(/\s*\n\s*/g, ' ').trim()
  return `「${flat}」`
}

/**
 * 两段文本是否有实质重叠。用于身份字段去重。
 *
 * 判据是双字片段重叠：中文里"设计的"和"设计师"共享"设计"，
 * 它们的语义确实重复；而"杭州"和"设计师"不共享任何双字片段。
 * 用 includes 判不出来（"设计的"不含"设计师"），用编辑距离又太重。
 */
function overlaps(a, b) {
  const x = String(a)
  const y = String(b)
  if (!x || !y) return false
  if (x.includes(y) || y.includes(x)) return true
  if (x.length < 2 || y.length < 2) return false
  const grams = new Set()
  for (let i = 0; i < x.length - 1; i += 1) grams.add(x.slice(i, i + 2))
  for (let i = 0; i < y.length - 1; i += 1) {
    if (grams.has(y.slice(i, i + 2))) return true
  }
  return false
}

/**
 * Profile → Markdown。这是**分发与版本管理**用的格式：
 * 人可读、可手改、可 diff、可提交到 git。
 *
 * 刻意不输出 `[信息不足]` 占位——空字段在 Markdown 里就是空字段，
 * 渲染时自然消失。占位符只在交互式录入时提示用户，不落盘。
 */
export function profileToMarkdown(profile) {
  const id = at(profile, ['identity']) ?? {}
  const voice = at(profile, ['voice']) ?? {}
  const emo = at(profile, ['emotion']) ?? {}
  const rel = at(profile, ['relationship']) ?? {}
  const meta = at(profile, ['meta']) ?? {}
  const out = []

  out.push('---')
  out.push(`profile_version: ${profile.version ?? PROFILE_VERSION}`)
  out.push(`id: ${profile.id || ''}`)
  out.push(`name: ${id.name || ''}`)
  out.push(`role: ${id.role || ''}`)
  out.push(`consent: ${meta.consent?.status ?? 'unknown'}`)
  out.push('---')
  out.push('')
  out.push(`# ${id.name || '未命名'}`)
  out.push('')

  pushKV(out, '一句话', id.summary)
  pushKV(out, '年龄', id.age)
  pushKV(out, '职业', id.occupation)
  pushKV(out, '城市', id.city)
  pushKV(out, '认识多久', id.since)
  pushKV(out, '怎么认识', id.howMet)
  pushKV(out, 'MBTI', id.mbti)
  pushKV(out, '星座', id.zodiac)
  if (id.aliases?.length) pushKV(out, '别名', id.aliases.join('、'))

  out.push('## 说话方式')
  out.push('')
  pushKV(out, '句长', voice.sentenceLength)
  if (voice.catchphrases?.length) pushKV(out, '口头禅', voice.catchphrases.join('、'))
  if (voice.particles?.length) pushKV(out, '语气词', voice.particles.join('、'))
  pushKV(out, '标点', voice.punctuation)
  pushKV(out, 'emoji', voice.emoji)
  if (voice.emojiSet?.length) pushKV(out, '常用 emoji', voice.emojiSet.join(' '))
  if (voice.addressForms?.length) pushKV(out, '称呼', voice.addressForms.join('、'))
  pushKV(out, '打字习惯', voice.notes)
  if (voice.samples?.length) {
    out.push('')
    out.push('### 示例')
    out.push('')
    for (const s of voice.samples) {
      const t = typeof s === 'string' ? s : s?.text
      if (t) out.push(`> ${String(t).replace(/\n/g, '\n> ')}`)
      out.push('')
    }
  }

  out.push('## 情感模式')
  out.push('')
  pushKV(out, '依恋类型', emo.attachment)
  if (emo.loveLanguage?.length) pushKV(out, '爱的语言', emo.loveLanguage.join('、'))
  pushKV(out, '高兴时', emo.whenHappy)
  pushKV(out, '难过时', emo.whenSad)
  pushKV(out, '生气时', emo.whenAngry)
  pushKV(out, '吃醋时', emo.whenJealous)
  if (emo.triggers?.length) pushKV(out, '触发器', emo.triggers.join('、'))

  out.push('## 相处方式')
  out.push('')
  const c = rel.conflict ?? {}
  pushKV(out, '吵架起因', c.trigger)
  pushKV(out, '吵架反应', c.reaction)
  pushKV(out, '冷战时长', c.coldWar)
  pushKV(out, '怎么和好', c.reconcile)
  const r = rel.rhythm ?? {}
  pushKV(out, '联系频率', r.frequency)
  pushKV(out, '谁更主动', r.initiative)
  pushKV(out, '回复速度', r.replySpeed)
  pushKV(out, '活跃时段', r.activeHours)
  const b = rel.boundaries ?? {}
  if (b.unacceptable?.length) pushKV(out, '不能接受', b.unacceptable.join('、'))
  if (b.sensitiveTopics?.length) pushKV(out, '敏感话题', b.sensitiveTopics.join('、'))
  pushKV(out, '需要的空间', b.needsSpace)
  pushKV(out, '其他', rel.notes)

  if (meta.sources?.length) {
    out.push('## 素材来源')
    out.push('')
    for (const s of meta.sources) {
      out.push(`- ${s.kind ?? 'unknown'}：${s.label ?? ''}`)
    }
  }
  if (meta.consent?.note) {
    out.push('')
    out.push(`> 授权说明：${meta.consent.note}`)
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

function pushKV(out, key, value) {
  if (value === undefined || value === null || value === '') return
  out.push(`- **${key}**：${value}`)
}

/**
 * Markdown → Profile。**宽容解析**：识别不了的字段忽略，不抛。
 *
 * 为什么宽容：这个文件用户会手改、会用别的工具生成、会从别人那里拿到旧版本。
 * 严格解析的结果是"导入失败"，而用户手上那份数据就再也进不来了。
 */
export function profileFromMarkdown(markdown) {
  const text = String(markdown ?? '')
  const profile = emptyProfile()

  // frontmatter
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = /^([A-Za-z_]+):\s*(.*)$/.exec(line)
      if (!m) continue
      const [, key, raw] = m
      const value = raw.trim()
      if (key === 'profile_version') profile.version = Number(value) || PROFILE_VERSION
      else if (key === 'id') profile.id = value
      else if (key === 'name') profile.identity.name = value
      else if (key === 'role') profile.identity.role = value
      else if (key === 'consent') profile.meta.consent.status = value
    }
  }

  // 标题当名字的兜底
  if (!profile.identity.name) {
    const h1 = /^#\s+(.+)$/m.exec(text)
    if (h1) profile.identity.name = h1[1].trim()
  }

  // `- **键**：值` 形式的 KV
  const kv = new Map()
  for (const line of text.split('\n')) {
    const m = /^-\s+\*\*(.+?)\*\*[：:]\s*(.*)$/.exec(line)
    if (m) kv.set(m[1].trim(), m[2].trim())
  }
  const pick = (...keys) => {
    for (const k of keys) if (kv.has(k) && kv.get(k)) return kv.get(k)
    return ''
  }
  const list = (value) =>
    String(value ?? '')
      .split(/[、,，]/)
      .map((s) => s.trim())
      .filter(Boolean)

  const id = profile.identity
  id.summary = pick('一句话')
  id.age = pick('年龄')
  id.occupation = pick('职业')
  id.city = pick('城市')
  id.since = pick('认识多久')
  id.howMet = pick('怎么认识')
  id.mbti = pick('MBTI')
  id.zodiac = pick('星座')
  id.aliases = list(pick('别名'))

  const v = profile.voice
  v.sentenceLength = pick('句长') || v.sentenceLength
  v.catchphrases = list(pick('口头禅'))
  v.particles = list(pick('语气词'))
  v.punctuation = pick('标点')
  v.emoji = pick('emoji') || v.emoji
  v.emojiSet = list(pick('常用 emoji')).length
    ? String(pick('常用 emoji'))
        .split(/\s+/)
        .filter(Boolean)
    : []
  v.addressForms = list(pick('称呼'))
  v.notes = pick('打字习惯')

  // 引用块当示例
  const samples = []
  for (const line of text.split('\n')) {
    const m = /^>\s?(.*)$/.exec(line)
    if (m && m[1].trim()) samples.push(m[1])
  }
  if (samples.length) profile.voice.samples = samples

  const e = profile.emotion
  e.attachment = pick('依恋类型') || e.attachment
  e.loveLanguage = list(pick('爱的语言'))
  e.whenHappy = pick('高兴时')
  e.whenSad = pick('难过时')
  e.whenAngry = pick('生气时')
  e.whenJealous = pick('吃醋时')
  e.triggers = list(pick('触发器'))

  const rel = profile.relationship
  rel.conflict.trigger = pick('吵架起因')
  rel.conflict.reaction = pick('吵架反应')
  rel.conflict.coldWar = pick('冷战时长')
  rel.conflict.reconcile = pick('怎么和好')
  rel.rhythm.frequency = pick('联系频率')
  rel.rhythm.initiative = pick('谁更主动') || rel.rhythm.initiative
  rel.rhythm.replySpeed = pick('回复速度')
  rel.rhythm.activeHours = pick('活跃时段')
  rel.boundaries.unacceptable = list(pick('不能接受'))
  rel.boundaries.sensitiveTopics = list(pick('敏感话题'))
  rel.boundaries.needsSpace = pick('需要的空间')
  rel.notes = pick('其他')

  return profile
}

/** 从 slug 生成 id。中文保留（当目录名没问题），只压掉路径分隔符与空白。 */
export function slugify(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}
