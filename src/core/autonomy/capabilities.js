/**
 * 能力对齐层（Capability Alignment）
 * ══════════════════════════════════════════════════════════════════════════
 * brain 抽到的动作名，渲染层未必有对应的帧可播。
 * 这个模块负责把两者对上：**能演就演，演不了就降级，绝不让桌宠卡死。**
 *
 * ── 为什么需要这一层 ────────────────────────────────────────────────
 * 现在有四个模块各自会产出"动作名"，而且它们是并行开发的、接口还没定：
 *   · `src/core/autonomy/brain.js`   —— 决定"现在想做什么"，产出 action
 *   · `src/core/motion/`             —— 产出"动作长什么样"（姿势库）
 *   · `src/core/expression/`          —— 表情与口型
 *   · `src/core/roam/`                —— 桌面漫游
 * brain 的动作清单（idle/look/wave/walk/point/cheer/sleep/tired/sit/hurt/
 * attack）和 motion 的姿势清单、像素帧表名（idle_down/walk_down/…）并不
 * 一一对应，而且姿势库还没落地。**两边对不上是常态，不是异常。**
 *
 * 以前这件事靠人手维护一张清单：`brain.setAvailable('wave', true)`。
 * 清单会过期（姿势库落地了没人改、帧被删了没人改），于是桌宠要么
 * 抽到没帧可播的动作（画成空气），要么明明有帧却一直不敢动。
 *
 * ── 这一层的做法 ────────────────────────────────────────────────────
 * 1. 接线方在运行时把"渲染层实际有什么"读出来，做成一份**能力清单**传进来：
 *      { actions: ['idle','walk','attack','hurt'], expressions: [...], visemes: [...] }
 * 2. 本模块做三件事：
 *      · 给出**每个 brain action 的降级结论**（能演 → 原名；不能 → idle）+ 理由
 *      · 给出**哪些动作该被关掉**（避免抽到没帧可播的）
 *      · 给出**修正后的 mood → 动作映射**（保证情绪反应不会返回演不了的动作）
 * 3. `sync(brain, capabilities)` 一把把结论写进 brain（关掉没有的、放开有的）。
 *
 * ── 关键设计决定 ────────────────────────────────────────────────────
 * · **降级目标只有一个：`idle`。** 不做"wave → look → idle"这种链式降级。
 *   理由：链式降级要求每一级都"语义相近"，一旦猜错就是演一个语义不对的
 *   姿势（比如把"欢呼"降成"环顾"），比站着更糟。站着永远安全、永远有帧。
 *   （上游 `dsh-chicken-pet` 的精灵图契约里 `idle` 也是兜底行。）
 * · **`idle` 永远可演。** 即使能力清单是空的、或者接线方忘了调用 sync，
 *   桌宠也只会一直站着，不会"卡在无动作状态"（那个状态会让渲染层无从下手）。
 * · **不 import motion / expression / roam。** 那些模块的接口还没定，
 *   而且它们是渲染层的事，本模块只接受一份"能力清单"作为参数 ——
 *   这正是解耦的关键：清单从哪来都行，本模块只管对齐。
 * · **零依赖、零随机、零时间。** 纯函数，输入相同输出必然相同，可测。
 *
 * ── 思路来源（借鉴模式，未复制任何代码，因此无需保留其版权声明）──
 * · **PixiJS**（MIT）—— 缺失的贴图回落到 `Texture.EMPTY`，永远给渲染层
 *   一个能画的东西，而不是让渲染层自己崩。https://github.com/pixijs/pixijs
 * · **XState**（MIT）—— 状态机里没有匹配转移时走 `defaultTransitions`
 *   （initial 转移），也就是"事先指定一个兜底目标"，而不是运行时抛错。
 *   https://github.com/statelyai/xstate
 * · **SIP 的能力协商**（协议概念，非代码）—— 双方把支持项取交集，
 *   不交集的部分降级，而不是让一方拒绝服务。
 * · 另见 `src/core/autonomy/brain.js` 文件头：整体移植自
 *   `lizhuangCoding/dsh-chicken-pet`（MIT, Copyright (c) 2026
 *   dsh-chicken-pet contributors）的 `src/client/brain.ts`。
 */

import { ACTIONS, MOOD_ACTION } from './brain.js'

// ══════════════════════════════════════════════════════════════════════
// 常量
// ══════════════════════════════════════════════════════════════════════

/**
 * 兜底动作。任何降级最终都落到它身上。
 *
 * 它同时是"永远可演"的动作 —— `idle` 对应 `idle_down` 帧，任何渲染层
 * 都有它。
 */
export const DEFAULT_ACTION = 'idle'

/**
 * 能力别名：渲染层的能力名 → 它能覆盖的 brain 动作名。
 *
 * 例：渲染层只有一套 `run` 姿势（motion 库的姿势表里有 `run`），那 brain
 * 的 `walk` 也算有帧可播 —— 动作名仍然是 `walk`（brain 的契约：它只发明
 * `ACTIONS` 里的名字），具体用哪套姿势由渲染层决定。
 *
 * 注意方向：这是"能力名 → brain 动作名"，不是反过来。
 */
export const ACTION_ALIASES = Object.freeze({
  run: 'walk',
  jog: 'walk',
})

/**
 * 归一化名字时剥掉的后缀。
 *
 * 像素帧表用的是 `idle_down` / `walk_down` / `attack_down` / `hurt_down`
 * 这种"动作_朝向"的名字，而 brain 用的是 `idle` / `walk`。渲染层把帧表
 * 导成能力清单时，名字很可能带着这些后缀。
 *
 * 长的排前面（`_down_left` 要先于 `_left` 被剥掉）。
 */
const NAME_SUFFIXES = Object.freeze([
  '_down_left', '_down_right', '_up_left', '_up_right',
  '_down', '_up', '_left', '_right',
])

/** 能力清单的三个种类。 */
export const CAPABILITY_KINDS = Object.freeze(['actions', 'expressions', 'visemes'])

// ══════════════════════════════════════════════════════════════════════
// 名字归一化
// ══════════════════════════════════════════════════════════════════════

/**
 * 把一个能力名归一化成 brain 认识的名字。
 *
 * · 去掉首尾空白、转小写
 * · 剥掉方向/朝向后缀（`idle_down` → `idle`，`walk_left` → `walk`）
 * · 非字符串一律当作空名
 *
 * @param {string} name
 * @returns {string} 归一化后的名字；无法识别时是空串
 */
export function normalizeName(name) {
  if (typeof name !== 'string') return ''
  let n = name.trim().toLowerCase()
  if (!n) return ''
  for (;;) {
    let stripped = false
    for (const suffix of NAME_SUFFIXES) {
      if (n.length > suffix.length && n.endsWith(suffix)) {
        n = n.slice(0, -suffix.length)
        stripped = true
        break
      }
    }
    if (!stripped) return n
  }
}

/**
 * 归一化一份能力清单。
 *
 * 清单里的**顺序会被保留**：渲染层把默认项写在第一位，"第一个" 就是兜底项
 * （表情/口型缺一个时回落到它）。所以这里只去重，不排序。
 *
 * @param {Object} [capabilities]
 * @param {string[]} [capabilities.actions] 渲染层能播的动作名
 * @param {string[]} [capabilities.expressions] 可用的表情名
 * @param {string[]} [capabilities.visemes] 可用的口型名
 * @returns {{ actions: string[], expressions: string[], visemes: string[] }}
 */
export function normalizeCapabilities(capabilities) {
  const caps = capabilities && typeof capabilities === 'object' ? capabilities : {}
  const pick = (list) => {
    if (!Array.isArray(list)) return []
    const seen = new Set()
    for (const item of list) {
      const n = normalizeName(item)
      if (n) seen.add(n)
    }
    return [...seen]
  }
  return {
    actions: pick(caps.actions),
    expressions: pick(caps.expressions),
    visemes: pick(caps.visemes),
  }
}

// ══════════════════════════════════════════════════════════════════════
// 解析
// ══════════════════════════════════════════════════════════════════════

/**
 * 一次解析的结论。形状固定，接线方可以照着写日志。
 *
 * @typedef {Object} Resolution
 * @property {string} action     最终要演的动作（永远在 ACTIONS 清单里）
 * @property {string} requested  原本要演的动作
 * @property {boolean} supported 原本要演的动作有没有能力可演
 * @property {string} reason     机器可读的原因码
 * @property {string} detail     人能读的一句话说明
 */

/**
 * 建立"渲染层能力 → brain 动作"的索引。
 *
 * @param {Object} [capabilities]
 * @returns {{ caps: { actions: string[], expressions: string[], visemes: string[] }, actions: Map<string, { via: string, alias: boolean }> }}
 */
function buildIndex(capabilities) {
  const caps = normalizeCapabilities(capabilities)
  const actions = new Map()
  // 先收精确匹配，再收别名 —— 两者都有时精确匹配优先。
  for (const name of caps.actions) {
    if (ACTIONS.includes(name) && !actions.has(name)) {
      actions.set(name, { via: name, alias: false })
    }
  }
  for (const name of caps.actions) {
    const target = ACTION_ALIASES[name]
    if (!target) continue
    if (!ACTIONS.includes(target)) continue
    if (actions.has(target)) continue
    actions.set(target, { via: name, alias: true })
  }
  return { caps, actions }
}

/**
 * 解析一个 brain 动作。
 *
 * @param {string} action
 * @param {Object} [capabilities]
 * @returns {Resolution}
 */
export function resolveAction(action, capabilities) {
  return resolveActionWith(action, buildIndex(capabilities))
}

/**
 * 用现成的索引解析（省掉重复建索引）。
 *
 * @param {string} action
 * @param {{ caps: Object, actions: Map<string, { via: string, alias: boolean }> }} index
 * @returns {Resolution}
 */
function resolveActionWith(action, index) {
  const requested = normalizeName(action)
  const fallback = DEFAULT_ACTION

  if (!requested) {
    return {
      action: fallback,
      requested: '',
      supported: false,
      reason: 'unknown-action',
      detail: '动作名为空，降级到 idle',
    }
  }
  if (!ACTIONS.includes(requested)) {
    return {
      action: fallback,
      requested,
      supported: false,
      reason: 'unknown-action',
      detail: `动作 ${requested} 不在 brain 的动作清单里，降级到 idle`,
    }
  }
  if (requested === fallback) {
    return {
      action: fallback,
      requested,
      supported: true,
      reason: 'ok',
      detail: 'idle 永远有帧可播',
    }
  }
  const { caps, actions } = index
  if (caps.actions.length === 0 && caps.expressions.length === 0 && caps.visemes.length === 0) {
    return {
      action: fallback,
      requested,
      supported: false,
      reason: 'no-manifest',
      detail: '没有提供能力清单，按"只有 idle 可演"处理',
    }
  }
  const hit = actions.get(requested)
  if (hit) {
    return {
      action: requested,
      requested,
      supported: true,
      reason: hit.alias ? 'alias' : 'ok',
      detail: hit.alias
        ? `渲染层的 ${hit.via} 顶替 ${requested}`
        : `渲染层有 ${requested} 的帧`,
    }
  }
  return {
    action: fallback,
    requested,
    supported: false,
    reason: 'renderer-missing',
    detail: `渲染层没有 ${requested} 的帧，降级到 idle`,
  }
}

/**
 * 解析所有 brain 动作。
 *
 * @param {Object} [capabilities]
 * @returns {Record<string, Resolution>} key 是动作名
 */
export function resolveAll(capabilities) {
  const index = buildIndex(capabilities)
  const out = {}
  for (const action of ACTIONS) out[action] = resolveActionWith(action, index)
  return out
}

/**
 * 哪些 brain 动作现在没有能力可演 —— 这些应当被 `setAvailable(..., false)` 关掉。
 *
 * 关掉的收益有两个：
 *   · 引擎不会再抽到没帧可播的动作（抽到也只会退化成 idle，不如不抽）
 *   · 掷骰的权重分布会自动让位给能演的动作（池子本来就按可用性过滤）
 *
 * @param {Object} [capabilities]
 * @returns {string[]} 按 ACTIONS 的顺序
 */
export function unavailableActions(capabilities) {
  const all = resolveAll(capabilities)
  return ACTIONS.filter((action) => !all[action].supported)
}

/**
 * 哪些 brain 动作现在有能力可演。
 *
 * @param {Object} [capabilities]
 * @returns {string[]} 按 ACTIONS 的顺序
 */
export function availableActions(capabilities) {
  const all = resolveAll(capabilities)
  return ACTIONS.filter((action) => all[action].supported)
}

/**
 * 解析一个情绪应该演什么动作。
 *
 * 情绪 → 动作的原始映射在 `brain.js` 的 `MOOD_ACTION` 里（neutral/happy/
 * excited/down/tired/hurt）。如果那个目标动作现在演不了，这里给一个
 * **一定演得了**的替代（idle）。
 *
 * 注意：brain 内部也会做同样的降级（它的 `resolveAction` 找不到帧就回落到
 * idle），所以这个函数不会和引擎打架；它是给接线方**提前**问一句用的 ——
 * 比如想知道"这次情绪变化到底演了什么"，或者决定要不要弹气泡。
 *
 * @param {string} mood
 * @param {Object} [capabilities]
 * @returns {Resolution & { mood: string }}
 */
export function resolveMoodAction(mood, capabilities) {
  const key = normalizeName(mood)
  const requested = MOOD_ACTION[key] ?? DEFAULT_ACTION
  const resolution = resolveAction(requested, capabilities)
  return {
    mood: key,
    action: resolution.action,
    requested: resolution.requested,
    supported: resolution.supported,
    reason: MOOD_ACTION[key] ? resolution.reason : 'unknown-mood',
    detail: MOOD_ACTION[key]
      ? resolution.detail
      : `情绪 ${key || '(空)'} 不在 moodKey() 的取值范围里，用 idle`,
  }
}

/**
 * 修正后的 mood → 动作映射：每个情绪都指向一个**保证演得了**的动作。
 *
 * @param {Object} [capabilities]
 * @returns {Record<string, string>} mood → action
 */
export function moodActionMap(capabilities) {
  const out = {}
  for (const mood of Object.keys(MOOD_ACTION)) {
    out[mood] = resolveMoodAction(mood, capabilities).action
  }
  return out
}

/**
 * 解析任意一种能力（表情 / 口型）。
 *
 * 表情和口型没有"必须有一个能演"的压力（没有表情时桌宠照样能动），
 * 所以这里的兜底是**清单里的第一个**（渲染层自己的默认值），没有就 null。
 *
 * @param {'actions'|'expressions'|'visemes'} kind
 * @param {string} name
 * @param {Object} [capabilities]
 * @returns {{ kind: string, name: string|null, requested: string, supported: boolean, reason: string, detail: string }}
 */
export function resolveCapability(kind, name, capabilities) {
  const caps = normalizeCapabilities(capabilities)
  const list = Array.isArray(caps[kind]) ? caps[kind] : []
  const requested = normalizeName(name)
  if (list.length === 0) {
    return {
      kind,
      name: null,
      requested,
      supported: false,
      reason: 'no-manifest',
      detail: `没有可用的 ${kind} 清单`,
    }
  }
  if (requested && list.includes(requested)) {
    return {
      kind,
      name: requested,
      requested,
      supported: true,
      reason: 'ok',
      detail: `${kind} ${requested} 可用`,
    }
  }
  return {
    kind,
    name: list[0],
    requested,
    supported: false,
    reason: 'missing',
    detail: `${kind} ${requested || '(空)'} 不可用，退到 ${list[0]}`,
  }
}

/**
 * 解析一个表情名。
 *
 * @param {string} name
 * @param {Object} [capabilities]
 * @returns {{ kind: string, name: string|null, requested: string, supported: boolean, reason: string, detail: string }}
 */
export function resolveExpression(name, capabilities) {
  return resolveCapability('expressions', name, capabilities)
}

/**
 * 解析一个口型名。
 *
 * @param {string} name
 * @param {Object} [capabilities]
 * @returns {{ kind: string, name: string|null, requested: string, supported: boolean, reason: string, detail: string }}
 */
export function resolveViseme(name, capabilities) {
  return resolveCapability('visemes', name, capabilities)
}

// ══════════════════════════════════════════════════════════════════════
// 同步到 brain
// ══════════════════════════════════════════════════════════════════════

/**
 * 把能力清单同步进 brain：没能力的关掉，有能力的打开。
 *
 * 幂等：同样的清单连着调两次，第二次 `changed` 是空的。
 *
 * @param {import('./brain.js').AutonomyBrain} brain
 * @param {Object} [capabilities]
 * @returns {{
 *   actions: Record<string, Resolution>,
 *   moodActions: Record<string, string>,
 *   enabled: string[],
 *   disabled: string[],
 *   changed: string[],
 *   brainActions: string[],
 * }}
 */
export function sync(brain, capabilities) {
  if (!brain || typeof brain.setAvailable !== 'function') {
    throw new TypeError('sync(brain, capabilities): brain 必须提供 setAvailable(action, boolean)')
  }
  const actions = resolveAll(capabilities)
  const before = new Set(typeof brain.availableActions === 'function' ? brain.availableActions() : [])
  for (const action of ACTIONS) {
    brain.setAvailable(action, actions[action].supported)
  }
  const after = new Set(typeof brain.availableActions === 'function' ? brain.availableActions() : [])
  const names = new Set([...before, ...after])
  return {
    actions,
    moodActions: moodActionMap(capabilities),
    enabled: ACTIONS.filter((action) => actions[action].supported),
    disabled: ACTIONS.filter((action) => !actions[action].supported),
    changed: [...names].filter((name) => before.has(name) !== after.has(name)).sort(),
    brainActions: [...after].sort(),
  }
}

/**
 * 一份人类能读的能力报告（给日志 / 设置页用）。
 *
 * @param {Object} [capabilities]
 * @returns {{
 *   actions: string[],
 *   expressions: string[],
 *   visemes: string[],
 *   supported: string[],
 *   unsupported: string[],
 *   missing: string[],
 *   moodActions: Record<string, string>,
 * }}
 */
export function capabilityReport(capabilities) {
  const caps = normalizeCapabilities(capabilities)
  const resolutions = resolveAll(capabilities)
  const supported = ACTIONS.filter((action) => resolutions[action].supported)
  const unsupported = ACTIONS.filter((action) => !resolutions[action].supported)
  return {
    actions: caps.actions,
    expressions: caps.expressions,
    visemes: caps.visemes,
    supported,
    unsupported,
    missing: unsupported.filter((action) => action !== DEFAULT_ACTION),
    moodActions: moodActionMap(capabilities),
  }
}
