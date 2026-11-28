/**
 * 像素动作「接触表」生成器
 * ────────────────────────────────────────────────────────────────
 * 跑真实的 motion 渲染管线，把 14 名动作的代表帧拼成一张 PNG，方便肉眼验收：
 *   · 每格一名动作 —— 3× 放大的关键姿势（站立/蹲下/挥手/出拳/睡觉…看得清）
 *   · 格子下方标名字 / fps / 循环与否 / 帧数
 *   · 底部一条 punch 的连环画 —— 证明"动画"真的在动，不是一张图反复闪
 *
 * 用法：
 *   node tools/motion-proof.mjs
 *   → 写出 docs/动作范式-接触表.png，并打印尺寸与字节数
 *
 * 出处：本文件为本项目原创；用了仓库自带的 `src/core/png-encode.js`
 * （encodePng，纯 ESM、零依赖）与 `src/core/motion/`（MIT 衍生，见该目录 README.md）。
 */

import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodePng } from '../src/core/png-encode.js'
import {
  MOTION_ACTIONS, getPose, getAction, renderPose, renderAction, FRAME_SIZE,
} from '../src/core/motion/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, '..', 'docs', '动作范式-接触表.png')

// ── 画布 ──────────────────────────────────────────────────────────
const W = 1150
const H = 640
const rgba = new Uint8Array(W * H * 4)

function px(x, y, r, g, b, a = 255) {
  x = Math.round(x); y = Math.round(y)
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a
}

function rect(x0, y0, w, h, r, g, b, a = 255) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) px(x, y, r, g, b, a)
  }
}

function frame(x0, y0, w, h, r, g, b, thick = 2) {
  for (let t = 0; t < thick; t++) {
    for (let x = x0; x < x0 + w; x++) { px(x, y0 + t, r, g, b); px(x, y0 + h - 1 - t, r, g, b) }
    for (let y = y0; y < y0 + h; y++) { px(x0 + t, y, r, g, b); px(x0 + w - 1 - t, y, r, g, b) }
  }
}

/** 棋盘格背景（让透明像素看得出来）。 */
function checker(x0, y0, w, h, cell = 8) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0
      px(x0 + x, y0 + y, dark ? 236 : 247, dark ? 239 : 249, dark ? 244 : 252)
    }
  }
}

/**
 * 把 32×32 RGBA 按整数倍放大并叠到画布上（最近邻，保持像素画质感）。
 * 源像素带 alpha 时按 source-over 混到棋盘格背景上。
 */
function blit(source, srcSize, x0, y0, scale) {
  for (let sy = 0; sy < srcSize; sy++) {
    for (let sx = 0; sx < srcSize; sx++) {
      const p = (sy * srcSize + sx) * 4
      const a = source[p + 3] / 255
      if (a <= 0) continue
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const X = x0 + sx * scale + dx
          const Y = y0 + sy * scale + dy
          if (X < 0 || Y < 0 || X >= W || Y >= H) continue
          const i = (Y * W + X) * 4
          // 底下是棋盘格（两个亮度按格奇偶取），简化为 245 的中性底
          const bg = (Math.floor((X - x0) / 8) + Math.floor((Y - y0) / 8)) % 2 === 0 ? 236 : 247
          rgba[i] = Math.round(source[p] * a + bg * (1 - a))
          rgba[i + 1] = Math.round(source[p + 1] * a + bg * (1 - a))
          rgba[i + 2] = Math.round(source[p + 2] * a + bg * (1 - a))
          rgba[i + 3] = 255
        }
      }
    }
  }
}

// ── 3×5 迷你字体（够写英文标签，不引第三方库） ───────────────────
const FONT = {
  A: '.#.|#.#|###|#.#|#.#', B: '##.|#.#|##.|#.#|##.', C: '.##|#..|#..|#..|.##',
  D: '##.|#.#|#.#|#.#|##.', E: '###|#..|##.|#..|###', F: '###|#..|##.|#..|#..',
  G: '.##|#..|#.#|#.#|.##', H: '#.#|#.#|###|#.#|#.#', I: '###|.#.|.#.|.#.|###',
  J: '..#|..#|..#|#.#|.#.', K: '#.#|#.#|##.|#.#|#.#', L: '#..|#..|#..|#..|###',
  M: '#.#|###|###|#.#|#.#', N: '##.|#.#|#.#|#.#|#.#', O: '.#.|#.#|#.#|#.#|.#.',
  P: '##.|#.#|##.|#..|#..', Q: '.#.|#.#|#.#|###|.##', R: '##.|#.#|##.|#.#|#.#',
  S: '.##|#..|.#.|..#|##.', T: '###|.#.|.#.|.#.|.#.', U: '#.#|#.#|#.#|#.#|###',
  V: '#.#|#.#|#.#|#.#|.#.', W: '#.#|#.#|###|###|#.#', X: '#.#|#.#|.#.|#.#|#.#',
  Y: '#.#|#.#|.#.|.#.|.#.', Z: '###|..#|.#.|#..|###',
  0: '###|#.#|#.#|#.#|###', 1: '.#.|##.|.#.|.#.|###', 2: '##.|..#|.#.|#..|###',
  3: '##.|..#|.#.|..#|##.', 4: '#.#|#.#|###|..#|..#', 5: '###|#..|##.|..#|##.',
  6: '.##|#..|###|#.#|###', 7: '###|..#|.#.|#..|#..', 8: '###|#.#|###|#.#|###',
  9: '###|#.#|###|..#|##.',
  ' ': '...|...|...|...|...', '-': '...|...|###|...|...', '.': '...|...|...|...|..#',
  ':': '...|..#|...|..#|...', '/': '..#|..#|.#.|#..|#..', '(': '..#|.#.|..#|..#|..#',
  ')': '#..|..#|..#|..#|#..', '+': '...|.#.|###|.#.|...', ',': '...|...|...|..#|#..',
}

function text(str, x, y, r, g, b, scale = 2) {
  let cx = x
  for (const ch of String(str).toUpperCase()) {
    const glyph = FONT[ch] || FONT[' ']
    const rows = glyph.split('|')
    for (let ry = 0; ry < rows.length; ry++) {
      for (let rx = 0; rx < rows[ry].length; rx++) {
        if (rows[ry][rx] === '#') rect(cx + rx * scale, y + ry * scale, scale, scale, r, g, b)
      }
    }
    cx += 4 * scale
  }
  return cx
}

// ── 背景 ──────────────────────────────────────────────────────────
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const v = 252 - Math.round(3 * Math.sin(x / 140) * Math.cos(y / 110))
    px(x, y, v, v, Math.min(255, v + 2))
  }
}

// ── 标题 ──────────────────────────────────────────────────────────
text('DESKPET MOTION - POSE CONTACT SHEET', 28, 22, 44, 52, 68, 3)
text(`${MOTION_ACTIONS.length} POSES / 32X32 RGBA / 12FPS STEPPED IK / NO RANDOM`, 28, 52, 110, 120, 138, 2)

// ── 14 格接触表 ───────────────────────────────────────────────────
const COLS = 7
const CELL_W = 156
const CELL_H = 168
const GRID_X = 28
const GRID_Y = 80
const SCALE = 3 // 32×32 → 96×96

for (const [i, name] of MOTION_ACTIONS.entries()) {
  const col = i % COLS
  const row = Math.floor(i / COLS)
  const x = GRID_X + col * CELL_W
  const y = GRID_Y + row * CELL_H

  rect(x, y, CELL_W - 6, CELL_H - 6, 255, 255, 255, 220)
  frame(x, y, CELL_W - 6, CELL_H - 6, 198, 204, 214, 2)

  const figX = x + Math.floor((CELL_W - 6 - FRAME_SIZE * SCALE) / 2)
  const figY = y + 10
  checker(figX, figY, FRAME_SIZE * SCALE, FRAME_SIZE * SCALE)
  const pose = getPose(name)
  const rendered = renderPose(pose)
  blit(rendered.rgba, FRAME_SIZE, figX, figY, SCALE)

  const action = getAction(name)
  text(name, x + 10, y + 114, 40, 48, 64, 2)
  text(`${action.fps}FPS ${action.loop ? 'LOOP' : '1SHOT'}`, x + 10, y + 132, 96, 106, 124, 2)
  const frames = renderAction(name).frames.length
  text(`${frames}F`, x + 10, y + 150, 140, 148, 162, 1)
}

// ── 底部：punch 的连环画（证明动画在动） ─────────────────────────
const STRIP_Y = 426
frame(GRID_X, STRIP_Y, 1092, 160, 198, 204, 214, 2)
text('PUNCH - ALL FRAMES @ 12FPS (ONE-SHOT)', GRID_X + 12, STRIP_Y + 10, 60, 70, 90, 2)

const strip = renderAction('punch')
const shown = strip.frames.length
const STRIP_SCALE = 2 // 32×32 → 64×64
for (let i = 0; i < shown; i++) {
  const x = GRID_X + 16 + i * 76
  const y = STRIP_Y + 34
  checker(x, y, FRAME_SIZE * STRIP_SCALE, FRAME_SIZE * STRIP_SCALE)
  blit(strip.frames[i].rgba, FRAME_SIZE, x, y, STRIP_SCALE)
  frame(x, y, FRAME_SIZE * STRIP_SCALE, FRAME_SIZE * STRIP_SCALE, 214, 220, 230, 1)
  text(`F${i}`, x + 2, y + FRAME_SIZE * STRIP_SCALE + 6, 96, 106, 124, 2)
}

// 连环画右侧：一句图例
text('EACH FRAME IS A REAL RENDERED POSE', GRID_X + 16 + shown * 76 + 16, STRIP_Y + 44, 100, 110, 128, 2)
text('SAME SEED -> SAME PIXELS', GRID_X + 16 + shown * 76 + 16, STRIP_Y + 64, 100, 110, 128, 2)
text('TRANSPARENT CHECKER = NO PIXEL', GRID_X + 16 + shown * 76 + 16, STRIP_Y + 84, 100, 110, 128, 2)

// 出处脚注
text('SOURCE: PATCH-GG/PIXELFX (MIT) / HOLLOW-CROWN (MIT) / SPRITE FUSION (MIT)', 28, H - 30, 120, 128, 142, 2)

mkdirSync(dirname(OUT), { recursive: true })
const png = encodePng(W, H, rgba)
writeFileSync(OUT, png)

console.log('已生成：', OUT)
console.log(`  尺寸：${W}×${H} 像素`)
console.log(`  字节：${png.length} 字节 (${(png.length / 1024).toFixed(1)} KB)`)
console.log(`  动作：${MOTION_ACTIONS.length} 名（${MOTION_ACTIONS.join(', ')}）`)
console.log(`  连环画：punch ${shown} 帧 @ ${strip.fps}fps`)
