/**
 * 承诺 —— 它答应过的事，和用户答应过的事。
 *
 * ── 为什么这和记忆不是一回事 ────────────────────────────────
 *
 * memory.js 记的是"发生过什么"，slots.js 记的是"关于某个对象的事实"。
 * 承诺记的是**还没发生的事**——它有到期时间，有完成状态，而且会过期。
 *
 * 这三者的读写模式完全不同：
 *   流水记忆  只写、按时间检索
 *   槽位      反复追加同一对象
 *   承诺      写入后要**反复回访**（到期了没？做完了没？）
 *
 * 混进记忆里的话，"下周三提交"这条会安静地躺在检索结果里，
 * 谁也不会在周三那天想起来看它。
 *
 * ── 抄 Miru 的三件事 ─────────────────────────────────────────
 *
 * 1. **秒级时间戳做 id 的一部分。** Miru 的注释写得很清楚：
 *    `parse_commitments derives cid from added-timestamp digits;
 *     minute-level precision collapses multiple same-response commits into one`
 *    ——同一次回复里说出两件事，分钟精度会让它们撞成一个 id。
 *
 * 2. **完成用模糊匹配标题。** 用户不会把"提交 ECCV 论文"一字不差地
 *    重复一遍，他会说"论文交了"。所以 `complete(title)` 走子串匹配。
 *
 * 3. **完成时同时写 active 和 done 两份。** active 里打 `[x]` 保留上下文，
 *    done 里追加一行做归档。只删不存的话，就再也不知道它做过什么了。
 *
 * ── 我加的：不做正则判断 ──────────────────────────────────
 *
 * 第一版我用正则匹配"明天""下周三""N 天后"来判断用户是不是在承诺。
 * 漏得很惨：`"这周内给你"`、`"等我忙完这段"`、`"月底前"` 全抓不到，
 * 而 `"下周三的会开完了"` 会被误判成新承诺。
 *
 * Miru 的做法是让模型读对话、输出结构化 commitment，且**明说什么时候不输出**：
 *   "还没做" / "下周再说" → 不输出
 *   模糊不清 → 不输出
 * 我把这条规则搬过来，正则只留给"这句话里有没有时间词"这种粗筛。
 *
 * @module deskpet-kit/core/commitments
 */

export const DIRECTION = Object.freeze({
  /** 用户答应要做的事（"我明天交"） */
  USER: 'user',
  /** 它答应要做的事（"我等你"、"我明天问你"） */
  PET: 'pet',
  /** 两人一起（"我们周末去看看"） */
  BOTH: 'both',
})

export const STATUS = Object.freeze({
  OPEN: 'open',
  DONE: 'done',
  DROPPED: 'dropped',
})

/**
 * 造一条承诺。
 *
 * 注意 `detail` / `due` 默认空串：没提到的截止时间不能编一个。
 * 编出来的 due 会让"到期提醒"在错误的时间响，比不提醒更糟。
 */
export function makeCommitment(spec = {}) {
  const now = spec.now ?? Date.now()
  const id = spec.id || commitId(spec.title ?? '', now)
  return {
    id,
    title: String(spec.title ?? '').trim(),
    detail: String(spec.detail ?? '').trim(),
    due: normalizeDue(spec.due),
    direction: spec.direction ?? DIRECTION.USER,
    status: spec.status ?? STATUS.OPEN,
    added_at: isoOf(now),
    completed_at: spec.completed_at ?? null,
    /** 用户原话。撤销和核对时靠它。 */
    source: String(spec.source ?? '').trim(),
  }
}

function isoOf(now) {
  return new Date(now).toISOString().replace(/\.\d{3}Z$/, '')
}

/**
 * id = 时间戳的 36 进制 + 标题哈希。
 *
 * 为什么带秒：同一轮回复里可能说出两件事，只靠标题哈希在两件事
 * 恰好同名时会撞；只靠时间戳在同秒内也会撞。两个一起用才不会。
 */
export function commitId(title, now = Date.now()) {
  let h = 2166136261
  const t = String(title)
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${now.toString(36)}${(h >>> 0).toString(36).slice(0, 6)}`
}

/**
 * 把 due 规范成 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM`。
 * 认不出就返回空串——**不要猜**。
 */
export function normalizeDue(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  // 已经是标准形态
  const m1 = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (m1) {
    const [, y, mo, d, hh, mm] = m1
    return hh ? `${y}-${mo}-${d} ${hh}:${mm}` : `${y}-${mo}-${d}`
  }
  // 中文日期
  const m2 = s.match(/(\d{4})年(\d{1,2})月(\d{1,2})日?(?:\s*(\d{1,2})[:点](\d{1,2})?)?/)
  if (m2) {
    const p = (n) => String(n).padStart(2, '0')
    const [, y, mo, d, hh, mm] = m2
    return hh ? `${y}-${p(mo)}-${p(d)} ${p(hh)}:${p(mm ?? 0)}` : `${y}-${p(mo)}-${p(d)}`
  }
  // 只有月日（今年）
  const m3 = s.match(/^(\d{1,2})月(\d{1,2})日?/)
  if (m3) {
    const p = (n) => String(n).padStart(2, '0')
    const y = new Date().getFullYear()
    return `${y}-${p(m3[1])}-${p(m3[2])}`
  }
  return ''
}

// ── 存储 ─────────────────────────────────────────────────────────

export function createCommitments() {
  return { items: new Map() }
}

/**
 * 加一条。**同名且还没完成的，不重复加**——同一件事说三遍不该有三个提醒。
 */
export function add(store, spec, now = Date.now()) {
  const title = String(spec.title ?? '').trim()
  if (!title) return { ok: false, reason: '缺少标题' }

  for (const c of store.items.values()) {
    if (c.status !== STATUS.OPEN) continue
    if (similarTitle(c.title, title)) {
      // 补充信息可以（新的 due 覆盖旧的），但不新建
      if (spec.due && !c.due) c.due = normalizeDue(spec.due)
      if (spec.detail && !c.detail) c.detail = String(spec.detail).trim()
      return { ok: true, commitment: c, action: 'merged' }
    }
  }

  const c = makeCommitment({ ...spec, now })
  store.items.set(c.id, c)
  return { ok: true, commitment: c, action: 'created' }
}

/**
 * 标题相似：一方包含另一方，或**最长公共子串够长**。
 *
 * 为什么要模糊：模型重述同一件事时措辞会变——
 * "提交 ECCV 论文" / "交论文" / "把 ECCV 投出去" 是同一件。
 *
 * 为什么用最长公共子串而不是 n-gram 比例：
 * 实测 "论文交了" 对 "提交 ECCV 论文"，2-gram 重合率只有 0.33
 * （标题里有 ECCV 这种字母段撑大了分母），会漏掉；
 * 而人一眼就知道这是在说同一件事——因为"论文"这个关键词在里面。
 * 公共子串抓住的正是关键词，不会被无关长度稀释。
 */
export function similarTitle(a, b) {
  const x = String(a).trim().toLowerCase()
  const y = String(b).trim().toLowerCase()
  if (!x || !y) return false
  if (x === y) return true
  if (x.includes(y) || y.includes(x)) return true
  // 关键词门槛：最短那一方长度的 40%，且至少 2 个字
  const need = Math.max(2, Math.floor(Math.min(x.length, y.length) * 0.4))
  return longestCommonSubstring(x, y) >= need
}

function longestCommonSubstring(a, b) {
  if (!a || !b) return 0
  let best = 0
  const prev = new Array(b.length + 1).fill(0)
  const cur = new Array(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : 0
      if (cur[j] > best) best = cur[j]
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j]
  }
  return best
}

/**
 * 标记完成。模糊匹配标题（抄 Miru 的 complete_commitment）。
 *
 * @returns {{ok, commitment?, reason?}}
 */
export function complete(store, titleOrId, now = Date.now()) {
  const q = String(titleOrId ?? '').trim()
  if (!q) return { ok: false, reason: '缺少标题' }

  // 先按 id 精确找
  if (store.items.has(q)) {
    const c = store.items.get(q)
    if (c.status === STATUS.DONE) return { ok: true, commitment: c, action: 'already' }
    c.status = STATUS.DONE
    c.completed_at = isoOf(now)
    return { ok: true, commitment: c, action: 'completed' }
  }

  // 再按标题模糊找（只找还没完成的）
  let best = null
  for (const c of store.items.values()) {
    if (c.status !== STATUS.OPEN) continue
    if (similarTitle(c.title, q)) {
      if (!best || c.title.length < best.title.length) best = c
    }
  }
  if (!best) {
    // 没找到未完成的——但可能早就完成了。
    // 这种情况回 not found 会误导（用户以为没记上），要明确说"已经做完了"。
    for (const c of store.items.values()) {
      if (c.status === STATUS.DONE && similarTitle(c.title, q)) {
        return { ok: true, commitment: c, action: 'already' }
      }
    }
    return { ok: false, reason: `没找到还没完成的「${q}」` }
  }

  best.status = STATUS.DONE
  best.completed_at = isoOf(now)
  return { ok: true, commitment: best, action: 'completed' }
}

export function drop(store, titleOrId, now = Date.now()) {
  const q = String(titleOrId ?? '').trim()
  const c = store.items.get(q)
  if (!c) return { ok: false, reason: '没找到' }
  c.status = STATUS.DROPPED
  c.completed_at = isoOf(now)
  return { ok: true, commitment: c }
}

/** 还没结束的。 */
export function open(store) {
  return [...store.items.values()].filter((c) => c.status === STATUS.OPEN)
}

/**
 * 该提的承诺。
 *
 * 三条判断：
 *   - 有 due 且已经过了 → 必提（人家答应的时间到了）
 *   - 有 due 且今天到期 → 提
 *   - 没 due 但放了超过 3 天 → 可以顺口问一句（别一直装不知道）
 *
 * 返回按紧急程度排序，最重要的在前。
 */
export function dueSoon(store, now = Date.now(), opts = {}) {
  const graceMs = opts.graceMs ?? 0
  const staleMs = opts.staleMs ?? 3 * 86400000
  const out = []
  for (const c of open(store)) {
    if (!c.due) {
      const age = now - new Date(c.added_at).getTime()
      if (age >= staleMs) out.push({ commitment: c, kind: 'stale', weight: 1 })
      continue
    }
    const at = parseDue(c.due)
    if (!at) continue
    const diff = at - now
    if (diff < -graceMs) {
      out.push({ commitment: c, kind: 'overdue', weight: 3, overdueMs: -diff })
    } else if (diff <= 86400000) {
      out.push({ commitment: c, kind: 'today', weight: 2 })
    }
  }
  out.sort((a, b) => b.weight - a.weight || (a.commitment.due || '').localeCompare(b.commitment.due || ''))
  return out
}

function parseDue(due) {
  const s = String(due ?? '')
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!m) return 0
  const [, y, mo, d, hh, mm] = m
  return new Date(
    Number(y), Number(mo) - 1, Number(d), Number(hh ?? 9), Number(mm ?? 0),
  ).getTime()
}

/**
 * 渲染成给模型看的一小段。
 *
 * 只列还没结束的，且最多 5 条——承诺列表会越来越长，
 * 全塞进去每轮都在为历史付 token。
 */
export function renderOpen(store, now = Date.now(), limit = 5) {
  const due = dueSoon(store, now)
  const rest = open(store).filter((c) => !due.some((d) => d.commitment.id === c.id))
  const ordered = [...due.map((d) => ({ c: d.commitment, tight: d.kind })), ...rest.map((c) => ({ c, tight: null }))]

  if (!ordered.length) return ''
  const lines = []
  for (const { c, tight } of ordered.slice(0, limit)) {
    const tag = tight === 'overdue' ? '（已过期）' : tight === 'today' ? '（今天）' : ''
    const dueText = c.due ? ` · ${c.due}` : ''
    const who = c.direction === DIRECTION.PET ? '我答应过：' : c.direction === DIRECTION.BOTH ? '我们说过：' : ''
    lines.push(`- ${who}${c.title}${dueText}${tag}`)
  }
  if (ordered.length > limit) lines.push(`（另有 ${ordered.length - limit} 件更早的）`)
  return lines.join('\n')
}

// ── 从对话里抽承诺的提示词 ──────────────────────────────────

/**
 * 抽承诺的指令。**照抄 Miru memory_prompts_v3.py Section E 的语义**，
 * 尤其是"什么时候不输出"——不写这一条，模型会把"还没做"也记成新承诺。
 */
export const EXTRACT_INSTRUCTION = `从下面这段对话里，找出**还没发生的**约定和待办。只输出 JSON，不要别的话。

两件事要分清：
- 承诺：还没发生，将来要做。"我明天交"、"等我忙完找你"、"周末去看电影"
- 已经做完：不要输出。"我交了"、"刚弄完"

不输出的情况（重要）：
- "还没做"、"下周再说"、"看情况" → 没有明确要做的事
- 假设、比喻、反问 → "要是我是你就好了" 不是承诺
- 描述过去的事 → "上次说要去结果没去"

输出格式：
{"commitments":[{"title":"≤20字，不带时间词","due":"","detail":"","direction":"user","source":"原话"}]}

字段：
- title：这件事叫什么。**不要写时间**（时间放 due）
- due：有明确时间才填，YYYY-MM-DD 或 YYYY-MM-DD HH:MM。**没提到就留空**，不要推断
- detail：补充信息，可以留空
- direction：user=用户要做 / pet=我（桌宠）要做 / both=一起
- source：用户的原话片段，用来以后核对

没有承诺就返回 {"commitments":[]}`

/**
 * 解析模型返回。宽容——模型经常包 markdown fence 或加解释。
 */
export function parseExtracted(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return []
  }
  const list = Array.isArray(data?.commitments) ? data.commitments : []
  return list
    .map((c) => ({
      title: String(c?.title ?? '').trim().slice(0, 40),
      due: normalizeDue(c?.due),
      detail: String(c?.detail ?? '').trim().slice(0, 200),
      direction: [DIRECTION.USER, DIRECTION.PET, DIRECTION.BOTH].includes(c?.direction)
        ? c.direction
        : DIRECTION.USER,
      source: String(c?.source ?? '').trim().slice(0, 200),
    }))
    .filter((c) => c.title)
}

export function serialize(store) {
  return { v: 1, items: [...store.items.values()] }
}

export function deserialize(data) {
  const store = createCommitments()
  if (!data || data.v !== 1) return store
  for (const c of data.items ?? []) if (c?.id) store.items.set(c.id, c)
  return store
}

// ── 提这件约定的措辞 ─────────────────────────────────────────

/**
 * 挑一件该提的。
 *
 * **每件只提一次。** 提过之后打上 `nudged_at`，同一天不再提同一件——
 * 反复追问会让"关心"变成"催债"，而催债是这段关系里最不想要的东西。
 * 但他自己说了"搞定了"，`complete()` 会把它移出待办，自然也就不再提。
 */
export function pickDue(store, opts = {}) {
  const { now = Date.now(), limit = 1 } = opts
  const today = new Date(now).toISOString().slice(0, 10)
  const candidates = dueSoon(store, now).filter((d) => {
    const c = d.commitment
    if (!c) return false
    // 今天已经提过这件了
    if (c.nudged_at && String(c.nudged_at).slice(0, 10) === today) return false
    // 提过三次就不再提了——他已经知道了，再提是我拎不清
    if ((c.nudge_count ?? 0) >= 3) return false
    return true
  })
  // 返回**一条**（不是数组）。调用方要判断的是"要不要现在提这件事"，
  // 单条最直接；要列全部用 renderOpen / dueSoon。
  // 返回数组会让 `due.commitment.id` 静默变成 undefined —— 实测踩到过。
  return candidates.length ? (candidates[0] ?? null) : null
}

/**
 * 把一件到期的事说出口。
 *
 * 三档措辞分开写，因为处境不同：
 *   过期了  —— 只问，不催，不说"你怎么还没"
 *   今天    —— 提一句，给他留余地
 *   放旧了  —— 轻轻问还做不做，允许他说不做了
 *
 * 共同点：**都不评价他**。这是"我记得你说过"，
 * 不是"你怎么又没做到"。
 */
export function renderDue(item, opts = {}) {
  const { name = '' } = opts
  const c = item?.commitment
  if (!c) return ''
  const title = c.title
  const who = c.direction === DIRECTION.PET

  if (who) {
    // 是我答应他的事。那我该做，不该拿它去问他。
    // 这时说的应该是"我记得我答应过"，而不是"你那个做得怎样"
    return item.kind === 'overdue'
      ? `我之前说过的「${title}」——我记着呢。`
      : `待会儿想弄一下「${title}」。`
  }

  if (item.kind === 'overdue') {
    const pool = [
      `「${title}」……后来怎么样了？`,
      `你之前提过的「${title}」，还顺利吗？`,
      `忽然想起来，「${title}」那件事后来呢。`,
    ]
    return pool[(c.id.charCodeAt(0) ?? 0) % pool.length]
  }

  if (item.kind === 'today') {
    const pool = [
      `今天是不是有「${title}」？`,
      `「${title}」是今天吧。`,
      `记得今天「${title}」。`,
    ]
    return pool[(c.id.charCodeAt(1) ?? 0) % pool.length]
  }

  // stale：没定时间，但放了很久。允许他说不做了
  const pool = [
    `对了，「${title}」还打算弄吗？`,
    `「${title}」那个，要是算了也没关系。`,
    `忽然想起「${title}」，还在做吗。`,
  ]
  return pool[(c.id.charCodeAt(2) ?? 0) % pool.length]
}

/** 提过之后记一笔。 */
export function markNudged(store, id, now = Date.now()) {
  const c = store.items.get(id)
  if (!c) return false
  c.nudged_at = isoOf(now)
  c.nudge_count = (c.nudge_count ?? 0) + 1
  return true
}
