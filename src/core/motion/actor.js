// 姿势轨道引擎 —— 移植自 patch-gg/pixelfx（MIT, © 2026 Patch + Hugo Duprez）
//   源文件：src/core/act.js —— https://github.com/patch-gg/pixelfx
//
// 其中「12fps 步进 + snap 关键帧」的出招节奏改编自 hollow-crown
//   （MIT, Copyright (c) 2026 rehan-remade）—— https://github.com/rehan-remade/hollow-crown
//   见 pixelfx/src/core/act.js 的文件头注释。
//
// 移植了什么：lerpPose / eases / poseAt / isHeld 这四个函数（姿势轨道的核心）。
// 本地化了什么：
//   (a) STAND 用本项目 rig.js 里的那一份（32×32 比例的骨架测量值）；
//   (b) 姿势字段只保留桌宠用得到的那些（武器相关字段全部丢弃）；
//   (c) 不移植 act.js 里的稻草靶子 Target、命中定格、震屏、粒子 —— 桌宠不需要，
//       也不该把特效逻辑混进姿势模块（特效是表情/特效模块的活）。
//
// 轨道格式：[[时间(秒), 姿势对象, 到达方式], ...]
//   到达方式 how ∈ 'out'（先快后慢） | 'in'（先慢后快） | 'line'（线性）
//                | 'snap'（保持上一个姿势，到关键帧才跳） | 缺省（smoothstep）
//   肢体按 12fps 整步插值（读起来像一张张手绘的定格画），
//   整体位置 x/y 另外做平滑插值（走路才不会一顿一顿地漂）。

import { STAND } from './rig.js'

const lerp = (a, b, u) => a + (b - a) * u

/**
 * 两个姿势之间插值。
 *
 * 数值字段线性插值；后来的姿势没提到的字段按「回到默认值」处理：
 *   hx / hy / lean / crouch → 回到 0（头回正、身体回正）
 * 其余字段（fx/fy/bx/by/ffx/...）保持上一个姿势的值。
 *
 * @param {object} a 起点姿势
 * @param {object} b 终点姿势
 * @param {number} u 0..1
 * @returns {object} 插值后的姿势
 */
export function lerpPose(a, b, u) {
  const out = { ...STAND, ...a }
  const B = { ...STAND, ...b }
  for (const k of Object.keys(B)) {
    const v = B[k]
    if (typeof v === 'number' && typeof out[k] === 'number') out[k] = lerp(out[k], v, u)
    else if (out[k] === undefined && typeof v === 'number') out[k] = v
  }
  // 后面的姿势没提的字段，缓缓回到默认值
  for (const k of ['hx', 'hy', 'lean', 'crouch']) {
    if (B[k] === undefined && typeof out[k] === 'number') out[k] = lerp(out[k], 0, u)
  }
  return out
}

/** 缓动函数表。缺省是 smoothstep（u*u*(3-2u)）。 */
export const eases = {
  out: (u) => 1 - (1 - u) * (1 - u),
  in: (u) => u * u,
  line: (u) => u,
  smooth: (u) => u * u * (3 - 2 * u),
}

/**
 * 轨道上时间 t 处的姿势。
 *
 * @param {Array} track [[t, pose, how], ...]
 * @param {number} t 时间（秒）
 * @returns {object} 姿势
 */
export function poseAt(track, t) {
  if (!track || track.length === 0) return { ...STAND }
  if (t <= track[0][0]) return track[0][1]
  for (let i = 0; i < track.length - 1; i++) {
    const [t0, a] = track[i]
    const [t1, b, how] = track[i + 1]
    if (t >= t1) continue
    if (how === 'snap') return a
    const e = eases[how] ?? eases.smooth
    // 肢体按 12fps 整步走 —— 一格一格地动，像手绘的逐帧
    const stepped = t0 + Math.floor((t - t0) * 12 + 1e-6) / 12
    const out = lerpPose(a, b, e((stepped - t0) / (t1 - t0)))
    // 整体位置平滑插值
    const u = e((t - t0) / (t1 - t0))
    out.x = lerp(a.x ?? 0, b.x ?? 0, u)
    out.y = lerp(a.y ?? 0, b.y ?? 0, u)
    return out
  }
  return track[track.length - 1][1]
}

/**
 * 这一段是不是「基本没动」（两个关键帧差别很小），或者已经走到轨道末尾。
 * 桌宠用它判断要不要继续摆姿势。
 *
 * @param {Array} track
 * @param {number} t
 * @returns {boolean}
 */
export function isHeld(track, t) {
  if (!track || track.length === 0) return true
  if (t >= track[track.length - 1][0] || t < track[0][0]) return true
  for (let i = 0; i < track.length - 1; i++) {
    if (t >= track[i + 1][0]) continue
    const a = { ...STAND, ...track[i][1] }
    const b = { ...STAND, ...track[i + 1][1] }
    return (
      track[i + 1][0] - track[i][0] > 0.4 &&
      ['fx', 'fy', 'bx', 'by', 'crouch', 'lean', 'x', 'y'].every(
        (k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 1.5,
      )
    )
  }
  return true
}

/** 轨道的总时长（最后一个关键帧的时间）。 */
export function trackDuration(track) {
  if (!track || track.length === 0) return 0
  return track[track.length - 1][0]
}

/**
 * 在轨道上按固定步长采样姿势。
 *
 * @param {Array} track
 * @param {number} fps 采样帧率
 * @param {number} duration 采样时长（秒），缺省用轨道自身的时长
 * @returns {Array<{t:number, pose:object}>}
 */
export function sampleTrack(track, fps, duration = trackDuration(track)) {
  const count = Math.max(1, Math.round(duration * fps))
  const out = []
  for (let i = 0; i < count; i++) {
    const t = i / fps
    out.push({ t, pose: poseAt(track, t) })
  }
  return out
}
