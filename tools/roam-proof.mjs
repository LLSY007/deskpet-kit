/**
 * 自主漫游"证明图"生成器
 * ────────────────────────────────────────────────────────────────
 * 跑一遍真实漫游逻辑，把轨迹画成 PNG，方便肉眼验收：
 *   · 到处走        —— 灰框是可活动区域，蓝线是轨迹
 *   · 撞边反弹      —— 墙上的红点就是撞边并掉头的地方
 *   · 避开一块区域  —— 橙色的矩形是"别的窗口"，轨迹不穿进去
 *   · 探头          —— 青色方块是探头（走到屏幕边缘往里看）的地方
 *
 * 用法：
 *   node tools/roam-proof.mjs
 *   → 写出 docs/自主漫游-轨迹图.png，并打印尺寸与字节数
 *
 * 出处：本文件是我们自己写的；只用了仓库自带的 `src/core/png-encode.js`
 * （encodePng，纯 ESM、零依赖）和 `src/core/roam/roam.js`。
 */

import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodePng } from '../src/core/png-encode.js'
import { createRoamer, ROAM_STATE } from '../src/core/roam/roam.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, '..', 'docs', '自主漫游-轨迹图.png')

// ── 画布 ──────────────────────────────────────────────────────────
const W = 1440
const H = 900
const rgba = new Uint8Array(W * H * 4)

function px(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return
  const i = (y * W + x) * 4
  rgba[i] = r
  rgba[i + 1] = g
  rgba[i + 2] = b
  rgba[i + 3] = a
}

function rect(x0, y0, w, h, r, g, b, a = 255) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) px(x, y, r, g, b, a)
  }
}

function frame(x0, y0, w, h, r, g, b, thick = 2) {
  for (let t = 0; t < thick; t++) {
    for (let x = x0; x < x0 + w; x++) {
      px(x, y0 + t, r, g, b)
      px(x, y0 + h - 1 - t, r, g, b)
    }
    for (let y = y0; y < y0 + h; y++) {
      px(x0 + t, y, r, g, b)
      px(x0 + w - 1 - t, y, r, g, b)
    }
  }
}

function dashedFrame(x0, y0, w, h, r, g, b, thick = 1, dash = 8) {
  for (let x = x0; x < x0 + w; x++) {
    if (Math.floor((x - x0) / dash) % 2 === 0) {
      for (let t = 0; t < thick; t++) {
        px(x, y0 + t, r, g, b)
        px(x, y0 + h - 1 - t, r, g, b)
      }
    }
  }
  for (let y = y0; y < y0 + h; y++) {
    if (Math.floor((y - y0) / dash) % 2 === 0) {
      for (let t = 0; t < thick; t++) {
        px(x0 + t, y, r, g, b)
        px(x0 + w - 1 - t, y, r, g, b)
      }
    }
  }
}

function disc(cx, cy, rad, r, g, b) {
  for (let y = Math.floor(cy - rad); y <= cy + rad; y++) {
    for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
      const dx = x - cx
      const dy = y - cy
      if (dx * dx + dy * dy <= rad * rad) px(x, y, r, g, b)
    }
  }
}

function line(x0, y0, x1, y1, r, g, b, a = 255) {
  // Bresenham（坐标先取整，否则整数步长永远走不到终点）
  x0 = Math.round(x0)
  y0 = Math.round(y0)
  x1 = Math.round(x1)
  y1 = Math.round(y1)
  let dx = Math.abs(x1 - x0)
  let dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  for (;;) {
    px(x0, y0, r, g, b, a)
    if (x0 === x1 && y0 === y1) break
    const e2 = 2 * err
    if (e2 > -dy) {
      err -= dy
      x0 += sx
    }
    if (e2 < dx) {
      err += dx
      y0 += sy
    }
  }
}

// ── 3×5 迷你字体（够写图例，不引第三方库） ───────────────────────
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
        if (rows[ry][rx] === '#') {
          rect(cx + rx * scale, y + ry * scale, scale, scale, r, g, b)
        }
      }
    }
    cx += 4 * scale
  }
  return cx
}

// ── 场景 ──────────────────────────────────────────────────────────
const SCREEN = { x: 0, y: 0, width: W, height: H }
const PET = { width: 260, height: 300 }
const EDGE_MARGIN = 16
// 别的窗口：让轨迹必须绕开
const OBSTACLE = { x: 470, y: 210, width: 300, height: 250 }
// 起点放在下面中间，这样溜达能覆盖到障碍物周围
const START = { x: 760, y: 560 }

// 背景：桌面
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const v = 236 + Math.round(6 * Math.sin(x / 90) * Math.cos(y / 70))
    px(x, y, v, v - 4, v - 10)
  }
}

const roam = createRoamer({
  bounds: SCREEN,
  size: PET,
  seed: 20240917,
  liveliness: 1,
  strategy: 'wander',
  avoidRegions: [OBSTACLE],
  eventLimit: 50000,
  position: START,
  params: {
    idleMinMs: 900,
    idleMaxMs: 2600,
    wanderChance: 1,
    peekChance: 0.2,
    minTravelDistance: 120,
    maxTravelDistance: 620,
    edgeMargin: EDGE_MARGIN,
    speedPxPerSec: 38,
    stepJitterRatio: 0.3,
    wanderRate: 1.1,
  },
})

// 先算出可活动区域
const region = roam.region

// 画可活动区域（虚线框）
dashedFrame(region.minX, region.minY, region.maxX - region.minX, region.maxY - region.minY, 150, 160, 175, 2, 10)
// 画障碍（别的窗口）
rect(OBSTACLE.x, OBSTACLE.y, OBSTACLE.width, OBSTACLE.height, 255, 226, 200)
frame(OBSTACLE.x, OBSTACLE.y, OBSTACLE.width, OBSTACLE.height, 214, 140, 40, 3)
text('OTHER WINDOW', OBSTACLE.x + 18, OBSTACLE.y + 18, 150, 92, 24, 2)

const DT = 33
const path = []
const start = roam.snapshot().position

// ── 阶段 A：随机溜达（到处走 + 绕开别的窗口） ────────────────────
const WANDER_TICKS = 9000
for (let i = 0; i < WANDER_TICKS; i++) {
  path.push({ ...roam.tick(DT).position })
}

// ── 阶段 B：往四面墙外走（撞边反弹） ─────────────────────────────
const BOUNCE_TICKS = 2600
const edges = [
  // 沿着墙根走：漂移会把它蹭到墙上 ⇒ 触发"撞边反弹"
  { name: 'left', target: { x: -600, y: 520 }, from: { x: 60, y: 60 } },
  { name: 'right', target: { x: SCREEN.width + 600, y: 80 }, from: { x: 1150, y: 540 } },
  { name: 'top', target: { x: 900, y: -600 }, from: { x: 200, y: 60 } },
  { name: 'bottom', target: { x: 300, y: SCREEN.height + 600 }, from: { x: 900, y: 530 } },
]
roam.setStrategy('seek')
for (const e of edges) {
  roam.setPosition(e.from)
  roam.setSeekTarget(e.target)
  for (let i = 0; i < BOUNCE_TICKS; i++) {
    path.push({ ...roam.tick(DT).position })
  }
}
roam.setStrategy('wander')

// 事件：撞边点 / 探头点（bounce 事件带坐标，target 事件带 kind）
const bounces = roam.events.filter((e) => e.type === 'bounce')
const peeks = roam.events.filter((e) => e.type === 'target' && e.kind === 'peek')

// 轨迹：越新的一段颜色越深（能看出是"越走越远"而不是原地转圈）
for (let i = 1; i < path.length; i++) {
  const t = i / path.length
  const r = Math.round(70 + 60 * (1 - t))
  const g = Math.round(110 + 80 * (1 - t))
  const b = 230
  line(path[i - 1].x, path[i - 1].y, path[i].x, path[i].y, r, g, b, 235)
}

// 起点
disc(start.x, start.y, 7, 40, 170, 70)
disc(start.x, start.y, 3, 20, 90, 30)

// 撞边点
for (const b of bounces) {
  if (!b.edge) continue
  disc(b.x, b.y, 7, 220, 60, 60)
  disc(b.x, b.y, 3, 255, 200, 200)
}

// 探头点
for (const p of peeks) {
  frame(p.x - 8, p.y - 8, 16, 16, 30, 170, 190, 3)
}

// 图例
const LEGEND_X = 26
const LEGEND_Y = H - 150
rect(LEGEND_X - 10, LEGEND_Y - 14, 330, 132, 255, 255, 255, 235)
frame(LEGEND_X - 10, LEGEND_Y - 14, 330, 132, 190, 195, 205, 2)
line(LEGEND_X, LEGEND_Y + 4, LEGEND_X + 34, LEGEND_Y + 4, 80, 150, 230)
text('PATH', LEGEND_X + 44, LEGEND_Y - 2, 40, 45, 60, 2)
disc(LEGEND_X + 17, LEGEND_Y + 28, 6, 220, 60, 60)
text('BOUNCE OFF EDGE', LEGEND_X + 44, LEGEND_Y + 20, 40, 45, 60, 2)
frame(LEGEND_X + 10, LEGEND_Y + 44, 14, 14, 30, 170, 190, 3)
text('PEEK', LEGEND_X + 44, LEGEND_Y + 44, 40, 45, 60, 2)
disc(LEGEND_X + 17, LEGEND_Y + 76, 6, 40, 170, 70)
text('START', LEGEND_X + 44, LEGEND_Y + 68, 40, 45, 60, 2)
dashedFrame(LEGEND_X + 2, LEGEND_Y + 92, 30, 12, 150, 160, 175, 1, 5)
text('FREE AREA', LEGEND_X + 44, LEGEND_Y + 92, 40, 45, 60, 2)

// 标题
text('DESKPET AUTONOMOUS ROAM', 26, 24, 60, 70, 90, 3)
text(
  `${WANDER_TICKS + BOUNCE_TICKS * edges.length} TICKS / SEED 20240917 / BOUNCE ${bounces.length} / PEEK ${peeks.length}`,
  26,
  52,
  120,
  130,
  145,
  2,
)

mkdirSync(dirname(OUT), { recursive: true })
const png = encodePng(W, H, rgba)
writeFileSync(OUT, png)

const xs = path.map((p) => p.x)
const ys = path.map((p) => p.y)
console.log('已生成：', OUT)
console.log(`  尺寸：${W}×${H} 像素`)
console.log(`  字节：${png.length} 字节 (${(png.length / 1024).toFixed(1)} KB)`)
console.log(`  模拟：${WANDER_TICKS + BOUNCE_TICKS * edges.length} tick × ${DT}ms = ${(((WANDER_TICKS + BOUNCE_TICKS * edges.length) * DT) / 1000).toFixed(0)} 秒`)
console.log(`  撞边 ${bounces.length} 次，探头 ${peeks.length} 次`)
console.log(
  `  活动范围：x ${Math.round(Math.min(...xs))}~${Math.round(Math.max(...xs))}，y ${Math.round(Math.min(...ys))}~${Math.round(Math.max(...ys))}`,
)
console.log(`  最终状态：${roam.snapshot().state}`)
