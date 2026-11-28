/**
 * 能力清单的**权威来源**。
 *
 * ── 为什么需要这个文件 ────────────────────────────────────────────────
 *
 * `capabilities.js` 解决的是"brain 想演的动作，渲染层演不了怎么办"（降级）。
 * 但它留了一个悬案：**`capabilities.actions` 这份清单由谁定义？**
 *
 * 桌宠项目里，动作名来自两个互不相干的地方：
 *
 *   · 像素帧表（`src/core/portrait.js` 的 `assembleClips`）——
 *     键形如 `idle_down` / `walk_down` / `attack_down` / `hurt_down`
 *   · motion 姿势库（`src/core/motion/`，与本文件并行开发中）——
 *     姿势名形如 `idle` / `walk` / `run` / `wave` / `point` / `cheer` / `sit` …
 *
 * 两边的名字**不一样**（像素帧带方向后缀，姿势库不带；姿势库有 `run`，
 * 像素帧的默认四组里没有 `run`），手写一份清单 inevitably 会过期：
 * 加一组新像素帧、姿势库补一个姿势，纸面清单就撒谎了。
 *
 * 所以本文件的定位是：**把渲染层真实存在的东西读出来，汇成一份清单。**
 * 它不猜、不补、不美化 —— 帧表里有 `walk` 才列 `walk`，姿势库里有 `run`
 * 才列 `run`。谁有帧谁说话。
 *
 * ── 做法 ──────────────────────────────────────────────────────────────
 *
 *   渲染层实物（像素帧表 / 姿势清单 / 表情清单 / 口型清单）
 *        │
 *        ▼
 *   buildCapabilities(input)  ── 归一化 ── 去重 ──▶  { actions, expressions, visemes }
 *        │
 *        ▼
 *   capabilities.sync(brain, caps) ──▶ brain 知道自己能演什么
 *
 * 归一化直接复用 `capabilities.js` 的 `normalizeName`（剥 `_down` / `_up` /
 * `_left` / `_right` 等方向后缀），**不重复实现** —— 两边必须对"什么叫同一个
 * 动作"有完全一致的看法，否则会出现"清单说有、解析说没有"的鬼故事。
 *
 * ── 关键设计决定 ──────────────────────────────────────────────────────
 *
 * 1. **如实收集，不凭空加。** 清单 = 像素帧表能播的 ∪ motion 姿势库里有的。
 *    渲染层没有的东西，清单里就不该有。
 *
 * 2. **别名不混进清单。** `run` 是姿势库里的真名，清单里就写 `run`，
 *    不会因为 `ACTION_ALIASES` 里有 `run → walk` 就替它改成 `walk`。
 *    别名是**运行时**的事，由 `capabilities.resolveAction` 负责降级
 *    （"我想演 walk，渲染层只有 run？那就演 run"）。清单保持原样，
 *    排查问题时看到的名字才是渲染层的真名。
 *
 * 3. **`actions` 排序，`expressions` / `visemes` 保序。**
 *    动作之间没有"谁优先"的问题，排序纯粹为了 diff 干净、日志好读。
 *    表情和口型不一样：渲染层把**默认项写在第一位**，"第一个"就是兜底项
 *    （缺一个表情时回落到它），排序会把默认项打乱。
 *
 * 4. **空帧的 clip 不算"能演"。** 帧表里有个键但 `frames` 是空的，
 *    说明那一组动画其实没生成出来 —— 把它算进清单，只会让桌宠演一个空动作。
 *
 * 5. **零 DOM、零随机、零时间、零依赖。** 不 import motion / expression /
 *    roam（那些接口还没定），只吃调用方递进来的清单；不读全局状态，
 *    不 new Date，不掷骰子。同一份输入永远得到同一份输出。
 *
 * 本文件是本项目原创代码，没有从第三方项目移植代码。
 */

import { normalizeName, normalizeCapabilities } from './capabilities.js'

// ══════════════════════════════════════════════════════════════════════
// 内部工具
// ══════════════════════════════════════════════════════════════════════

/**
 * 从像素帧表里读出"真正有帧"的 clip 名。
 *
 * 帧表有两种形态，都认：
 *   · 对象 map：`{ idle_down: { fps, loop, frames: [...], blink: [...] } }`
 *     —— `src/core/portrait.js` 的 `assembleClips` 就是这个形状
 *   · 名字数组：`['idle_down', 'walk_down', ...]`
 *     —— `assembleClips` 的 `opts.clips` 是这个形状
 *
 * 对象 map 里，**有键但没帧**的条目会被剔除（见文件头设计决定 4）。
 *
 * @param {Object|string[]|null|undefined} clips
 * @returns {string[]} 原始 clip 名（未归一化）
 */
function clipNames(clips) {
  if (!clips) return []

  // 形态一：名字数组
  if (Array.isArray(clips)) {
    return clips.filter((n) => typeof n === 'string' && n.trim())
  }

  // 形态二：对象 map
  if (typeof clips === 'object') {
    const names = []
    for (const [key, value] of Object.entries(clips)) {
      if (typeof key !== 'string' || !key.trim()) continue
      if (value === null || value === undefined) continue
      if (Array.isArray(value)) {
        // 帧数组：空数组 = 没帧
        if (value.length === 0) continue
      } else if (typeof value === 'object' && Array.isArray(value.frames)) {
        // { fps, loop, frames, blink }：空 frames = 没帧
        if (value.frames.length === 0) continue
      }
      names.push(key)
    }
    return names
  }

  return []
}

/**
 * 归一化一个名字列表并去重，**保序**。
 *
 * @param {unknown} list
 * @returns {string[]}
 */
function normalizedList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  for (const item of list) {
    const n = normalizeName(item)
    if (n) seen.add(n)
  }
  return [...seen]
}

/**
 * 归一化一个名字列表并去重，**排序**。
 *
 * @param {unknown} list
 * @returns {string[]}
 */
function sortedList(list) {
  return normalizedList(list).sort()
}

// ══════════════════════════════════════════════════════════════════════
// 主入口
// ══════════════════════════════════════════════════════════════════════

/**
 * 读出一份完整的能力清单。
 *
 * 动作清单 = 像素帧表能播的 ∪ motion 姿势库里有的（两者归一化后去重、排序）。
 * 表情 / 口型清单保序（第一个 = 渲染层的默认兜底项）。
 *
 * @param {Object} [input]
 * @param {Object|string[]} [input.clips]       像素帧表（对象 map 或名字数组）
 * @param {string[]} [input.motionActions]      motion 姿势库里的姿势名
 * @param {string[]} [input.expressions]        表情名
 * @param {string[]} [input.visemes]            口型名
 * @returns {{ actions: string[], expressions: string[], visemes: string[] }}
 *   三个数组恒非 null；输入为空时是三个空数组
 */
export function buildCapabilities(input) {
  const src = input && typeof input === 'object' ? input : {}

  const actions = sortedList([...clipNames(src.clips), ...normalizedList(src.motionActions)])

  return {
    actions,
    expressions: normalizedList(src.expressions),
    visemes: normalizedList(src.visemes),
  }
}

/**
 * 只有像素帧表时的快捷版。
 *
 * 用法：`capabilitiesFromPixelClips(clips)` —— 姿势库还没落地时也能跑。
 *
 * @param {Object|string[]} clips 像素帧表
 * @returns {{ actions: string[], expressions: string[], visemes: string[] }}
 */
export function capabilitiesFromPixelClips(clips) {
  return buildCapabilities({ clips })
}

/**
 * 给接线方的单行入口：**当前渲染层到底能演哪些动作。**
 *
 * 返回归一化、去重、排序后的动作名清单。注意这是"渲染层的清单"，
 * 可能包含 brain 不认识的名字（比如姿势库的 `run`）—— 谁与谁的交集，
 * 交给 `capabilities.resolveAction` 在运行时处理。
 *
 * @param {Object|string[]|null|undefined} input
 *   可以是 `buildCapabilities` 的完整 input（含 clips / motionActions …），
 *   也可以直接是像素帧表
 * @returns {string[]}
 */
export function readRenderableActions(input) {
  if (Array.isArray(input)) return buildCapabilities({ clips: input }).actions
  if (input && typeof input === 'object') {
    // 已经是清单形态（没有 clips / motionActions，但有 actions）就直接用
    if (!('clips' in input) && !('motionActions' in input) && Array.isArray(input.actions)) {
      return sortedList(input.actions)
    }
    return buildCapabilities(input).actions
  }
  return []
}

/**
 * 人类可读的一行摘要，给日志 / 文档用。
 *
 * @param {Object} caps
 *   能力清单（`buildCapabilities` 的返回值）；也接受完整 input
 * @returns {string} 形如 `动作 4（idle, walk, attack, hurt）· 表情 0 · 口型 0`
 */
export function describeCapabilities(caps) {
  const c =
    caps && typeof caps === 'object' && ('clips' in caps || 'motionActions' in caps)
      ? buildCapabilities(caps)
      : normalizeCapabilities(caps)

  const part = (label, list) => (list.length ? `${label} ${list.length}（${list.join(', ')}）` : `${label} 0`)
  return [part('动作', c.actions), part('表情', c.expressions), part('口型', c.visemes)].join(' · ')
}
