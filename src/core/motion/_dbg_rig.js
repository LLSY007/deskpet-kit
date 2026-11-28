/**
 * 桌宠的 3D 骨架 IK 求解器 + 像素渲染器。
 *
 * ── 出处（移植）──────────────────────────────────────────────
 * 骨架求解（solve / ik / boneFrame）与像素渲染（深度缓冲 + 平涂明暗 + 墨线描边）
 * 移植自 patch-gg/pixelfx 的 `src/core/rig.js`：
 *   MIT License, Copyright (c) 2026 Patch + Hugo Duprez
 *   https://github.com/patch-gg/pixelfx
 * 姿势字段语义（crouch / lean / hx,hy / fx,fy / …）移植自同仓库的 `src/core/poses.js`。
 *
 * ── 本地化（和 pixelfx 的差别）────────────────────────────────
 * 1. 比例：pixelfx 的灰模小人画在 24×38 的格子里（全身约 38px 高、肩在 y=-29、
 *    手臂伸直约 15px）。这里把身体测量值 M 缩到 32×32 画布里：全身约 30px 高、
 *    脚底贴住画布底边，头放大到接近四头身（头高约占全身 30%），比例接近本项目
 *    现有的像素小人（头略大、身子短）。solve() 里跟像素距离有关的常数同步缩放。
 * 2. 配色：pixelfx 用写死的灰模色板 DUMMY_PAL；这里改成可注入的 palette
 *    （皮肤 / 头发 / 衣服主色 / 衣服辅色 / 墨线 / 高光 / 阴影），默认值取自本项目
 *    素材的 ramps.json，与 `src/core/portrait.js` 的色板一致。
 * 3. 删除：武器（WEAPONS / weapon / offWeapon / sa / sb / wl / wz / pull / nocked /
 *    two 字段）与武器绘制、灰模胸口的粉色标记、`src` 指向的 24×38 站立精灵
 *    （改成本项目自己的 32×32 站立栅格）。
 *
 * 渲染输出保持像素画质感：墨线描边 + 四档平涂明暗，不抗锯齿、不做渐变。
 *
 * 本文件不修改 `src/core/portrait.js`；色板常量是从它与素材 ramps.json 抄过来的。
 */

import { DEFAULT_PALETTE, normalizePalette, paletteKey } from './palette.js'

const DEG = Math.PI / 180

/* ─────────────────────────── 向量 / 矩阵 ─────────────────────────── */

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const len = (a) => Math.hypot(a[0], a[1], a[2])
const unit = (a) => {
  const l = len(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** 绕 y 轴旋转 t（行主序 3×3）。 */
const rotY = (t) => {
  const c = Math.cos(t), s = Math.sin(t)
  return [c, 0, s, 0, 1, 0, -s, 0, c]
}
/** 绕 z 轴旋转 t（行主序 3×3）。 */
const rotZ = (t) => {
  const c = Math.cos(t), s = Math.sin(t)
  return [c, -s, 0, s, c, 0, 0, 0, 1]
}
/** 矩阵乘 A·B。 */
const mm = (A, B) => {
  const o = new Array(9)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]
    }
  }
  return o
}
/** 用矩阵变换向量。 */
const mv = (R, v) => [
  R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
  R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
  R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
]
/** 用转置矩阵变换向量（矩阵 → 局部坐标）。 */
const tv = (R, v) => [
  R[0] * v[0] + R[3] * v[1] + R[6] * v[2],
  R[1] * v[0] + R[4] * v[1] + R[7] * v[2],
  R[2] * v[0] + R[5] * v[1] + R[8] * v[2],
]

/** 骨架的一节：位置 + 朝向矩阵。 */
const frame = (t, R) => ({ t, R })

/* ─────────────────────────── 身体测量 ─────────────────────────── */

/**
 * 身体测量（单位：像素）。
 *
 * 数值是按本项目 32×32 像素小人重排过的：全身约 30px 高，脚底在 y=0，
 * 头心在 y≈23.6，头顶（连头发）约 29.7px —— 正好塞进 32×32。
 */
export const M = {
  pelvis: 12.4,   // 骨盆中心离地高度
  spine1: 1.8,    // 骨盆 → 腰
  spine2: 3.4,    // 腰 → 胸
  shoulderUp: 1.4,// 胸 → 肩
  shoulderOut: 4.6, // 肩的左右半宽
  neckUp: 2.2,    // 胸 → 颈
  headUp: 3.6,    // 颈 → 头心
  hipDown: 0.9,   // 骨盆 → 髋关节（向下）
  hipOut: 1.9,    // 髋关节左右半宽
  thigh: 5.4,     // 大腿骨长
  shin: 5.2,      // 小腿骨长
  upper: 5.4,     // 上臂骨长
  fore: 5.1,      // 前臂骨长
  turn: 46 * DEG, // 站立时胸口的朝向（面朝 +x = 屏幕右，转 46° 朝观察者）
}

/** 站立姿势。近手 = 角色自己的右手（在屏幕左侧），远手 = 左手（屏幕右侧）。 */
export const STAND = {
  lean: 0, crouch: 0, yaw: 0,
  fx: -3.0, fy: -9.2,   // 近手（右手）
  bx: 3.6, by: -9.2,    // 远手（左手）
  ffx: -1.6, ffy: -3.0, // 近脚
  fbx: 2.4, fby: -3.0,  // 远脚
}

/* ─────────────────────────── 逆运动学 ─────────────────────────── */

/**
 * 两骨 IK：已知根 a、目标 target 与两根骨长 L1/L2，求肘（或膝）位置。
 * pole 决定弯曲方向。返回 `{ joint, end, u, v }`。
 */
function ik(a, target, L1, L2, pole) {
  let to = sub(target, a)
  let d = len(to)
  const reach = L1 + L2 - 0.01
  if (d > reach) {
    to = mul(to, reach / d)
    d = reach
  }
  const u = unit(to)
  const along = (L1 * L1 - L2 * L2 + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, L1 * L1 - along * along))
  let v = sub(pole, mul(u, dot(pole, u)))
  v = len(v) < 1e-4 ? unit(cross(u, [0, 0, 1])) : unit(v)
  return {
    joint: add(a, add(mul(u, along), mul(v, h))),
    end: add(a, to),
    u,
    v,
  }
}

/**
 * 骨节坐标系：局部 +x 沿骨头指向下一节。
 */
function boneFrame(a, b, pole) {
  const x = unit(sub(b, a))
  let y = sub(pole, mul(x, dot(pole, x)))
  y = len(y) < 1e-4 ? unit(cross(x, [0, 0, 1])) : unit(y)
  const z = cross(x, y)
  return frame(a, [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]])
}

/**
 * 解一个姿势，返回全部骨架。
 *
 * 姿势字段（移植自 pixelfx 的 poses.js）：
 *   x, y      脚相对特效原点的位置（y 向上）
 *   crouch    压低骨盆（正数＝蹲）
 *   lean      脊柱前后倾（正＝前弯，负＝后仰）
 *   hx, hy    头侧倾 / 点头（单位是「度/6」，正负看方向）
 *   fx, fy, fz 近手（角色右手，屏幕左）；bx, by, bz 远手（左手，屏幕右）
 *   ffx, ffy  近脚；fbx, fby 远脚
 *   turn      胸口朝向弧度（不写则跟着手走）
 *   yaw       整个角色绕脚底转身（0＝面朝右，π＝面朝左）
 *   twist     额外的胸口扭转
 *   armsFront 远手绕到胸前来
 *   toeF/toeB 踮脚
 *   face      -1 表示强制朝左
 */
export function solve(pose) {
  const q = { ...STAND, ...(pose || {}) }

  // 手往前伸 → 胸口合拢转肩；手往后拉 → 胸口打开。
  const fwd = (q.fx - STAND.fx) / 10
  const farFwd = (q.bx - STAND.bx) / 9
  let turn = M.turn + (fwd >= 0 ? -44 * DEG * Math.min(1, fwd) : 28 * DEG * Math.min(1, -fwd * 1.8))
  turn += (farFwd > 0 ? 34 * DEG * Math.min(1, farFwd) : 0) + (q.twist ?? 0) * 4 * DEG
  if (q.turn !== undefined) turn = q.turn
  const hipTurn = M.turn + (turn - M.turn) * 0.45
  const tilt = Math.atan2(q.lean, 7.5)

  const Rp = mm(rotZ(-tilt * 0.25), rotY(-hipTurn))
  const Rc = mm(rotZ(-tilt), rotY(-turn))

  // 脚踝：pose 里写的是脚的位置，脚踝在脚上方一点点。
  const ankleN = [q.ffx, -q.ffy - 1.4, q.fzz ?? 1.8]
  const ankleF = [q.fbx, -q.fby - 1.4, q.bzz ?? -1.8]

  let pelvis = [q.lean * 0.2, M.pelvis - q.crouch, 0]
  const hipAt = (s) => add(pelvis, mv(Rp, [0, -M.hipDown, s * M.hipOut]))
  const maxLeg = (M.thigh + M.shin) * 0.995

  // 腿不够长就把骨盆往下沉（脚保持在地面上），迭代几次收敛。
  for (let it = 0; it < 4; it++) {
    const dN = len(sub(ankleN, hipAt(1)))
    const dF = len(sub(ankleF, hipAt(-1)))
    const drop = Math.max(dN, dF) - maxLeg
    if (drop <= 0) break
    pelvis = add(pelvis, [0, -drop * 0.6, 0])
  }

  const waist = add(pelvis, [Math.sin(tilt * 0.45) * M.spine1, Math.cos(tilt * 0.45) * M.spine1, 0])
  const chest = add(waist, [Math.sin(tilt) * M.spine2, Math.cos(tilt) * M.spine2, 0])
  const neck = add(chest, mv(Rc, [0, M.neckUp, 0]))

  // 头比身体更正对镜头一点（3/4  cute 视角：两只眼睛能分开）
  const headTurn = M.turn * 1.05 + (turn - M.turn) * 0.35
  const nod = tilt * 0.35 + (q.hy ?? 0) * 6 * DEG
  const roll = (q.hx ?? 0) * 6 * DEG
  const Rh = mm(rotZ(-nod - roll), rotY(-headTurn))
  const head = add(neck, mv(Rh, [0.15, M.headUp, 0]))

  // 肩：够不着时肩会往目标方向挪一点（肩宽是有限的）。
  const pick = (s, target) => {
    const base = add(chest, mv(Rc, [0, M.shoulderUp, s * M.shoulderOut]))
    const to = sub(target, base)
    const d = len(to)
    return add(base, mul(unit(to), Math.min(1.3, Math.max(0, d - 8) * 0.35)))
  }

  const nearT = [q.fx, -q.fy, q.fz ?? 3.0]
  const farT = [q.bx, -q.by, q.bz ?? (q.armsFront ? 3.5 : -3.0)]

  // 肘的朝向（pole）：手抬得越高，肘越往外撑。
  const poleFor = (s, T, shoulder) => {
    const up = clamp01((T[1] - shoulder[1] + 2) / 10)
    return add(shoulder, [-0.55 + up * 1.1, -1 + up * 0.9, s * (0.45 + up * 0.5)])
  }

  const sN = pick(1, nearT)
  const sF = pick(-1, farT)
  const poleN = poleFor(1, nearT, sN)
  const poleF = poleFor(-1, farT, sF)

  const armN = ik(sN, nearT, M.upper, M.fore, poleN)
  const armF = ik(sF, farT, M.upper, M.fore, poleF)

  const hipN = hipAt(1)
  const hipF = hipAt(-1)
  const kneePole = (s) => mv(Rp, [1, 0, s * 0.35])
  const legN = ik(hipN, ankleN, M.thigh, M.shin, kneePole(1))
  const legF = ik(hipF, ankleF, M.thigh, M.shin, kneePole(-1))

  const footDir = (s) => {
    const t = hipTurn * 0.6 + s * 8 * DEG
    return [Math.cos(t), 0, Math.sin(t)]
  }
  const footFrame = (origin, s, toe) => {
    const d = footDir(s)
    const yaw = Math.atan2(d[2], d[0])
    return frame(origin, mm(rotZ(toe ? -55 * DEG : 0), rotY(-yaw)))
  }

  const B = {
    pelvis: frame(pelvis, Rp),
    waist: frame(waist, Rp),
    chest: frame(chest, Rc),
    neck: frame(neck, Rh),
    head: frame(head, Rh),
    upperN: boneFrame(sN, armN.joint, poleN),
    foreN: boneFrame(armN.joint, armN.end, poleN),
    upperF: boneFrame(sF, armF.joint, poleF),
    foreF: boneFrame(armF.joint, armF.end, poleF),
    thighN: boneFrame(hipN, legN.joint, kneePole(1)),
    shinN: boneFrame(legN.joint, legN.end, kneePole(1)),
    thighF: boneFrame(hipF, legF.joint, kneePole(-1)),
    shinF: boneFrame(legF.joint, legF.end, kneePole(-1)),
    footN: footFrame(legN.end, 1, q.toeF),
    footF: footFrame(legF.end, -1, q.toeB),
  }

  // pose 的 x/y 把整只脚挪到别的位置（y 向上，所以这里取负）。
  const off = [q.x || 0, -(q.y || 0), 0]
  if (off[0] || off[1]) {
    for (const k in B) B[k].t = add(B[k].t, off)
  }

  return {
    B,
    q,
    armN,
    armF,
    legN,
    legF,
    sN,
    sF,
    hipN,
    hipF,
    turn,
    tilt,
  }
}

/* ─────────────────────────── 渲染 ─────────────────────────── */

// 深度缓冲：96×96 的世界坐标格，足够放下 30px 高的小人和张开的四肢。
const BW = 96, BH = 96, OX = 48, OY = 72
const Zb = new Float32Array(BW * BH)
const Tone = new Uint8Array(BW * BH)
const Part = new Uint8Array(BW * BH)
const Mat = new Uint8Array(BW * BH)
const Fr = new Int8Array(BW * BH)
const LX = new Float32Array(BW * BH)
const LY = new Float32Array(BW * BH)
let touched = []

/** 光从右上前方来：脸朝右，所以脸是亮的。 */
const LIGHT = unit([0.42, 0.72, 0.55])

/** 部件编号。 */
const PART = {
  pelvis: 1, waist: 2, chest: 3, neck: 4, head: 5, face: 6, hair: 7,
  upperN: 8, elbowN: 9, foreN: 10, handN: 11,
  upperF: 12, elbowF: 13, foreF: 14, handF: 15,
  thighN: 16, kneeN: 17, shinN: 18, footN: 19,
  thighF: 20, kneeF: 21, shinF: 22, footF: 23,
  eyeN: 24, eyeF: 25,
}

/** 材质编号 → 归一化调色板里的色阶。 */
const MAT = { skin: 1, hair: 2, cloth: 3, cloth2: 4, ink: 5 }

/** 部件编号 → 部件名（反过来查用）。 */
const PART_NAME = {}
for (const k in PART) PART_NAME[PART[k]] = k

/** 每个部件用什么材质。 */
const PART_MAT = {
  pelvis: 'cloth', waist: 'cloth', chest: 'cloth',
  neck: 'skin', head: 'skin', face: 'skin', hair: 'hair',
  upperN: 'cloth', elbowN: 'cloth', foreN: 'skin', handN: 'skin',
  upperF: 'cloth', elbowF: 'cloth', foreF: 'skin', handF: 'skin',
  thighN: 'cloth2', kneeN: 'cloth2', shinN: 'cloth2', footN: 'cloth2',
  thighF: 'cloth2', kneeF: 'cloth2', shinF: 'cloth2', footF: 'cloth2',
  eyeN: 'ink', eyeF: 'ink',
}

/** 关节球比四肢更「实心」，颜色压深一档。 */
const PART_CORE = new Set(['elbowN', 'elbowF', 'kneeN', 'kneeF', 'pelvis'])

/** 远侧（背对观察者那一边）的部件压暗一档。 */
const PART_FAR = new Set(['upperF', 'elbowF', 'foreF', 'handF', 'thighF', 'kneeF', 'shinF', 'footF'])

/** 骨架各节在 FRAME_IDS 里的下标（用于把像素反查回站立精灵）。 */
const FRAME_IDS = [
  'pelvis', 'waist', 'chest', 'neck', 'head',
  'upperN', 'foreN', 'upperF', 'foreF',
  'thighN', 'shinN', 'thighF', 'shinF', 'footN', 'footF',
]
const FRAME_INDEX = {}
FRAME_IDS.forEach((n, i) => { FRAME_INDEX[n] = i })

// 渲染过程中的全局状态（单线程渲染，不会有并发问题）。
let PAL = null
let curFrame = 0
let onlyPart = 0
let clipGround = true

/** 把一个像素写进深度缓冲，保留离观察者最近的那个。 */
function plot(i, z, tone, part, mat, wx, wy) {
  if (onlyPart && part !== onlyPart) return
  if (Part[i] === 0) touched.push(i)
  else if (z <= Zb[i]) return
  Zb[i] = z
  Tone[i] = tone
  Part[i] = part
  Mat[i] = mat
  Fr[i] = curFrame
  LX[i] = wx
  LY[i] = wy
}

/** 由法线算明暗档：0 最亮 → 3 最暗。 */
function toneOf(n) {
  const v = dot(n, LIGHT)
  return v > 0.8 ? 0 : v > 0.42 ? 1 : v > 0.08 ? 2 : 3
}

/** 球（关节、手、头）。 */
function sphere(c, r, part, mat) {
  const r2 = r * r
  const x0 = Math.floor(c[0] - r), x1 = Math.ceil(c[0] + r)
  const y0 = Math.floor(c[1] - r), y1 = Math.ceil(c[1] + r)
  for (let wy = y0; wy <= y1; wy++) {
    if (clipGround && wy < 0) continue
    for (let wx = x0; wx <= x1; wx++) {
      const dx = wx - c[0], dy = wy - c[1]
      const d2 = dx * dx + dy * dy
      if (d2 > r2) continue
      const s = Math.sqrt(r2 - d2)
      plot(
        (OY - wy) * BW + (OX + wx),
        c[2] + s,
        toneOf([dx / r, dy / r, s / r]),
        part, mat, wx, wy,
      )
    }
  }
}

/** 沿骨头的锥形扫掠（手臂、腿）。 */
function sweep(a, b, ra, rb, part, mat, bulge = 0) {
  const steps = Math.max(2, Math.ceil(len(sub(b, a)) / 0.4))
  for (let s = 0; s <= steps; s++) {
    const t = s / steps
    const c = [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]
    const r = ra + (rb - ra) * t + bulge * Math.sin(Math.PI * t)
    sphere(c, r, part, mat)
  }
}

/**
 * 椭球（躯干、头）。
 * R 是椭球朝向，r 是三个半轴。yMin 可以把椭球按局部 y 裁掉一半（做头发帽用）。
 */
function ellipsoid(c, R, r, part, mat, yMin = -Infinity) {
  // A = R · diag(1/r²) · Rᵀ
  const A = new Array(9)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let s = 0
      for (let k = 0; k < 3; k++) s += R[i * 3 + k] * R[j * 3 + k] / (r[k] * r[k])
      A[i * 3 + j] = s
    }
  }
  const reach = Math.max(r[0], r[1]) + 1
  const x0 = Math.floor(c[0] - reach), x1 = Math.ceil(c[0] + reach)
  const y0 = Math.floor(c[1] - reach), y1 = Math.ceil(c[1] + reach)
  for (let wy = y0; wy <= y1; wy++) {
    if (clipGround && wy < 0) continue
    for (let wx = x0; wx <= x1; wx++) {
      const u0 = wx - c[0], u1 = wy - c[1], w = c[2]
      const a0 = A[0] * u0 + A[1] * u1 + A[2] * w
      const a1 = A[3] * u0 + A[4] * u1 + A[5] * w
      const a2 = A[6] * u0 + A[7] * u1 + A[8] * w
      const constTerm = a0 * u0 + a1 * u1 + a2 * w - 1
      const disc = a2 * a2 - A[8] * constTerm
      if (disc < 0) continue
      // 取靠近观察者（z 大）的那一侧
      const dz = (-a2 + Math.sqrt(disc)) / A[8]
      const z = w + dz
      if (yMin > -Infinity) {
        const localY = R[3] * u0 + R[4] * u1
        if (localY < yMin) continue
      }
      const n0 = A[0] * u0 + A[1] * u1 + A[2] * z
      const n1 = A[3] * u0 + A[4] * u1 + A[5] * z
      const n2 = A[6] * u0 + A[7] * u1 + A[8] * z
      const nl = Math.hypot(n0, n1, n2) || 1
      plot((OY - wy) * BW + (OX + wx), z, toneOf([n0 / nl, n1 / nl, n2 / nl]), part, mat, wx, wy)
    }
  }
}

/** 把一整只脚画出来（局部 x 朝脚尖方向）。 */
function drawFoot(f, part, mat) {
  const R = f.R, t = f.t
  const p = (x, y) => add(t, mv(R, [x, y, 0]))
  sweep(p(-1.2, -0.5), p(3.7, -0.9), 1.4, 1.05, part, mat)
  sphere(p(-1.0, -0.4), 1.2, part, mat)
}

/** 画身体。 */
function drawBody(S) {
  const B = S.B
  const m = (name) => MAT[PART_MAT[name]]

  curFrame = FRAME_INDEX.pelvis
  ellipsoid(add(B.pelvis.t, mv(B.pelvis.R, [0, -0.2, 0])), B.pelvis.R, [2.4, 2.2, 3.2], PART.pelvis, m('pelvis'))

  curFrame = FRAME_INDEX.waist
  sweep(B.pelvis.t, B.waist.t, 2.5, 2.7, PART.waist, m('waist'))

  curFrame = FRAME_INDEX.chest
  ellipsoid(add(B.chest.t, mv(B.chest.R, [0.2, 0.9, 0])), B.chest.R, [2.9, 3.4, 4.4], PART.chest, m('chest'))

  curFrame = FRAME_INDEX.neck
  sweep(B.neck.t, add(B.head.t, mv(B.head.R, [0, 1.6, 0])), 1.05, 0.95, PART.neck, m('neck'))

  curFrame = FRAME_INDEX.head
  // 头骨（被头发和脸包住）
  ellipsoid(B.head.t, B.head.R, [2.9, 4.8, 3.7], PART.head, m('head'))
  // 脸：向前下方凸出来一块，五官都长在这上面
  ellipsoid(add(B.head.t, mv(B.head.R, [0.6, -0.6, 0])), B.head.R, [3.2, 4.4, 3.5], PART.face, m('face'))
  // 头发：套在脑袋上的碗盖（局部 y 裁一刀，形成齐刘海）
  ellipsoid(add(B.head.t, mv(B.head.R, [0, 0.15, 0])), B.head.R, [3.45, 5.2, 4.3], PART.hair, m('hair'), 1.65)

  // 手臂
  curFrame = FRAME_INDEX.upperN
  sphere(S.sN, 2.0, PART.upperN, m('upperN'))
  sweep(S.sN, S.armN.joint, 1.7, 1.3, PART.upperN, m('upperN'))
  curFrame = FRAME_INDEX.foreN
  sphere(S.armN.joint, 1.2, PART.elbowN, m('elbowN'))
  sweep(S.armN.joint, S.armN.end, 1.3, 1.0, PART.foreN, m('foreN'), 0.12)
  sphere(S.armN.end, 1.5, PART.handN, m('handN'))

  curFrame = FRAME_INDEX.upperF
  sphere(S.sF, 1.9, PART.upperF, m('upperF'))
  sweep(S.sF, S.armF.joint, 1.6, 1.25, PART.upperF, m('upperF'))
  curFrame = FRAME_INDEX.foreF
  sphere(S.armF.joint, 1.15, PART.elbowF, m('elbowF'))
  sweep(S.armF.joint, S.armF.end, 1.25, 0.95, PART.foreF, m('foreF'), 0.12)
  sphere(S.armF.end, 1.45, PART.handF, m('handF'))

  // 腿
  curFrame = FRAME_INDEX.thighN
  sweep(S.hipN, S.legN.joint, 2.6, 1.8, PART.thighN, m('thighN'))
  curFrame = FRAME_INDEX.shinN
  sphere(S.legN.joint, 1.5, PART.kneeN, m('kneeN'))
  sweep(S.legN.joint, S.legN.end, 1.7, 1.15, PART.shinN, m('shinN'), 0.3)
  curFrame = FRAME_INDEX.footN
  drawFoot(B.footN, PART.footN, m('footN'))

  curFrame = FRAME_INDEX.thighF
  sweep(S.hipF, S.legF.joint, 2.5, 1.75, PART.thighF, m('thighF'))
  curFrame = FRAME_INDEX.shinF
  sphere(S.legF.joint, 1.45, PART.kneeF, m('kneeF'))
  sweep(S.legF.joint, S.legF.end, 1.65, 1.1, PART.shinF, m('shinF'), 0.3)
  curFrame = FRAME_INDEX.footF
  drawFoot(B.footF, PART.footF, m('footF'))
}

/** 眼睛：贴在脸的前表面，直接盖住（像素画里眼睛就该是最上层）。 */
function drawEyes(S) {
  const B = S.B
  const head = B.head
  // 只有脸朝着观察者时才画眼睛，否则会露到脸侧面。
  const facing = mv(head.R, [1, 0, 0])[2]
  if (facing < 0.22) return
  const eye = (z, part) => {
    const p = add(head.t, mv(head.R, [3.5, -0.55, z]))
    const wx = Math.round(p[0]), wy = Math.round(p[1])
    if (clipGround && wy < 0) return
    plot((OY - wy) * BW + (OX + wx), 1e3, 3, part, MAT.ink, wx, wy)
  }
  curFrame = FRAME_INDEX.head
  eye(1.5, PART.eyeN)
  eye(-1.5, PART.eyeF)
}

/** 整体绕脚底转身。 */
function turnAll(S, ang) {
  const R = rotY(ang)
  for (const k in S.B) {
    S.B[k].t = mv(R, S.B[k].t)
    S.B[k].R = mm(R, S.B[k].R)
  }
}

/* ─────────────────────── 出图：明暗 / 描边 / 像素表 ─────────────────────── */

const rampOf = (mat) => {
  switch (mat) {
    case MAT.skin: return PAL.skin
    case MAT.hair: return PAL.hair
    case MAT.cloth: return PAL.cloth
    case MAT.cloth2: return PAL.cloth2
    default: return null
  }
}

const packColor = (c) => {
  const [r, g, b] = c
  return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
}

/**
 * 把深度缓冲整理成一张「像素列表」。
 *
 * @param {object} S       solve() 的结果
 * @param {object} rest    站立骨架（用来算 src：像素对应站立精灵里的哪一格）
 */
function finish(S, rest) {
  const isEye = (i) => Part[i] === PART.eyeN || Part[i] === PART.eyeF

  // 1) 明暗档：远侧肢体、关节球压暗一档
  const tones = new Map()
  for (const i of touched) {
    const name = PART_NAME[Part[i]]
    let t = Tone[i]
    if (name && (PART_FAR.has(name) || PART_CORE.has(name))) t += 1
    tones.set(i, t > 3 ? 3 : t)
  }

  // 2) 孤立像素的明暗档跟邻居对齐（去掉描边处的麻点）
  for (const i of touched) {
    if (Mat[i] === MAT.ink) continue
    const t = tones.get(i)
    const votes = [0, 0, 0, 0]
    let same = false
    for (const d of [-1, 1, -BW, BW]) {
      const j = i + d
      if (j < 0 || j >= BW * BH) continue
      if (Part[j] !== Part[i] || !tones.has(j)) continue
      const u = tones.get(j)
      votes[u]++
      if (u === t) same = true
    }
    if (!same && votes.some((v) => v > 0)) tones.set(i, votes.indexOf(Math.max(...votes)))
  }

  // 3) 每个像素的颜色：材质 + 明暗档
  const colorOf = new Map()
  for (const i of touched) {
    if (Mat[i] === MAT.ink) {
      colorOf.set(i, packColor(PAL.ink))
    } else {
      const ramp = rampOf(Mat[i]) || PAL.skin
      colorOf.set(i, packColor(ramp[tones.get(i)]))
    }
  }

  // 4) 部件之间的接缝：贴在一起用软缝线，前面挡住用墨线（改的是靠后那一侧的像素）
  const marks = new Map()
  for (const i of touched) {
    if (isEye(i)) continue
    for (const d of [1, BW]) {
      const j = i + d
      if (j >= BW * BH) continue
      if (Part[j] === 0 || Part[j] === Part[i]) continue
      if (isEye(j)) continue
      const far = Zb[i] < Zb[j] ? i : j
      const dz = Math.abs(Zb[i] - Zb[j])
      if (dz > 2.2) marks.set(far, packColor(PAL.ink))
      else if (!marks.has(far)) {
        // 软接缝：用这个部件自己最暗的一档，比灰线自然
        const ramp = rampOf(Mat[far]) || PAL.skin
        marks.set(far, packColor(ramp[3]))
      }
    }
  }
  for (const [i, c] of marks) colorOf.set(i, c)

  // 5) 描边：身体轮廓外扩一圈墨线（只填空的格子）
  const ring = new Map()
  for (const i of touched) {
    for (const d of [-1, 1, -BW, BW]) {
      const j = i + d
      if (j < 0 || j >= BW * BH) continue
      if (Part[j] !== 0) continue
      if (clipGround && OY - ((j / BW) | 0) < 0) continue // 地面以下不描边
      if (!ring.has(j)) ring.set(j, packColor(PAL.ink))
    }
  }

  // 6) 收集像素
  const cells = []
  for (const i of touched) {
    const x = i % BW, y = (i / BW) | 0
    cells.push({ x, y, c: colorOf.get(i), ink: 0, src: srcFor(i, S, rest) })
  }
  for (const [i, c] of ring) {
    const x = i % BW, y = (i / BW) | 0
    cells.push({ x, y, c, ink: 1, src: -1 })
  }

  cells.sort((a, b) => (a.y - b.y) || (a.x - b.x))

  const n = cells.length
  const xs = new Int16Array(n)
  const ys = new Int16Array(n)
  const color = new Uint32Array(n)
  const src = new Int16Array(n)
  const ink = new Uint8Array(n)
  let x0 = 0, y0 = 0, x1 = 0, y1 = 0
  for (let k = 0; k < n; k++) {
    const c = cells[k]
    xs[k] = c.x - OX
    ys[k] = c.y - OY // 屏幕 y 向下为正，脚底在 0
    color[k] = c.c
    src[k] = c.src
    ink[k] = c.ink
    if (k === 0) { x0 = x1 = xs[k]; y0 = y1 = ys[k] }
    else {
      if (xs[k] < x0) x0 = xs[k]
      if (xs[k] > x1) x1 = xs[k]
      if (ys[k] < y0) y0 = ys[k]
      if (ys[k] > y1) y1 = ys[k]
    }
  }

  return { n, xs, ys, color, src, ink, x0, y0, x1, y1 }
}

/**
 * 把一个像素反查回「站立精灵」的哪一格（−1 = 对不上）。
 * 客户端可以拿它去做「站着的底图 + 会动的图层」这种合成。
 */
function srcFor(i, S, rest) {
  if (!rest) return -1
  const x = i % BW, y = (i / BW) | 0
  const wx = x - OX, wy = OY - y
  const f = Fr[i]
  const name = FRAME_IDS[f]
  if (!name) return -1
  const A = S.B[name]
  const R0 = rest.B[name]
  if (!A || !R0) return -1
  const lp = tv(A.R, sub([wx, wy, Zb[i]], A.t))
  const rp = add(R0.t, mv(R0.R, lp))
  const c = Math.round(rp[0]) + 16
  const r = 31 - Math.round(rp[1])
  if (c < 0 || r < 0 || c >= 32 || r >= 32) return -1
  return r * 32 + c
}

/* ─────────────────────────── 对外接口 ─────────────────────────── */

let REST = null
const CACHE = new Map()

const keyOf = (pose) => {
  const keys = Object.keys(pose || {}).sort()
  return keys.map((k) => `${k}:${Math.round((pose[k] ?? 0) * 100) / 100}`).join(',')
}

/** 渲染一个姿势，返回像素列表。 */
function render(pose, P) {
  const S = solve(pose)
  const whole = (S.q.yaw ?? 0) + (S.q.face === -1 ? Math.PI : 0)
  if (whole) turnAll(S, whole)
  // 角色离地时（y < 0）不裁脚，允许整个人往上跳。
  clipGround = (S.q.y ?? 0) >= -0.5
  touched = []
  Zb.fill(0)
  Part.fill(0)
  drawBody(S)
  drawEyes(S)
  return finish(S, REST)
}

/**
 * 渲染一个姿势并缓存。
 *
 * @param {object} pose     姿势字段
 * @param {object} [palette] 调色板覆盖（皮肤/头发/衣服/墨线/高光/阴影）
 * @returns {{n:number, xs:Int16Array, ys:Int16Array, color:Uint32Array,
 *            src:Int16Array, ink:Uint8Array, x0:number, y0:number, x1:number, y1:number}}
 */
export function posed(pose = {}, palette) {
  const P = normalizePalette(palette || DEFAULT_PALETTE)
  const key = keyOf(pose) + '#' + paletteKey(P)
  const hit = CACHE.get(key)
  if (hit) return hit
  if (!REST) REST = solve(STAND)
  PAL = P
  const out = render(pose, P)
  if (CACHE.size > 6000) CACHE.clear()
  CACHE.set(key, out)
  return out
}

/** 骨架（关节坐标），给调试和做「骨骼驱动的特效」用。 */
export function skeleton(pose = {}) {
  const S = solve(pose)
  const B = S.B
  const j = (v) => [v[0], -v[1], v[2]]
  const crown = add(B.head.t, mv(B.head.R, [0, 5.2, 0]))
  const joints = {
    pelvis: j(B.pelvis.t),
    waist: j(B.waist.t),
    chest: j(B.chest.t),
    neck: j(B.neck.t),
    head: j(B.head.t),
    crown: j(crown),
    shoulderN: j(S.sN),
    elbowN: j(S.armN.joint),
    handN: j(S.armN.end),
    shoulderF: j(S.sF),
    elbowF: j(S.armF.joint),
    handF: j(S.armF.end),
    hipN: j(S.hipN),
    kneeN: j(S.legN.joint),
    ankleN: j(S.legN.end),
    toeN: j(add(B.footN.t, mv(B.footN.R, [3.7, -0.9, 0]))),
    hipF: j(S.hipF),
    kneeF: j(S.legF.joint),
    ankleF: j(S.legF.end),
    toeF: j(add(B.footF.t, mv(B.footF.R, [3.7, -0.9, 0]))),
  }
  const bones = [
    ['pelvis', 'waist'], ['waist', 'chest'], ['chest', 'neck'], ['neck', 'head'],
    ['shoulderN', 'elbowN'], ['elbowN', 'handN'],
    ['shoulderF', 'elbowF'], ['elbowF', 'handF'],
    ['hipN', 'kneeN'], ['kneeN', 'ankleN'], ['ankleN', 'toeN'],
    ['hipF', 'kneeF'], ['kneeF', 'ankleF'], ['ankleF', 'toeF'],
  ]
  return { joints, bones, handles: ['handN', 'handF', 'ankleN', 'ankleF'] }
}

/** 逐部件单独渲染（调色 / 换部件时用）。 */
export function posedParts(pose = {}) {
  const P = normalizePalette(DEFAULT_PALETTE)
  PAL = P
  if (!REST) REST = solve(STAND)
  const S = solve(pose)
  const out = []
  for (const name of Object.keys(PART)) {
    onlyPart = PART[name]
    touched = []
    Zb.fill(0)
    Part.fill(0)
    drawBody(S)
    drawEyes(S)
    onlyPart = 0
    const piece = finish(S, REST)
    let sx = 0, sy = 0
    for (let k = 0; k < piece.n; k++) { sx += piece.xs[k]; sy += piece.ys[k] }
    out.push({
      name,
      part: PART[name],
      n: piece.n,
      xs: piece.xs,
      ys: piece.ys,
      color: piece.color,
      cx: piece.n ? sx / piece.n : 0,
      cy: piece.n ? sy / piece.n : 0,
      z: 0,
    })
  }
  return out
}

/** 手够不到目标差多少像素（用来判断姿势是否「够得着」）。 */
export function shortfall(pose = {}) {
  const S = solve(pose)
  const d = (end, target) => Math.hypot(end[0] - target[0], end[1] - target[1], end[2] - target[2])
  const near = d(S.armN.end, [S.q.fx, -S.q.fy, S.q.fz ?? 3.0])
  const far = d(S.armF.end, [S.q.bx, -S.q.by, S.q.bz ?? (S.q.armsFront ? 3.5 : -3.0)])
  return { near, far, max: Math.max(near, far) }
}

/** 清掉渲染缓存（换调色板之后可以调）。 */
export function clearCache() {
  CACHE.clear()
}

export function debugEyes() {
  const S = solve(STAND)
  const head = S.B.head
  const res = []
  for (const z of [1.5, -1.5]) {
    const p = add(head.t, mv(head.R, [3.5, -0.55, z]))
    res.push({ z, x: Math.round(p[0]), y: Math.round(p[1]), col: Math.round(p[0]) + 16, row: 31 - Math.round(p[1]) })
  }
  return res
}
