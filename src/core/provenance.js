/**
 * 出处账本：每一条「它自己从对话里捡回来的信息」都留一条可追溯、可撤销的记录。
 *
 * ── 这个模块在解决什么 ──────────────────────────────────────────
 *
 * 桌宠会主动开口提问（curiosity.js）。气泡问出去以后，用户下一句话可能是在回答，
 * 也可能只是在跟主助手说「帮我改一下这个文件」。我们**没有办法确定**是哪一种：
 *
 *   - `userQuestions.ask()` 是前台等待，心跳跑在后台，用不上；
 *   - 就算用上了，用户也可能答非所问；
 *   - 判据怎么调都是在猜，调松了把无关的话写进档案，调紧了真回答被丢掉。
 *
 * 猜不准就不该假装猜得准。可纠正 > 猜得对：把「我们从某句话里推断出了什么」
 * 明明白白列出来，用户看一眼就知道对不对，错了点一下就能撤掉。
 *
 * 这和 prfile.js 里的「没说的不能变成事实」是同一条原则的两半：
 *   - profile.js  在**写入时**尽力不造假（空值不写、不美化、标签转行为）；
 *   - provenance  在**写入后**承认自己可能造了假，并把撤销权交给用户。
 *
 * ── 为什么不能只靠 confidence ─────────────────────────────────
 *
 * 一度想给每条推断打个置信度，低于阈值就不写。问题是：置信度本身是拍的。
 * 「在窗口内说了话」和「在回答我」之间的相关性，因用户而异、因问题而异，
 * 没有任何数据支撑那个数字。写一个 0.6 上去，只是把猜测从代码搬进了配置文件。
 *
 * 所以这里不打分，只**记账**。每条记录都保留原话（text）——这是唯一不可争辩的事实：
 * 用户确实说过这句话。至于这句话该不该变成档案里的某个字段，交给用户判断。
 */

/** 一条记录的处置状态。 */
export const STATE = {
  /** 自动写进档案了，等用户看（默认）。 */
  PENDING: 'pending',
  /** 用户确认过了。 */
  CONFIRMED: 'confirmed',
  /** 用户撤掉了。值已从档案里移除。 */
  DROPPED: 'dropped',
}

/** 这条信息是从哪来的。和 sources.js 的 SOURCE 不是一回事：那边问「谁最可信」，这边问「哪句话」。 */
export const ORIGIN = {
  /** 用户回答了桌宠的主动提问。 */
  ASK: 'ask',
  /** 用户走 intake 访谈/表单填的（明确是填表，不必再问）。 */
  INTAKE: 'intake',
  /** 朋友本人填的。 */
  INTERVIEW: 'interview',
  /** 从聊天记录里统计出来的。 */
  CHATLOG: 'chatlog',
  /** 用户直接编辑了档案。 */
  MANUAL: 'manual',
}

/**
 * 需要用户过目的来源。
 *
 * 只有 ASK 需要：填表和本人访谈是用户**明确动作**，点进去填的时候就知道自己在干嘛。
 * 追问不一样——用户可能根本没看见气泡，那句话也不是对着桌宠说的。
 */
const NEEDS_REVIEW = new Set([ORIGIN.ASK])

/** 只保留这么多条。台账是给人看的，不是日志；旧记录挤掉新的就没意义了。 */
export const MAX_CLAIMS = 60

/**
 * 造一条记录。
 *
 * @param {object} spec
 * @param {string} spec.path      写进了档案的哪个点号路径，如 'identity.name'
 * @param {*}      spec.value     写进去的值（撤销时用它比对，避免删掉用户后来改的东西）
 * @param {string} spec.text      用户原话。唯一不可争辩的事实，必须留。
 * @param {string} spec.origin    见 ORIGIN
 * @param {string} [spec.question] 如果是回答追问，记下问题 id
 * @param {number} [spec.at]
 * @param {string} [spec.id]
 */
export function makeClaim({ path, value, text, origin, question = '', at = 0, id = '' }) {
  return {
    id: id || `c${at.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    path: String(path ?? ''),
    value: value === undefined ? '' : value,
    text: String(text ?? '').trim(),
    origin: origin ?? ORIGIN.ASK,
    question: question ?? '',
    at,
    state: NEEDS_REVIEW.has(origin) ? STATE.PENDING : STATE.CONFIRMED,
  }
}

/** 这条记录要不要用户点头。 */
export function needsReview(claim) {
  return claim?.state === STATE.PENDING
}

/**
 * 把一条记录推进账本。
 *
 * 两条去重规则，都是为了让台账保持「几件事」而不是「几次事件」：
 *   1. 同一路径、同样的值、同样的话 —— 重复触发（比如重试）只留一条；
 *   2. 同一路径、**同类来源**、值被更新 —— 旧的作废，只留最新的。
 *      不然问三次「ta 叫什么」会留三条人名，用户不知道该撤哪个。
 *      注意只合并同类来源：用户填表的和追问得到的是两件不同的事，都要留着能对比。
 */
export function pushClaim(list, claim) {
  const out = Array.isArray(list) ? list.slice() : []
  const same = out.findIndex(
    (c) => c.path === claim.path && c.text === claim.text && c.origin === claim.origin,
  )
  if (same >= 0) {
    out[same] = claim
    return out.slice(-MAX_CLAIMS)
  }
  const idx = out.findIndex((c) => c.path === claim.path && c.origin === claim.origin)
  if (idx >= 0) out.splice(idx, 1)
  out.push(claim)
  return out.slice(-MAX_CLAIMS)
}

/** 待用户过目的记录，最新的在前。 */
export function pendingClaims(profile) {
  const list = profile?.meta?.claims ?? []
  return list.filter(needsReview).slice().reverse()
}

/** 按 id 找一条。 */
export function findClaim(profile, id) {
  return (profile?.meta?.claims ?? []).find((c) => c.id === id) ?? null
}

/**
 * 撤掉一条记录：从档案里移除它写进去的值，并把记录标成 dropped。
 *
 * **只在值还对得上时才移除**（deepEqual 比较）。理由：用户可能已经手动改过那个字段，
 * 这时撤掉一条旧记录不该把用户后来的编辑一起删掉——那是另一种「替用户做主」。
 * 对不上就只改状态，不动字段。
 *
 * 返回 `{profile, removed, reason}`，removed 表示字段是否真的被清掉。
 */
export function dropClaim(profile, id) {
  const list = profile?.meta?.claims ?? []
  const claim = list.find((c) => c.id === id)
  if (!claim) return { profile, removed: false, reason: 'not-found' }

  const current = readPath(profile, claim.path)
  const matches = deepEqual(current, claim.value)

  let next = profile
  if (matches) {
    next = clearPath(profile, claim.path)
  }
  next = {
    ...next,
    meta: {
      ...next.meta,
      claims: (next.meta?.claims ?? []).map((c) =>
        c.id === id ? { ...c, state: STATE.DROPPED } : c,
      ),
    },
  }
  return {
    profile: next,
    removed: matches,
    reason: matches ? 'cleared' : 'field-changed-since',
  }
}

/** 用户确认一条记录：只改状态。 */
export function confirmClaim(profile, id) {
  const list = profile?.meta?.claims ?? []
  if (!list.some((c) => c.id === id)) return profile
  return {
    ...profile,
    meta: {
      ...profile.meta,
      claims: list.map((c) => (c.id === id ? { ...c, state: STATE.CONFIRMED } : c)),
    },
  }
}

/** 给界面/模型看的一句话摘要。 */
export function describeClaim(claim) {
  if (!claim) return ''
  const where = PATH_LABEL[claim.path] ?? claim.path
  const from = claim.text ? `「${claim.text}」` : '一次对话'
  return `${where}：从${from}里记下的`
}

/** 点号路径的中文名。给用户看的，不是给模型看的。 */
export const PATH_LABEL = {
  'identity.name': '名字',
  'identity.summary': '一句话介绍',
  'identity.role': '关系',
  'identity.since': '认识了多久',
  'voice.catchphrases': '口头禅',
  'voice.particles': '语气词',
  'voice.samples': '说话的例子',
  'emotion.attachment': '依恋类型',
  'emotion.whenAngry': '生气时的样子',
  'emotion.whenSad': '难过时的样子',
  'emotion.whenHappy': '开心时的样子',
  'emotion.triggers': '情绪触发点',
  'relationship.conflict.trigger': '吵架的起因',
  'relationship.conflict.reaction': '吵架时的反应',
  'relationship.conflict.reconcile': '怎么和好',
  'relationship.boundaries.unacceptable': '不能接受的事',
  'relationship.boundaries.sensitiveTopics': '敏感话题',
  'relationship.rhythm.activeHours': '活跃时段',
  'relationship.rhythm.replySpeed': '回复速度',
}

function readPath(obj, path) {
  let cur = obj
  for (const key of String(path).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[key]
  }
  return cur
}

/** 清空一个叶子。数组元素匹配则去掉那一个，字符串/数字清空。 */
function clearPath(obj, path) {
  const keys = String(path).split('.')
  const clone = structuredCloneSafe(obj)
  let cur = clone
  for (let i = 0; i < keys.length - 1; i++) {
    if (cur[keys[i]] == null || typeof cur[keys[i]] !== 'object') return clone
    cur = cur[keys[i]]
  }
  const last = keys[keys.length - 1]
  if (Array.isArray(cur[last])) cur[last] = []
  else if (typeof cur[last] === 'string') cur[last] = ''
  else if (typeof cur[last] === 'number') cur[last] = 0
  else cur[last] = ''
  return clone
}

function structuredCloneSafe(obj) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(obj)
    } catch {
      /* 落到下面 */
    }
  }
  return JSON.parse(JSON.stringify(obj))
}

function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a == null || b == null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    return a.every((x, i) => deepEqual(x, b[i]))
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    return ka.every((k) => deepEqual(a[k], b[k]))
  }
  return false
}
