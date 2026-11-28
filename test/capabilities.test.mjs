// 能力对齐层测试：纯逻辑 + 假时钟 + 固定随机，完全脱离 DOM 与服务端跑。
//
// 这一层最容易静默出错的地方：
//   - 缺了某个动作时引擎照样抽到它 → 桌宠演成空气（画出来什么都没有）
//   - 能力清单为空时把所有动作都关掉 → 桌宠卡在"无动作"状态，渲染层无从下手
//   - 不在空闲池里的动作（attack）漏关 → 它默认"能演"，于是去演一帧不存在的攻击
//   - sync 不幂等 → 每帧都在重置可用性，正在播的动画被打断
//   - mood 映射没跟着能力走 → 情绪反应演出一个不存在的动作
//   - 像素帧表名（idle_down）和 brain 动作名（idle）对不上 → 能演的被判成不能演
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_ACTION,
  ACTION_ALIASES,
  CAPABILITY_KINDS,
  normalizeName,
  normalizeCapabilities,
  resolveAction,
  resolveAll,
  resolveCapability,
  resolveExpression,
  resolveViseme,
  availableActions,
  unavailableActions,
  resolveMoodAction,
  moodActionMap,
  sync,
  capabilityReport,
} from '../src/core/autonomy/capabilities.js'
import { ACTIONS, MOOD_ACTION, AutonomyBrain } from '../src/core/autonomy/brain.js'

// ── 假时钟：手动推进，不依赖真实时间（否则 node:test 进程会被定时器吊住）──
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

/** 固定序列的随机源：循环取用，同一序列 → 同一串结果。 */
function fixedRandom(values) {
  let i = 0
  return () => {
    const v = values[i % values.length]
    i += 1
    return v
  }
}

/** 造一个带假时钟和固定随机的引擎。 */
function makeBrain(config = {}) {
  const clock = makeFakeClock()
  const brain = new AutonomyBrain(config, clock, fixedRandom([0.1, 0.35, 0.6, 0.85, 0.42, 0.9]))
  return { brain, clock }
}

/** 全部动作都有的能力清单。 */
const ALL_CAPS = {
  actions: [...ACTIONS],
  expressions: ['neutral', 'happy', 'excited'],
  visemes: ['closed', 'open'],
}

/** 去掉若干动作后的能力清单。 */
function capsWithout(...names) {
  return { actions: ACTIONS.filter((a) => !names.includes(a)) }
}

// ══════════════════════════════════════════════════════════════════════
// 恒等与降级
// ══════════════════════════════════════════════════════════════════════

test('全部动作可用时，映射是恒等（no-op）', () => {
  const all = resolveAll(ALL_CAPS)
  for (const action of ACTIONS) {
    assert.equal(all[action].supported, true, `${action} 应当可用`)
    assert.equal(all[action].action, action, `${action} 不该被改写`)
    assert.equal(all[action].requested, action)
    assert.equal(all[action].reason, 'ok')
  }
  assert.deepEqual(unavailableActions(ALL_CAPS), [])
  assert.deepEqual(availableActions(ALL_CAPS), [...ACTIONS])
})

test('缺 wave：wave 降级到 idle，并被判为不可用', () => {
  const caps = capsWithout('wave')
  const r = resolveAction('wave', caps)
  assert.equal(r.supported, false)
  assert.equal(r.action, 'idle')
  assert.equal(r.requested, 'wave')
  assert.equal(r.reason, 'renderer-missing')
  assert.ok(r.detail.includes('wave'), '理由里要点名是哪个动作没了')

  const missing = unavailableActions(caps)
  assert.ok(missing.includes('wave'), 'wave 应该进"该关掉"清单')
  assert.ok(!missing.includes('idle'), 'idle 永远不该被关')
})

test('降级目标只有一个：idle', () => {
  const caps = capsWithout('wave', 'cheer', 'walk')
  // wave → idle，不走 "wave → look" 这种链式降级
  assert.equal(resolveAction('wave', caps).action, 'idle')
  assert.equal(resolveAction('cheer', caps).action, 'idle')
  // 别的动作照旧（look 还在清单里）
  assert.equal(resolveAction('look', caps).action, 'look')
  assert.equal(DEFAULT_ACTION, 'idle')
})

test('未知动作降级到 idle，不抛异常', () => {
  const r = resolveAction('teleport', ALL_CAPS)
  assert.equal(r.supported, false)
  assert.equal(r.action, 'idle')
  assert.equal(r.requested, 'teleport')
  assert.equal(r.reason, 'unknown-action')
})

// ══════════════════════════════════════════════════════════════════════
// 情绪映射
// ══════════════════════════════════════════════════════════════════════

test('缺 cheer：mood=excited 仍然给出能演的动作', () => {
  const caps = capsWithout('cheer')
  const r = resolveMoodAction('excited', caps)
  assert.equal(r.mood, 'excited')
  assert.equal(r.requested, 'cheer')
  assert.equal(r.supported, false, 'cheer 本身确实演不了')
  assert.equal(r.action, 'idle', '但必须给一个能演的动作')

  const supported = new Set(availableActions(caps))
  assert.ok(supported.has(r.action), '返回的动作必须在可用集合里')
})

test('moodActionMap：每个情绪都指向一个能演的动作', () => {
  const caps = capsWithout('wave', 'cheer')
  const map = moodActionMap(caps)
  const supported = new Set(availableActions(caps))
  assert.deepEqual(Object.keys(map).sort(), Object.keys(MOOD_ACTION).sort())
  for (const [mood, action] of Object.entries(map)) {
    assert.ok(supported.has(action), `情绪 ${mood} 映射到演不了的动作 ${action}`)
  }
  assert.equal(map.excited, 'idle', 'cheer 没了 → excited 只能 idle')
  assert.equal(map.happy, 'idle', 'wave 没了 → happy 只能 idle')
  assert.equal(map.neutral, 'idle')
})

test('未知情绪退到 idle', () => {
  const r = resolveMoodAction('ecstatic', ALL_CAPS)
  assert.equal(r.action, 'idle')
  assert.equal(r.reason, 'unknown-mood')
})

test('能力齐全时 mood 映射保持原样', () => {
  const map = moodActionMap(ALL_CAPS)
  for (const [mood, action] of Object.entries(MOOD_ACTION)) {
    assert.equal(map[mood], action, `情绪 ${mood} 的映射不该被改`)
  }
})

// ══════════════════════════════════════════════════════════════════════
// sync
// ══════════════════════════════════════════════════════════════════════

test('sync 之后 brain 的可用动作与能力清单一致', () => {
  const { brain } = makeBrain()
  const caps = { actions: ['idle', 'walk', 'attack', 'hurt'] }
  const result = sync(brain, caps)

  assert.deepEqual(
    new Set(brain.availableActions()),
    new Set(['idle', 'walk', 'attack', 'hurt']),
  )
  assert.deepEqual(result.enabled.sort(), ['attack', 'hurt', 'idle', 'walk'])
  assert.ok(result.disabled.includes('wave'))
  assert.ok(!result.disabled.includes('idle'), 'idle 永远不该被关')
  assert.deepEqual(result.brainActions, [...result.brainActions].sort())
})

test('sync 会关掉不在空闲池里的动作（attack 默认是能演的）', () => {
  const { brain } = makeBrain()
  assert.equal(brain.isAvailableAction('attack'), true, '默认应当能演')

  sync(brain, { actions: ['idle'] })
  assert.equal(brain.isAvailableAction('attack'), false, '清单里没有就得关掉')
  assert.equal(brain.isAvailableAction('walk'), false)
  assert.equal(brain.isAvailableAction('idle'), true)
})

test('空能力清单：安全兜底，只剩 idle，桌宠不会卡死', () => {
  const { brain } = makeBrain()
  sync(brain, {})
  assert.deepEqual(brain.availableActions(), ['idle'])
  assert.equal(brain.isAvailableAction('idle'), true)

  const r = resolveAction('walk', {})
  assert.equal(r.action, 'idle')
  assert.equal(r.supported, false)
  assert.equal(r.reason, 'no-manifest')

  // 清单整个没给（undefined / null）也一样兜底
  assert.equal(resolveAction('walk', undefined).action, 'idle')
  assert.equal(resolveAction('walk', null).action, 'idle')
  assert.deepEqual(moodActionMap({}), {
    neutral: 'idle', happy: 'idle', excited: 'idle', down: 'idle', tired: 'idle', hurt: 'idle',
  })
})

test('sync 是幂等的：连着两次结果不变', () => {
  const { brain } = makeBrain()
  const caps = capsWithout('wave')

  const first = sync(brain, caps)
  const second = sync(brain, caps)

  assert.deepEqual(second.enabled, first.enabled)
  assert.deepEqual(second.disabled, first.disabled)
  assert.deepEqual(second.brainActions, first.brainActions)
  assert.deepEqual(second.moodActions, first.moodActions)
  assert.deepEqual(second.changed, [], '第二次 sync 不该再改任何东西')
})

test('sync 会把先前打开的动作关掉', () => {
  const { brain } = makeBrain()
  sync(brain, ALL_CAPS)
  assert.equal(brain.isAvailableAction('wave'), true)

  const result = sync(brain, capsWithout('wave'))
  assert.ok(result.changed.includes('wave'), 'wave 的可用性变了，要报出来')
  assert.equal(brain.isAvailableAction('wave'), false)
  assert.equal(brain.isAvailableAction('cheer'), true, 'cheer 还在清单里，不该被动')
})

test('sync 拒绝没有 setAvailable 的对象', () => {
  assert.throws(() => sync({}, ALL_CAPS), TypeError)
  assert.throws(() => sync(null, ALL_CAPS), TypeError)
})

test('sync 之后引擎不会再抽到没帧可播的动作', () => {
  const { brain, clock } = makeBrain()
  const caps = { actions: ['idle', 'walk'] }
  sync(brain, caps)

  const played = []
  brain.subscribe((snapshot) => { played.push(snapshot.action) })

  for (let i = 0; i < 12; i += 1) {
    clock.advance(20000)
  }

  const playable = new Set(brain.availableActions())
  assert.ok(played.length > 0, '假时钟推进这么久，总该掷过几次骰')
  for (const action of played) {
    assert.ok(playable.has(action), `演了一个演不了的动作：${action}`)
  }
  assert.ok(played.every((a) => a === 'idle' || a === 'walk'), `不该出现清单外的动作：${played}`)
})

// ══════════════════════════════════════════════════════════════════════
// 别名与归一化
// ══════════════════════════════════════════════════════════════════════

test('别名：渲染层只有 run 时，walk 也算有帧可播', () => {
  const caps = { actions: ['idle', 'run'] }
  const r = resolveAction('walk', caps)
  assert.equal(r.supported, true)
  assert.equal(r.reason, 'alias')
  assert.equal(r.action, 'walk', '动作名不变 —— 具体用哪套姿势是渲染层的事')
  assert.equal(ACTION_ALIASES.run, 'walk')
})

test('名字归一化：像素帧表名（idle_down）能对上 brain 动作名', () => {
  assert.equal(normalizeName('idle_down'), 'idle')
  assert.equal(normalizeName('walk_down'), 'walk')
  assert.equal(normalizeName('attack_down'), 'attack')
  assert.equal(normalizeName('hurt_down'), 'hurt')
  assert.equal(normalizeName('walk_down_left'), 'walk')
  assert.equal(normalizeName('  IDLE  '), 'idle')
  assert.equal(normalizeName(''), '')
  assert.equal(normalizeName(null), '')
  assert.equal(normalizeName(42), '')
})

test('能力清单归一化：去重、剥后缀，保留清单顺序', () => {
  const caps = normalizeCapabilities({
    actions: ['walk_down', 'idle_down', 'walk'],
    expressions: ['happy', 'happy'],
    visemes: [],
  })
  assert.deepEqual(caps.actions, ['walk', 'idle'], '顺序保留 —— 第一个就是默认项')
  assert.deepEqual(caps.expressions, ['happy'])
  assert.deepEqual(caps.visemes, [])
  assert.deepEqual(normalizeCapabilities(undefined).actions, [])
  assert.deepEqual(CAPABILITY_KINDS, ['actions', 'expressions', 'visemes'])
})

// ══════════════════════════════════════════════════════════════════════
// 表情与口型
// ══════════════════════════════════════════════════════════════════════

test('表情和口型：对得上就对上，对不上退回清单里的第一个', () => {
  const caps = { expressions: ['neutral', 'happy'], visemes: ['closed'] }

  const happy = resolveExpression('happy', caps)
  assert.equal(happy.supported, true)
  assert.equal(happy.name, 'happy')
  assert.equal(happy.kind, 'expressions')

  const angry = resolveExpression('angry', caps)
  assert.equal(angry.supported, false)
  assert.equal(angry.name, 'neutral', '退回清单里的第一个（渲染层自己的默认值）')

  const viseme = resolveViseme('open', caps)
  assert.equal(viseme.name, 'closed')
  assert.equal(viseme.supported, false)

  const none = resolveViseme('open', { visemes: [] })
  assert.equal(none.name, null, '一个都没有就只能没有')
  assert.equal(none.reason, 'no-manifest')

  assert.equal(resolveCapability('expressions', 'happy', caps).name, 'happy')
})

// ══════════════════════════════════════════════════════════════════════
// 确定性
// ══════════════════════════════════════════════════════════════════════

test('确定性：同样的清单给出同样的结论', () => {
  const caps = capsWithout('wave', 'cheer')
  assert.deepEqual(resolveAll(caps), resolveAll(caps))
  assert.deepEqual(moodActionMap(caps), moodActionMap(caps))
  assert.deepEqual(capabilityReport(caps), capabilityReport(caps))
})

test('capabilityReport 报得出缺了什么', () => {
  const report = capabilityReport({ actions: ['idle', 'walk'] })
  assert.deepEqual(report.actions, ['idle', 'walk'])
  assert.deepEqual(report.supported, ['idle', 'walk'])
  assert.ok(report.missing.includes('wave'))
  assert.ok(!report.missing.includes('idle'), 'idle 不算缺')
  assert.deepEqual(report.moodActions.excited, 'idle')
})
