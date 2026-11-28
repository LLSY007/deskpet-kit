// 像素动作模块（src/core/motion/）的契约测试。
//
// 这个模块最容易静默出错的地方：
//   - 姿势库少了 brain 用的动作名（接线后桌宠某些情绪演不出来）
//   - renderAction 返回的帧形状变了（渲染层拿不到 rgba / bbox / t）
//   - renderClips 跟 portrait.js 的 assembleClips 形状对不上（clips prop 直接崩）
//   - 同一个姿势跑两次得到不同的像素（缓存没命中或依赖了随机数 ⇒ 没法复现）
//   - base64 帧不是合法的 32×32 PNG（前端 <img>/canvas 画不出来）
//   - 所谓"动画"相邻帧其实一模一样（只是同一张图在闪）
//
// 全部是纯计算，零 DOM / 零 Electron / 零网络，node:test 直接跑。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MOTION_ACTIONS,
  POSE_TABLE,
  ACTION_FPS,
  ACTION_LOOP,
  listPoses,
  getPose,
  getAction,
  poseOfAction,
  renderAction,
  renderClips,
  renderPose,
  frameToPng,
  FRAME_SIZE,
} from '../src/core/motion/index.js'
import { decodePng } from '../src/core/png.js'

// brain 的 11 个动作（src/core/autonomy/brain.js 的 ACTIONS），一个都不能少。
const BRAIN_ACTIONS = [
  'idle', 'walk', 'look', 'wave', 'point',
  'cheer', 'sleep', 'tired', 'hurt', 'attack', 'sit',
]
// 接线方追加的两个：出拳（punch）与惊讶（surprised）；另含 run（走路的加速变体）。
const EXTRA_ACTIONS = ['punch', 'surprised', 'run']
const ALL_EXPECTED = [...BRAIN_ACTIONS, ...EXTRA_ACTIONS]

// ── 1. 姿势库 ────────────────────────────────────────────────────

test('姿势库覆盖 brain 的 11 个动作 + punch + surprised + run（共 14 名）', () => {
  const names = listPoses()
  assert.equal(names.length, 14, `实际姿势数 ${names.length}`)
  for (const name of ALL_EXPECTED) {
    assert.ok(names.includes(name), `缺少动作：${name}`)
    assert.ok(POSE_TABLE[name], `POSE_TABLE 缺少：${name}`)
  }
  // MOTION_ACTIONS 是接线方 import 的冻结数组，必须和 listPoses() 一一对应。
  assert.equal(MOTION_ACTIONS.length, names.length)
  assert.deepEqual([...MOTION_ACTIONS], names)
  assert.ok(Object.isFrozen(MOTION_ACTIONS), 'MOTION_ACTIONS 应为冻结数组')
})

test('每个动作定义都带 name/desc/fps/loop/duration/track/pose', () => {
  for (const [name, a] of Object.entries(POSE_TABLE)) {
    assert.equal(a.name, name)
    assert.equal(typeof a.desc, 'string')
    assert.ok(a.desc.length > 0, `${name} 缺说明`)
    assert.ok(Number.isFinite(a.fps) && a.fps > 0, `${name} fps 非法`)
    assert.equal(typeof a.loop, 'boolean')
    assert.ok(Number.isFinite(a.duration) && a.duration > 0, `${name} duration 非法`)
    assert.ok(Array.isArray(a.track) && a.track.length >= 2, `${name} 轨道至少需要两个关键帧`)
    assert.ok(a.pose && typeof a.pose === 'object', `${name} 缺代表姿势`)
  }
})

test('ACTION_FPS / ACTION_LOOP 与 POSE_TABLE 一致', () => {
  assert.deepEqual(Object.keys(ACTION_FPS).sort(), listPoses().sort())
  assert.deepEqual(Object.keys(ACTION_LOOP).sort(), listPoses().sort())
  for (const name of listPoses()) {
    assert.equal(ACTION_FPS[name], POSE_TABLE[name].fps)
    assert.equal(ACTION_LOOP[name], POSE_TABLE[name].loop)
  }
})

test('getPose / getAction / poseOfAction 的行为', () => {
  const pose = getPose('idle')
  assert.ok(pose && typeof pose === 'object')
  assert.equal(getPose('不存在的动作'), null)
  const action = getAction('wave')
  assert.equal(action, POSE_TABLE.wave)
  assert.equal(getAction('不存在的动作'), null)
  assert.deepEqual(poseOfAction('wave', 0), POSE_TABLE.wave.track[0][1])
  assert.equal(poseOfAction('不存在的动作', 0), null)
})

test('一次性动作 loop=false，循环动作 loop=true（出招节奏）', () => {
  for (const name of ['attack', 'punch', 'hurt', 'wave', 'point', 'surprised']) {
    assert.equal(POSE_TABLE[name].loop, false, `${name} 应为一次性动作`)
  }
  for (const name of ['idle', 'walk', 'run', 'look', 'cheer', 'sit', 'sleep', 'tired']) {
    assert.equal(POSE_TABLE[name].loop, true, `${name} 应为循环动作`)
  }
})

// ── 2. renderAction 输出形状 ─────────────────────────────────────

test('renderAction 顶层形状：name/fps/loop/duration/width/height/frames', () => {
  const out = renderAction('idle')
  assert.deepEqual(Object.keys(out).sort(), [
    'name', 'fps', 'loop', 'duration', 'width', 'height', 'frames',
  ].sort())
  assert.equal(out.name, 'idle')
  assert.equal(out.fps, ACTION_FPS.idle)
  assert.equal(out.loop, ACTION_LOOP.idle)
  assert.equal(out.duration, POSE_TABLE.idle.duration)
  assert.equal(out.width, FRAME_SIZE)
  assert.equal(out.height, FRAME_SIZE)
  assert.ok(Array.isArray(out.frames) && out.frames.length > 0)
  // 帧数 = round(时长 × fps)，至少 1
  assert.equal(out.frames.length, Math.max(1, Math.round(out.duration * out.fps)))
})

test('renderAction 每帧形状：t/pose/rgba(Uint8ClampedArray 32*32*4)/width/height/bbox', () => {
  for (const name of listPoses()) {
    const out = renderAction(name)
    for (const [i, f] of out.frames.entries()) {
      assert.deepEqual(Object.keys(f).sort(), ['t', 'pose', 'rgba', 'width', 'height', 'bbox'].sort(),
        `${name}[${i}] 帧字段不对`)
      assert.ok(Number.isFinite(f.t) && f.t >= 0, `${name}[${i}] t 非法`)
      assert.ok(f.pose && typeof f.pose === 'object', `${name}[${i}] pose 缺失`)
      assert.ok(f.rgba instanceof Uint8ClampedArray, `${name}[${i}] rgba 不是 Uint8ClampedArray`)
      assert.equal(f.rgba.length, 32 * 32 * 4, `${name}[${i}] rgba 长度不对`)
      assert.equal(f.width, 32)
      assert.equal(f.height, 32)
      assert.ok(f.bbox && ['x0', 'y0', 'x1', 'y1'].every((k) => Number.isFinite(f.bbox[k])),
        `${name}[${i}] bbox 非法`)
    }
  }
})

test('renderAction 帧时间等间隔且从 0 开始', () => {
  const out = renderAction('walk')
  for (const [i, f] of out.frames.entries()) {
    assert.ok(Math.abs(f.t - i / out.fps) < 1e-9, `walk[${i}] t=${f.t} 不等于 ${i / out.fps}`)
  }
})

test('renderAction 未知动作抛错', () => {
  assert.throws(() => renderAction('不存在的动作'), /未知动作/)
})

test('renderAction 可传动作对象与 opts.fps / opts.size / opts.palette', () => {
  const byName = renderAction('idle')
  const byObj = renderAction(POSE_TABLE.idle)
  assert.deepEqual(byName, byObj, '传名字与传对象应得到相同结果')

  const slow = renderAction('idle', { fps: 4 })
  assert.equal(slow.fps, 4)
  assert.equal(slow.frames.length, Math.round(slow.duration * 4))
  assert.equal(renderAction('idle', { fps: 4 }).frames.length, slow.frames.length)

  const big = renderAction('idle', { size: 48 })
  assert.equal(big.width, 48)
  assert.equal(big.height, 48)
  assert.equal(big.frames[0].rgba.length, 48 * 48 * 4)

  // 换调色板后帧内容应变化（默认色板 vs 一套高对比色板）
  const custom = {
    skin: ['#ffffff', '#eeeeee', '#dddddd', '#cccccc'],
    hair: ['#111111', '#222222', '#333333', '#444444'],
    cloth: ['#ff0000', '#dd0000', '#bb0000', '#990000'],
    cloth2: ['#00ff00', '#00dd00', '#00bb00', '#009900'],
    ink: '#000000', highlight: '#ffffff', shadow: '#000000',
  }
  const recolored = renderAction('idle', { palette: custom })
  assert.notDeepEqual(
    Array.from(recolored.frames[0].rgba),
    Array.from(byName.frames[0].rgba),
    '换调色板后像素应该有变化',
  )
})

test('renderPose 与 frameToPng 是 renderAction 的构件', () => {
  const p = renderPose(getPose('idle'))
  assert.ok(p.rgba instanceof Uint8ClampedArray)
  assert.equal(p.rgba.length, 32 * 32 * 4)
  assert.equal(p.width, 32)
  assert.equal(p.height, 32)
  const png = frameToPng(p.rgba)
  assert.ok(Buffer.isBuffer(png))
  const decoded = decodePng(png)
  assert.equal(decoded.width, 32)
  assert.equal(decoded.height, 32)
  assert.equal(decoded.rgba.length, 32 * 32 * 4)
})

// ── 3. renderClips 与 portrait.js assembleClips 同形状 ───────────

test('renderClips 与 portrait.js assembleClips 的输出形状一致', async () => {
  const { assembleClips } = await import('../src/core/portrait.js')
  const features = {
    skin: 'skin_tan', hairStyle: 'short', hairColor: 'hair_brown', gender: 'male',
    torso: { style: 'shirt', primary: 'cloth_blue', secondary: 'leather' },
    legs: { style: 'pants', primary: 'cloth_blue', secondary: 'leather' },
  }
  const portrait = assembleClips(features)
  const motion = renderClips(['idle', 'walk'])

  // 顶层：{width:32, height:32, clips:{...}}
  assert.deepEqual(Object.keys(motion).sort(), ['width', 'height', 'clips'].sort())
  assert.deepEqual([motion.width, motion.height], [portrait.width, portrait.height])

  // 每个 clip：{fps, loop, frames:[base64 PNG]}
  const pName = Object.keys(portrait.clips)[0]
  const mName = Object.keys(motion.clips)[0]
  assert.deepEqual(Object.keys(motion.clips[mName]).sort(), ['fps', 'loop', 'frames'].sort())
  // portrait 多了 blink（眨眼色块），motion 也一样能喂给渲染层——
  // 渲染层缺 blink 时按空处理，所以这里只要求共同字段的形状一致。
  assert.equal(typeof motion.clips[mName].fps, 'number')
  assert.equal(typeof motion.clips[mName].loop, 'boolean')
  assert.ok(Array.isArray(motion.clips[mName].frames))
  assert.equal(typeof portrait.clips[pName].fps, 'number')
  assert.equal(typeof portrait.clips[pName].loop, 'boolean')
  assert.ok(Array.isArray(portrait.clips[pName].frames))

  // 两边帧都是纯 base64 字符串（不是 dataURL），且都能解成 32×32 PNG
  for (const [label, clip] of [['portrait', portrait.clips[pName]], ['motion', motion.clips[mName]]]) {
    for (const b64 of clip.frames) {
      assert.equal(typeof b64, 'string', `${label} 帧不是字符串`)
      assert.ok(!b64.startsWith('data:'), `${label} 帧意外带 dataURL 前缀`)
      const png = decodePng(Buffer.from(b64, 'base64'))
      assert.equal(png.width, 32, `${label} PNG 宽度`)
      assert.equal(png.height, 32, `${label} PNG 高度`)
      assert.equal(png.rgba.length, 32 * 32 * 4)
    }
  }
})

test('renderClips 的帧数是对应动作的完整帧数，fps/loop 与动作表一致', () => {
  const names = ['idle', 'walk', 'attack', 'punch', 'hurt']
  const clips = renderClips(names).clips
  assert.deepEqual(Object.keys(clips), names)
  for (const name of names) {
    const c = clips[name]
    assert.equal(c.fps, ACTION_FPS[name], `${name} fps`)
    assert.equal(c.loop, ACTION_LOOP[name], `${name} loop`)
    assert.equal(c.frames.length, Math.max(1, Math.round(POSE_TABLE[name].duration * c.fps)))
  }
})

test('renderClips 空名字列表 → 空 clips', () => {
  const out = renderClips([])
  assert.deepEqual(out, { width: 32, height: 32, clips: {} })
})

test('renderClips 返回的 PNG 帧不透明像素位置与 renderAction 的 rgba 一致', () => {
  const a = renderAction('punch')
  const c = renderClips(['punch'])
  assert.equal(c.clips.punch.frames.length, a.frames.length)
  for (let i = 0; i < a.frames.length; i++) {
    const png = decodePng(Buffer.from(c.clips.punch.frames[i], 'base64'))
    assert.deepEqual(Array.from(png.rgba), Array.from(a.frames[i].rgba),
      `punch[${i}] PNG 与 rgba 不一致`)
  }
})

// ── 4. 确定性 ────────────────────────────────────────────────────

test('renderAction 同一动作跑两次逐字节相同', () => {
  for (const name of listPoses()) {
    const a = renderAction(name)
    const b = renderAction(name)
    assert.equal(a.frames.length, b.frames.length, `${name} 帧数不同`)
    for (let i = 0; i < a.frames.length; i++) {
      assert.deepEqual(Array.from(a.frames[i].rgba), Array.from(b.frames[i].rgba),
        `${name}[${i}] 两次渲染不同`)
      assert.deepEqual(a.frames[i].bbox, b.frames[i].bbox)
    }
  }
})

test('renderClips 同一组动作跑两次逐字节相同（base64 字符串全等）', () => {
  const names = listPoses()
  const a = renderClips(names)
  const b = renderClips(names)
  assert.deepEqual(a, b)
})

test('清缓存后渲染结果不变（缓存不是正确性的前提）', async () => {
  const { clearCache } = await import('../src/core/motion/index.js')
  const before = renderAction('cheer')
  clearCache()
  const after = renderAction('cheer')
  assert.deepEqual(before, after)
})

test('动画相邻帧确实有差异（不是一张图反复闪）', () => {
  for (const name of listPoses()) {
    const out = renderAction(name)
    let moved = false
    for (let i = 1; i < out.frames.length; i++) {
      const cur = out.frames[i].rgba
      const prev = out.frames[i - 1].rgba
      for (let p = 0; p < cur.length; p++) {
        if (cur[p] !== prev[p]) { moved = true; break }
      }
      if (moved) break
    }
    assert.ok(moved, `${name} 的所有帧完全一样`)
  }
})

test('帧里有不透明像素（角色真的被画出来，不是全透明画布）', () => {
  for (const name of listPoses()) {
    const out = renderAction(name)
    // 检查代表帧：alpha 通道至少有一个非零
    const f = out.frames[0]
    let opaque = 0
    for (let p = 3; p < f.rgba.length; p += 4) if (f.rgba[p] > 0) opaque++
    assert.ok(opaque > 0, `${name} 首帧是全透明`)
  }
})
