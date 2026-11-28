// 能力清单来源层（manifest.js）测试：纯逻辑、零 DOM、零随机、零时间。
//
// 这一层最容易静默出错的地方：
//   - 清单"凭空加"了渲染层其实没有的动作 → brain 抽到就演成空气
//   - 别名被混进清单（姿势库有 run，清单里却写成 walk）→ 排查时看到的名字全是假的
//   - 归一化漏了方向后缀（idle_down 没变成 idle）→ 能演的被判成不能演
//   - 空帧的 clip 被算成"能演" → 桌宠演一个空动作
//   - 排序把表情的默认兜底项打乱 → 缺表情时回落到错误的那一个
//   - 和 capabilities.sync 串不起来 → 清单准了，引擎却还是老状态
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCapabilities,
  capabilitiesFromPixelClips,
  readRenderableActions,
  describeCapabilities,
} from '../src/core/autonomy/manifest.js'
import { resolveAction, sync } from '../src/core/autonomy/capabilities.js'
import { AutonomyBrain } from '../src/core/autonomy/brain.js'

// ── 假时钟 / 固定随机：与 capabilities.test.mjs 同款 ────────────────
function makeFakeClock(start = 0) {
  let now = start
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq
      timers.set(id, { id, fn, at: now + Math.max(0, ms) })
      return () => { timers.delete(id) }
    },
    pending: () => timers.size,
    advance(ms) {
      const target = now + ms
      for (;;) {
        let next = null
        for (const t of timers.values()) {
          if (t.at > target) continue
          if (next === null || t.at < next.at || (t.at === next.at && t.id < next.id)) next = t
        }
        if (!next) break
        timers.delete(next.id)
        now = next.at
        next.fn()
      }
      now = target
    },
  }
}

function fixedRandom(values) {
  let i = 0
  return () => {
    const v = values[i % values.length]
    i += 1
    return v
  }
}

function makeBrain() {
  const clock = makeFakeClock()
  const brain = new AutonomyBrain({}, clock, fixedRandom([0.1, 0.35, 0.6, 0.85, 0.42, 0.9]))
  return { brain, clock }
}

/** 像素帧表：对象 map，形状照抄 portrait.js 的 assembleClips。 */
const PIXEL_CLIPS = {
  idle_down: { fps: 6, loop: true, frames: ['AAAA', 'BBBB'], blink: [[], []] },
  walk_down: { fps: 10, loop: true, frames: ['AAAA', 'BBBB', 'CCCC'], blink: [[], [], []] },
  attack_down: { fps: 12, loop: false, frames: ['AAAA'], blink: [[]] },
  hurt_down: { fps: 8, loop: false, frames: ['AAAA', 'BBBB'], blink: [[], []] },
}

/** motion 姿势库导出（姿势名，不带方向后缀）。 */
const MOTION_ACTIONS = ['idle', 'walk', 'run', 'attack', 'hurt', 'wave', 'look', 'point', 'cheer', 'sit', 'sleep', 'tired']

// ══════════════════════════════════════════════════════════════════════
// clips-only
// ══════════════════════════════════════════════════════════════════════

test('clips-only：只有像素帧表时也能读出动作清单', () => {
  const caps = capabilitiesFromPixelClips(PIXEL_CLIPS)
  assert.deepEqual(caps.actions, ['attack', 'hurt', 'idle', 'walk'])
  assert.deepEqual(caps.expressions, [])
  assert.deepEqual(caps.visemes, [])
})

test('clips-only：方向后缀被归一化（idle_down → idle）', () => {
  const caps = capabilitiesFromPixelClips({ idle_down: { frames: ['A'] }, walk_up: { frames: ['A'] } })
  assert.deepEqual(caps.actions, ['idle', 'walk'])
  assert.ok(!caps.actions.includes('idle_down'))
})

test('clips-only：帧表是名字数组时同样认', () => {
  const caps = capabilitiesFromPixelClips(['idle_down', 'walk_down'])
  assert.deepEqual(caps.actions, ['idle', 'walk'])
})

test('空帧的 clip 不算"能演"', () => {
  const caps = capabilitiesFromPixelClips({
    idle_down: { fps: 6, frames: ['A'], blink: [] },
    walk_down: { fps: 10, frames: [], blink: [] },
    attack_down: null,
  })
  assert.deepEqual(caps.actions, ['idle'])
})

test('clips-only：像素帧表与姿势库还没落地时也能工作（motion 没出手册）', () => {
  const caps = capabilitiesFromPixelClips(PIXEL_CLIPS)
  assert.ok(caps.actions.length > 0)
  assert.ok(caps.actions.includes('idle'))
})

// ══════════════════════════════════════════════════════════════════════
// clips + motion
// ══════════════════════════════════════════════════════════════════════

test('clips + motion：动作清单是两者的并集', () => {
  const caps = buildCapabilities({
    clips: PIXEL_CLIPS,
    motionActions: ['idle', 'run', 'cheer'],
  })
  assert.deepEqual(caps.actions, ['attack', 'cheer', 'hurt', 'idle', 'run', 'walk'])
})

test('clips + motion：姿势库全量时清单包含姿势库里每一个名字', () => {
  const caps = buildCapabilities({ clips: PIXEL_CLIPS, motionActions: MOTION_ACTIONS })
  for (const name of MOTION_ACTIONS) {
    assert.ok(caps.actions.includes(name), `清单里应该没有 ${name}`)
  }
})

test('clips + motion：姿态名和像素帧名指向同一个动作时只留一个', () => {
  const caps = buildCapabilities({
    clips: { idle_down: { frames: ['A'] }, walk_down: { frames: ['A'] } },
    motionActions: ['idle', 'walk'],
  })
  assert.deepEqual(caps.actions, ['idle', 'walk'])
})

// ══════════════════════════════════════════════════════════════════════
// 别名不被凭空加入
// ══════════════════════════════════════════════════════════════════════

test('别名不被凭空加入：姿势库有 run，清单里就写 run，不写 walk', () => {
  const caps = buildCapabilities({ motionActions: ['run'] })
  assert.deepEqual(caps.actions, ['run'])
  assert.ok(!caps.actions.includes('walk'))
})

test('别名不被凭空加入：像素帧表只有 idle，别名也不会带出 walk', () => {
  const caps = capabilitiesFromPixelClips({ idle_down: { frames: ['A'] } })
  assert.deepEqual(caps.actions, ['idle'])
})

test('别名是运行时的事：渲染层只有 run 时，brain 的 walk 仍然判为可演', () => {
  const caps = buildCapabilities({ motionActions: ['run'] })
  const r = resolveAction('walk', caps)
  // 注意别名方向：ACTION_ALIASES 是「渲染层名 → brain 名」（run → walk），
  // 所以 Resolution.action 始终是 brain 侧的名字，渲染层真名（run）只在
  // reason/detail 里说明。渲染层要拿到自己的真名，得自己反查别名表。
  assert.equal(r.supported, true)
  assert.equal(r.action, 'walk')
  assert.equal(r.reason, 'alias')
  assert.match(r.detail, /run/)
})

// ══════════════════════════════════════════════════════════════════════
// 空输入 / 去重排序 / 确定性
// ══════════════════════════════════════════════════════════════════════

test('空输入：返回三个空数组，不抛异常', () => {
  const caps = buildCapabilities()
  assert.deepEqual(caps, { actions: [], expressions: [], visemes: [] })
  assert.deepEqual(buildCapabilities({}), { actions: [], expressions: [], visemes: [] })
  assert.deepEqual(buildCapabilities(null), { actions: [], expressions: [], visemes: [] })
  assert.deepEqual(buildCapabilities({ clips: null, motionActions: null }), {
    actions: [],
    expressions: [],
    visemes: [],
  })
})

test('去重：同一个动作出现多次只留一个', () => {
  const caps = buildCapabilities({
    clips: { idle_down: { frames: ['A'] } },
    motionActions: ['idle', 'IDLE', ' idle ', 'idle_down'],
  })
  assert.deepEqual(caps.actions, ['idle'])
})

test('排序：动作清单按字典序排，方便 diff 和看日志', () => {
  const caps = buildCapabilities({
    clips: { walk_down: { frames: ['A'] }, idle_down: { frames: ['A'] } },
    motionActions: ['tired', 'cheer'],
  })
  assert.deepEqual(caps.actions, ['cheer', 'idle', 'tired', 'walk'])
})

test('表情与口型保序：第一个是渲染层的默认兜底项，不能被排序打乱', () => {
  const caps = buildCapabilities({
    clips: PIXEL_CLIPS,
    expressions: ['neutral', 'happy', 'excited'],
    visemes: ['closed', 'open'],
  })
  assert.deepEqual(caps.expressions, ['neutral', 'happy', 'excited'])
  assert.deepEqual(caps.visemes, ['closed', 'open'])
})

test('确定性：同一份输入两次读出完全一样的清单', () => {
  const input = { clips: PIXEL_CLIPS, motionActions: MOTION_ACTIONS, expressions: ['neutral'] }
  const a = buildCapabilities(input)
  const b = buildCapabilities(input)
  assert.deepEqual(a, b)
  assert.deepEqual(readRenderableActions(input), readRenderableActions(input))
})

// ══════════════════════════════════════════════════════════════════════
// 单行入口 / 摘要
// ══════════════════════════════════════════════════════════════════════

test('readRenderableActions：就是那份去重排序后的动作清单', () => {
  const input = { clips: PIXEL_CLIPS, motionActions: ['idle', 'run'] }
  assert.deepEqual(readRenderableActions(input), buildCapabilities(input).actions)
  assert.deepEqual(readRenderableActions(input), ['attack', 'hurt', 'idle', 'run', 'walk'])
})

test('readRenderableActions：也能直接吃一份现成的清单', () => {
  assert.deepEqual(readRenderableActions({ actions: ['walk', 'idle', 'walk'] }), ['idle', 'walk'])
  assert.deepEqual(readRenderableActions(undefined), [])
})

test('describeCapabilities：一行摘要，说人话', () => {
  const caps = buildCapabilities({ clips: PIXEL_CLIPS, expressions: ['neutral'] })
  const line = describeCapabilities(caps)
  assert.equal(typeof line, 'string')
  assert.ok(!line.includes('\n'))
  assert.ok(line.includes('动作 4'))
  assert.ok(line.includes('idle'))
  assert.ok(line.includes('表情 1'))
  assert.ok(line.includes('口型 0'))
})

// ══════════════════════════════════════════════════════════════════════
// 与 capabilities.sync 串起来
// ══════════════════════════════════════════════════════════════════════

test('与 sync 串起来：引擎可用动作 = 清单与 brain 动作表的交集', () => {
  const { brain } = makeBrain()
  const caps = buildCapabilities({
    clips: PIXEL_CLIPS,
    motionActions: ['idle', 'run', 'cheer'],
  })
  const report = sync(brain, caps)

  const expected = new Set(['idle', 'walk', 'attack', 'hurt', 'cheer'])
  assert.deepEqual(new Set(brain.availableActions()), expected)
  assert.deepEqual(new Set(report.brainActions), expected)
  assert.deepEqual(new Set(report.enabled), expected)
})

test('与 sync 串起来：清单里没有的动作被关掉', () => {
  const { brain } = makeBrain()
  const caps = capabilitiesFromPixelClips({ idle_down: { frames: ['A'] } })
  sync(brain, caps)
  assert.deepEqual(new Set(brain.availableActions()), new Set(['idle']))
})

test('与 sync 串起来：sync 幂等，第二次结果不变', () => {
  const { brain } = makeBrain()
  const caps = buildCapabilities({ clips: PIXEL_CLIPS, motionActions: ['run'] })
  const first = sync(brain, caps)
  const second = sync(brain, caps)
  assert.deepEqual(second.changed, [])
  assert.deepEqual(second.brainActions, first.brainActions)
})

test('与 sync 串起来：姿势库只有 run 时，walk 依然能演（走别名）', () => {
  const { brain } = makeBrain()
  const caps = buildCapabilities({ motionActions: ['run', 'idle'] })
  sync(brain, caps)
  assert.ok(brain.availableActions().includes('walk'))
  assert.ok(!brain.availableActions().includes('run'))
})
