/**
 * expression.js — 表情状态机与参数解算。
 *
 * 纯 ESM、零 DOM、零依赖，可被 Node 直接 import。
 *
 * 管线：**情绪向量（11 轴 / moodKey） → FACS AU 强度向量 → 像素脸部参数**。
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 出处与许可（详见 ./provenance.js）
 *
 * 1) FACS Action Unit 的编号、顺序与原型表情强度表
 *    —— 抄自 phuselab/openFACS (MIT)
 *       https://github.com/phuselab/openFACS
 *       - python/openFACS.py  → send_aus() 的 param_dict 键序（AU 顺序）
 *       - demo/*.py           → happiness / sadness / anger / fear / disgust /
 *                              contempt / surprise / shock 的原型 AU 强度向量
 *
 * 2) "AU → 一组可驱动参数"的映射思路
 *    —— 思路参考自 morettt/my-neuro (MIT)
 *       https://github.com/morettt/my-neuro
 *       - live-2d/js/avatar/live2d/facs-mapper.js → DEFAULT_AU_MAP
 *    原作把 AU 映射到 Live2D 参数（ParamBrowL* / ParamEyeL* / ParamMouth* /
 *    ParamJawOpen / ParamCheek），本文件把同一套思路**改写**成像素小人可驱动的
 *    参数（眉毛像素偏移、眼睑、瞳孔、嘴形、嘴角、腮红、汗滴、怒气、眼泪），
 *    并加入 clamp() 与解剖学上限（MOUTH_CORNER_MAX）。
 *
 * 3) 像素参数集、情绪轴→AU 权重、表情状态机
 *    —— 本仓库自写。
 * ─────────────────────────────────────────────────────────────────────────────
 */

// visemes.js 只依赖 cjk-visemes.js，不会反向 import 本文件，静态引入无循环。
// 旧版这里靠 globalThis.__DSH_EXPRESSION_VISEMES__ 惰性注入，没人注入时
// 字符串口型会被 applyViseme() 静默丢掉；直接 import 后 solveExpression({viseme:'aa'})
// 才能按设计生效。
import { visemePixels as _visemePixels, VISEME_PIXELS as _VISEME_PIXELS, VISEME_SHAPES as _VISEME_SHAPES } from './visemes.js'

/** 表情档位（与 src/core/emotion.js 的 moodKey() 六个取值完全一致）。 */
export const EXPRESSION_NAMES = Object.freeze([
  'neutral', 'happy', 'excited', 'down', 'tired', 'hurt',
])

/** FACS AU 顺序（抄自 openFACS MIT，见文件头出处 1）。 */
export const AU_LIST = Object.freeze([
  'AU1', 'AU2', 'AU4', 'AU5', 'AU6', 'AU7', 'AU9', 'AU10', 'AU12',
  'AU14', 'AU15', 'AU17', 'AU20', 'AU23', 'AU25', 'AU26', 'AU28', 'AU45',
])

/** 给 manifest 用的 AU 名字清单。 */
export const AU_NAMES = AU_LIST

/** AU 的中文说明（用于能力清单 / 调试输出）。 */
export const AU_LABELS = Object.freeze({
  AU1: '内眉上抬（内侧眉提肌）',
  AU2: '外眉上抬（外侧眉提肌）',
  AU4: '皱眉（眉降肌）',
  AU5: '上睑上抬（提上睑肌）',
  AU6: '颧骨上抬（苹果肌）',
  AU7: '眼睑紧绷（眼轮匝肌）',
  AU9: '鼻皱纹（鼻唇沟提肌）',
  AU10: '上睑上抬 + 皱纹',
  AU12: '嘴角上扬（颧大肌）',
  AU14: '酒窝（颊肌）',
  AU15: '嘴角下撇（降下唇肌）',
  AU17: '下巴上抬（颏提肌）',
  AU20: '嘴唇外拉（口轮匝肌）',
  AU23: '双唇收紧',
  AU25: '双唇分开',
  AU26: '下颌下垂',
  AU28: '吮吸（唇内吸）',
  AU45: '眼睑闭合（眨眼）',
})

/**
 * 原型表情的 AU 强度（0..1）。
 * happiness / sadness / anger / fear / disgust / contempt / surprise 的数值
 * 抄自 openFACS demo（0..5 归一化到 0..1）；tired / hurt 是本仓库自写的。
 */
export const AU_PROTOTYPES = Object.freeze({
  neutral: {},
  happy: { AU6: 1.0, AU12: 0.6, AU25: 1.0 },
  excited: { AU1: 0.6, AU2: 0.6, AU5: 0.6, AU6: 1.0, AU12: 1.0, AU25: 0.6, AU26: 0.6 },
  down: { AU1: 1.0, AU4: 1.0, AU15: 1.0, AU17: 0.6 },
  tired: { AU1: 0.4, AU17: 0.2, AU25: 0.2, AU45: 1.0 },
  hurt: { AU1: 0.6, AU4: 0.6, AU7: 0.6, AU15: 0.6, AU17: 0.4, AU45: 0.4 },
  surprise: { AU1: 0.6, AU2: 0.6, AU5: 0.6, AU26: 0.6 },
  fear: { AU1: 0.6, AU4: 0.6, AU7: 0.6, AU20: 0.6, AU23: 0.6, AU25: 0.6, AU26: 0.6 },
  anger: { AU4: 1.0, AU5: 0.6, AU15: 0.6, AU17: 0.6 },
  disgust: { AU4: 1.0, AU9: 0.4, AU10: 1.0, AU15: 1.0, AU17: 1.0 },
  contempt: { AU14: 1.0 },
})

/**
 * 情绪档位 → 一组"虚拟情绪轴"（自写的基准预设）。
 * 有了这组预设，接线方只传 mood 也能拿到完整表情。
 */
export const MOOD_AXES = Object.freeze({
  neutral: { valence: 0, arousal: 0, connection: 0.35, warmth: 0.3, trust: 0.4, curiosity: 0.2, immersion: 0.2 },
  happy: { valence: 0.65, arousal: 0.35, connection: 0.6, warmth: 0.6, trust: 0.55, curiosity: 0.25 },
  excited: { valence: 0.8, arousal: 0.85, connection: 0.7, curiosity: 0.7, immersion: 0.5, pride: 0.3 },
  down: { valence: -0.7, arousal: -0.3, connection: 0.2, longing: 0.5, fatigue: 0.35, warmth: 0.2 },
  tired: { valence: -0.15, arousal: -0.55, fatigue: 0.9, connection: 0.3, immersion: 0.25 },
  hurt: { valence: -0.75, arousal: 0.25, hurt: 0.85, connection: 0.15, pride: -0.3 },
})

/**
 * 像素脸部参数的取值范围（钳制用）。
 * 约定：
 *   browY / browInner / browOuter  > 0 表示眉毛**上移**（更靠近发际）
 *   eyeOpen                        1 = 正常睁眼，0 = 闭眼，可 > 1（睁大）
 *   pupilX / pupilY                -1..1，瞳孔相对眼睛中心的偏移
 *   mouthCorner                    > 0 嘴角上扬，< 0 下撇
 */
export const PARAM_RANGES = Object.freeze({
  browY: [-1, 1],
  browInner: [-1, 1],
  browOuter: [-1, 1],
  browForm: [0, 1],
  eyeOpen: [0, 1.3],
  eyeSquint: [0, 1],
  eyeSmile: [0, 1],
  pupilX: [-1, 1],
  pupilY: [-1, 1],
  pupilSize: [0.5, 1.6],
  mouthOpen: [0, 1],
  mouthWide: [-1, 1],
  mouthRound: [0, 1],
  mouthPress: [0, 1],
  mouthCorner: [-1, 1],
  mouthTeeth: [0, 1],
  mouthShrug: [0, 1],
  chinRaise: [0, 1],
  cheek: [0, 1],
  sweat: [0, 1],
  anger: [0, 1],
  tear: [0, 1],
  noseWrinkle: [0, 1],
})

/** 参数名清单（manifest / 渲染层可枚举）。 */
export const PARAM_NAMES = Object.freeze(Object.keys(PARAM_RANGES))

/** 解剖学上限：嘴角上翘最多 0.8（渲染时约 1 像素），再多就不像脸了。 */
export const MOUTH_CORNER_MAX = 0.8
/** 解剖学下限：嘴角下撇最多 0.8。 */
export const MOUTH_CORNER_MIN = -0.8

// ── 小工具 ────────────────────────────────────────────────────────────────────
function clamp(x, lo, hi) {
  if (!Number.isFinite(x)) return lo
  return x < lo ? lo : x > hi ? hi : x
}

function clamp01(x) {
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0
}

function num(x, fallback = 0) {
  return Number.isFinite(x) ? x : fallback
}

/** 全部参数的"中性"值。 */
export function defaultParams() {
  const p = {}
  for (const k of PARAM_NAMES) {
    const [lo, hi] = PARAM_RANGES[k]
    p[k] = lo < 0 && hi > 0 ? 0 : (lo >= 0 ? lo : 0)
  }
  p.eyeOpen = 1
  p.pupilSize = 1
  return p
}

/** 把参数钳制回合法范围（并施加嘴角的解剖学上限）。 */
export function clampParams(params) {
  const out = {}
  for (const k of PARAM_NAMES) {
    const [lo, hi] = PARAM_RANGES[k]
    out[k] = clamp(num(params ? params[k] : 0), lo, hi)
  }
  if (out.mouthCorner > MOUTH_CORNER_MAX) out.mouthCorner = MOUTH_CORNER_MAX
  if (out.mouthCorner < MOUTH_CORNER_MIN) out.mouthCorner = MOUTH_CORNER_MIN
  return out
}

// ── 第一段：情绪轴 → AU ───────────────────────────────────────────────────────

/** emotion.js 的 11 条情绪轴。 */
export const EMOTION_AXES = Object.freeze([
  'connection', 'pride', 'valence', 'arousal', 'immersion',
  'warmth', 'trust', 'longing', 'hurt', 'curiosity', 'fatigue',
])

/**
 * 情绪轴（11 条）→ FACS AU 强度向量。
 *
 * 所有权重都是**非负**的，且正情绪只走 pos 分支、负情绪只走 neg 分支，
 * 因此"valence 越大 → AU12 越大、AU15 越小"，嘴角单调。
 *
 * @param {Record<string, number>} axes
 * @returns {Record<string, number>} AU 名 → 强度 0..1
 */
export function emotionToAU(axes = {}) {
  const a = axes || {}
  const connection = clamp01(num(a.connection))
  const pride = num(a.pride)
  const valence = num(a.valence)
  const arousal = num(a.arousal)
  const warmth = clamp01(num(a.warmth))
  const trust = clamp01(num(a.trust))
  const longing = clamp01(num(a.longing))
  const hurt = clamp01(num(a.hurt))
  const curiosity = clamp01(num(a.curiosity))
  const fatigue = clamp01(num(a.fatigue))

  const pos = Math.max(0, valence)
  const neg = Math.max(0, -valence)
  const hi = Math.max(0, arousal)
  const lo = Math.max(0, -arousal)

  const au = {}
  au.AU1 = clamp01(0.55 * neg + 0.45 * hurt + 0.35 * longing + 0.25 * hi)
  au.AU2 = clamp01(0.35 * hi + 0.40 * curiosity)
  au.AU4 = clamp01(0.45 * neg + 0.55 * hurt + 0.25 * lo + 0.20 * Math.max(0, -pride))
  au.AU5 = clamp01(0.40 * hi + 0.30 * curiosity + 0.25 * Math.max(0, pride) + 0.15 * neg)
  au.AU6 = clamp01(0.45 * pos + 0.30 * connection + 0.25 * warmth)
  au.AU7 = clamp01(0.50 * hurt + 0.30 * neg + 0.15 * pos)
  au.AU9 = clamp01(0.35 * hurt + 0.25 * neg)
  au.AU10 = clamp01(0.30 * hi + 0.30 * curiosity)
  au.AU12 = clamp01(0.55 * pos + 0.30 * connection + 0.20 * trust)
  au.AU14 = clamp01(0.30 * Math.max(0, pride) + 0.25 * neg)
  au.AU15 = clamp01(0.55 * neg + 0.35 * hurt + 0.30 * longing)
  au.AU17 = clamp01(0.40 * neg + 0.35 * hurt + 0.30 * longing)
  au.AU20 = clamp01(0.30 * hi + 0.25 * curiosity)
  au.AU23 = clamp01(0.35 * hurt + 0.25 * neg)
  au.AU25 = clamp01(0.35 * pos + 0.30 * hi + 0.20 * warmth)
  au.AU26 = clamp01(0.45 * hi + 0.25 * curiosity)
  au.AU28 = clamp01(0.30 * hurt)
  au.AU45 = clamp01(0.60 * fatigue + 0.30 * hurt + 0.25 * neg + 0.15 * lo)
  return au
}

/** AU 向量 → AU 向量（按原型表混合，用于"表情 + 口型"或自定义档位）。 */
export function blendAU(target, prototypes) {
  const out = {}
  for (const k of AU_LIST) out[k] = 0
  for (const key of Object.keys(prototypes || {})) {
    const proto = AU_PROTOTYPES[key] || prototypes[key]
    if (!proto) continue
    const w = clamp01(num(prototypes[key]))
    if (w <= 0) continue
    for (const k of AU_LIST) {
      const v = num(proto[k])
      if (v > 0) out[k] = clamp01(out[k] + v * w)
    }
  }
  for (const k of Object.keys(target || {})) {
    if (AU_LIST.includes(k)) out[k] = clamp01(out[k] + clamp01(num(target[k])))
  }
  return out
}

// ── 第二段：AU → 像素脸部参数 ────────────────────────────────────────────────

/**
 * AU 强度向量 → 像素脸部参数。
 *
 * 映射思路来自 my-neuro(MIT) 的 facs-mapper（AU → Live2D 参数），
 * 改写成像素参数（见文件头出处 2）。
 *
 * @param {Record<string, number>} au
 * @returns {Record<string, number>} 像素脸部参数（未钳制，钳制在 solveExpression）
 */
export function auToParams(au = {}) {
  const p = defaultParams()
  const g = (k) => clamp01(num(au ? au[k] : 0))

  // AU1 内眉上抬 → 内眉上移
  p.browInner += 0.42 * g('AU1')
  p.browY += 0.10 * g('AU1')
  // AU2 外眉上抬 → 外眉上移
  p.browOuter += 0.30 * g('AU2')
  // AU4 皱眉 → 整条眉下移 + 内眉相对更低（怒眉）
  p.browY -= 0.45 * g('AU4')
  p.browInner -= 0.42 * g('AU4')
  p.browForm += 0.18 * g('AU4')
  // AU5 上睑上抬 → 睁眼 + 眉略上抬
  p.eyeOpen += 0.22 * g('AU5')
  p.browY += 0.12 * g('AU5')
  // AU6 颧骨上抬 → 笑眼 + 眯 + 腮红
  p.eyeSmile += 1.00 * g('AU6')
  p.eyeSquint += 0.44 * g('AU6')
  p.cheek += 0.56 * g('AU6')
  // AU7 眼睑紧绷 → 眯眼
  p.eyeSquint += 0.85 * g('AU7')
  p.eyeOpen -= 0.16 * g('AU7')
  // AU9 鼻皱纹
  p.noseWrinkle += 1.00 * g('AU9')
  // AU10 上睑上抬 + 皱纹
  p.eyeOpen += 0.25 * g('AU10')
  p.browY += 0.15 * g('AU10')
  // AU12 嘴角上扬 → 嘴角 + 嘴宽 + 笑眼 + 腮红
  p.mouthCorner += 0.78 * g('AU12')
  p.mouthWide += 0.26 * g('AU12')
  p.eyeSmile += 0.62 * g('AU12')
  p.cheek += 0.50 * g('AU12')
  // AU14 酒窝 → 腮红 + 嘴微拉宽（不碰嘴角，保持嘴角对 valence 单调）
  p.cheek += 0.50 * g('AU14')
  p.mouthWide += 0.10 * g('AU14')
  // AU15 嘴角下撇 → 嘴角下压 + 唇耸
  p.mouthCorner -= 0.86 * g('AU15')
  p.mouthShrug += 0.24 * g('AU15')
  p.browY -= 0.08 * g('AU15')
  // AU17 下巴上抬
  p.chinRaise += 1.00 * g('AU17')
  // AU20 嘴唇外拉
  p.mouthWide += 0.40 * g('AU20')
  // AU23 双唇收紧
  p.mouthPress += 0.58 * g('AU23')
  p.mouthWide -= 0.18 * g('AU23')
  p.mouthOpen -= 0.12 * g('AU23')
  // AU25 双唇分开
  p.mouthOpen += 0.28 * g('AU25')
  // AU26 下颌下垂
  p.mouthOpen += 0.72 * g('AU26')
  p.mouthRound += 0.20 * g('AU26')
  p.mouthWide += 0.08 * g('AU26')
  // AU28 唇内吸
  p.mouthRound += 0.50 * g('AU28')
  p.mouthOpen -= 0.20 * g('AU28')
  // AU45 眼睑闭合
  p.eyeOpen -= 0.95 * g('AU45')
  p.eyeSmile += 0.62 * g('AU45')

  return p
}

/**
 * 情绪轴 → 附加标记（腮红 / 汗滴 / 怒气 / 眼泪 / 鼻纹）。
 * 这些不是 FACS AU，单独从情绪轴算。
 */
export function axesToMarkers(axes = {}) {
  const a = axes || {}
  const valence = num(a.valence)
  const arousal = num(a.arousal)
  const neg = Math.max(0, -valence)
  const hi = Math.max(0, arousal)
  const pride = num(a.pride)
  return {
    cheek: clamp01(0.35 * clamp01(num(a.warmth)) + 0.25 * Math.max(0, valence)),
    sweat: clamp01(0.45 * clamp01(num(a.fatigue)) + 0.35 * clamp01(num(a.hurt))
      + 0.20 * Math.max(0, -pride)),
    anger: clamp01(0.45 * neg + 0.40 * clamp01(num(a.hurt)) + 0.25 * Math.max(0, -pride)),
    tear: clamp01(0.45 * clamp01(num(a.hurt)) + 0.25 * clamp01(num(a.longing)) + 0.15 * neg),
    noseWrinkle: 0,
    extra: { hi },
  }
}

// ── 第三段：口型叠加 + 求解 ───────────────────────────────────────────────────

/**
 * 把一个 viseme（名字或像素形参）叠到脸部参数上。
 * 纯逻辑，不碰像素 —— 渲染层也可以直接调用。
 *
 * @param {Record<string, number>} params 会被就地修改
 * @param {string|{width?:number,height?:number,corner?:number,teeth?:number,round?:number,open?:number}} viseme
 * @param {number} [level] 0..1 张嘴程度
 * @returns {Record<string, number>} 同一个 params
 */
export function applyViseme(params, viseme, level = 1) {
  if (!params || !viseme) return params
  const lv = clamp01(num(level, 1))
  let shape = viseme
  if (typeof viseme === 'string') {
    // 延迟 import，避免循环依赖
    const mod = visemeModule()
    shape = mod ? mod.visemePixels(viseme) : null
    if (!shape) return params
    shape = { ...shape, widthFactor: mod.VISEME_PIXELS[viseme].width, press: mod.VISEME_SHAPES[viseme].press }
  }
  const widthFactor = num(shape.widthFactor, num(shape.width, 1))
  const open = clamp01(num(shape.open, 0)) * lv
  params.mouthOpen = clamp01(Math.max(num(params.mouthOpen), open))
  params.mouthWide = clamp(num(params.mouthWide) + (widthFactor - 1) * lv, -1, 1)
  params.mouthRound = clamp01(Math.max(num(params.mouthRound), num(shape.round) * lv))
  params.mouthCorner = clamp(num(params.mouthCorner) + num(shape.corner) * lv, MOUTH_CORNER_MIN, MOUTH_CORNER_MAX)
  params.mouthTeeth = clamp01(Math.max(num(params.mouthTeeth), num(shape.teeth) * lv))
  params.mouthPress = clamp01(Math.max(num(params.mouthPress), num(shape.press) * lv))
  params.viseme = {
    width: widthFactor,
    height: Math.max(1, Math.round(num(shape.height, 1))),
    corner: num(shape.corner),
    teeth: num(shape.teeth),
    round: num(shape.round),
    open,
  }
  return params
}

// visemes.js → expression.js 无静态循环，直接返回真实模块。
function visemeModule() {
  return {
    visemePixels: _visemePixels,
    VISEME_PIXELS: _VISEME_PIXELS,
    VISEME_SHAPES: _VISEME_SHAPES,
  }
}

/**
 * 求解脸部参数。
 *
 * @param {{mood?:string, axes?:Record<string, number>, viseme?:any, level?:number, au?:Record<string, number>}} [input]
 * @returns {Record<string, number>} 钳制后的像素脸部参数
 */
export function solveExpression(input = {}) {
  const mood = typeof input.mood === 'string' ? input.mood : null
  let axes = input.axes && typeof input.axes === 'object' ? input.axes : null
  if (!axes && mood) axes = MOOD_AXES[mood] || MOOD_AXES.neutral
  if (!axes) axes = MOOD_AXES.neutral

  const au = input.au && typeof input.au === 'object'
    ? input.au
    : emotionToAU(axes)

  const params = auToParams(au)
  const markers = axesToMarkers(axes)
  params.cheek = clamp01(params.cheek + markers.cheek)
  params.sweat = clamp01(params.sweat + markers.sweat)
  params.anger = clamp01(params.anger + markers.anger)
  params.tear = clamp01(params.tear + markers.tear)

  if (input.viseme) {
    applyViseme(params, input.viseme, input.level == null ? 1 : input.level)
  }
  const out = clampParams(params)
  if (input.viseme) out.viseme = params.viseme
  out.mood = mood || 'neutral'
  return out
}

/** 按情绪档位直接求解（接线方最常用的入口）。 */
export function moodExpression(mood, opts = {}) {
  return solveExpression({ ...opts, mood })
}

// ── 表情状态机 ────────────────────────────────────────────────────────────────

/** 各参数的时间常数（毫秒）：嘴最快，眉最慢。 */
export const PARAM_TAU = Object.freeze({
  browY: 130, browInner: 130, browOuter: 130, browForm: 150,
  eyeOpen: 45, eyeSquint: 60, eyeSmile: 70,
  pupilX: 60, pupilY: 60, pupilSize: 70,
  mouthOpen: 22, mouthWide: 40, mouthRound: 40, mouthPress: 40,
  mouthCorner: 45, mouthTeeth: 40, mouthShrug: 60, chinRaise: 80,
  cheek: 180, sweat: 200, anger: 120, tear: 150, noseWrinkle: 90,
})

/**
 * 表情状态机：把"目标表情"平滑成"当前表情"，并自动眨眼。
 *
 * 用法：
 *   const m = new ExpressionMachine({ mood: 'happy' })
 *   m.setMood('excited')
 *   m.setViseme('aa', 1)
 *   m.update(16)          // 每帧推进一次（毫秒）
 *   m.params              // 当前脸部参数
 */
export class ExpressionMachine {
  constructor(opts = {}) {
    this.mood = opts.mood && EXPRESSION_NAMES.includes(opts.mood) ? opts.mood : 'neutral'
    this.axes = { ...(opts.axes || MOOD_AXES[this.mood]) }
    this.viseme = opts.viseme || null
    this.level = opts.level == null ? 1 : opts.level
    this.blinkEnabled = opts.blink !== false
    this.blinkPeriodMs = opts.blinkPeriodMs || 3200
    this._blinkTimer = opts.blinkPhase == null ? 1200 : opts.blinkPhase
    this._blinking = 0
    this._blinkPause = 0
    this.target = defaultParams()
    this.current = defaultParams()
    this._recompute()
    this.current = { ...this.target }
  }

  /** 换情绪档位（同时把情绪轴切到该档位的预设，除非调用方自己设过 axes）。 */
  setMood(mood) {
    if (!EXPRESSION_NAMES.includes(mood)) return this
    this.mood = mood
    this.axes = { ...MOOD_AXES[mood] }
    this._recompute()
    return this
  }

  /** 直接给 11 条情绪轴。 */
  setAxes(axes) {
    if (!axes || typeof axes !== 'object') return this
    this.axes = { ...this.axes, ...axes }
    this._recompute()
    return this
  }

  /** 设置说话口型（null = 不说话）。 */
  setViseme(viseme, level = this.level) {
    this.viseme = viseme || null
    this.level = level
    this._recompute()
    return this
  }

  /** 当前应该到达的目标参数。 */
  _recompute() {
    const t = solveExpression({
      mood: this.mood,
      axes: this.axes,
      viseme: this.viseme,
      level: this.level,
    })
    this.target = t
  }

  /** 推进 dtMs 毫秒，返回当前参数。 */
  update(dtMs) {
    const dt = Math.max(0, num(dtMs, 0))
    let target = this.target

    // 自动眨眼：把 eyeOpen 压到 0 一小会儿
    if (this.blinkEnabled) {
      if (this._blinking > 0) {
        this._blinking = Math.max(0, this._blinking - dt)
        target = { ...target, eyeOpen: 0 }
      } else if (this._blinkPause > 0) {
        this._blinkPause = Math.max(0, this._blinkPause - dt)
      } else {
        this._blinkTimer -= dt
        if (this._blinkTimer <= 0) {
          this._blinking = 130
          this._blinkPause = this.blinkPeriodMs
          this._blinkTimer = this.blinkPeriodMs
          target = { ...target, eyeOpen: 0 }
        }
      }
    }

    for (const k of PARAM_NAMES) {
      const tau = PARAM_TAU[k] || 60
      const prev = num(this.current[k])
      const next = num(target[k])
      const kFactor = 1 - Math.exp(-dt / tau)
      this.current[k] = prev + (next - prev) * kFactor
    }
    if (this.target.viseme) this.current.viseme = this.target.viseme
    this.current.mood = this.mood
    return this.current
  }

  /** 当前脸部参数（副本）。 */
  get params() {
    return { ...this.current }
  }
}
