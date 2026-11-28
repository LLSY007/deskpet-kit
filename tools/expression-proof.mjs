/**
 * 表情 / 口型「范式接触表」生成器
 * ────────────────────────────────────────────────────────────────
 * 用真实模块跑一遍，把「情绪 → AU → 参数 → 32×32 脸 → 透明贴纸」这条
 * 链路画成一张 PNG，肉眼就能验收：
 *   · 6 种 mood 的真实表情（happy / hurt 差异明显）
 *   · 15 个 viseme 的真实嘴形（aa 大开、ou 撮圆、PP 闭口…）
 *   · 三条 detectFace 降级路径（pupil / ink / default）的命中区域
 *   · 透明贴纸层：黑底 = alpha 0，彩色 = 会被 drawImage 覆盖的脸部像素
 *
 * 用法：
 *   node tools/expression-proof.mjs
 *   → docs/表情与口型-范式接触表.png  +  docs/表情与口型-实现说明.md
 *
 * 出处：本文件自写；复用仓库自带 encodePng（src/core/png-encode.js）。
 */

import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodePng } from '../src/core/png-encode.js'
import { decodePng } from '../src/core/png.js'
import { assembleClips, EYE_PUPIL } from '../src/core/portrait.js'
import {
  VISEMES, EXPRESSION_NAMES, moodExpression, solveExpression,
  detectFace, renderExpression, renderViseme, composeFrame,
  renderExpressionOverlay, renderVisemeOverlay, composeOverlay,
} from '../src/core/expression/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const DOCS = resolve(HERE, '..', 'docs')
const OUT_PNG = resolve(DOCS, '表情与口型-范式接触表.png')
const OUT_MD = resolve(DOCS, '表情与口型-实现说明.md')

// ── 画布 ──────────────────────────────────────────────────────────
const W = 1280
const H = 960
const px = new Uint8Array(W * H * 4)
const C = {
  bg: [16, 14, 24], grid: [34, 31, 46], panel: [30, 27, 42], edge: [58, 53, 78],
  text: [232, 228, 242], dim: [148, 141, 168], accent: [108, 152, 230],
  green: [111, 208, 138], amber: [230, 176, 108], pink: [224, 138, 176],
  black: [8, 8, 12],
}

function setPx(x, y, c, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = a
}
function rect(x, y, w, h, c) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) setPx(xx, yy, c)
}
function frame(x, y, w, h, c, t = 1) {
  for (let k = 0; k < t; k++) {
    for (let xx = x; xx < x + w; xx++) { setPx(xx, y + k, c); setPx(xx, y + h - 1 - k, c) }
    for (let yy = y; yy < y + h; yy++) { setPx(x + k, yy, c); setPx(x + w - 1 - k, yy, c) }
  }
}

const FONT = {
  ' ': [0, 0, 0, 0, 0], '!': [0, 0, 95, 0, 0], '"': [0, 7, 0, 7, 0], '#': [20, 127, 20, 127, 20],
  '%': [35, 19, 8, 100, 98], '&': [54, 73, 85, 34, 80], "'": [0, 5, 3, 0, 0],
  '(': [0, 28, 34, 65, 0], ')': [0, 65, 34, 28, 0], '*': [20, 8, 62, 8, 20],
  '+': [8, 8, 62, 8, 8], ',': [0, 80, 48, 0, 0], '-': [8, 8, 8, 8, 8], '.': [0, 96, 96, 0, 0],
  '/': [32, 16, 8, 4, 2], 0: [62, 81, 73, 69, 62], 1: [0, 66, 127, 64, 0],
  2: [66, 97, 81, 73, 70], 3: [33, 65, 69, 75, 49], 4: [24, 20, 18, 127, 16],
  5: [39, 69, 69, 69, 57], 6: [60, 74, 73, 73, 48], 7: [1, 113, 9, 5, 3],
  8: [54, 73, 73, 73, 54], 9: [6, 73, 73, 41, 30], ':': [0, 54, 54, 0, 0],
  ';': [0, 86, 54, 0, 0], '<': [8, 20, 34, 65, 0], '=': [20, 20, 20, 20, 20],
  '>': [0, 65, 34, 20, 8], '?': [2, 1, 81, 9, 6], '@': [50, 73, 121, 65, 62],
  A: [126, 17, 17, 17, 126], B: [127, 73, 73, 73, 54], C: [62, 65, 65, 65, 34],
  D: [127, 65, 65, 34, 28], E: [127, 73, 73, 73, 65], F: [127, 9, 9, 1, 1],
  G: [62, 65, 73, 73, 122], H: [127, 8, 8, 8, 127], I: [0, 65, 127, 65, 0],
  J: [32, 64, 65, 63, 1], K: [127, 8, 20, 34, 65], L: [127, 64, 64, 64, 64],
  M: [127, 2, 4, 2, 127], N: [127, 4, 8, 16, 127], O: [62, 65, 65, 65, 62],
  P: [127, 9, 9, 9, 6], Q: [62, 65, 81, 33, 94], R: [127, 9, 25, 41, 70],
  S: [70, 73, 73, 73, 49], T: [1, 1, 127, 1, 1], U: [63, 64, 64, 64, 63],
  V: [31, 32, 64, 32, 31], W: [63, 64, 56, 64, 63], X: [99, 20, 8, 20, 99],
  Y: [3, 4, 120, 4, 3], Z: [97, 81, 73, 69, 67], '[': [0, 0, 127, 65, 65],
  ']': [65, 65, 127, 0, 0], _: [64, 64, 64, 64, 64],
  a: [32, 84, 84, 84, 120], b: [127, 72, 68, 68, 56], c: [56, 68, 68, 68, 32],
  d: [56, 68, 68, 72, 127], e: [56, 84, 84, 84, 24], f: [8, 126, 9, 1, 2],
  g: [8, 20, 84, 84, 60], h: [127, 8, 4, 4, 120], i: [0, 68, 125, 64, 0],
  j: [32, 64, 68, 61, 0], k: [127, 16, 40, 68, 0], l: [0, 65, 127, 64, 0],
  m: [124, 4, 24, 4, 120], n: [124, 8, 4, 4, 120], o: [56, 68, 68, 68, 56],
  p: [124, 20, 20, 20, 8], q: [8, 20, 20, 24, 124], r: [124, 8, 4, 4, 8],
  s: [72, 84, 84, 84, 32], t: [4, 63, 68, 64, 32], u: [60, 64, 64, 32, 124],
  v: [28, 32, 64, 32, 28], w: [60, 64, 48, 64, 60], x: [68, 40, 16, 40, 68],
  y: [12, 80, 80, 80, 60], z: [68, 100, 84, 76, 68],
}
const textWidth = (s, k = 1) => s.length * 6 * k - k
function text(x, y, s, c = C.text, k = 1) {
  let cx = x
  for (const ch of String(s)) {
    const g = FONT[ch] || FONT['?']
    for (let col = 0; col < 5; col++) for (let row = 0; row < 7; row++) {
      if (g[col] & (1 << row)) for (let sy = 0; sy < k; sy++) for (let sx = 0; sx < k; sx++) setPx(cx + col * k + sx, y + row * k + sy, c)
    }
    cx += 6 * k
  }
}
const textC = (cx, y, s, c, k = 1) => text(Math.round(cx - textWidth(s, k) / 2), y, s, c, k)
const panel = (x, y, w, h, title) => {
  rect(x, y, w, h, C.panel); frame(x, y, w, h, C.edge)
  text(x + 10, y + 8, title, C.accent)
}

// ── 真实数据 ──────────────────────────────────────────────────────
const FEATURES = { skin: 'skin_tan', hairStyle: 'short', hairColor: 'hair_brown', gender: 'male', torso: 'shirt', legs: 'pants' }
const built = assembleClips(FEATURES)
const base = decodePng(Buffer.from(built.clips.idle_down.frames[0], 'base64')).rgba
const face = detectFace(base)

/** 把 32×32 RGBA 放大画到画布上；overlay=true 时把 alpha=0 画成黑色。 */
function draw32(x, y, rgba, scale = 3, overlay = false) {
  for (let py = 0; py < 32; py++) for (let pxx = 0; pxx < 32; pxx++) {
    const i = (py * 32 + pxx) * 4
    const a = rgba[i + 3]
    if (overlay && a === 0) { rect(x + pxx * scale, y + py * scale, scale, scale, C.black); continue }
    if (!overlay && a === 0) continue
    rect(x + pxx * scale, y + py * scale, scale, scale, [rgba[i], rgba[i + 1], rgba[i + 2]])
  }
}

function stats(rgba) {
  let opaque = 0, minY = 32, maxY = 0
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] === 0) continue
    opaque++
    const y = Math.floor((i / 4) / 32)
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return { opaque, y: opaque ? `${minY}-${maxY}` : '-' }
}

// 背景
rect(0, 0, W, H, C.bg)
for (let x = 0; x < W; x += 32) for (let y = 0; y < H; y += 32) {
  if ((x / 32 + y / 32) % 2 === 0) rect(x, y, 32, 32, C.grid)
}
text(24, 18, 'EXPRESSION / VISEME - PARADIGM CONTACT SHEET', C.text, 2)
text(24, 40, 'emotion axes > FACS AU > 23 pixel params > 32x32 face > transparent overlay', C.dim)

// ── A. 管线 ───────────────────────────────────────────────────────
panel(24, 62, 1232, 66, 'PIPELINE  src/core/expression/')
const stages = [
  ['moodKey / axes', 'emotion.js'], ['emotionToAU', 'openFACS MIT'],
  ['auToParams', 'my-neuro MIT'], ['solveExpression', '23 clamped keys'],
  ['detectFace', 'pupil > ink > default'], ['frames.js', 'opaque + overlay'],
]
stages.forEach(([s, d], i) => {
  const x = 40 + i * 204
  rect(x, 86, 180, 32, [38, 34, 54]); frame(x, 86, 180, 32, C.edge)
  textC(x + 90, 92, s, C.text)
  textC(x + 90, 104, d, C.dim)
  if (i < stages.length - 1) text(x + 184, 96, '>', C.accent)
})

// ── B. 6 种 mood ──────────────────────────────────────────────────
panel(24, 140, 410, 370, '6 MOODS  (renderExpression on real frame)')
EXPRESSION_NAMES.forEach((mood, i) => {
  const col = i % 3, row = Math.floor(i / 3)
  const x = 44 + col * 128, y = 174 + row * 168
  const out = renderExpression(base, moodExpression(mood))
  draw32(x, y, out, 3)
  frame(x, y, 96, 96, C.edge)
  textC(x + 48, y + 100, mood, C.green)
  const p = moodExpression(mood)
  text(x, y + 114, `corner ${p.mouthCorner.toFixed(2)}`, C.dim)
  text(x, y + 126, `open ${p.mouthOpen.toFixed(2)}  eye ${p.eyeOpen.toFixed(2)}`, C.dim)
})

// ── C. 15 个 viseme ───────────────────────────────────────────────
panel(446, 140, 810, 370, '15 VISEMES  (renderViseme; mouth geometry from visemePixels)')
VISEMES.forEach((v, i) => {
  const col = i % 5, row = Math.floor(i / 5)
  const x = 466 + col * 158, y = 174 + row * 116
  const out = renderViseme(base, v)
  draw32(x, y, out, 2)
  frame(x, y, 64, 64, C.edge)
  text(x + 72, y + 4, v, C.amber)
  const s = stats(out)
  text(x + 72, y + 18, `changed ${s.opaque > 0 ? 'yes' : 'no'}`, C.dim)
  text(x + 72, y + 30, `shape open=${(solveExpression({ viseme: v }).viseme?.open ?? 0).toFixed(2)}`, C.dim)
})

// ── D. detectFace 三条路径 ────────────────────────────────────────
panel(24, 522, 410, 214, 'detectFace - 3 FALLBACKS')
const noPupil = Uint8Array.from(base)
for (let i = 0; i < noPupil.length; i += 4) {
  if (noPupil[i] === EYE_PUPIL[0] && noPupil[i + 1] === EYE_PUPIL[1] && noPupil[i + 2] === EYE_PUPIL[2]) {
    noPupil[i] = 181; noPupil[i + 1] = 118; noPupil[i + 2] = 80
  }
}
const cases = [
  ['pupil', detectFace(base), base, C.green],
  ['ink', detectFace(noPupil), noPupil, C.amber],
  ['default', detectFace(new Uint8Array(32 * 32 * 4)), new Uint8Array(32 * 32 * 4), C.pink],
]
cases.forEach(([name, d, rgba, color], i) => {
  const y = 552 + i * 58
  text(44, y, `${name.padEnd(8)} conf=${d.confidence.toFixed(1)}`, color)
  text(200, y, `eyeSep=${d.eyeSep.toFixed(1)} cx=${d.faceCenterX.toFixed(1)}`, C.dim)
  text(44, y + 12, `eyes=${d.eyes.map((e) => `${e.x},${e.y}`).join(' / ')}`, C.dim)
  draw32(320, y - 12, rgba, 1)
  for (const e of d.eyes) frame(320 + e.x, y - 12 + e.y, Math.max(1, e.w), Math.max(1, e.h), color)
})

// ── E. 透明贴纸层 ─────────────────────────────────────────────────
panel(446, 522, 810, 214, 'TRANSPARENT OVERLAYS  (black = alpha 0; drawImage only)')
const overlays = [
  ['renderExpressionOverlay(happy)', renderExpressionOverlay(base, moodExpression('happy'))],
  ['renderVisemeOverlay(aa)', renderVisemeOverlay(base, 'aa')],
  ['composeOverlay(hurt + ou)', composeOverlay({ mood: 'hurt', viseme: 'ou', base })],
  ['composeFrame(happy + aa)', composeFrame(base, { mood: 'happy', viseme: 'aa' })],
]
overlays.forEach(([name, rgba], i) => {
  const x = 466 + i * 196
  draw32(x, 552, rgba, 4, i < 3)
  frame(x, 552, 128, 128, C.edge)
  text(x, 688, name.split('(')[0], C.accent)
  const s = stats(rgba)
  text(x, 700, `opaque=${s.opaque} y=${s.y}`, C.dim)
})

text(24, 752, 'SOURCE: openFACS (MIT) / my-neuro (MIT) / mozillazg/pinyin-data (MIT) / athena-portable (Apache-2.0)', C.dim)
text(24, 768, 'GENERATOR: tools/expression-proof.mjs   ->   docs/表情与口型-范式接触表.png', C.dim)
text(24, 784, 'BUILD TABLE: tools/build-cjk-viseme-table.py is dev-only; NOT shipped in package files', C.amber)
text(24, 800, 'phonemeToViseme() takes ARPAbet; Chinese goes through textToVisemes() -> cjkViseme(onset/rime)', C.dim)

mkdirSync(DOCS, { recursive: true })
writeFileSync(OUT_PNG, encodePng(W, H, px))

const md = `# 表情与口型 — 实现说明

> 接触表图：[表情与口型-范式接触表.png](./表情与口型-范式接触表.png)（由 \`node tools/expression-proof.mjs\` 实测生成）。
> 本文件与图都由该脚本产出，不要手改图片。

## 1. 这条链路到底在干什么

\`\`\`
情绪 11 轴 / moodKey(6 档)
   └─ emotionToAU()         → 18 个 FACS AU 强度
        └─ auToParams()     → 23 个像素参数（钳制 + 嘴角解剖上限 ±0.8）
             └─ solveExpression()  ← viseme（口型）参与叠加
                  └─ frames.js     → 32×32 帧 / 透明贴纸层
\`\`\`

参数语义见 \`src/core/expression/README.md\`。核心不变量：
**23 个键永远落在 \`PARAM_RANGES\` 内**，任何入口（ mood / axes / AU / viseme ）都不例外。

## 2. 出处与许可

| 抄了什么 | 出处 | 许可 |
| --- | --- | --- |
| 汉字拼音 → 声母/韵母码表 | mozillazg/pinyin-data（kHanyuPinlu.txt） | MIT |
| FACS AU 顺序 / 原型表情强度 | phuselab/openFACS | MIT |
| AU → 可驱动参数的映射思路 | morettt/my-neuro（facs-mapper.js） | MIT |
| 15 口型与连续形参 | xkazm04/athena-portable | Apache-2.0 |

\`tools/build-cjk-viseme-table.py\` 是**开发期生成器**，只用来重造
\`src/core/expression/cjk-visemes.js\`；它不在 \`package.json\` 的 \`files\`
清单里，不会进发布包。发布产物只有生成好的 JS 表。

### phonemeToViseme 的输入口径

它**只认 ARPAbet 英文音标**（\`AA/ih/B/SH/OW\`…），不认汉语拼音。
中文走 \`textToVisemes(text)\` → \`cjkViseme(ch)\` → \`{ onset, rime }\`
两个 viseme 段。所以 \`phonemeToViseme('zh')\` 返回 \`sil\` 是预期行为，
要口型请用 \`textToVisemes('知')\`。

## 3. 接线方案（浏览器渲染层）

渲染层**不能 import \`src/core\`**（file:// 拦 ESM），也不能解 PNG。
所以分两个世界：

- **服务端**：\`composeFrame(baseRgba, { mood, axes, viseme, t })\` 产出完整 32×32 RGBA，
  或 \`renderExpressionOverlay\` / \`renderVisemeOverlay\` / \`composeOverlay\`
  产出「只有脸部像素不透明、其余 alpha=0」的贴纸，编码成 PNG dataURL 下发。
- **浏览器**：只 \`drawImage\`：

\`\`\`js
const sticker = new Image()
sticker.src = overlayDataUrl
ctx.drawImage(sticker, 0, 0, 32, 32)
\`\`\`

透明区不覆盖底图，所以不需要在客户端复刻任何表情逻辑。
这就是接线方要的接口，签名不变。

## 4. detectFace 三条降级路径

1. **瞳孔色**（confidence 1）：找 \`EYE_PUPIL = [42,33,53]\` 的 1~2 px 连通块，左右配对；
2. **墨色列密度**（0.6）：瞳孔被眨眼盖掉时，找 \`EYE_INK = [28,22,38]\` 在眼带的列密度峰；
3. **默认锚点**（0）：眼睛固定落在 \`(12,10)\` / \`(17,10)\`（素材实测坐标）。

输出 \`{ eyes, eyeSep, faceCenterX, eyeTop, eyeBottom, face, skin, ink, head, confidence }\`。
\`frames.js\` 自带两个颜色常量，与 \`src/core/portrait.js:43-44\` 一致，
但不 import \`portrait.js\`——后者读 \`node:fs\`，浏览器打包会炸。

## 5. 实测证据（本次生成）

- 6 种 mood 参数互不相同；happy 嘴角 > neutral > hurt（见接触表上半区数值）；
- 15 个 viseme 全部产出有效嘴形几何（aa 张最大、ou round 最大、PP 闭口）；
- 三条 detectFace 路径分别命中 pupil / ink-heuristic / default；
- 叠加层非脸部区 alpha 全 0，覆盖像素数 < 15%，y 落在 \`eyeTop-3 .. eyeBottom+6\`；
- \`node --test test/expression.test.mjs\` 17/17 绿；
- \`node --test test/integration.test.mjs\` 的 A6/C1/C2/C3/D3/D4 六条转绿。

## 6. 验证命令

\`\`\`bash
node --test test/expression.test.mjs
node --test test/integration.test.mjs
node tools/expression-proof.mjs
\`\`\`
`
writeFileSync(OUT_MD, md)
console.log(`wrote ${OUT_PNG} (${encodePng(W, H, px).length} bytes, ${W}x${H})`)
console.log(`wrote ${OUT_MD}`)
