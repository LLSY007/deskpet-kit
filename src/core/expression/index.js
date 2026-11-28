/**
 * expression 模块统一出口。
 *
 * 三组能力：
 *   · visemes.js   —— 口型集合 / 几何 / 文本→口型时间轴
 *   · expression.js —— 情绪轴 → FACS AU → 像素参数 / 表情状态机
 *   · frames.js    —— 32×32 渲染 + 透明贴纸层（浏览器端只 drawImage）
 *
 * 纯 ESM、零 DOM；Node 可直接 import，服务端也可把它打进前端 bundle。
 */

// ── visemes.js ────────────────────────────────────────────────────────────────
export {
  VISEMES,
  VISEME_NAMES,
  VISEME_SHAPES,
  VISEME_PIXELS,
  visemeShape,
  visemePixels,
  mixVisemes,
  phonemeToViseme,
  textToVisemes,
  smoothOpen,
  floorClosures,
} from './visemes.js'

// ── expression.js ─────────────────────────────────────────────────────────────
export {
  EXPRESSION_NAMES,
  PARAM_RANGES,
  AU_LIST,
  AU_NAMES,
  emotionToAU,
  auToParams,
  solveExpression,
  moodExpression,
  ExpressionMachine,
} from './expression.js'

// ── frames.js ─────────────────────────────────────────────────────────────────
export {
  detectFace,
  renderExpression,
  renderViseme,
  composeFrame,
  FACE_SIZE,
  renderExpressionOverlay,
  renderVisemeOverlay,
  composeOverlay,
} from './frames.js'
