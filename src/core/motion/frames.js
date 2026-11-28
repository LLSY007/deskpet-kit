// 把「姿势 + 骨架」烘焙成 32×32 的 RGBA 帧。
//
// 渲染管线（全部是纯计算，零 DOM / 零 Electron / 零 canvas，Node 里可直接 import）：
//   pose ──► rig.solve()  3D 骨架（IK 解出手肘、膝盖的位置）
//        ──► rig.posed()  深度缓冲渲染 → 像素列表（墨线描边 + 平涂明暗）
//        ──► 这里          像素列表 → 32×32 RGBA（脚底贴底、水平居中）
//
// 帧的约定（和 src/core/portrait.js 的 assembleClips 一致）：
//   宽高固定 32×32，背景透明，脚底那一行贴在最下面一行，
//   角色的水平位置由整段动作的包围盒统一居中 —— 这样一段动画里角色不会左右抖。

import { posed } from './rig.js'
import { normalizePalette } from './palette.js'
import { POSE_TABLE } from './poses.js'
import { poseAt } from './actor.js'
import { encodePng } from '../png-encode.js'

/** 帧的边长（像素）。 */
export const FRAME_SIZE = 32

/**
 * 像素列表 → RGBA 缓冲。
 *
 * @param {object} pix rig.posed() 的返回值
 * @param {object} opts
 * @param {number} opts.size 边长
 * @param {number} opts.offsetX 水平居中偏移（像素列表的 x 坐标加上它才是画布列号）
 * @returns {{rgba: Uint8ClampedArray, width: number, height: number, bbox: object}}
 */
export function pixelsToRgba(pix, { size = FRAME_SIZE, offsetX = 0 } = {}) {
  const rgba = new Uint8ClampedArray(size * size * 4)
  const half = size >> 1
  for (let k = 0; k < pix.n; k++) {
    const col = half + pix.xs[k] - offsetX
    const row = size - 1 + pix.ys[k]
    if (col < 0 || col >= size || row < 0 || row >= size) continue
    const c = pix.color[k]
    const i = (row * size + col) * 4
    rgba[i] = c & 0xff
    rgba[i + 1] = (c >>> 8) & 0xff
    rgba[i + 2] = (c >>> 16) & 0xff
    rgba[i + 3] = (c >>> 24) & 0xff
  }
  return {
    rgba,
    width: size,
    height: size,
    bbox: { x0: pix.x0, y0: pix.y0, x1: pix.x1, y1: pix.y1 },
  }
}

/**
 * 渲染一个姿势 → 一帧 32×32 RGBA。
 *
 * @param {object} pose 姿势参数（rig.solve 认识的那一套）
 * @param {object} [opts]
 * @param {object} [opts.palette] 调色板（皮肤/头发/衣服/墨线…），缺省用默认像素小人色板
 * @param {number} [opts.size] 边长，缺省 32
 * @returns {{rgba: Uint8ClampedArray, width: number, height: number, bbox: object}}
 */
export function renderPose(pose, opts = {}) {
  const size = opts.size ?? FRAME_SIZE
  const pal = normalizePalette(opts.palette)
  const pix = posed(pose || {}, pal)
  const offsetX = Math.round((pix.x0 + pix.x1) / 2)
  return pixelsToRgba(pix, { size, offsetX })
}

/**
 * 渲染一段动作 → 若干帧。
 *
 * @param {string|object} nameOrAction 动作名，或者动作定义对象
 * @param {object} [opts]
 * @param {object} [opts.palette]
 * @param {number} [opts.size]
 * @returns {{name: string, fps: number, loop: boolean, duration: number, width: number, height: number, frames: Array}}
 */
export function renderAction(nameOrAction, opts = {}) {
  const action = typeof nameOrAction === 'string' ? POSE_TABLE[nameOrAction] : nameOrAction
  if (!action) throw new Error(`未知动作：${String(nameOrAction)}`)
  const size = opts.size ?? FRAME_SIZE
  const pal = normalizePalette(opts.palette)
  const fps = opts.fps ?? action.fps
  const count = Math.max(1, Math.round(action.duration * fps))

  // 先把每一帧的像素画出来，算整段动作的包围盒 —— 全段共用一个居中偏移
  const rasters = []
  let x0 = Infinity
  let x1 = -Infinity
  for (let i = 0; i < count; i++) {
    const t = i / fps
    const pose = poseAt(action.track, t)
    const pix = posed(pose, pal)
    if (pix.x0 < x0) x0 = pix.x0
    if (pix.x1 > x1) x1 = pix.x1
    rasters.push({ t, pose, pix })
  }
  const offsetX = Math.round((x0 + x1) / 2)

  const frames = rasters.map(({ t, pose, pix }) => {
    const r = pixelsToRgba(pix, { size, offsetX })
    return { t, pose, rgba: r.rgba, width: r.width, height: r.height, bbox: r.bbox }
  })

  return {
    name: action.name,
    fps,
    loop: action.loop,
    duration: action.duration,
    width: size,
    height: size,
    frames,
  }
}

/**
 * 渲染一组动作 → 和 src/core/portrait.js 的 assembleClips 一样的形状，
 * 方便客户端直接替换素材。
 *
 * @param {string[]} names 动作名列表
 * @param {object} [opts]
 * @returns {{width: number, height: number, clips: object}}
 */
export function renderClips(names, opts = {}) {
  const clips = {}
  for (const name of names) {
    const a = renderAction(name, opts)
    clips[name] = {
      fps: a.fps,
      loop: a.loop,
      frames: a.frames.map((f) => encodePng(a.width, a.height, f.rgba).toString('base64')),
    }
  }
  return { width: FRAME_SIZE, height: FRAME_SIZE, clips }
}

/**
 * 一帧 → PNG Buffer。
 *
 * @param {Uint8ClampedArray} rgba
 * @param {number} [size]
 * @returns {Buffer}
 */
export function frameToPng(rgba, size = FRAME_SIZE) {
  return encodePng(size, size, rgba)
}
