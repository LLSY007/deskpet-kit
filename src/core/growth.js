/**
 * 关系成长曲线 —— 把真实发生的关系「呈现」出来，绝不反过来指挥模型演。
 *
 * ── 铁律：只呈现，不驱动 ─────────────────────────────────────
 *
 * 这个模块的存在，是为了回答一个问题：「我们认识多久了、关系走到哪了」。
 * 答案必须从**真实数据**里长出来，而不是从一份"亲密度分数"里推出来。
 *
 * 为什么这么拧：一旦把"关系进度"变成一个数字、再让模型看着这个数字演戏，
 * 它就会照着刻度去讨好——connection 到了 0.6 就"该"撒娇、到了 0.8 就"该"
 * 说想你。那是在**演关系**，不是**有关系**（见 persona.js 开头那段写坏法）。
 *
 * 所以这里每个里程碑都是**已经发生的事实**：
 *   - 「第一次聊天」= 真有那么一天，那天 userMessages/turns > 0；
 *   - 「它第一次主动找你」= 后端真的记过一次主动开口的时间戳；
 *   - 「认识 30 天」= 从第一天有数据到今天，日期差真满 30；
 *   - 「记住了 100 件事」= memory.records 真到了 100 条。
 * 没有任何一个是"算出来的进度"。空数据就是空，不造假。
 *
 * ── 数据形状 ─────────────────────────────────────────────
 *
 * 快照（snapshot）是一天一条：`{ date, connection, turns, memories,
 * userMessages, at }`。connection 是慢变量 [0,1]（半衰 48h），
 * 这里只是把它**抄进快照**供前端画曲线，不拿它做任何判断。
 *
 * 日期用本地时区的 YYYY-MM-DD（与 index.js 的 todayKey 一致），
 * 所有函数纯、可单测、不改入参。
 *
 * @module deskpet-kit/core/growth
 */

const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0))
const DAY_MS = 86_400_000
/** 最多保留多少天。一年 365 条，再多就丢最旧的。 */
const MAX_SNAPSHOTS = 365

/**
 * 一天的快照。
 *
 * @param {object} input
 * @param {string} input.date        YYYY-MM-DD
 * @param {number} input.connection  亲近度 [0,1]（抄自 emotion.values.connection）
 * @param {object} [input.stats]     当天累计（turns/toolCalls/memories/userMessages/firstAt/lastAt）
 * @returns {{date:string, connection:number, turns:number, memories:number, userMessages:number, at:number|null}}
 */
export function snapshotOf({ date, connection, stats = {} } = {}) {
  return {
    date: String(date ?? ''),
    connection: clamp01(connection),
    turns: Number(stats.turns ?? 0),
    memories: Number(stats.memories ?? 0),
    userMessages: Number(stats.userMessages ?? 0),
    at: stats.lastAt ?? stats.firstAt ?? null,
  }
}

/**
 * 追加（或替换）一条快照。纯函数，返回新数组，不改入参。
 *
 * 规则：
 *   - 同一 date 已经有一条 → 用新快照**替换**它。理由：快照是"这一天收尾时"
 *     采的样，最后一次最完整（跨天若被多次触发，最后一次统计最全）。
 *   - 不同 date → 追加。
 *   - 始终按 date 字符串升序（时间轴从左到右）。
 *   - 最多保留 {@link MAX_SNAPSHOTS} 条，超了丢**最旧**的（保住最近一年）。
 */
export function pushSnapshot(snapshots, snap) {
  const list = Array.isArray(snapshots) ? [...snapshots] : []
  if (!snap || !String(snap.date ?? '')) return list
  const date = String(snap.date)
  const i = list.findIndex((s) => s?.date === date)
  if (i >= 0) list[i] = snap
  else list.push(snap)
  list.sort((a, b) => String(a.date).localeCompare(String(b.date)))
  return list.length > MAX_SNAPSHOTS ? list.slice(-MAX_SNAPSHOTS) : list
}

/** `YYYY-MM-DD` → 本地 0 点 Date。非法返回 null。 */
function parseDate(dateStr) {
  const d = new Date(`${String(dateStr ?? '')}T00:00:00`)
  return Number.isNaN(d.getTime()) ? null : d
}

/** 两个 YYYY-MM-DD 相差多少天（from → to，可负）。非法返回 0。 */
function dateDiffDays(from, to) {
  const a = parseDate(from)
  const b = parseDate(to)
  if (!a || !b) return 0
  return Math.round((b - a) / DAY_MS)
}

/** `YYYY-MM-DD` 排序后的快照里，第一条"真有活动"的。 */
function firstActiveDay(list) {
  for (const s of list) {
    if (Number(s.userMessages ?? 0) > 0 || Number(s.turns ?? 0) > 0) return s
  }
  return null
}

/**
 * 从真实数据算出里程碑。返回数组 `[{id, at, title, detail}]`，
 * 全部是**已发生的事实**，空数据返回 []，不造假。
 *
 * @param {object} input
 * @param {Array}  [input.snapshots] 快照数组（升序）
 * @param {object} [input.today]     runtime.today（含 key/turns/userMessages/...）
 * @param {number} [input.memCount]  runtime.memory.records.size
 * @param {object} [input.meta]      { firstReachOutAt }
 */
export function computeMilestones({ snapshots = [], today = {}, memCount = 0, meta = {} } = {}) {
  const out = []
  const list = [...snapshots].sort((a, b) => String(a.date).localeCompare(String(b.date)))

  // 1) 第一次聊天：快照里第一条有活动的一天；快照还没有但今天有，就用今天。
  const firstChat = firstActiveDay(list)
  const todayActive = Number(today.userMessages ?? 0) > 0 || Number(today.turns ?? 0) > 0
  if (firstChat || todayActive) {
    const src = firstChat ?? { date: today.key, userMessages: today.userMessages, turns: today.turns }
    const n = Number(src.userMessages ?? 0) || Number(src.turns ?? 0)
    out.push({ id: 'first-chat', at: String(src.date ?? ''), title: '第一次聊天', detail: `这天你说了 ${n} 句` })
  }

  // 2) 它第一次主动找你：只有后端真记过时间戳才给（自动主动开口那次）。
  if (meta.firstReachOutAt) {
    out.push({ id: 'first-reach-out', at: meta.firstReachOutAt, title: '它第一次主动找你', detail: '' })
  }

  // 3) 认识 30 天：从第一天有数据（快照首条，或今天）到今天，日期差满 30。
  const todayStr = String(today.key ?? '')
  const firstDateStr = list.length ? String(list[0].date) : todayStr
  if (firstDateStr) {
    const days = dateDiffDays(firstDateStr, todayStr || firstDateStr)
    if (days >= 30) {
      out.push({
        id: 'days-30',
        at: todayStr || firstDateStr,
        title: '认识 30 天',
        detail: `从 ${firstDateStr} 到今天已经 ${days} 天`,
      })
    }
  }

  // 4) 记住了 100 件事：memory 里真存了这么多条。
  if (Number(memCount) >= 100) {
    out.push({ id: 'memories-100', at: Date.now(), title: '记住了 100 件事', detail: `记住了 ${memCount} 件事` })
  }

  return out
}

/**
 * 给前端的汇总对象。前端拿它直接画曲线、摆里程碑。
 *
 * @param {Array} snapshots  快照数组
 * @param {Array} milestones computeMilestones 的产物
 * @returns {{days:number, curve:Array<{date:string,connection:number}>, milestones:Array, latest:object|null, first:object|null}}
 */
export function renderGrowth(snapshots, milestones) {
  const list = Array.isArray(snapshots) ? snapshots : []
  return {
    days: list.length,
    curve: list.map((s) => ({ date: String(s.date ?? ''), connection: clamp01(s.connection) })),
    milestones: Array.isArray(milestones) ? milestones : [],
    latest: list.length ? list[list.length - 1] : null,
    first: list.length ? list[0] : null,
  }
}
