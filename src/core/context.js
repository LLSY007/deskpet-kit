/**
 * 多轮上下文内核 —— 桌宠"刚才聊到哪"的载体。
 *
 * 与 memory.js（长期记忆）互补而不冲突：
 *  - memory.js 是**跨天检索式**，回答"你以前说过什么"；
 *  - 这里的 context 是**当天短窗口顺序式**，回答"我们刚才聊到哪"。
 * 前者按语义取回，后者按时间顺序给最近几轮，两者不共享状态。
 *
 * 零依赖纯函数，可独立测试；持久化交给 index.js 的 storageDomain。
 *
 * @module deskpet-kit/core/context
 */

const DAY = 86_400_000
const MAX_TEXT = 80

/** 角色 → 展示名。默认"你"说、"她"回，但宠物名不同时可覆盖。 */
const DEFAULT_LABELS = Object.freeze({ user: '你', pet: '她' })

/**
 * 新建一个空的多轮上下文窗口。
 *
 * @param {object} [opts]
 * @param {number} [opts.maxTurns] 保留的最近轮数，默认 6
 * @returns {{ turns: Array, maxTurns: number }}
 */
export function createContext(opts = {}) {
  return { turns: [], maxTurns: opts.maxTurns ?? 6 }
}

/**
 * 追加一轮对话。超出 maxTurns 时把最旧的 shift 掉（环形窗口）。
 *
 * @param {{ turns: Array, maxTurns: number }} ctx
 * @param {{ role: 'user'|'pet', text: string, t: number }} turn
 */
export function pushContext(ctx, turn) {
  ctx.turns.push(turn)
  while (ctx.turns.length > ctx.maxTurns) ctx.turns.shift()
}

/**
 * 把窗口内的最近几轮拼成给模型看的文本块。
 *
 * 只保留 t 落在 [now - 24h, now] 内的条目，再取最近 maxTurns 条。
 * 空时返回 ''（调用方用 .filter(Boolean) 自动滤掉空块）。
 *
 * @param {{ turns: Array, maxTurns: number }} ctx
 * @param {number} [now]
 * @param {{ user?: string, pet?: string }} [labels]
 * @returns {string}
 */
export function renderContext(ctx, now = Date.now(), labels = {}) {
  const L = { ...DEFAULT_LABELS, ...labels }
  const lo = now - DAY
  const recent = ctx.turns
    .filter((t) => t.t >= lo && t.t <= now)
    .slice(-ctx.maxTurns)
  if (!recent.length) return ''

  const lines = ['[刚才聊到]']
  for (const turn of recent) {
    const label = turn.role === 'user' ? L.user : L.pet
    let text = String(turn.text ?? '').trim()
    if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '…'
    lines.push(`- ${label}：${text}`)
  }
  return lines.join('\n')
}

/**
 * 序列化为可落盘形态。
 *
 * @param {{ turns: Array, maxTurns: number }} ctx
 * @returns {{ v: 1, maxTurns: number, turns: Array }}
 */
export function serializeContext(ctx) {
  return {
    v: 1,
    maxTurns: ctx.maxTurns,
    turns: ctx.turns.map((t) => ({ role: t.role, text: t.text, t: t.t })),
  }
}

/**
 * 从落盘形态恢复。数据非法或版本不是 1 时返回空 context。
 *
 * @param {object} data
 * @param {object} [opts]
 * @returns {{ turns: Array, maxTurns: number }}
 */
export function deserializeContext(data, opts = {}) {
  const ctx = createContext(opts)
  if (!data || data.v !== 1) return ctx
  ctx.maxTurns = data.maxTurns ?? ctx.maxTurns
  for (const t of data.turns ?? []) {
    ctx.turns.push({ role: t.role, text: t.text, t: t.t })
  }
  while (ctx.turns.length > ctx.maxTurns) ctx.turns.shift()
  return ctx
}
