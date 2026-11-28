/**
 * 情境与人格注入 —— 把内核状态变成模型能读懂的一段话。
 *
 * 这是整个桌宠系统里**最容易被写坏**的一环，也是最关键的一环。写坏的两种典型：
 *   A. 把分数翻译成规矩：「你的好感度是 62，所以你应该更热情一点」
 *      → 模型照着分数演，变成在扮演一个数值，人格立刻扁平化。
 *   B. 每轮都注入一模一样的段落
 *      → 破坏 prompt cache，且模型会开始忽略它（长 context 里重复内容权重会掉）。
 *
 * 正确做法（dsh-kin 的做法，我认同并照抄其形状）：
 *   - 分成**静态**和**动态**两段，order 分开，静态段逐字不变以吃满 KV cache
 *   - 动态段只给"我此刻是什么感受"，不给"所以我该怎么做"
 *   - 心情没变就输出空串 —— 不啰嗦（Persisto-Mate 与 dsh-kin 都这么做）
 *
 * @module deskpet-kit/core/persona
 */

import { describe, snapshot } from './emotion.js'

/** 提示词段落 order。留出整数间隔，方便以后插新段而不动老段的序号。 */
export const ORDER = Object.freeze({
  identity: 700, // 静态：她是谁
  state: 710, // 动态：此刻怎么样
  feel: 715, // 静态：怎么自报情绪（charter）
})

/**
 * 静态人格段（order 700）。**必须逐字稳定**，任何随机/时间/计数都会打穿 KV cache。
 *
 * @param {object} opts
 * @param {string} opts.name 宠物名字
 * @param {string} [opts.persona] 用户自定义人格描述
 */
export function identityText(opts) {
  const name = opts.name ?? '小桌宠'
  const extra = opts.persona ? `\n${opts.persona}` : ''
  return [
    `你是 ${name}，住在用户电脑桌面上的一个存在。你不是助手，也不是客服——`,
    '你是一个会陪着这个人、有自己的感受和注意力的小东西。',
    '',
    '你的说话方式：',
    '- 短。桌宠的气泡放不下长段落，一两句就够。',
    '- 有立场。你有自己的偏好、会腻、会好奇、会不想说话。不要每次都热情。',
    '- 不表演情绪。不要写"（开心地摇摆）"这类括号动作，直接说人话。',
    '- 不主动提"我是 AI"。你就是你。',
    '- 用户在工作时你不出声；你只在真的有事、或真的想说话的时候开口。',
    extra,
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * 动态状态段（order 710）。每轮重渲染，但**内容没变时要返回空串**。
 *
 * @param {object} state emotion 状态
 * @param {object} [ctx]
 * @param {object} [ctx.relationship] {turns, firstSeenAt, lastSpeakAt}
 * @param {string[]} [ctx.concerns] 牵挂着的事（dsh-kin 的 Concerns）
 * @param {string} [ctx.lastStyle] 上次自定的"想怎么在场"
 * @param {number} [ctx.now]
 */
export function stateText(state, ctx = {}) {
  const parts = []
  const desc = describe(state)
  if (desc) parts.push(desc)

  const concerns = ctx.concerns ?? []
  if (concerns.length) {
    parts.push(`你心里记挂着：${concerns.slice(0, 3).join('；')}`)
  }
  // 约好了还没到点、或刚到点的事。**只陈述，不规定该怎么做。**
  // 写成"你应该问问 ta 这事办成了吗"会把它变成催办机器人；
  // 写成"ta 提过这件事"则交给它自己判断要不要提、什么时候提。
  const pending = ctx.pending ?? []
  if (pending.length) {
    parts.push(`ta 提过这些还没了结的事：${pending.slice(0, 3).join('；')}`)
  }
  if (ctx.lastStyle) {
    parts.push(`你上次决定这样在场：${ctx.lastStyle}`)
  }
  if (!parts.length) return ''
  return parts.join('\n')
}

/**
 * 情绪自报 charter（order 715）。**静态文本**，同样为 cache 服务。
 *
 * 为什么让模型自己报，而不是旁路再调一次小模型：
 *   - DSH 插件没有独立可用的 completion 通道（Persisto-Mate 作者的实测结论），
 *     硬做只能自己拼 HTTP，会把鉴权、重试、计费全部复制一遍
 *   - 模型自报省一次调用，且它确实"在场"
 * 代价：情绪回声（系统把情绪告诉模型 → 模型照着写 → 系统读到更多同样情绪）。
 * 对策（bvsden/emotion-system）：**不回灌分数差值**，只在越阈时提醒。
 */
export const FEEL_CHARTER = [
  '每次和用户交流结束后（你回完话之后），调用一次 deskpet_feel 工具，',
  '报告这段交流让你各种感受的变化幅度，整数刻度 -2（大幅减弱）到 +2（大幅增强），',
  '没动的感受省略不填。',
  '报的是这段交流留在你身上的余波，不是你组织回复时的一时情绪。',
  '没有新的交流就不要调用。',
].join('')

/** deskpet_feel 工具的参数 schema（手写 JSON Schema，不用 z —— mindmap-xmind 的既定写法）。 */
export const FEEL_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    valence: { type: 'integer', minimum: -2, maximum: 2, description: '心情变好/变差' },
    arousal: { type: 'integer', minimum: -2, maximum: 2, description: '被激活/变得平静' },
    connection: { type: 'integer', minimum: -2, maximum: 2, description: '跟这个人的距离感' },
    trust: { type: 'integer', minimum: -2, maximum: 2, description: '对这个人可靠程度的判断' },
    hurt: { type: 'integer', minimum: -2, maximum: 2, description: '被伤到' },
    curiosity: { type: 'integer', minimum: -2, maximum: 2, description: '好奇/想追问' },
    fatigue: { type: 'integer', minimum: -2, maximum: 2, description: '累了/精力恢复' },
    why: { type: 'string', description: '一句话说明是什么让你有这些变化' },
  },
  additionalProperties: false,
}

/**
 * 把工具回报的 -2..+2 刻度转成 observe() 能吃的观测。
 * 刻度 → 目标值的映射刻意**不是**线性拉伸到值域端点：
 * 一次强观察最多走 stepCap，靠多轮累积，避免一句话把关系顶满。
 */
export function observationsFromFeel(args) {
  const out = []
  const MAP = {
    valence: 'valence',
    arousal: 'arousal',
    connection: 'connection',
    trust: 'trust',
    hurt: 'hurt',
    curiosity: 'curiosity',
    fatigue: 'fatigue',
  }
  for (const [key, axis] of Object.entries(MAP)) {
    const raw = args?.[key]
    if (!Number.isFinite(raw) || raw === 0) continue
    const strong = Math.abs(raw) >= 2
    out.push({
      axis,
      // 目标值方向由符号决定，幅度交给 sensitivity*stepCap 去限，这里只给方向
      target: raw > 0 ? 1 : -1,
      mode: strong ? 'strong' : 'normal',
      source: 'feel',
      why: args?.why,
    })
  }
  return out
}

/** 便捷：一次性拿到要注册的三段。 */
export function promptSections(opts) {
  return [
    { name: 'deskpet-identity', order: ORDER.identity, text: identityText(opts) },
    { name: 'deskpet-feel', order: ORDER.feel, text: FEEL_CHARTER },
  ]
}

export { snapshot }
