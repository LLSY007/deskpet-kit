/**
 * 桌宠像素小人的调色板（可注入）。
 *
 * 与本项目 `src/core/portrait.js` 的色板约定保持一致：
 *   - 素材的 `assets/pixelpack/assets/palette/ramps.json` 里每种颜色都是 **4 档明暗**；
 *   - 描边墨色是 `28,22,38`（portrait.js 里的 `EYE_INK`）；
 *   - 瞳孔色是 `42,33,53`（portrait.js 里的 `EYE_PUPIL`）。
 *
 * 这里把同一套约定写成「**亮 → 暗**」的四档色阶，渲染器直接按明暗档位取色：
 * 档 0 最亮、档 3 最暗，再加一条墨线描边 —— 就是星露谷像素风的做法：
 * 平涂、不做抗锯齿、不做渐变。
 *
 * 皮肤/头发/衣服可以给「一个颜色」（运行时自己推出四档明暗）或「四档色阶」
 * （直接用素材 ramps.json 的四档，但要写成亮→暗的顺序）。
 *
 * 出处：本文件为本项目原创（色阶数值取自本项目素材的 ramps.json，
 * 素材本身为 CC0 公共领域，见 THIRD-PARTY-NOTICES.md）。
 */

/** '#rrggbb' 或 '#rgb' -> [r, g, b] */
export function hexToRgb(h) {
  if (Array.isArray(h)) return [h[0] | 0, h[1] | 0, h[2] | 0]
  let s = String(h).replace('#', '')
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2]
  const v = parseInt(s.slice(0, 6), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** [r, g, b] -> '#rrggbb' */
export function rgbToHex(c) {
  return '#' + [c[0] & 255, c[1] & 255, c[2] & 255]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
}

/** 两个颜色按 t 线性混（t=0 取 a，t=1 取 b）。 */
export function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b)
  const c = t < 0 ? 0 : t > 1 ? 1 : t
  return [
    Math.round(A[0] + (B[0] - A[0]) * c),
    Math.round(A[1] + (B[1] - A[1]) * c),
    Math.round(A[2] + (B[2] - A[2]) * c),
  ]
}

/**
 * 把「一个颜色」推成四档明暗（亮 → 暗）。
 *
 * 亮档往 highlight（高光）混，暗档往 shadow（阴影）混 —— 像素画不做渐变，
 * 只在这四档里挑一个，所以过渡看起来是"台阶"而不是"雾"。
 */
export function rampFrom(base, highlight, shadow) {
  const b = hexToRgb(base), hi = hexToRgb(highlight), sh = hexToRgb(shadow)
  const step = (t) => [
    Math.round(b[0] + (hi[0] - b[0]) * t),
    Math.round(b[1] + (hi[1] - b[1]) * t),
    Math.round(b[2] + (hi[2] - b[2]) * t),
  ]
  const dark = (t) => [
    Math.round(b[0] + (sh[0] - b[0]) * t),
    Math.round(b[1] + (sh[1] - b[1]) * t),
    Math.round(b[2] + (sh[2] - b[2]) * t),
  ]
  return [step(0.55), b.slice(), dark(0.45), dark(0.8)]
}

/**
 * 把一个材质归一成四档色阶（亮 → 暗的 [r,g,b] 数组）。
 *
 * @param {*} value  颜色（'#rrggbb' / [r,g,b]）或已经是四档的数组
 * @param {{highlight:*, shadow:*}} tone  高光色与阴影色（推色阶时用）
 */
export function resolveRamp(value, tone) {
  // 四档色阶：每一档可以是 '#rrggbb' 字符串，也可以是 [r,g,b]
  if (Array.isArray(value) && value.length === 4 &&
      (Array.isArray(value[0]) || typeof value[0] === 'string')) {
    return value.map((c) => hexToRgb(c))
  }
  return rampFrom(value, tone.highlight, tone.shadow)
}

/**
 * 默认调色板。
 *
 * 数值取自本项目素材 `assets/pixelpack/assets/palette/ramps.json`
 * （skin_tan / hair_brown / cloth_blue / leather），写成了亮 → 暗的顺序，
 * 因此与 `src/core/portrait.js` 拼出来的像素小人是同一套色。
 */
export const DEFAULT_PALETTE = {
  skin: ['#e8bb8e', '#d39a6c', '#b57650', '#8e5639'],
  hair: ['#9e6d44', '#7d5130', '#5c3820', '#3d2416'],
  cloth: ['#6c98e6', '#3c68c4', '#284492', '#1c2c5e'],
  cloth2: ['#8e5e3a', '#6c4429', '#4a2e1e', '#2e1c14'],
  ink: '#1c1626',
  highlight: '#fff6e8',
  shadow: '#191320',
}

/**
 * 把外部传入的调色板归一化成渲染器要用的形状。
 *
 * @param {object} [palette] 覆盖默认值的部分调色板
 * @returns {{skin:number[][], hair:number[][], cloth:number[][], cloth2:number[][],
 *            ink:number[], seam:number[], highlight:number[], shadow:number[]}}
 */
export function normalizePalette(palette = {}) {
  const p = { ...DEFAULT_PALETTE, ...(palette || {}) }
  const highlight = hexToRgb(p.highlight ?? DEFAULT_PALETTE.highlight)
  const shadow = hexToRgb(p.shadow ?? DEFAULT_PALETTE.shadow)
  const tone = { highlight, shadow }
  const ink = hexToRgb(p.ink ?? DEFAULT_PALETTE.ink)
  // 接缝线：比描边浅一点，避免整个轮廓糊成一块黑。
  const seam = p.seam ? hexToRgb(p.seam) : mix(ink, highlight, 0.22)
  return {
    skin: resolveRamp(p.skin, tone),
    hair: resolveRamp(p.hair, tone),
    cloth: resolveRamp(p.cloth, tone),
    cloth2: resolveRamp(p.cloth2, tone),
    ink,
    seam,
    highlight,
    shadow,
  }
}

/** 归一化后的调色板的一把「指纹」，用来区分渲染缓存。 */
export function paletteKey(P) {
  return [P.skin, P.hair, P.cloth, P.cloth2, P.ink, P.seam]
    .map((c) => (Array.isArray(c[0]) ? c.map((x) => x.join('.')).join('/') : c.join('.')))
    .join('|')
}
