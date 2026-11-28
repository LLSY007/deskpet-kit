/**
 * Sources —— 三条渠道的合并规则。
 *
 * 现在有四个来源，它们的**可信度不是同一种**：
 *
 *   | 来源 | 谁说的 | 强在哪 | 弱在哪 |
 *   |---|---|---|---|
 *   | 用户回忆（intake） | 旁人 | 语气、口癖、冲突模式 | 会美化，也会记错 |
 *   | 本人自述（interview） | 本人 | 价值观、底线、生气时的反应 | 听不见自己的口头禅 |
 *   | 聊天记录（parsers） | 原始文本 | 语气、节奏、真实用词 | 没有内心，只有表现 |
 *   | 第三方描述 | 别人 | 补视角 | 不可控，常带偏见 |
 *
 * 如果合并时一视同仁，会出两种错，而且都很难发现：
 *
 *   1. **用错来源填错的字段。** 本人在自述里说自己"脾气很好"，
 *      跟聊天记录里"你滚"那三个字是矛盾的两类证据。
 *      前者该进 `emotion.values`（他怎么看自己），
 *      后者该进 `voice.samples`（他实际怎么说）。**不能互相覆盖。**
 *
 *   2. **弱证据覆盖强证据。** 用户回忆"他好像挺爱笑的"是印象，
 *      聊天记录里 800 条消息只有 3 个"哈哈"是事实。事实优先。
 *
 * 所以合并不是"填空"，是**按 (字段, 来源) 打分**。
 *
 * 零依赖，纯函数，可独立测试。
 *
 * @module deskpet-kit/core/sources
 */

/** 来源类型，值越大越可信。 */
export const SOURCE = Object.freeze({
  SELF_MEMORY: 'self-memory',   // 用户自己回忆
  WITNESS: 'witness',           // 旁人（也是用户，但答的是语气题）
  INTERVIEW: 'interview',       // 朋友本人
  CHATLOG: 'chatlog',           // 聊天记录统计
  MANUAL: 'manual',             // 用户手改
})

/**
 * 每个字段**信任哪个来源**。
 *
 * 这张表是整套合并逻辑的核心。规则：
 *   - 语气类 → 原始文本 > 旁人 > 本人（人听不见自己说话）
 *   - 内心类 → 本人 > 旁人 > 原始文本（聊天记录看不见想法）
 *   - 边界类 → 本人独家，别人说了不算
 *   - 节奏类 → 原始文本 > 本人（本人常低估自己回得多慢）
 */
const FIELD_TRUST = {
  // 身份：谁说的都差不多，本人最准
  'identity.name': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],
  'identity.summary': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],
  'identity.role': [SOURCE.MANUAL, SOURCE.SELF_MEMORY],
  'identity.since': [SOURCE.MANUAL, SOURCE.SELF_MEMORY],
  'identity.occupation': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],

  // 语气：原始文本压倒一切。统计不出来才退到旁人，最后才轮到本人
  'voice.catchphrases': [SOURCE.MANUAL, SOURCE.CHATLOG, SOURCE.WITNESS],
  'voice.samples': [SOURCE.MANUAL, SOURCE.WITNESS, SOURCE.CHATLOG],
  'voice.punctuation': [SOURCE.MANUAL, SOURCE.CHATLOG, SOURCE.WITNESS],
  'voice.emoji': [SOURCE.MANUAL, SOURCE.CHATLOG],
  'voice.notes': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.WITNESS],

  // 内心：本人独家，聊天记录没有资格表态
  'emotion.values': [SOURCE.MANUAL, SOURCE.INTERVIEW],
  'emotion.whenAngry': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],
  'emotion.whenSad': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],
  'emotion.whenHappy': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],
  'emotion.attachment': [SOURCE.MANUAL, SOURCE.SELF_MEMORY],
  'emotion.triggers': [SOURCE.MANUAL, SOURCE.WITNESS, SOURCE.INTERVIEW],

  // 边界：本人说了才算，而且**一旦说了不许被任何来源覆盖**
  'relationship.boundaries.sensitiveTopics': [SOURCE.MANUAL, SOURCE.INTERVIEW],
  'relationship.boundaries.unacceptable': [SOURCE.MANUAL, SOURCE.INTERVIEW, SOURCE.SELF_MEMORY],

  // 节奏：原始文本比本人自述准
  'relationship.rhythm.activeHours': [SOURCE.MANUAL, SOURCE.CHATLOG, SOURCE.INTERVIEW],
  'relationship.rhythm.replySpeed': [SOURCE.MANUAL, SOURCE.CHATLOG, SOURCE.INTERVIEW],
  'relationship.rhythm.frequency': [SOURCE.MANUAL, SOURCE.SELF_MEMORY],
}

/** 没登记在表里的字段，按这个默认顺序。 */
const DEFAULT_TRUST = [SOURCE.MANUAL, SOURCE.SELF_MEMORY, SOURCE.WITNESS, SOURCE.INTERVIEW, SOURCE.CHATLOG]

/** 取某字段的来源优先级。 */
export function trustOrderFor(field) {
  return FIELD_TRUST[field] ?? DEFAULT_TRUST
}

/**
 * 一个待合并的候选值。
 * @typedef {{field: string, value: any, source: string, at?: number, confidence?: number}} Claim
 */

/**
 * 比较两个候选谁更该赢。
 *
 * 逻辑分三段，顺序不能变：
 *   1. 来源优先级（表定）
 *   2. **同来源时，非空赢**——空值不是"零"，是"没有证据"
 *   3. 时间（新的赢）——同一个来源多次提交时
 */
export function betterClaim(a, b, field) {
  if (!b) return a
  const order = trustOrderFor(field)
  const rank = (c) => {
    const i = order.indexOf(c.source)
    return i < 0 ? order.length : i
  }
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra < rb ? a : b
  // 同一来源：非空优先
  const empty = (c) => c.value == null || c.value === '' || (Array.isArray(c.value) && c.value.length === 0)
  if (empty(a) !== empty(b)) return empty(a) ? b : a
  // 同一来源：新的优先
  return (a.at ?? 0) >= (b.at ?? 0) ? a : b
}

/**
 * 把多个来源的 claims 合并成一组"每个字段该用什么值"的决定。
 *
 * 返回结构带上**每个字段的裁决理由**——用户要能看到
 * "你朋友说自己脾气好，但聊天记录里有三次在骂人，我采用了后者"。
 * 没有理由的黑箱合并，用户没法纠正。
 */
export function resolveClaims(claims) {
  const byField = new Map()
  for (const c of claims) {
    if (!c?.field) continue
    if (!byField.has(c.field)) byField.set(c.field, [])
    byField.get(c.field).push(c)
  }
  const decided = []
  const conflicts = []
  for (const [field, list] of byField) {
    let winner = list[0]
    for (const c of list.slice(1)) winner = betterClaim(winner, c, field)
    const losers = list.filter((c) => c !== winner)
    decided.push({ field, value: winner.value, source: winner.source, at: winner.at })
    for (const l of losers) {
      // 只记录"真的不一样"的冲突，同值的落选不算分歧
      if (JSON.stringify(l.value) !== JSON.stringify(winner.value)) {
        conflicts.push({
          field,
          chosen: { value: winner.value, source: winner.source },
          rejected: { value: l.value, source: l.source },
          why: `${labelOfSource(winner.source)}比${labelOfSource(l.source)}更适合这个字段`,
        })
      }
    }
  }
  return { decided, conflicts }
}

export function labelOfSource(source) {
  return ({
    [SOURCE.MANUAL]: '你手改的值',
    [SOURCE.SELF_MEMORY]: '你的回忆',
    [SOURCE.WITNESS]: '旁人补充',
    [SOURCE.INTERVIEW]: '本人自述',
    [SOURCE.CHATLOG]: '聊天记录统计',
  })[source] ?? source
}

/**
 * 把 decided 写回 profile。嵌套路径用点号。
 *
 * 只写**非空**值。空值表示"这个来源没说什么"，不是"该字段为空"——
 * 混淆这两者会让一次空提交清掉之前所有内容。
 */
export function applyDecided(profile, decided, { onlyFillEmpty = false } = {}) {
  const p = profile
  for (const d of decided) {
    if (d.value == null || d.value === '') continue
    if (Array.isArray(d.value) && d.value.length === 0) continue
    const parts = d.field.split('.')
    let node = p
    for (let i = 0; i < parts.length - 1; i++) {
      node[parts[i]] ??= {}
      node = node[parts[i]]
      if (typeof node !== 'object' || node === null) break
    }
    const key = parts[parts.length - 1]
    if (typeof node !== 'object' || node === null) continue
    const existing = node[key]
    const empty = existing == null || existing === '' || (Array.isArray(existing) && existing.length === 0)
    if (onlyFillEmpty && !empty) continue
    node[key] = d.value
  }
  return p
}

/**
 * 带「字段级来源账本」的写入：把 decided 写回 profile，但**已有的高可信值
 * 不被低可信来源覆盖**。
 *
 * 与 applyDecided 的关键区别：applyDecided 只裁决"这一批 claims 内部谁赢"，
 * 从不拿 profile 里**已有的值**的来源参与比较。于是 /import 这一批全是
 * CHATLOG 源、批内无竞争，CHATLOG 恒胜，会静默抹掉用户手改/本人自述的名字
 * 和口头禅。这个函数补上那半截：查 profile.meta.fieldSources[field]。
 *
 * 安全规则（保守但正确）：
 *   - **未知来源 = 不允许被聊天记录覆盖。** 老档案没有 fieldSources 账本，
 *     也绝不被一次聊天导入抹掉，无需回填历史数据。
 *   - 空值（null / '' / 空数组）沿用 applyDecided 规则跳过——"这个来源没说
 *     什么"不是"该字段为空"，不能让空提交清掉已有内容。
 *
 * @param {object} profile 目标档案（原地修改，同时返回）。
 * @param {Array<{field:string,value:any,source:string,at?:number}>} decided 待写入的裁决结果。
 * @param {{at?:number}} [opts]
 * @returns {{profile:object, applied:Array<{field:string,source:string}>, skipped:Array<{field:string,reason:string,kept:any,source:string}>}}
 */
export function applyDecidedTrusted(profile, decided, { at = Date.now() } = {}) {
  const p = profile
  const applied = []
  const skipped = []
  const empty = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0)

  for (const d of decided) {
    if (empty(d.value)) continue
    const parts = d.field.split('.')
    let node = p
    for (let i = 0; i < parts.length - 1; i++) {
      node[parts[i]] ??= {}
      node = node[parts[i]]
      if (typeof node !== 'object' || node === null) break
    }
    const key = parts[parts.length - 1]
    if (typeof node !== 'object' || node === null) continue

    const existing = node[key]
    const existingSource = p.meta?.fieldSources?.[d.field] ?? null
    // 已有非空值 + 它的来源未知或更可信 → 不被低可信来源覆盖。
    // 来源"未知"（老档案没账本）也走保护分支：绝不因为缺历史账本就抹掉。
    if (!empty(existing) && existingSource !== SOURCE.CHATLOG) {
      skipped.push({
        field: d.field,
        reason: 'kept-existing',
        kept: existing,
        source: existingSource ?? 'unknown',
      })
      continue
    }

    node[key] = d.value
    p.meta ??= {}
    p.meta.fieldSources ??= {}
    p.meta.fieldSources[d.field] = d.source
    applied.push({ field: d.field, source: d.source })
  }

  return { profile: p, applied, skipped }
}

// ── 从聊天记录生成 claims ──────────────────────────────────────

/**
 * 把 parsers.js 的统计结果变成一组 claims。
 *
 * **注意这里只产出统计能证明的东西。** 不从聊天记录推断性格、
 * 不推断依恋类型、不推断价值观——那些不是文本能给的。
 * 硬推出来的结果看着像那么回事，实际上是在给用户编造一个朋友。
 */
export function claimsFromChatlog(stats, { at = 0, source = SOURCE.CHATLOG } = {}) {
  const claims = []
  const push = (field, value) => {
    if (value == null || value === '') return
    if (Array.isArray(value) && !value.length) return
    claims.push({ field, value, source, at })
  }

  const voice = stats?.voice
  if (voice?.count) {
    // 句长：只在样本足够时下结论（<20 条不做判断）
    if (voice.count >= 20) {
      if (voice.avgLength <= 8) push('voice.sentenceLength', '很短，常常几个字就发出去')
      else if (voice.avgLength >= 25) push('voice.sentenceLength', '偏长，习惯一条说完')
      else push('voice.sentenceLength', '中等长度')
    }
    // 句号率是「打字习惯」里最稳的一个信号
    if (voice.count >= 20) {
      if (voice.periodRatio < 0.05) push('voice.punctuation', '几乎不打句号')
      else if (voice.periodRatio > 0.6) push('voice.punctuation', '规规矩矩打句号')
    }
    if (voice.count >= 20) {
      if (voice.emojiRatio > 0.3) push('voice.emoji', '常用')
      else if (voice.emojiRatio < 0.02) push('voice.emoji', '很少用')
    }
  }

  if (stats?.catchphrases?.length) push('voice.catchphrases', stats.catchphrases)
  if (stats?.samples?.length) push('voice.samples', stats.samples)
  if (stats?.rhythm?.activeHours) push('relationship.rhythm.activeHours', stats.rhythm.activeHours)

  return claims
}

/**
 * 把各渠道的答案转成 claims。集中在一处，方便看出
 * **哪个渠道有资格对哪个字段说话**。
 */
export function claimsFromIntake(answers, profile, { at = 0, source = SOURCE.SELF_MEMORY } = {}) {
  const claims = []
  const push = (field, value) => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return
    claims.push({ field, value, source, at })
  }
  push('identity.name', profile?.identity?.name)
  push('identity.summary', profile?.identity?.summary)
  push('identity.role', profile?.identity?.role)
  push('identity.since', profile?.identity?.since)
  push('voice.catchphrases', profile?.voice?.catchphrases)
  push('voice.samples', profile?.voice?.samples)
  push('emotion.whenAngry', profile?.emotion?.whenAngry)
  push('emotion.whenSad', profile?.emotion?.whenSad)
  push('emotion.attachment', profile?.emotion?.attachment)
  push('emotion.triggers', profile?.emotion?.triggers)
  push('relationship.boundaries.unacceptable', profile?.relationship?.boundaries?.unacceptable)
  push('relationship.rhythm.replySpeed', profile?.relationship?.rhythm?.replySpeed)
  push('relationship.rhythm.activeHours', profile?.relationship?.rhythm?.activeHours)
  return claims
}

export function claimsFromInterview(profile, { at = 0 } = {}) {
  const claims = []
  const push = (field, value) => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return
    claims.push({ field, value, source: SOURCE.INTERVIEW, at })
  }
  push('identity.name', profile?.identity?.name)
  push('identity.summary', profile?.identity?.summary)
  push('emotion.values', profile?.emotion?.values)
  push('emotion.whenAngry', profile?.emotion?.whenAngry)
  push('emotion.whenSad', profile?.emotion?.whenSad)
  push('voice.notes', profile?.voice?.notes)
  push('relationship.boundaries.sensitiveTopics', profile?.relationship?.boundaries?.sensitiveTopics)
  return claims
}

export function claimsFromWitness(profile, { at = 0 } = {}) {
  const claims = []
  const push = (field, value) => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return
    claims.push({ field, value, source: SOURCE.WITNESS, at })
  }
  push('voice.catchphrases', profile?.voice?.catchphrases)
  push('voice.samples', profile?.voice?.samples)
  push('voice.punctuation', profile?.voice?.punctuation)
  push('emotion.triggers', profile?.emotion?.triggers)
  return claims
}

// ── 素材来源记录 ────────────────────────────────────────────────

/** 素材来源的类型，写进 profile.meta.sources。 */
export const MATERIAL = Object.freeze({
  SELF_MEMORY: 'self-memory',
  INTERVIEW: 'interview',
  WITNESS: 'witness',
  WECHAT: 'wechat',
  QQ: 'qq',
  DOUYIN: 'douyin',
  OTHER_CHAT: 'other-chat',
})

/**
 * 记一条素材来源。**同类型的可重复出现**（导了三次微信就是三条），
 * 但要带上统计量，否则用户看到的就是一串"微信"不知道导了什么。
 */
export function materialRecord(kind, { at = 0, messageCount = 0, label = '', consent = 'unknown' } = {}) {
  return { kind, at, messageCount, label: label || defaultLabel(kind), consent }
}

function defaultLabel(kind) {
  return ({
    [MATERIAL.SELF_MEMORY]: '你自己回忆的',
    [MATERIAL.INTERVIEW]: '本人填写',
    [MATERIAL.WITNESS]: '旁人补充',
    [MATERIAL.WECHAT]: '微信聊天记录',
    [MATERIAL.QQ]: 'QQ 聊天记录',
    [MATERIAL.DOUYIN]: '抖音',
    [MATERIAL.OTHER_CHAT]: '其他聊天记录',
  })[kind] ?? kind
}

/**
 * 从一次聊天记录导入里，判断素材类型。
 * 判定很浅——只按文件名和内容特征，不做平台探测。
 */
export function detectMaterialKind(filename = '', format = '') {
  const f = String(filename).toLowerCase()
  if (f.includes('wechat') || f.includes('微信') || format.includes('wechatmsg')) return MATERIAL.WECHAT
  if (f.includes('qq')) return MATERIAL.QQ
  if (f.includes('douyin') || f.includes('抖音')) return MATERIAL.DOUYIN
  return MATERIAL.OTHER_CHAT
}
