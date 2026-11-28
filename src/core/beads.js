/**
 * 拼豆（Perler / Hama beads）形象内核 —— 照片 ↔ MARD 221 色拼豆图纸。
 *
 * 全部零依赖纯函数：输入输出只有宽、高、RGBA 数组、色号。不碰 DOM、不碰
 * 浏览器、不碰文件 IO。两条数据流：
 *   照片（RGBA） → quantize() → grid[][]（色号 / 空格） → renderBeads() → RGBA 豆图
 *   图纸（RGBA） → parseBlueprint() → grid[][]（反向）
 *
 * grid 是二维数组，grid[row][col] 是 MARD 色号字符串（如 "A1"），
 * 空格子用 TRANSPARENT = -1 标记。所有「颜色」在内部都转成 {L, a, b} 走 CIEDE2000。
 *
 * 出处（MIT，改写，未照抄版权内容）：
 * - MARD 221 色卡数值：https://github.com/Jett-Wu/Perler_Beads_Generator
 *   （MIT License，palette.ts 的 rawColorsCsv）与
 *   https://github.com/ya-chang/bead-pattern-generator
 *   （MIT License，index.html 的 const RAW）各自独立收录同一份标准色卡，交叉验证。
 *   色号 ↔ 色值对应关系是事实，不受版权保护。
 * - rgb2lab / deltaE2000（CIEDE2000）/ sampleCell / sobelGradient / mergeSimilarity /
 *   mergeKmeans / removeStray 的算法结构与关键常量（梯度阈值 26、CIEDE2000 的 25⁷
 *   修正项 6103515625 等）改自：
 *   https://github.com/ya-chang/bead-pattern-generator
 *   （MIT License，本地拷贝 LICENSE 署名 Copyright (c) 2026 koudouma）
 *   改写要点：去掉全局 state / canvas / DOM，函数签名改为纯数据，grid 用二维色号
 *   数组、空格子用 TRANSPARENT=-1，最近色统一走 CIEDE2000，k-means 用确定性伪随机。
 * - parseBlueprint（图纸 → 结构的反向解析）：两个 MIT 项目都没有，是本项目新写，
 *   规格见 docs/BEADS.md §三（格子中心 22%~78% 采样 + 中位色 + 白色视为空）。
 */

// ── MARD 221 色卡 ────────────────────────────────────────────────
export const MARD221 = {
  A1: '#FAF4C8', A2: '#FFFFD5', A3: '#FEFF8B', A4: '#FBED56', A5: '#F4D738',
  A6: '#FEAC4C', A7: '#FE8B4C', A8: '#FFDA45', A9: '#FF995B', A10: '#F77C31',
  A11: '#FFDD99', A12: '#FE9F72', A13: '#FFC365', A14: '#FD543D', A15: '#FFF365',
  A16: '#FFFF9F', A17: '#FFE36E', A18: '#FEBE7D', A19: '#FD7C72', A20: '#FFD568',
  A21: '#FFE395', A22: '#F4F57D', A23: '#E6C9B7', A24: '#F7F8A2', A25: '#FFD67D',
  A26: '#FFC830',
  B1: '#E6EE31', B2: '#63F347', B3: '#9EF780', B4: '#5DE035', B5: '#35E352',
  B6: '#65E2A6', B7: '#3DAF80', B8: '#1C9C4F', B9: '#27523A', B10: '#95D3C2',
  B11: '#5D722A', B12: '#166F41', B13: '#CAEB7B', B14: '#ADE946', B15: '#2E5132',
  B16: '#C5ED9C', B17: '#9BB13A', B18: '#E6EE49', B19: '#24B88C', B20: '#C2F0CC',
  B21: '#156A6B', B22: '#0B3C43', B23: '#303A21', B24: '#EEFCA5', B25: '#4E846D',
  B26: '#8D7A35', B27: '#CCE1AF', B28: '#9EE5B9', B29: '#C5E254', B30: '#E2FCB1',
  B31: '#B0E792', B32: '#9CAB5A',
  C1: '#E8FFE7', C2: '#A9F9FC', C3: '#A0E2FB', C4: '#41CCFF', C5: '#01ACEB',
  C6: '#50AAF0', C7: '#3677D2', C8: '#0F54C0', C9: '#324BCA', C10: '#3EBCE2',
  C11: '#28DDDE', C12: '#1C334D', C13: '#CDE8FF', C14: '#D5FDFF', C15: '#22C4C6',
  C16: '#1557A8', C17: '#04D1F6', C18: '#1D3344', C19: '#1887A2', C20: '#176DAF',
  C21: '#BEDDFF', C22: '#67B4BE', C23: '#C8E2FF', C24: '#7CC4FF', C25: '#A9E5E5',
  C26: '#3CAED8', C27: '#D3DFFA', C28: '#BBCFED', C29: '#34488E',
  D1: '#AEB4F2', D2: '#858EDD', D3: '#2F54AF', D4: '#182A84', D5: '#B843C5',
  D6: '#AC7BDE', D7: '#8854B3', D8: '#E2D3FF', D9: '#D5B9F8', D10: '#361851',
  D11: '#B9BAE1', D12: '#DE9AD4', D13: '#B90095', D14: '#8B279B', D15: '#2F1F90',
  D16: '#E3E1EE', D17: '#C4D4F6', D18: '#A45EC7', D19: '#D8C3D7', D20: '#9C32B2',
  D21: '#9A009B', D22: '#333A95', D23: '#EBDAFC', D24: '#7786E5', D25: '#494FC7',
  D26: '#DFC2F8',
  E1: '#FDD3CC', E2: '#FEC0DF', E3: '#FFB7E7', E4: '#E8649E', E5: '#F551A2',
  E6: '#F13D74', E7: '#C63478', E8: '#FFDBE9', E9: '#E970CC', E10: '#D33793',
  E11: '#FCDDD2', E12: '#F78FC3', E13: '#B5006D', E14: '#FFD1BA', E15: '#F8C7C9',
  E16: '#FFF3EB', E17: '#FFE2EA', E18: '#FFC7DB', E19: '#FEBAD5', E20: '#D8C7D1',
  E21: '#BD9DA1', E22: '#B785A1', E23: '#937A8D', E24: '#E1BCE8',
  F1: '#FD957B', F2: '#FC3D46', F3: '#F74941', F4: '#FC283C', F5: '#E7002F',
  F6: '#943630', F7: '#971937', F8: '#BC0028', F9: '#E2677A', F10: '#8A4526',
  F11: '#5A2121', F12: '#FD4E6A', F13: '#F35744', F14: '#FFA9AD', F15: '#D30022',
  F16: '#FEC2A6', F17: '#E69C79', F18: '#D37C46', F19: '#C1444A', F20: '#CD9391',
  F21: '#F7B4C6', F22: '#FDC0D0', F23: '#F67E66', F24: '#E698AA', F25: '#E54B4F',
  G1: '#FFE2CE', G2: '#FFC4AA', G3: '#F4C3A5', G4: '#E1B383', G5: '#EDB045',
  G6: '#E99C17', G7: '#9D5B3E', G8: '#753832', G9: '#E6B483', G10: '#D98C39',
  G11: '#E0C593', G12: '#FFC890', G13: '#B7714A', G14: '#8D614C', G15: '#FCF9E0',
  G16: '#F2D9BA', G17: '#78524B', G18: '#FFE4CC', G19: '#E07935', G20: '#A94023',
  G21: '#B88558',
  H1: '#FDFBFF', H2: '#FEFFFF', H3: '#B6B1BA', H4: '#89858C', H5: '#48464E',
  H6: '#2F2B2F', H7: '#000000', H8: '#E7D6DB', H9: '#EDEDED', H10: '#EEE9EA',
  H11: '#CECDD5', H12: '#FFF5ED', H13: '#F5ECD2', H14: '#CFD7D3', H15: '#98A6A8',
  H16: '#1D1414', H17: '#F1EDED', H18: '#FFFDF0', H19: '#F6EFE2', H20: '#949FA3',
  H21: '#FFFBE1', H22: '#CACAD4', H23: '#9A9D94',
  M1: '#BCC6B8', M2: '#8AA386', M3: '#697D80', M4: '#E3D2BC', M5: '#D0CCAA',
  M6: '#B0A782', M7: '#B4A497', M8: '#B38281', M9: '#A58767', M10: '#C5B2BC',
  M11: '#9F7594', M12: '#644749', M13: '#D19066', M14: '#C77362', M15: '#757D78',
}

/** 空格子标记：grid 里没有豆子的位置用 -1，而不是某个色号。 */
export const TRANSPARENT = -1

// ── 内部缓存：色号 → RGB / Lab ──────────────────────────────────
const rad = (deg) => deg * Math.PI / 180

function hexToRgb(hex) {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function toRgb(v) {
  if (Array.isArray(v)) return [Math.round(v[0]), Math.round(v[1]), Math.round(v[2])]
  if (v && typeof v === 'object') return [Math.round(v.r ?? v[0] ?? 0), Math.round(v.g ?? v[1] ?? 0), Math.round(v.b ?? v[2] ?? 0)]
  return [0, 0, 0]
}

const CODES = Object.keys(MARD221)
const LAB_BY_CODE = new Map()
for (const code of CODES) {
  const [r, g, b] = hexToRgb(MARD221[code])
  LAB_BY_CODE.set(code, rgb2lab(r, g, b))
}

let MARD_LAB_ENTRIES = null
function paletteLabEntries(palette) {
  if (palette === MARD221) {
    if (!MARD_LAB_ENTRIES) {
      MARD_LAB_ENTRIES = CODES.map((code) => {
        const [r, g, b] = hexToRgb(MARD221[code])
        return { code, hex: MARD221[code], r, g, b, lab: LAB_BY_CODE.get(code) }
      })
    }
    return MARD_LAB_ENTRIES
  }
  return Object.entries(palette).map(([code, hex]) => {
    const [r, g, b] = hexToRgb(hex)
    return { code, hex, r, g, b, lab: rgb2lab(r, g, b) }
  })
}

// ── 颜色转换 ─────────────────────────────────────────────────────

/**
 * sRGB → CIELAB（D65 白点，标准 sRGB 线性化）。
 * 入参可以是三个数 rgb2lab(r,g,b)、数组 [r,g,b]、或对象 {r,g,b}。
 * 返回 { L, a, b }。
 */
export function rgb2lab(r, g, b) {
  if (g === undefined) { const c = toRgb(r); r = c[0]; g = c[1]; b = c[2] }
  let R = r / 255, G = g / 255, B = b / 255
  R = R <= 0.04045 ? R / 12.92 : ((R + 0.055) / 1.055) ** 2.4
  G = G <= 0.04045 ? G / 12.92 : ((G + 0.055) / 1.055) ** 2.4
  B = B <= 0.04045 ? B / 12.92 : ((B + 0.055) / 1.055) ** 2.4
  const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.0721750
  const Z = (R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / 1.08883
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29)
  const fx = f(X), fy = f(Y), fz = f(Z)
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) }
}

/** CIEDE2000 完整实现。入参两个 { L, a, b }，返回 ΔE00。 */
export function deltaE2000(lab1, lab2) {
  const { L: L1, a: a1, b: b1 } = lab1
  const { L: L2, a: a2, b: b2 } = lab2
  const C1 = Math.hypot(a1, b1)
  const C2 = Math.hypot(a2, b2)
  const Cbar = (C1 + C2) / 2
  const c7 = Cbar ** 7
  const G = 0.5 * (1 - Math.sqrt(c7 / (c7 + K25_7)))
  const a1p = (1 + G) * a1
  const a2p = (1 + G) * a2
  const C1p = Math.hypot(a1p, b1)
  const C2p = Math.hypot(a2p, b2)
  const h1p = hueDeg(a1p, b1)
  const h2p = hueDeg(a2p, b2)
  const dLp = L2 - L1
  const dCp = C2p - C1p
  let dhp = 0
  if (C1p !== 0 && C2p !== 0) {
    dhp = h2p - h1p
    if (dhp > 180) dhp -= 360
    else if (dhp < -180) dhp += 360
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp / 2))
  const Lbar = (L1 + L2) / 2
  const Cpbar = (C1p + C2p) / 2
  let hbar
  if (C1p * C2p === 0) hbar = h1p + h2p
  else if (Math.abs(h1p - h2p) <= 180) hbar = (h1p + h2p) / 2
  else if (h1p + h2p < 360) hbar = (h1p + h2p + 360) / 2
  else hbar = (h1p + h2p - 360) / 2
  const T = 1 - 0.17 * Math.cos(rad(hbar - 30)) + 0.24 * Math.cos(rad(2 * hbar))
    + 0.32 * Math.cos(rad(3 * hbar + 6)) - 0.20 * Math.cos(rad(4 * hbar - 63))
  const dTheta = 30 * Math.exp(-(((hbar - 275) / 25) ** 2))
  const cp7 = Cpbar ** 7
  const Rc = 2 * Math.sqrt(cp7 / (cp7 + K25_7))
  const Sl = 1 + (0.015 * (Lbar - 50) ** 2) / Math.sqrt(20 + (Lbar - 50) ** 2)
  const Sc = 1 + 0.045 * Cpbar
  const Sh = 1 + 0.015 * Cpbar * T
  const Rt = -Math.sin(rad(2 * dTheta)) * Rc
  const tL = dLp / Sl
  const tC = dCp / Sc
  const tH = dHp / Sh
  return Math.sqrt(tL * tL + tC * tC + tH * tH + Rt * tC * tH)
}

const K25_7 = 6103515625 // 25⁷ —— CIEDE2000 修正项分母

function hueDeg(a, b) {
  const h = Math.atan2(b, a) * 180 / Math.PI
  return h < 0 ? h + 360 : h
}

/**
 * 找离 rgb 最近的 MARD 色。
 * 入参 rgb 同 rgb2lab；palette 可选，默认 MARD221。
 * 返回 { code, rgb, hex }。
 */
export function nearestBead(rgb, palette = MARD221) {
  const [r, g, b] = toRgb(rgb)
  const lab = rgb2lab(r, g, b)
  const entries = paletteLabEntries(palette)
  let best = entries[0]
  let bd = Infinity
  for (const e of entries) {
    const d = deltaE2000(lab, e.lab)
    if (d < bd) { bd = d; best = e }
  }
  return { code: best.code, rgb: [best.r, best.g, best.b], hex: best.hex }
}

// ── 采样与量化 ───────────────────────────────────────────────────

function normalizeImage(image) {
  if (image && typeof image === 'object' && image.width != null && image.height != null) {
    const rgba = image.rgba || image.data || image.pixels
    if (!rgba) throw new Error('beads：图像对象缺少 rgba/data 像素数组')
    return { width: image.width, height: image.height, rgba }
  }
  throw new Error('beads：期望 { width, height, rgba } 图像对象')
}

/** Sobel 边缘强度图（亮度梯度），内部使用。 */
function sobelGradient(image) {
  const { width: w, height: h, rgba } = image
  const g = new Uint8Array(w * h)
  const lum = new Float32Array(w * h)
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    lum[p] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const tl = lum[i - w - 1], tc = lum[i - w], tr = lum[i - w + 1]
      const ml = lum[i - 1], mr = lum[i + 1]
      const bl = lum[i + w - 1], bc = lum[i + w], br = lum[i + w + 1]
      const gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl)
      const gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr)
      const v = Math.sqrt(gx * gx + gy * gy) / 4
      g[i] = v > 255 ? 255 : v
    }
  }
  return g
}

/**
 * 对一个格子区域采样出单一 RGB。
 * image：{width,height,rgba}；x0,y0,cw,ch：区域；mode：'nearest'|'average'|'dominant'|'structural'；
 * gradient：可选，sobelGradient 的梯度图（structural 模式需要）。
 * 全部透明（alpha<128）返回 null。返回 { r, g, b }（已取整）。
 */
export function sampleCell(image, x0, y0, cw, ch, mode = 'average', gradient = null) {
  const { width, height, rgba } = normalizeImage(image)
  const x1 = Math.min(width, x0 + cw)
  const y1 = Math.min(height, y0 + ch)
  let sr = 0, sg = 0, sb = 0, n = 0, gs = 0
  const hist = new Map()
  let nearest = null
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      const a = rgba[i + 3]
      if (a < 128) continue
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]
      sr += r; sg += g; sb += b; n++
      if (gradient) gs += gradient[y * width + x]
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      const e = hist.get(key)
      if (e) { e.n++; e.r += r; e.g += g; e.b += b }
      else hist.set(key, { n: 1, r, g, b })
      if (mode === 'nearest' && nearest === null) nearest = { r, g, b }
    }
  }
  if (n === 0) return null
  if (mode === 'nearest') return nearest || { r: sr / n, g: sg / n, b: sb / n }
  if (mode === 'average') return { r: Math.round(sr / n), g: Math.round(sg / n), b: Math.round(sb / n) }
  let top = null
  for (const e of hist.values()) if (!top || e.n > top.n) top = e
  if (mode === 'dominant') return { r: Math.round(top.r / top.n), g: Math.round(top.g / top.n), b: Math.round(top.b / top.n) }
  // structural：边缘（梯度 > 26）用直方图众数色，否则用平均色 —— 别让平均把边缘糊掉
  const avgGrad = gradient ? gs / n : 0
  if (avgGrad > 26) return { r: Math.round(top.r / top.n), g: Math.round(top.g / top.n), b: Math.round(top.b / top.n) }
  return { r: Math.round(sr / n), g: Math.round(sg / n), b: Math.round(sb / n) }
}

/**
 * 照片 → 拼豆图纸（grid）。image：{width,height,rgba}。
 * opts：{ mode='dominant', grid=40, cols, rows, algo 未用 }。
 * grid 是目标列数（豆宽），行数按原图纵横比算出，除非显式给 rows。
 * 返回二维数组 grid[row][col]（色号字符串，空格 = TRANSPARENT）。
 */
export function quantize(image, opts = {}) {
  const img = normalizeImage(image)
  const { width: W, height: H } = img
  const cols = opts.cols || opts.grid || 40
  const rows = opts.rows || Math.max(1, Math.round(cols * H / W))
  const mode = opts.mode || 'dominant'
  const cw = W / cols
  const ch = H / rows
  const gradient = mode === 'structural' ? sobelGradient(img) : null
  const grid = []
  for (let gy = 0; gy < rows; gy++) {
    const row = []
    const y0 = Math.floor(gy * ch)
    const yh = Math.max(1, Math.round(ch))
    for (let gx = 0; gx < cols; gx++) {
      const x0 = Math.floor(gx * cw)
      const xw = Math.max(1, Math.round(cw))
      const c = sampleCell(img, x0, y0, xw, yh, mode, gradient)
      row.push(c ? nearestBead(c).code : TRANSPARENT)
    }
    grid.push(row)
  }
  return grid
}

// ── 图纸 → 结构（反向解析，本项目新写）──────────────────────────

function medianChannel(values) {
  const sorted = values.slice().sort((a, b) => a - b)
  const m = sorted.length >> 1
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2
}

const WHITE_THRESHOLD = 245

/**
 * 拼豆图纸 → grid（反向）。image：{width,height,rgba}；cellSize：一个格子的像素边长。
 * 每格取中心 22%~78% 区域（避开网格线与色号文字），逐通道取中位色（平均值会被
 * 网格线/文字污染），白色（三通道都 >=245）视为空格 TRANSPARENT，否则匹配最近 MARD 色。
 */
export function parseBlueprint(image, cellSize = 20) {
  const img = normalizeImage(image)
  const { width: W, height: H, rgba } = img
  const cols = Math.floor(W / cellSize)
  const rows = Math.floor(H / cellSize)
  const lo = 0.22
  const hi = 0.78
  const grid = []
  for (let gy = 0; gy < rows; gy++) {
    const row = []
    const y0 = Math.floor(gy * cellSize + lo * cellSize)
    const y1 = Math.ceil(gy * cellSize + hi * cellSize)
    for (let gx = 0; gx < cols; gx++) {
      const x0 = Math.floor(gx * cellSize + lo * cellSize)
      const x1 = Math.ceil(gx * cellSize + hi * cellSize)
      const rs = [], gs = [], bs = []
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const o = (y * W + x) * 4
          if (rgba[o + 3] < 128) continue
          rs.push(rgba[o]); gs.push(rgba[o + 1]); bs.push(rgba[o + 2])
        }
      }
      if (rs.length === 0) { row.push(TRANSPARENT); continue }
      const mr = medianChannel(rs), mg = medianChannel(gs), mb = medianChannel(bs)
      if (mr >= WHITE_THRESHOLD && mg >= WHITE_THRESHOLD && mb >= WHITE_THRESHOLD) {
        row.push(TRANSPARENT)
      } else {
        row.push(nearestBead([mr, mg, mb]).code)
      }
    }
    grid.push(row)
  }
  return grid
}

// ── 后处理：合并稀疏色 / k-means 降色 / 去孤立点 ────────────────

/**
 * 统计一张 grid。返回 { counts: Map<code, n>, total（非空豆数）, empty（空格数） }。
 */
export function beadStats(grid) {
  const counts = new Map()
  let total = 0
  let empty = 0
  for (const row of grid) {
    for (const v of row) {
      if (v === TRANSPARENT) { empty++; continue }
      counts.set(v, (counts.get(v) || 0) + 1)
      total++
    }
  }
  return { counts, total, empty }
}

/**
 * 合并稀疏色：出现次数 < minCount 的色号，逐个映射到（保留色里）CIEDE2000 最近的那个。
 * 原地修改 grid，返回改动的豆数。
 */
export function mergeSimilar(grid, minCount = 4) {
  const { counts } = beadStats(grid)
  const keep = []
  const drop = []
  for (const [code, n] of counts) (n >= minCount ? keep : drop).push(code)
  if (!keep.length || !drop.length) return 0
  const target = new Map()
  for (const d of drop) {
    const labD = LAB_BY_CODE.get(d)
    let bi = keep[0]
    let bd = Infinity
    for (const k of keep) {
      const dist = deltaE2000(labD, LAB_BY_CODE.get(k))
      if (dist < bd) { bd = dist; bi = k }
    }
    target.set(d, bi)
  }
  let changed = 0
  for (let y = 0; y < grid.length; y++) {
    for (let x = 0; x < grid[y].length; x++) {
      const v = grid[y][x]
      if (v !== TRANSPARENT && target.has(v)) { grid[y][x] = target.get(v); changed++ }
    }
  }
  return changed
}

/**
 * k-means 降色：把当前用到的色号聚成 k 簇（Lab 空间、按豆数加权、24 次迭代），
 * 每簇映射到最近的 MARD 色。原地修改 grid，返回改动的豆数。k 为 0 或负视为不操作。
 */
export function mergeKmeans(grid, k = 8) {
  const { counts } = beadStats(grid)
  const used = [...counts.entries()]
  if (used.length <= k || k <= 0) return 0
  const pts = used.map(([code, n]) => {
    const lab = LAB_BY_CODE.get(code)
    return { code, n, L: lab.L, A: lab.a, B: lab.b, c: 0 }
  })
  const cents = []
  for (let j = 0; j < k; j++) {
    const p = pts[Math.floor((j + 0.5) * pts.length / k)]
    cents.push({ L: p.L, A: p.A, B: p.B })
  }
  // 确定性伪随机（空簇重播种用），保证纯函数输出可复现
  let seed = 0x12345678
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let iter = 0; iter < 24; iter++) {
    for (const p of pts) {
      let bi = 0
      let bd = Infinity
      for (let j = 0; j < k; j++) {
        const cj = cents[j]
        const d = (p.L - cj.L) ** 2 + (p.A - cj.A) ** 2 + (p.B - cj.B) ** 2
        if (d < bd) { bd = d; bi = j }
      }
      p.c = bi
    }
    const s = Array.from({ length: k }, () => ({ L: 0, A: 0, B: 0, n: 0 }))
    for (const p of pts) {
      const t = s[p.c]
      t.L += p.L * p.n; t.A += p.A * p.n; t.B += p.B * p.n; t.n += p.n
    }
    let moved = false
    for (let j = 0; j < k; j++) {
      if (!s[j].n) {
        const p = pts[Math.floor(rnd() * pts.length)]
        cents[j] = { L: p.L, A: p.A, B: p.B }
        moved = true
        continue
      }
      const nc = { L: s[j].L / s[j].n, A: s[j].A / s[j].n, B: s[j].B / s[j].n }
      if (Math.abs(nc.L - cents[j].L) + Math.abs(nc.A - cents[j].A) + Math.abs(nc.B - cents[j].B) > 0.01) moved = true
      cents[j] = nc
    }
    if (!moved && iter > 0) break
  }
  const map = new Map()
  for (let j = 0; j < k; j++) {
    const cj = cents[j]
    let bi = 0
    let bd = Infinity
    for (let i = 0; i < CODES.length; i++) {
      const lab = LAB_BY_CODE.get(CODES[i])
      const d = (cj.L - lab.L) ** 2 + (cj.A - lab.a) ** 2 + (cj.B - lab.b) ** 2
      if (d < bd) { bd = d; bi = i }
    }
    cents[j].pi = CODES[bi]
  }
  for (const p of pts) map.set(p.code, cents[p.c].pi)
  let changed = 0
  for (let y = 0; y < grid.length; y++) {
    for (let x = 0; x < grid[y].length; x++) {
      const v = grid[y][x]
      if (v === TRANSPARENT) continue
      const t = map.get(v)
      if (t !== undefined && t !== v) { grid[y][x] = t; changed++ }
    }
  }
  return changed
}

/**
 * 去孤立点：四邻域（非空格）里没有任何同色的豆，就归到邻域内 CIEDE2000 最近的那个。
 * 原地修改 grid，返回改动的豆数。
 */
export function removeStray(grid) {
  const H = grid.length
  const W = H ? grid[0].length : 0
  let changed = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = grid[y][x]
      if (v === TRANSPARENT) continue
      const nb = []
      if (x > 0 && grid[y][x - 1] !== TRANSPARENT) nb.push(grid[y][x - 1])
      if (x < W - 1 && grid[y][x + 1] !== TRANSPARENT) nb.push(grid[y][x + 1])
      if (y > 0 && grid[y - 1][x] !== TRANSPARENT) nb.push(grid[y - 1][x])
      if (y < H - 1 && grid[y + 1][x] !== TRANSPARENT) nb.push(grid[y + 1][x])
      if (nb.length < 2) continue
      if (nb.some((n) => n === v)) continue
      const freq = new Map()
      for (const n of nb) freq.set(n, (freq.get(n) || 0) + 1)
      let best = null
      let bn = 0
      for (const [n, f] of freq) if (f > bn) { bn = f; best = n }
      if (best === null) continue
      let bd = Infinity
      let bi = best
      const labV = LAB_BY_CODE.get(v)
      for (const n of freq.keys()) {
        const d = deltaE2000(labV, LAB_BY_CODE.get(n))
        if (d < bd) { bd = d; bi = n }
      }
      grid[y][x] = bi
      changed++
    }
  }
  return changed
}

// ── 渲染 ─────────────────────────────────────────────────────────

/**
 * grid → 豆子图（纯 RGBA，不碰 canvas/DOM）。
 * opts：{ cell=12（每豆像素）, hole=0.15（孔半径占 cell 比例，0 则无孔） }。
 * 每颗豆画成实心圆 + 中孔，空格保持透明。返回 { width, height, rgba, cols, rows,
 * beadCount（总槽位=cols*rows，含空格）, filled（非空豆数） }。
 */
export function renderBeads(grid, opts = {}) {
  const rows = grid.length
  const cols = rows ? grid[0].length : 0
  const cell = opts.cell || 12
  const holeRatio = opts.hole ?? 0.15
  const width = cols * cell
  const height = rows * cell
  const rgba = new Uint8Array(width * height * 4)
  const radius = cell * 0.46
  const r2 = radius * radius
  const holeR = cell * holeRatio
  const h2 = holeR * holeR
  let filled = 0
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const code = grid[gy][gx]
      if (code === TRANSPARENT) continue
      filled++
      const [r, g, b] = hexToRgb(MARD221[code])
      const cx = gx * cell + cell / 2
      const cy = gy * cell + cell / 2
      const lo = Math.ceil(radius)
      for (let dy = -lo; dy <= lo; dy++) {
        for (let dx = -lo; dx <= lo; dx++) {
          const d2 = dx * dx + dy * dy
          if (d2 > r2 || d2 <= h2) continue
          const px = Math.round(cx + dx)
          const py = Math.round(cy + dy)
          if (px < 0 || py < 0 || px >= width || py >= height) continue
          const o = (py * width + px) * 4
          rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255
        }
      }
    }
  }
  return { width, height, rgba, cols, rows, beadCount: cols * rows, filled }
}
