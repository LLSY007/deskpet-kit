/**
 * 从 MediaPipe 478 点关键点 + 像素数组提取面部特征（A3 公共层）。
 *
 * 出处（照抄源，本地化改写）：
 *   - 调色板与 CIELAB ΔE 匹配口径来自 JaiGod/rpg-pixel-pack
 *       https://github.com/JaiGod/rpg-pixel-pack
 *       美术素材 CC0 1.0、代码 MIT。
 *       抄了 tools/rpgpack/palette.py 里的 sRGB→Lab 转换（CIE76 ΔE）思路，
 *       改成纯 JS 零依赖实现，仅保留「对每组色板的 4 阶取最小 ΔE」这一匹配法。
 *   - 关键点索引沿用 MediaPipe Face Landmarker 478 点约定：10 额头中心、
 *     152 下巴、234 左颊最外、454 右颊最外。
 *
 * 纯函数：输入 landmarks + pixels，输出特征对象；不碰 MediaPipe wasm、不碰浏览器。
 */

/**
 * 从关键点 + 像素提取特征。
 * @param {Array<{x,y}>} landmarks 归一化关键点（x,y ∈ [0,1]），至少含索引 10/152/234/454。
 * @param {Uint8Array|Array} pixels RGBA 像素数组。
 * @param {{width:number,height:number}} size 像素图尺寸。
 * @returns {{faceW:number, faceH:number, ratio:number, skin:[r,g,b], hair:[r,g,b]}}
 *   faceW = 左颊(234)↔右颊(454) 距离；faceH = 额头(10)↔下巴(152) 距离；
 *   ratio = faceH / faceW。肤色取两颊矩形内像素的「亮度中位数」像素，发色取
 *   额上矩形内像素的亮度中位数像素（都不是平均，抗高光 outlier）。
 */
export function extractFeatures(landmarks, pixels, { width, height }) {
  const at = (i) => {
    const p = landmarks[i]
    return [p.x * width, p.y * height]
  }
  const [fx, fy] = at(10)   // 额头中心
  const [cx, cy] = at(152)  // 下巴
  const [lx, ly] = at(234)  // 左颊
  const [rx, ry] = at(454)  // 右颊

  const faceW = Math.hypot(rx - lx, ry - ly)
  const faceH = Math.hypot(cx - fx, cy - fy)
  const ratio = faceH / faceW

  // 两颊矩形：以左右颊为左右边界，取脸颊中段高度。
  const cheekTop = fy + (cy - fy) * 0.55
  const cheekBot = fy + (cy - fy) * 0.80
  const skin = medianColor(pixels, width, height, lx, rx, cheekTop, cheekBot)

  // 额上矩形：额头中心上方（靠近发际线），取发色。
  const hairTop = Math.max(0, fy - faceH * 0.35)
  const hairBot = fy - faceH * 0.05
  const hair = medianColor(pixels, width, height, lx + (rx - lx) * 0.25, lx + (rx - lx) * 0.75, hairTop, hairBot)

  return { faceW, faceH, ratio, skin, hair }
}

/**
 * 在矩形区域内取「亮度中位数」的像素颜色（不是平均）。
 * 亮度用感知亮度 0.299r+0.587g+0.114b；对区域内像素按亮度排序取中位。
 */
function medianColor(pixels, width, height, x0, x1, y0, y1) {
  const samples = []
  const w = Math.floor(width), h = Math.floor(height)
  const cx0 = Math.max(0, Math.floor(x0)), cx1 = Math.min(w - 1, Math.ceil(x1))
  const cy0 = Math.max(0, Math.floor(y0)), cy1 = Math.min(h - 1, Math.ceil(y1))
  for (let y = cy0; y <= cy1; y++) {
    for (let x = cx0; x <= cx1; x++) {
      const i = (y * w + x) * 4
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3]
      if (a === 0) continue
      samples.push([0.299 * r + 0.587 * g + 0.114 * b, r, g, b])
    }
  }
  if (samples.length === 0) return [0, 0, 0]
  samples.sort((p, q) => p[0] - q[0])
  const m = samples[Math.floor(samples.length / 2)]
  return [m[1], m[2], m[3]]
}

// ---------- CIELAB 匹配（CIE76，照抄 palette.py 的 sRGB→Lab） ----------

function gammaExpand(t) {
  return t > 0.04045 ? Math.pow((t + 0.055) / 1.055, 2.4) : t / 12.92
}
function labF(t) {
  return t > 0.008856 ? Math.cbrt(t) : (7.787 * t) + (16 / 116)
}
function rgbToLab(rgb) {
  const r = gammaExpand(rgb[0] / 255)
  const g = gammaExpand(rgb[1] / 255)
  const b = gammaExpand(rgb[2] / 255)
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
  const fx = labF(X), fy = labF(Y), fz = labF(Z)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

/**
 * 把采样 RGB 匹配到色板（对每组色板的 4 个色阶取最小 ΔE）。
 * @param {[r,g,b]} rgb 采样颜色
 * @param {object} ramps 色板对象 { name: [hex,hex,hex,hex], ... }（须为已过滤子集，
 *   如只含 skin_* 或只含 hair_*；全量匹配会被相近的皮革/屋顶红抢走）。
 * @returns {string} 色板名。
 */
export function matchRamp(rgb, ramps) {
  const lab = rgbToLab(rgb)
  let best = null, bestD = Infinity
  for (const name of Object.keys(ramps)) {
    for (const hex of ramps[name]) {
      const d = deltaE(lab, rgbToLab(hexToRgb(hex)))
      if (d < bestD) { bestD = d; best = name }
    }
  }
  return best
}
function hexToRgb(h) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
}
function deltaE(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}
