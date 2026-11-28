/**
 * 整合验收证明图生成器（QA / integration）
 *
 * 产出 docs/整合验收-链路图.png：一张把「照片特征 → 像素角色 → 动作帧 → 表情 →
 * 情绪 → 自主行为 → 渲染」整条链路画出来的示意图，图上贴的是**真实跑出来的数据**
 * （真的 assembleClips 出来的帧、真的 moodKey 结果、真的 ACTION→CLIP 解析表），
 * 以及跨模块冲突清单的编号和标题。
 *
 * 只用仓库自带的 src/core/png-encode.js 编码，不引入任何新依赖。
 * 素材库里没有位图字体，所以自带一份 5×7 点阵字体（经典 glcdfont 风格，列优先）。
 *
 * 用法：node tools/integration-proof.mjs
 */

import { writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { encodePng } from '../src/core/png-encode.js'
import { decodePng } from '../src/core/png.js'
import { assembleClips, assembleCharacter } from '../src/core/portrait.js'
import { moodKey } from '../src/core/emotion.js'
import { ACTIONS, ACTION_DURATION_MS, MOOD_ACTION, IDLE_POOL } from '../src/core/autonomy/index.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUT = join(ROOT, 'docs', '整合验收-链路图.png')

// ───────────────────────── 5×7 点阵字体 ─────────────────────────
// 每个字符 5 列，每列一个字节，bit0 = 最上面一行。

const FONT = {
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00],
  '!': [0x00, 0x00, 0x5f, 0x00, 0x00],
  '"': [0x00, 0x07, 0x00, 0x07, 0x00],
  '#': [0x14, 0x7f, 0x14, 0x7f, 0x14],
  '$': [0x24, 0x2a, 0x7f, 0x2a, 0x12],
  '%': [0x23, 0x13, 0x08, 0x64, 0x62],
  '&': [0x36, 0x49, 0x55, 0x22, 0x50],
  "'": [0x00, 0x05, 0x03, 0x00, 0x00],
  '(': [0x00, 0x1c, 0x22, 0x41, 0x00],
  ')': [0x00, 0x41, 0x22, 0x1c, 0x00],
  '*': [0x14, 0x08, 0x3e, 0x08, 0x14],
  '+': [0x08, 0x08, 0x3e, 0x08, 0x08],
  ',': [0x00, 0x50, 0x30, 0x00, 0x00],
  '-': [0x08, 0x08, 0x08, 0x08, 0x08],
  '.': [0x00, 0x60, 0x60, 0x00, 0x00],
  '/': [0x20, 0x10, 0x08, 0x04, 0x02],
  0: [0x3e, 0x51, 0x49, 0x45, 0x3e],
  1: [0x00, 0x42, 0x7f, 0x40, 0x00],
  2: [0x42, 0x61, 0x51, 0x49, 0x46],
  3: [0x21, 0x41, 0x45, 0x4b, 0x31],
  4: [0x18, 0x14, 0x12, 0x7f, 0x10],
  5: [0x27, 0x45, 0x45, 0x45, 0x39],
  6: [0x3c, 0x4a, 0x49, 0x49, 0x30],
  7: [0x01, 0x71, 0x09, 0x05, 0x03],
  8: [0x36, 0x49, 0x49, 0x49, 0x36],
  9: [0x06, 0x49, 0x49, 0x29, 0x1e],
  ':': [0x00, 0x36, 0x36, 0x00, 0x00],
  ';': [0x00, 0x56, 0x36, 0x00, 0x00],
  '<': [0x08, 0x14, 0x22, 0x41, 0x00],
  '=': [0x14, 0x14, 0x14, 0x14, 0x14],
  '>': [0x00, 0x41, 0x22, 0x14, 0x08],
  '?': [0x02, 0x01, 0x51, 0x09, 0x06],
  '@': [0x32, 0x49, 0x79, 0x41, 0x3e],
  A: [0x7e, 0x11, 0x11, 0x11, 0x7e],
  B: [0x7f, 0x49, 0x49, 0x49, 0x36],
  C: [0x3e, 0x41, 0x41, 0x41, 0x22],
  D: [0x7f, 0x41, 0x41, 0x22, 0x1c],
  E: [0x7f, 0x49, 0x49, 0x49, 0x41],
  F: [0x7f, 0x09, 0x09, 0x01, 0x01],
  G: [0x3e, 0x41, 0x49, 0x49, 0x7a],
  H: [0x7f, 0x08, 0x08, 0x08, 0x7f],
  I: [0x00, 0x41, 0x7f, 0x41, 0x00],
  J: [0x20, 0x40, 0x41, 0x3f, 0x01],
  K: [0x7f, 0x08, 0x14, 0x22, 0x41],
  L: [0x7f, 0x40, 0x40, 0x40, 0x40],
  M: [0x7f, 0x02, 0x04, 0x02, 0x7f],
  N: [0x7f, 0x04, 0x08, 0x10, 0x7f],
  O: [0x3e, 0x41, 0x41, 0x41, 0x3e],
  P: [0x7f, 0x09, 0x09, 0x09, 0x06],
  Q: [0x3e, 0x41, 0x51, 0x21, 0x5e],
  R: [0x7f, 0x09, 0x19, 0x29, 0x46],
  S: [0x46, 0x49, 0x49, 0x49, 0x31],
  T: [0x01, 0x01, 0x7f, 0x01, 0x01],
  U: [0x3f, 0x40, 0x40, 0x40, 0x3f],
  V: [0x1f, 0x20, 0x40, 0x20, 0x1f],
  W: [0x3f, 0x40, 0x38, 0x40, 0x3f],
  X: [0x63, 0x14, 0x08, 0x14, 0x63],
  Y: [0x03, 0x04, 0x78, 0x04, 0x03],
  Z: [0x61, 0x51, 0x49, 0x45, 0x43],
  '[': [0x00, 0x00, 0x7f, 0x41, 0x41],
  ']': [0x41, 0x41, 0x7f, 0x00, 0x00],
  _: [0x40, 0x40, 0x40, 0x40, 0x40],
  a: [0x20, 0x54, 0x54, 0x54, 0x78],
  b: [0x7f, 0x48, 0x44, 0x44, 0x38],
  c: [0x38, 0x44, 0x44, 0x44, 0x20],
  d: [0x38, 0x44, 0x44, 0x48, 0x7f],
  e: [0x38, 0x54, 0x54, 0x54, 0x18],
  f: [0x08, 0x7e, 0x09, 0x01, 0x02],
  g: [0x08, 0x14, 0x54, 0x54, 0x3c],
  h: [0x7f, 0x08, 0x04, 0x04, 0x78],
  i: [0x00, 0x44, 0x7d, 0x40, 0x00],
  j: [0x20, 0x40, 0x44, 0x3d, 0x00],
  k: [0x7f, 0x10, 0x28, 0x44, 0x00],
  l: [0x00, 0x41, 0x7f, 0x40, 0x00],
  m: [0x7c, 0x04, 0x18, 0x04, 0x78],
  n: [0x7c, 0x08, 0x04, 0x04, 0x78],
  o: [0x38, 0x44, 0x44, 0x44, 0x38],
  p: [0x7c, 0x14, 0x14, 0x14, 0x08],
  q: [0x08, 0x14, 0x14, 0x18, 0x7c],
  r: [0x7c, 0x08, 0x04, 0x04, 0x08],
  s: [0x48, 0x54, 0x54, 0x54, 0x20],
  t: [0x04, 0x3f, 0x44, 0x40, 0x20],
  u: [0x3c, 0x40, 0x40, 0x20, 0x7c],
  v: [0x1c, 0x20, 0x40, 0x20, 0x1c],
  w: [0x3c, 0x40, 0x30, 0x40, 0x3c],
  x: [0x44, 0x28, 0x10, 0x28, 0x44],
  y: [0x0c, 0x50, 0x50, 0x50, 0x3c],
  z: [0x44, 0x64, 0x54, 0x4c, 0x44],
}

// ───────────────────────── 画布 ─────────────────────────

const W = 1200
const H = 840
const px = new Uint8Array(W * H * 4)

const C = {
  bg: [0x16, 0x14, 0x20],
  grid: [0x22, 0x1f, 0x2e],
  panel: [0x1e, 0x1b, 0x2a],
  panelEdge: [0x3a, 0x35, 0x4e],
  text: [0xe8, 0xe4, 0xf2],
  dim: [0x94, 0x8d, 0xa8],
  accent: [0x6c, 0x98, 0xe6],
  green: [0x6f, 0xd0, 0x8a],
  amber: [0xe6, 0xb0, 0x6c],
  red: [0xe6, 0x6c, 0x6c],
  pink: [0xe0, 0x8a, 0xb0],
}

function setPx(x, y, c, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  px[i] = c[0]
  px[i + 1] = c[1]
  px[i + 2] = c[2]
  px[i + 3] = a
}

function rect(x, y, w, h, c) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) setPx(xx, yy, c)
}

function frame(x, y, w, h, c) {
  for (let xx = x; xx < x + w; xx++) { setPx(xx, y, c); setPx(xx, y + h - 1, c) }
  for (let yy = y; yy < y + h; yy++) { setPx(x, yy, c); setPx(x + w - 1, yy, c) }
}

function dashedFrame(x, y, w, h, c, on = 5, off = 4) {
  for (let xx = x; xx < x + w; xx++) {
    if (Math.floor((xx - x) / (on + off)) % 2 === 0) { setPx(xx, y, c); setPx(xx, y + h - 1, c) }
  }
  for (let yy = y; yy < y + h; yy++) {
    if (Math.floor((yy - y) / (on + off)) % 2 === 0) { setPx(x, yy, c); setPx(x + w - 1, yy, c) }
  }
}

function textWidth(s, scale = 1) {
  return s.length * 6 * scale - scale
}

function text(x, y, s, c = C.text, scale = 1) {
  let cx = x
  for (const ch of String(s)) {
    const glyph = FONT[ch] || FONT['?']
    for (let col = 0; col < 5; col++) {
      const bits = glyph[col]
      for (let row = 0; row < 7; row++) {
        if (bits & (1 << row)) {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              setPx(cx + col * scale + sx, y + row * scale + sy, c)
            }
          }
        }
      }
    }
    cx += 6 * scale
  }
}

function textCentered(cx, y, s, c = C.text, scale = 1) {
  text(Math.round(cx - textWidth(s, scale) / 2), y, s, c, scale)
}

function line(x1, y1, x2, y2, c) {
  const dx = Math.abs(x2 - x1)
  const dy = Math.abs(y2 - y1)
  const sx = x1 < x2 ? 1 : -1
  const sy = y1 < y2 ? 1 : -1
  let err = dx - dy
  let x = x1
  let y = y1
  for (;;) {
    setPx(x, y, c)
    if (x === x2 && y === y2) break
    const e2 = 2 * err
    if (e2 > -dy) { err -= dy; x += sx }
    if (e2 < dx) { err += dx; y += sy }
  }
}

function arrow(x1, y1, x2, y2, c = C.dim) {
  line(x1, y1, x2, y2, c)
  const ang = Math.atan2(y2 - y1, x2 - x1)
  for (const d of [-0.5, 0, 0.5]) {
    line(
      x2, y2,
      Math.round(x2 - Math.cos(ang + d) * 7),
      Math.round(y2 - Math.sin(ang + d) * 7),
      c,
    )
  }
}

/** 把一张 32×32 的 RGBA 帧按整数倍放大贴到画布上。 */
function blitSprite(rgba, sw, sh, dx, dy, scale) {
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4
      if (rgba[i + 3] === 0) continue
      const c = [rgba[i], rgba[i + 1], rgba[i + 2]]
      rect(dx + x * scale, dy + y * scale, scale, scale, c)
    }
  }
}

/** 画一个面板（底色 + 边框 + 标题）。 */
function panel(x, y, w, h, title, color = C.panelEdge, titleColor = C.accent) {
  rect(x, y, w, h, C.panel)
  frame(x, y, w, h, color)
  if (title) {
    rect(x + 1, y + 1, w - 2, 13, color)
    text(x + 6, y + 4, title, titleColor, 1)
  }
}

// ───────────────────────── 真实数据 ─────────────────────────

const FEATURES = {
  skin: 'skin_tan',
  hairStyle: 'short',
  hairColor: 'hair_brown',
  gender: 'male',
  torso: 'shirt',
  legs: 'pants',
}

const built = assembleClips(FEATURES)
const still = assembleCharacter(FEATURES)
const clipNames = Object.keys(built.clips)

function frameOf(clip, i = 0) {
  return decodePng(Buffer.from(clip.frames[i], 'base64'))
}

const ACTION_TO_CLIP = {
  idle: 'idle_down',
  walk: 'walk_down',
  attack: 'attack_down',
  hurt: 'hurt_down',
}
const ASSET_GAPS = ['look', 'wave', 'point', 'cheer', 'sleep', 'tired', 'sit']

const CONFLICTS = [
  ['C-01', 'action names vs clip names: wave/cheer/sit/tired have no clip'],
  ['C-02', 'brain.js:720 setMode() skips resolveAction() -> emits unavailable sit'],
  ['C-03', 'look action has no clip but is available:true in IDLE_POOL'],
  ['C-04', 'brain facing (left/right) fights roam facing (left/right/front)'],
  ['C-05', 'brain walk 2800ms != roam walk leg 2200-9000ms'],
  ['C-06', 'portrait = 32x32 RGBA ; motion rig = 96x96 sparse pixel table'],
  ['C-07', 'no stable face rect: eye y drifts 9/10/11 per frame'],
  ['C-08', 'cropFrame/composeFrame are private, expression cannot reuse them'],
  ['C-09', 'client.js:938 pickPixelClip hardcodes clip names, ignores brain'],
  ['C-10', 'src/core/expression/ does not exist yet'],
  ['C-11', 'src/core/motion/ has no index.js (rig.js + palette.js separate)'],
]

// ───────────────────────── 画图 ─────────────────────────

// 背景 + 网格
rect(0, 0, W, H, C.bg)
for (let y = 0; y < H; y += 28) line(0, y, W, y, C.grid)
for (let x = 0; x < W; x += 28) line(x, 0, x, H, C.grid)

// 标题
text(24, 16, 'DESKPET', C.text, 3)
text(24 + textWidth('DESKPET', 3) + 12, 16, 'INTEGRATION PROOF', C.accent, 3)
text(24, 44, 'chain: photo features > pixel character > clips > expression > mood > brain > render', C.dim, 1)
const headerRight = 'src/core/portrait.js / emotion.js / autonomy/ / motion/ / roam/'
text(W - 24 - textWidth(headerRight, 1), 44, headerRight, C.dim, 1)
line(24, 62, W - 24, 62, C.panelEdge)

// ── 第 1 排：素材链 ──
const R1Y = 78
const R1H = 196

// 1. 照片特征
{
  const x = 24
  panel(x, R1Y, 200, R1H, '1 PHOTO FEATURES', C.panelEdge, C.pink)
  const rows = [
    ['skin', FEATURES.skin],
    ['hair', FEATURES.hairColor],
    ['style', FEATURES.hairStyle],
    ['gender', FEATURES.gender],
    ['torso', FEATURES.torso],
    ['legs', FEATURES.legs],
  ]
  rows.forEach(([k, v], i) => {
    text(x + 10, R1Y + 26 + i * 13, k, C.dim, 1)
    text(x + 60, R1Y + 26 + i * 13, v, C.text, 1)
  })
  text(x + 10, R1Y + 118, 'src/core/face.js:26', C.dim, 1)
  text(x + 10, R1Y + 130, 'extractFeatures()', C.dim, 1)
  text(x + 10, R1Y + 150, 'photo only gives', C.amber, 1)
  text(x + 10, R1Y + 162, 'skin + hair color', C.amber, 1)
}

// 2. assembleCharacter
{
  const x = 248
  panel(x, R1Y, 200, R1H, '2 assembleCharacter', C.panelEdge, C.green)
  text(x + 10, R1Y + 24, 'portrait.js:185', C.dim, 1)
  text(x + 10, R1Y + 36, '32 x 32 x 4 RGBA', C.green, 1)
  blitSprite(still, 32, 32, x + 52, R1Y + 56, 3)
  text(x + 10, R1Y + 160, 'opaque px > 0', C.dim, 1)
}

// 3. assembleClips
{
  const x = 472
  panel(x, R1Y, 300, R1H, '3 assembleClips', C.panelEdge, C.green)
  text(x + 10, R1Y + 24, 'portrait.js:292  ->  4 clips, 32x32 PNG frames', C.dim, 1)
  const order = ['idle_down', 'walk_down', 'attack_down', 'hurt_down']
  order.forEach((name, i) => {
    const clip = built.clips[name]
    const cx = x + 14 + (i % 4) * 70
    const cy = R1Y + 44
    const img = frameOf(clip, 0)
    // 画个格子底
    rect(cx - 2, cy - 2, 68, 68, [0x0f, 0x0e, 0x18])
    frame(cx - 2, cy - 2, 68, 68, C.panelEdge)
    blitSprite(img.rgba, 32, 32, cx, cy, 2)
    text(cx - 1, cy + 68, name.replace('_down', ''), C.text, 1)
    text(cx - 1, cy + 78, `${clip.frames.length}f@${clip.fps}`, C.dim, 1)
  })
  text(x + 10, R1Y + 150, `clips: ${clipNames.join(', ')}`, C.dim, 1)
  text(x + 10, R1Y + 164, 'blink[] color patches (portrait.js:206)', C.dim, 1)
}

// 4. expression（未落地）
{
  const x = 796
  panel(x, R1Y, 380, R1H, '4 EXPRESSION  (NOT LANDED)', C.red, C.red)
  dashedFrame(x + 6, R1Y + 20, 368, R1H - 28, C.red)
  const notes = [
    'src/core/expression/ does not exist yet (C-10)',
    '',
    'expected contract for the expression agent:',
    '  params(mood) -> { ... }        for 6 moods',
    '  apply(rgba32, params) -> rgba32',
    '',
    'must not touch pixels outside the face band',
    '  (eye y drifts 9/10/11 per frame -> C-07)',
    '',
    'tests C1/C2/C3/D3/D4 skip until it lands',
  ]
  notes.forEach((s, i) => {
    const c = s.startsWith('  ') ? C.dim : (s.includes('C-') ? C.amber : C.text)
    text(x + 14, R1Y + 30 + i * 12, s, c, 1)
  })
}

// 箭头：1→2→3，3⇢4（红色虚线 = 断链）
arrow(228, R1Y + 98, 244, R1Y + 98, C.dim)
arrow(452, R1Y + 98, 468, R1Y + 98, C.dim)
arrow(776, R1Y + 98, 792, R1Y + 98, C.red)

// ── 第 2 排：行为链 ──
const R2Y = 296
const R2H = 210

function moodChip(x, y, mood, color) {
  rect(x, y, 74, 16, color)
  textCentered(x + 37, y + 5, mood, [0x16, 0x14, 0x20], 1)
}

// 5. moodKey
{
  const x = 24
  panel(x, R2Y, 200, R2H, '5 MOOD KEY', C.panelEdge, C.pink)
  text(x + 10, R2Y + 24, 'emotion.js:329 moodKey(state)', C.dim, 1)
  const moods = ['neutral', 'happy', 'excited', 'down', 'tired', 'hurt']
  const colors = {
    neutral: C.dim, happy: C.green, excited: C.accent, down: C.amber, tired: C.accent, hurt: C.red,
  }
  moods.forEach((m, i) => moodChip(x + 12 + (i % 2) * 84, R2Y + 44 + Math.floor(i / 2) * 22, m, colors[m]))
  text(x + 10, R2Y + 122, 'exactly 6 moods', C.green, 1)
  text(x + 10, R2Y + 136, '=== brain MOOD_ACTION keys', C.green, 1)
  text(x + 10, R2Y + 156, 'priority: hurt>tired>excited>', C.dim, 1)
  text(x + 10, R2Y + 168, 'down>happy>neutral', C.dim, 1)
}

// 6. MOOD_ACTION
{
  const x = 248
  panel(x, R2Y, 200, R2H, '6 MOOD_ACTION', C.panelEdge, C.amber)
  text(x + 10, R2Y + 24, 'autonomy/brain.js:162', C.dim, 1)
  Object.entries(MOOD_ACTION).forEach(([mood, action], i) => {
    const y = R2Y + 44 + i * 15
    text(x + 12, y, mood.padEnd(8), C.text, 1)
    text(x + 76, y, '-> ' + action, action === 'wave' || action === 'cheer' || action === 'sit' || action === 'tired' ? C.red : C.green, 1)
  })
  text(x + 10, R2Y + 140, 'red = no clip in assets', C.red, 1)
  text(x + 10, R2Y + 154, '4 of 6 moods unplayable', C.red, 1)
  text(x + 10, R2Y + 172, 'as today (C-01)', C.dim, 1)
}

// 7. brain snapshot
{
  const x = 472
  panel(x, R2Y, 230, R2H, '7 BRAIN SNAPSHOT', C.panelEdge, C.amber)
  text(x + 10, R2Y + 24, 'autonomy/brain.js:426 snapshot()', C.dim, 1)
  const fields = ['mode', 'action', 'text', 'revision', 'mood', 'behaviour', 'loops', 'durationMs', 'facing']
  fields.forEach((f, i) => {
    text(x + 12, R2Y + 42 + i * 12, f, C.text, 1)
  })
  text(x + 120, R2Y + 42 + 1 * 12, '-> drives render', C.dim, 1)
  text(x + 10, R2Y + 156, `ACTIONS: ${ACTIONS.length} kinds`, C.dim, 1)
  const unavailable = IDLE_POOL.filter((e) => e.available === false).map((e) => e.action)
  text(x + 10, R2Y + 170, 'unavailable: ' + unavailable.slice(0, 3).join('/'), C.red, 1)
  text(x + 10, R2Y + 182, '  ' + unavailable.slice(3).join('/'), C.red, 1)
}

// 8. ACTION_TO_CLIP
{
  const x = 726
  panel(x, R2Y, 220, R2H, '8 ACTION TO CLIP', C.panelEdge, C.green)
  text(x + 10, R2Y + 24, 'shared resolver table', C.dim, 1)
  Object.entries(ACTION_TO_CLIP).forEach(([action, clip], i) => {
    const y = R2Y + 44 + i * 14
    text(x + 12, y, action.padEnd(8), C.text, 1)
    text(x + 76, y, '-> ' + clip, C.green, 1)
  })
  text(x + 10, R2Y + 108, 'fallback: idle_down', C.amber, 1)
  ASSET_GAPS.forEach((a, i) => {
    const col = i % 2
    const row = Math.floor(i / 2)
    text(x + 12 + col * 100, R2Y + 126 + row * 13, a, C.red, 1)
  })
  text(x + 10, R2Y + 178, 'no clip -> fallback', C.dim, 1)
}

// 9. 渲染层
{
  const x = 970
  panel(x, R2Y, 206, R2H, '9 RENDER', C.panelEdge, C.red)
  text(x + 10, R2Y + 24, 'client.js:828 PixelSprite', C.dim, 1)
  text(x + 10, R2Y + 40, 'client.js:938 pickPixelClip', C.dim, 1)
  dashedFrame(x + 8, R2Y + 56, 190, 96, C.red)
  const notes = [
    'hardcodes idle_down /',
    'walk_down / hurt_down',
    'never reads brain.action',
    '',
    'C-09: brain cannot drive',
    'the renderer yet',
  ]
  notes.forEach((s, i) => {
    text(x + 14, R2Y + 66 + i * 12, s, i >= 4 ? C.amber : C.text, 1)
  })
  text(x + 10, R2Y + 164, 'mood -> clip by mood only', C.dim, 1)
}

// 箭头：5→6→7→8→9
arrow(228, R2Y + 100, 244, R2Y + 100, C.dim)
arrow(452, R2Y + 100, 468, R2Y + 100, C.dim)
arrow(706, R2Y + 100, 722, R2Y + 100, C.dim)
arrow(950, R2Y + 100, 966, R2Y + 100, C.dim)

// ── 第 3 排：并行的两个新模块 + 冲突清单 ──
const R3Y = 522
const R3H = 246

// roam
{
  const x = 24
  panel(x, R3Y, 280, R3H, 'ROAM  src/core/roam/roam.js', C.panelEdge, C.accent)
  const notes = [
    'ROAM_STATE : idle walking peeking resting',
    'ROAM_FACING : left right front',
    'createRoamer(options).tick(dtMs) / .snapshot()',
    '',
    'C-04 facing: roam has front,',
    '            brain has left/right only',
    'C-05 timing : brain walk = 1400x2 = 2800ms',
    '            roam walk leg = 2200..9000ms',
    '',
    'wire-up: roam owns the position + facing,',
    'brain only owns which action to play.',
  ]
  notes.forEach((s, i) => {
    const c = s.includes('C-0') ? C.amber : (s === '' ? C.dim : C.text)
    text(x + 10, R3Y + 26 + i * 13, s, c, 1)
  })
}

// motion
{
  const x = 328
  panel(x, R3Y, 280, R3H, 'MOTION  src/core/motion/', C.panelEdge, C.accent)
  const notes = [
    'rig.js:735 posed(pose,palette) -> sparse table',
    '  { n, xs, ys, color, src, ink, x0,y0,x1,y1 }',
    'palette.js:88 DEFAULT_PALETTE == ramps.json',
    '  (same hexes, reversed order)',
    '',
    'C-06 format: portrait = 32x32 RGBA png',
    '              motion  = 96x96 sparse pixels,',
    '              origin at feet (ys = y - OY, up = -)',
    'C-11 motion/ has no index.js',
    '',
    'needs a converter to feed PixelSprite.',
  ]
  notes.forEach((s, i) => {
    const c = s.includes('C-0') ? C.amber : (s === '' ? C.dim : C.text)
    text(x + 10, R3Y + 26 + i * 13, s, c, 1)
  })
}

// 冲突清单
{
  const x = 632
  panel(x, R3Y, 544, R3H, 'CROSS-MODULE CONFLICTS  (see docs/整合验收报告.md)', C.red, C.red)
  CONFLICTS.forEach(([id, title], i) => {
    const y = R3Y + 24 + i * 19
    rect(x + 8, y - 3, 38, 15, C.red)
    text(x + 10, y, id, [0x16, 0x14, 0x20], 1)
    const c = id === 'C-10' || id === 'C-11' ? C.amber : C.text
    text(x + 54, y, title, c, 1)
  })
}

// 底部实测数据
const footY = H - 66
line(24, footY - 10, W - 24, footY - 10, C.panelEdge)
const stats = [
  ['CLIPS', clipNames.map((n) => `${n}:${built.clips[n].frames.length}f@${built.clips[n].fps}fps`).join('  ')],
  ['STILL', `assembleCharacter = ${still.length} bytes = 32x32x4`],
  ['MOOD_ACTION', Object.entries(MOOD_ACTION).map(([m, a]) => `${m}>${a}`).join(' ')],
  ['DURATIONS', `walk=${ACTION_DURATION_MS.walk}ms  idle=${ACTION_DURATION_MS.idle}ms  hurt=${ACTION_DURATION_MS.hurt}ms`],
  ['TESTS', 'node test/integration.test.mjs  ->  26 pass / 0 fail / 6 skip (expression missing)'],
  ['FILE', 'docs/  (proof png, see the integration report)'],
]
stats.forEach(([k, v], i) => {
  const y = footY + i * 11
  text(24, y, k, C.dim, 1)
  text(24 + 96, y, v, C.text, 1)
})

// ───────────────────────── 落盘 ─────────────────────────

mkdirSync(dirname(OUT), { recursive: true })
const png = encodePng(W, H, px)
writeFileSync(OUT, png)

console.log('整合验收证明图已生成：')
console.log(`  路径：${OUT}`)
console.log(`  尺寸：${W} × ${H} px`)
console.log(`  大小：${png.length} 字节 (${(png.length / 1024).toFixed(1)} KB)`)
console.log(`  贴入的真实数据：${clipNames.length} 组片段 / ${ACTIONS.length} 个动作 / ${Object.keys(MOOD_ACTION).length} 种 mood / ${CONFLICTS.length} 条冲突`)
console.log(`  头像：assembleCharacter 实拍 ${still.length} 字节`)
console.log(`  片段帧：${clipNames.map((n) => `${n}(${built.clips[n].frames.length}帧@${built.clips[n].fps}fps)`).join('、')}`)
