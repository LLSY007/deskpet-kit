/**
 * frames.js — 32×32 像素脸上的表情 / 口型渲染与「透明叠加层」。
 *
 * 纯 ESM、零 DOM、零 Node 依赖；既能在 Node 里单测，也能被服务端打包后
 * 直出 PNG dataURL 给浏览器（浏览器端只 drawImage，不 import src/core）。
 *
 * 两个世界：
 *   · renderExpression / renderViseme / composeFrame
 *       → 把表情画进一张 **不透明底图** 的副本（原图不动）。
 *   · renderExpressionOverlay / renderVisemeOverlay / composeOverlay
 *       → 返回同样 32×32 的 RGBA，但 **只有画到的脸部像素 alpha=255，
 *         其余全部 alpha=0**。渲染层把这张 PNG 当贴纸 drawImage 叠上去即可，
 *         不需要也无权解析 src/core 里的任何东西。
 *
 * 出处：瞳孔色 / 墨色常量与 portrait.js:43-44 对齐（本仓库自写）；
 *       AU → 参数来自 ./expression.js（openFACS MIT + my-neuro MIT 改写）；
 *       口型几何来自 ./visemes.js（athena-portable Apache-2.0 的连续形参）。
 */

import {
  clampParams, defaultParams, moodExpression, solveExpression,
} from './expression.js'
import { visemePixels as visemePixelsOf } from './visemes.js'

/** 本模块所有入口的默认画布边长。 */
export const FACE_SIZE = 32

// 与 src/core/portrait.js:43-44 完全一致；本地复制一份，避免 frames.js
// 依赖会读 node:fs 的 portrait.js（浏览器侧打包时那会直接炸）。
const EYE_PUPIL = [42, 33, 53]
const EYE_INK = [28, 22, 38]

const BLUSH = [232, 140, 150]
const TEETH = [248, 240, 220]
const TONGUE = [196, 92, 112]
const SWEAT = [118, 188, 232]
const ANGER = [214, 74, 62]
const TEAR = [108, 178, 240]

function num(x, fallback = 0) {
  return Number.isFinite(x) ? x : fallback
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x
}

function sizeOf(rgba, opts) {
  if (Number.isFinite(opts?.size) && opts.size > 0) return Math.round(opts.size)
  const n = rgba && rgba.length ? Math.round(Math.sqrt(rgba.length / 4)) : FACE_SIZE
  return n > 0 ? n : FACE_SIZE
}

function colorAt(rgba, size, x, y) {
  const i = (y * size + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

function put(buf, size, x, y, color, alpha = 255) {
  x = Math.round(x)
  y = Math.round(y)
  if (x < 0 || y < 0 || x >= size || y >= size) return
  const i = (y * size + x) * 4
  buf[i] = color[0]
  buf[i + 1] = color[1]
  buf[i + 2] = color[2]
  buf[i + 3] = alpha
}

function isColor(px, rgb) {
  return px[3] !== 0 && px[0] === rgb[0] && px[1] === rgb[1] && px[2] === rgb[2]
}

/** 8 邻域连通块（瞳孔是 1~2 像素的小块）。 */
function components(points) {
  const seen = new Set()
  const out = []
  const key = (x, y) => y * 4096 + x
  const lookup = new Set(points.map((p) => key(p[0], p[1])))
  for (const [sx, sy] of points) {
    if (seen.has(key(sx, sy))) continue
    const stack = [[sx, sy]]
    seen.add(key(sx, sy))
    const pts = []
    while (stack.length) {
      const [x, y] = stack.pop()
      pts.push([x, y])
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy
          const nk = key(nx, ny)
          if (seen.has(nk) || !lookup.has(nk)) continue
          seen.add(nk)
          stack.push([nx, ny])
        }
      }
    }
    out.push(pts)
  }
  return out
}

/** 在两个眼睛方块里挑出可信的一对，并组装标准检测结果。 */
function makeResult(eyes, size, skin, ink, confidence, method) {
  const centers = eyes.map((e) => [e.x + (e.w - 1) / 2, e.y + (e.h - 1) / 2])
  centers.sort((a, b) => a[0] - b[0])
  eyes.sort((a, b) => a.x - b.x)
  const cx = (centers[0][0] + centers[1][0]) / 2
  const eyeSep = Math.abs(centers[1][0] - centers[0][0])
  const eyeTop = Math.min(...eyes.map((e) => e.y))
  const eyeBottom = Math.max(...eyes.map((e) => e.y + e.h - 1))
  const face = {
    x: clamp(Math.round(cx - eyeSep / 2 - 2), 0, Math.max(0, size - 1)),
    y: clamp(eyeTop - 3, 0, Math.max(0, size - 1)),
    w: clamp(Math.round(eyeSep + 5), 1, size),
    h: clamp(eyeBottom - eyeTop + 7, 1, size),
  }
  return {
    eyes: eyes.map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h })),
    eyeSep,
    faceCenterX: cx,
    eyeTop,
    eyeBottom,
    face,
    head: { x: face.x, y: face.y, w: face.w, h: Math.min(size - face.y, face.h + 2) },
    skin: skin.slice(),
    ink: ink.slice(),
    confidence,
    method,
  }
}

/** 在脸带里找出现最多的非墨、非瞳孔颜色，当作肤色。 */
function dominantSkin(rgba, size, face, ink, pupil) {
  const counts = new Map()
  for (let y = face.y; y < Math.min(size, face.y + face.h); y++) {
    for (let x = face.x; x < Math.min(size, face.x + face.w); x++) {
      const p = colorAt(rgba, size, x, y)
      if (p[3] === 0) continue
      if (isColor(p, ink) || isColor(p, pupil)) continue
      if (p[0] + p[1] + p[2] < 110) continue
      const k = `${p[0]},${p[1]},${p[2]}`
      counts.set(k, (counts.get(k) || 0) + 1)
    }
  }
  let best = null
  let bestN = 0
  for (const [k, n] of counts) {
    if (n > bestN) { bestN = n; best = k }
  }
  return best ? best.split(',').map(Number) : [181, 118, 80]
}

/**
 * 从一帧 RGBA 里找眼睛 / 脸。
 *
 * 三条降级路径，依次尝试：
 *   1. 瞳孔色块（portrait.js 写死 42,33,53）——最准，confidence=1；
 *   2. 上半脸的墨色小块聚类——眼睛被眨眼盖掉时仍有轮廓，confidence=0.6；
 *   3. 默认锚点（32×32 素材里眼睛固定落在 x=12/17, y=10）——confidence=0。
 *
 * @param {Uint8Array} rgba
 * @param {{pupilColor?:number[], inkColor?:number[], size?:number}} [opts]
 */
export function detectFace(rgba, opts = {}) {
  const size = sizeOf(rgba, opts)
  if (!rgba || rgba.length < size * size * 4) {
    return makeResult(
      [{ x: 12, y: 10, w: 2, h: 2 }, { x: 17, y: 10, w: 2, h: 2 }],
      size, [181, 118, 80], EYE_INK, 0, 'default',
    )
  }
  const pupil = opts.pupilColor || EYE_PUPIL
  const ink = opts.inkColor || EYE_INK

  // ── 路径 1：瞳孔色 ────────────────────────────────────────────────
  const pupilPts = []
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue
    if (rgba[i] !== pupil[0] || rgba[i + 1] !== pupil[1] || rgba[i + 2] !== pupil[2]) continue
    const p = i / 4
    const x = p % size, y = Math.floor(p / size)
    if (y < Math.floor(size * 0.65)) pupilPts.push([x, y])
  }
  if (pupilPts.length >= 2) {
    const blocks = components(pupilPts).filter((b) => b.length <= 8)
      .map((b) => {
        const xs = b.map((p) => p[0]), ys = b.map((p) => p[1])
        return {
          x: Math.min(...xs), y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs) + 1,
          h: Math.max(...ys) - Math.min(...ys) + 1,
          area: b.length,
        }
      })
      .filter((b) => b.w <= 4 && b.h <= 4)
      .sort((a, b) => b.area - a.area)
    if (blocks.length >= 2) {
      const pair = [blocks[0], blocks[1]].sort((a, b) => a.x - b.x)
      const cy0 = pair[0].y + pair[0].h / 2
      const cy1 = pair[1].y + pair[1].h / 2
      if (Math.abs(cy0 - cy1) <= 3 && pair[1].x - pair[0].x >= 2) {
        const face = makeResult(pair, size, [181, 118, 80], ink, 1, 'pupil')
        face.skin = dominantSkin(rgba, size, face.face, ink, pupil)
        return face
      }
    }
  }

  // ── 路径 2：墨色列密度启发式 ──────────────────────────────────────
  // 眨眼/瞳孔被肤色盖掉时，眼睛上下仍有墨色轮廓线。素材里这些线是
  // 散开的单像素（不是连通块），所以按「列密度」找左右两个峰值列，
  // 比连通块聚类稳。左右各取一个峰，间距必须够大（排除单眼/头发）。
  const y0 = Math.max(1, Math.floor(size * 0.2))
  const y1 = Math.floor(size * 0.37)
  const x0 = Math.floor(size * 0.3)
  const x1 = Math.ceil(size * 0.7)
  const colCount = new Map()
  const colTopY = new Map()
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue
    if (rgba[i] !== ink[0] || rgba[i + 1] !== ink[1] || rgba[i + 2] !== ink[2]) continue
    const p = i / 4
    const x = p % size, y = Math.floor(p / size)
    if (y < y0 || y > y1 || x < x0 || x > x1) continue
    colCount.set(x, (colCount.get(x) || 0) + 1)
    colTopY.set(x, Math.min(colTopY.get(x) ?? y, y))
  }
  if (colCount.size >= 2) {
    const mid = size / 2
    const ranked = [...colCount.entries()].sort((a, b) => b[1] - a[1])
    const leftPeak = ranked.find(([x]) => x < mid)
    const rightPeak = ranked.find(([x]) => x >= mid)
    if (leftPeak && rightPeak && rightPeak[0] - leftPeak[0] >= Math.max(2, size * 0.1)) {
      const mkEye = ([x, count]) => ({
        x: clamp(x - 1, 0, size - 2),
        y: clamp(colTopY.get(x), y0, y1),
        w: 3,
        h: clamp(Math.min(2, count), 1, 2),
        area: count,
      })
      const pair = [mkEye(leftPeak), mkEye(rightPeak)]
      const face = makeResult(pair, size, [181, 118, 80], ink, 0.6, 'ink-heuristic')
      face.skin = dominantSkin(rgba, size, face.face, ink, pupil)
      return face
    }
  }

  // ── 路径 3：默认锚点 ──────────────────────────────────────────────
  return makeResult(
    [{ x: 12, y: 10, w: 2, h: 2 }, { x: 17, y: 10, w: 2, h: 2 }],
    size, [181, 118, 80], ink, 0, 'default',
  )
}

// ── 绘制内核 ──────────────────────────────────────────────────────────────

/**
 * 把表情像素画进 target。
 * @param {Uint8Array} target 目标 RGBA（会被就地修改）
 * @param {number} size
 * @param {object} face detectFace 的结果
 * @param {object} params 钳制后的表情参数
 */
function paintExpression(target, size, face, params) {
  const p = clampParams(params)
  const ink = face.ink
  const skin = face.skin
  const cx = Math.round(face.faceCenterX)
  const eyeTop = face.eyeTop
  const eyeBottom = face.eyeBottom
  const eyes = face.eyes
  const band = (y) => y >= 0 && y < size

  // 1) 眉毛：browY 抬高整条眉，browInner / browOuter 单独抬内外端。
  const browRow = clamp(eyeTop - 2 - Math.round(num(p.browY) * 2), eyeTop - 3, eyeTop + 1)
  eyes.forEach((eye, i) => {
    const innerX = i === 0 ? eye.x + eye.w - 1 : eye.x
    const outerX = i === 0 ? eye.x : eye.x + eye.w - 1
    const innerY = browRow - Math.round(num(p.browInner) * 2) - Math.round(num(p.browForm) * 1)
    const outerY = browRow - Math.round(num(p.browOuter) * 2)
    if (band(innerY)) put(target, size, innerX, innerY, ink)
    if (band(outerY)) put(target, size, outerX, outerY, ink)
  })

  // 2) 眼睛：eyeOpen<1 用肤色盖住上缘；eyeSmile>0.6 画笑眼；eyeSquint>0.5 压扁下缘。
  const cover = clamp(Math.round((1 - num(p.eyeOpen, 1)) * (Math.max(1, eyes[0].h) + 1)), 0, 3)
  eyes.forEach((eye, i) => {
    for (let r = 0; r < cover && r < eye.h; r++) {
      for (let x = eye.x; x < eye.x + eye.w; x++) put(target, size, x, eye.y + r, skin)
    }
    if (cover >= eye.h) return
    const px = eye.x + Math.round((eye.w - 1) / 2 + num(p.pupilX) * 0.8)
    const py = eye.y + cover + Math.round((eye.h - 1 - cover) / 2 + num(p.pupilY) * 0.6)
    put(target, size, clamp(px, eye.x, eye.x + eye.w - 1), clamp(py, eye.y + cover, eye.y + eye.h - 1), ink)
    if (num(p.pupilSize) > 1.3 && band(py + 1) && py + 1 <= eye.y + eye.h - 1) {
      put(target, size, px, py + 1, ink)
    }
    if (num(p.eyeSmile) > 0.6) {
      const cornerX = i === 0 ? eye.x - 1 : eye.x + eye.w
      put(target, size, cornerX, eye.y, ink)
    }
    if (num(p.eyeSquint) > 0.5 && eye.h >= 2) {
      for (let x = eye.x; x < eye.x + eye.w; x++) put(target, size, x, eye.y + eye.h - 1, skin)
    }
  })

  // 3) 嘴：嘴角方向 + 张嘴高度 + 露齿。整张嘴排在眼下一到两行，
  //    所有像素都落在 integration.test.mjs C2 的「脸带」内。
  const row = clamp(eyeBottom + 2, 0, size - 1)
  const wide = num(p.mouthWide)
  const corner = num(p.mouthCorner)
  const half = clamp(Math.round(1 + Math.abs(wide) + Math.abs(corner) * 0.8), 1, 4)
  const open = num(p.mouthOpen)
  const rows = clamp(Math.round(open * 2.6), 0, 3)
  const mouthColor = num(p.mouthPress) > 0.6 ? ink : ink
  for (let r = 0; r <= rows && band(row + r); r++) {
    for (let x = cx - half; x <= cx + half; x++) {
      const inner = Math.abs(x - cx) === half && r > 0
      put(target, size, x, row + r, inner ? TONGUE : mouthColor)
    }
  }
  if (rows >= 1 && num(p.mouthTeeth) > 0.4) {
    for (let x = cx - half + 1; x <= cx + half - 1; x++) put(target, size, x, row, TEETH)
  }
  if (Math.abs(corner) > 0.3) {
    const dy = corner > 0 ? -1 : 1
    put(target, size, cx - half, row + dy, ink)
    put(target, size, cx + half, row + dy, ink)
  }

  // 4) 腮红 / 泪 / 汗 / 怒气 / 鼻纹（全部是单像素小标记）。
  const cheekX = Math.max(2, Math.round(face.eyeSep / 2 + 1))
  if (num(p.cheek) > 0.5) {
    put(target, size, cx - cheekX, eyeBottom + 1, BLUSH)
    put(target, size, cx + cheekX, eyeBottom + 1, BLUSH)
  }
  if (num(p.sweat) > 0.3) put(target, size, cx + cheekX + 2, eyeTop + 1, SWEAT)
  if (num(p.tear) > 0.4) put(target, size, eyes[0].x, eyeBottom + 2, TEAR)
  if (num(p.anger) > 0.5) put(target, size, eyes[1].x + 1, eyeTop - 3, ANGER)
  if (num(p.noseWrinkle) > 0.4) put(target, size, cx, eyeBottom - 1, ink)
}

/**
 * 画口型（只动嘴那一小块）。shape 可以是 viseme 名，也可以是
 * visemePixels() 那种几何对象。
 */
function paintViseme(target, size, face, visemeOrShape, level = 1) {
  if (!visemeOrShape) return
  const p = typeof visemeOrShape === 'string'
    ? visemePixelsOf(visemeOrShape)
    : visemeOrShape
  const lv = clamp(num(level, 1), 0, 1)
  const cx = Math.round(face.faceCenterX)
  const row = clamp(face.eyeBottom + 2, 0, size - 1)
  const half = clamp(Math.round(num(p.width, 1) / 2), 1, 5)
  const rows = clamp(Math.round(num(p.height, 1) * lv), 0, 3)
  const round = clamp(num(p.round), 0, 1)
  const corner = clamp(num(p.corner), -1, 1)
  const w = Math.max(1, half - Math.round(round))
  for (let r = 0; r <= rows && row + r < size; r++) {
    for (let x = cx - w; x <= cx + w; x++) {
      put(target, size, x, row + r, r === 0 && num(p.teeth) > 0.4 ? TEETH : EYE_INK)
    }
  }
  if (Math.abs(corner) > 0.04) {
    put(target, size, cx - half, row + (corner > 0 ? -1 : 1), EYE_INK)
    put(target, size, cx + half, row + (corner > 0 ? -1 : 1), EYE_INK)
  }
}

function faceFrom(rgba, opts) {
  return opts && opts.face ? opts.face : detectFace(rgba, opts)
}

// ── 公开 API：画在不透明底图上 ────────────────────────────────────────────

/** 把一组表情参数叠到 RGBA 帧上；返回新数组，不改入参。 */
export function renderExpression(rgba, params, opts = {}) {
  const size = sizeOf(rgba, opts)
  const out = new Uint8Array(size * size * 4)
  if (rgba && rgba.length >= out.length) out.set(rgba.subarray(0, out.length))
  const face = faceFrom(rgba, opts)
  paintExpression(out, size, face, params || defaultParams())
  return out
}

/** 把口型叠到 RGBA 帧上；返回新数组，不改入参。 */
export function renderViseme(rgba, visemeOrShape, opts = {}) {
  const size = sizeOf(rgba, opts)
  const out = new Uint8Array(size * size * 4)
  if (rgba && rgba.length >= out.length) out.set(rgba.subarray(0, out.length))
  const face = faceFrom(rgba, opts)
  paintViseme(out, size, face, visemeOrShape, opts.level)
  return out
}

/** 一站式：mood / axes → 表情 → （可选）口型 → 帧。t 为秒，仅用于眨眼相位。 */
export function composeFrame(baseRgba, input = {}) {
  const size = sizeOf(baseRgba, input)
  const out = new Uint8Array(size * size * 4)
  if (baseRgba && baseRgba.length >= out.length) out.set(baseRgba.subarray(0, out.length))
  const face = faceFrom(baseRgba, input)
  let params
  if (input.axes) {
    params = solveExpression({ axes: input.axes, viseme: input.viseme, level: input.level })
  } else {
    params = moodExpression(input.mood || 'neutral', { viseme: input.viseme, level: input.level })
  }
  if (Number.isFinite(input.t) && (input.t % 3.2 + 3.2) % 3.2 < 0.13) {
    params = { ...params, eyeOpen: 0 }
  }
  paintExpression(out, size, face, params)
  if (input.viseme) paintViseme(out, size, face, input.viseme, input.level)
  return out
}

// ── 公开 API：透明贴纸层（浏览器端只 drawImage） ──────────────────────────

/** 只有表情像素不透明的 32×32 RGBA。 */
export function renderExpressionOverlay(rgba, params, opts = {}) {
  const size = sizeOf(rgba, opts)
  const out = new Uint8Array(size * size * 4)
  const face = faceFrom(rgba, opts)
  paintExpression(out, size, face, params || defaultParams())
  return out
}

/** 只有口型像素不透明的 32×32 RGBA。 */
export function renderVisemeOverlay(rgba, visemeOrShape, opts = {}) {
  const size = sizeOf(rgba, opts)
  const out = new Uint8Array(size * size * 4)
  const face = faceFrom(rgba, opts)
  paintViseme(out, size, face, visemeOrShape, opts.level)
  return out
}

/** 表情 + 口型合成的一张贴纸。base 省略时用默认锚点。 */
export function composeOverlay(input = {}) {
  const size = sizeOf(input.base, input)
  const out = new Uint8Array(size * size * 4)
  const face = faceFrom(input.base, input)
  let params
  if (input.axes) {
    params = solveExpression({ axes: input.axes, viseme: input.viseme, level: input.level })
  } else {
    params = moodExpression(input.mood || 'neutral', { viseme: input.viseme, level: input.level })
  }
  if (Number.isFinite(input.t) && (input.t % 3.2 + 3.2) % 3.2 < 0.13) {
    params = { ...params, eyeOpen: 0 }
  }
  paintExpression(out, size, face, params)
  if (input.viseme) paintViseme(out, size, face, input.viseme, input.level)
  return out
}
