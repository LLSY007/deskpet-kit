// 自主行为引擎测试：假时钟 + 固定随机序列，脱离 DOM 与服务端独立跑。
//
// 这个引擎最容易静默出错的地方：
//   - 掷骰间隔跑到配置窗口外面（动作越长越跑越远）
//   - pickWeighted 在边界 roll 上落到错的项 / 空池 / 全 0 权重时崩
//   - liveliness=0 还掷得出动作（上游就是这么写的）
//   - 暂时演不了的行为照样被选中（姿势库还没落地时会演成空气）
//   - 一次性反应结束不回 idle / 回到 idle 后不再掷骰（桌宠变雕像）
//   - dispose() 之后定时器还在（插件卸载后回调泄漏）
//   - 同样的输入给出不一样的行为序列（不可复现 = 没法调试）
import { ok, eq, summary } from './harness.mjs'
import {
  AutonomyBrain,
  pickWeighted,
  pickWeightedWhere,
  IDLE_POOL,
  ACTIONS,
  DEFAULT_CONFIG,
  ACTION_DURATION_MS,
  MOOD_ACTION,
} from '../src/core/autonomy/index.js'

// ── 假时钟：手动推进，不依赖真实时间 ──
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
    /** 还挂着几个定时器。 */
    pending: () => timers.size,
    /** 推进 ms 毫秒，把到点的定时器按时间顺序烧掉。 */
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
  const fn = () => {
    const v = values[i % values.length]
    i += 1
    return v
  }
  fn.count = () => i
  return fn
}

/** 确定性的伪随机（分布测试用；同种子 → 同序列）。 */
function mulberry32(seed) {
  let a = seed >>> 0
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 跑满 count 次掷骰，返回每次命中的动作名。 */
function collectRolls(brain, clock, count) {
  const seen = []
  const off = brain.subscribe((s) => {
    if (s.behaviour) seen.push(s.action)
  })
  let guard = 0
  while (seen.length < count && guard < count * 20) {
    clock.advance(60000)
    guard += 1
  }
  off()
  return seen
}

// ══════════════════════════════════════════════════════════════════════
// 1. pickWeighted：边界、空池、全 0 权重
// ══════════════════════════════════════════════════════════════════════
const POOL = [
  { action: 'a', weight: 30, loops: 1 },
  { action: 'b', weight: 12, loops: 1 },
  { action: 'c', weight: 8, loops: 1 },
]

eq('pickWeighted：空池返回 undefined', pickWeighted([], 0.5), undefined)
eq('pickWeighted：权重全 0 返回 undefined', pickWeighted([{ action: 'x', weight: 0 }], 0.5), undefined)
eq('pickWeighted：roll=0 落在第一项', pickWeighted(POOL, 0).action, 'a')
eq('pickWeighted：roll=0.59 仍在第一项', pickWeighted(POOL, 0.59).action, 'a')
eq('pickWeighted：roll=0.60 越界到第二项', pickWeighted(POOL, 0.6).action, 'b')
eq('pickWeighted：roll=0.84 落在第三项', pickWeighted(POOL, 0.84).action, 'c')
eq('pickWeighted：roll=0.999 落在第三项', pickWeighted(POOL, 0.999).action, 'c')
eq('pickWeighted：权重 0 的项不会被选中',
  pickWeighted([{ action: 'zero', weight: 0 }, { action: 'live', weight: 5 }], 0).action, 'live')
eq('pickWeightedWhere：跳过不满足条件的项',
  pickWeightedWhere(POOL, 0, (b) => b.action !== 'a').action, 'b')
eq('pickWeightedWhere：全被过滤时返回 undefined',
  pickWeightedWhere(POOL, 0.5, () => false), undefined)

// ══════════════════════════════════════════════════════════════════════
// 2. 行为池本身：动作名合法、权重为"主动但不烦人"、姿势未落地要标掉
// ══════════════════════════════════════════════════════════════════════
const poolActions = IDLE_POOL.map((b) => b.action)
eq('行为池没有重复动作', new Set(poolActions).size, poolActions.length)
ok('行为池的动作都在 ACTIONS 清单里', poolActions.every((a) => ACTIONS.includes(a)))
ok('行为池不含 attack（被点才用，不该自己打自己）', !poolActions.includes('attack'))
ok('idle 是权重最高的一项',
  IDLE_POOL.reduce((best, b) => (b.weight > best.weight ? b : best)).action === 'idle')
ok('idle 权重 ≥ 非 idle 权重总和的一半（大多数时候它就是站着）',
  IDLE_POOL.filter((b) => b.action === 'idle')[0].weight * 2 >=
  IDLE_POOL.filter((b) => b.action !== 'idle').reduce((s, b) => s + b.weight, 0))
ok('姿势库未落地的动作标了 available:false',
  ['wave', 'point', 'cheer', 'sleep', 'tired', 'sit'].every(
    (a) => IDLE_POOL.find((b) => b.action === a)?.available === false))
ok('已有像素帧的动作标了 available:true',
  ['idle', 'look', 'walk', 'hurt'].every(
    (a) => IDLE_POOL.find((b) => b.action === a)?.available === true))
ok('所有行为的 say 都是 null（台词归主动性内核）',
  IDLE_POOL.every((b) => b.say === null))

// ══════════════════════════════════════════════════════════════════════
// 3. 空闲时按时掷骰，间隔落在 idleMinMs..idleMaxMs 之间
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain(
    { idleMinMs: 12000, idleMaxMs: 45000, liveliness: 0.5 },
    clock,
    mulberry32(2024),
  )
  const stamps = []
  brain.subscribe(() => stamps.push(clock.now()))
  clock.advance(600000) // 10 分钟

  ok('十分钟里掷骰了至少 5 次', stamps.length >= 5, `实际 ${stamps.length}`)
  // 第一次掷骰不会早于 idleMinMs；之后每一次的**间隔**都必须落在窗口里。
  // （间隔而不是绝对时刻 —— 时刻会一直往后走，窗口说的是"多久动一次"。）
  let inRange = stamps.length > 1 && stamps[0] >= 12000 && stamps[0] <= 45000
  for (let i = 1; i < stamps.length; i++) {
    const gap = stamps[i] - stamps[i - 1]
    if (gap < 12000 || gap > 45000) inRange = false
  }
  ok('掷骰间隔落在 idleMinMs..idleMaxMs 之间', inRange)
  brain.dispose()
}

// ══════════════════════════════════════════════════════════════════════
// 4. liveliness：0 → 只站着；1 → idle 占比明显下降
// ══════════════════════════════════════════════════════════════════════
{
  const zeroClock = makeFakeClock()
  const zero = new AutonomyBrain(
    { liveliness: 0, idleMinMs: 1000, idleMaxMs: 60000 },
    zeroClock,
    mulberry32(99),
  )
  const zeroRolls = collectRolls(zero, zeroClock, 400)
  ok('liveliness=0 时掷骰过', zeroRolls.length >= 400, `实际 ${zeroRolls.length}`)
  ok('liveliness=0 时只会选到 idle', zeroRolls.every((a) => a === 'idle'))
  zero.dispose()

  const oneClock = makeFakeClock()
  const one = new AutonomyBrain(
    { liveliness: 1, idleMinMs: 1000, idleMaxMs: 60000 },
    oneClock,
    mulberry32(99),
  )
  for (const a of ACTIONS) one.setAvailable(a, true) // 姿势全落地时才看全池分布
  const oneRolls = collectRolls(one, oneClock, 1000)
  ok('liveliness=1 时掷骰过', oneRolls.length >= 1000, `实际 ${oneRolls.length}`)
  const idleCount = oneRolls.filter((a) => a === 'idle').length
  const share = idleCount / oneRolls.length
  ok('liveliness=1 时 idle 占比明显下降（< 45%）', share < 0.45, `实际 ${(share * 100).toFixed(1)}%`)
  ok('liveliness=1 时 idle 仍然占多数动作的一部分（> 5%）', share > 0.05, `实际 ${(share * 100).toFixed(1)}%`)
  ok('liveliness=1 时出现了不止一种动作',
    new Set(oneRolls.filter((a) => a !== 'idle')).size >= 2)
  one.dispose()
}

// ══════════════════════════════════════════════════════════════════════
// 5. 暂时演不了的行为被跳过
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain(
    { liveliness: 1, idleMinMs: 1000, idleMaxMs: 60000 },
    clock,
    mulberry32(7),
  )
  // 默认池里 wave/point/cheer/sleep/tired/sit 就是 available:false
  const rolls = collectRolls(brain, clock, 600)
  const forbidden = ['wave', 'point', 'cheer', 'sleep', 'tired', 'sit']
  ok('未落地的姿势一次都没被选中',
    rolls.every((a) => !forbidden.includes(a)),
    `选中过 ${[...new Set(rolls)].filter((a) => forbidden.includes(a)).join(',')}`)

  // 显式关掉一个本来能演的动作（walk），它也必须消失
  brain.setAvailable('walk', false)
  const rolls2 = collectRolls(brain, clock, 400)
  ok('显式标成不可用的行为不会被选中', !rolls2.includes('walk'))
  ok('标成不可用之后 idle 依然能演', rolls2.includes('idle'))

  brain.setAvailable('walk', true)
  const rolls3 = collectRolls(brain, clock, 600)
  ok('放回来之后又能被选中', rolls3.includes('walk'))
  brain.dispose()
}

// ══════════════════════════════════════════════════════════════════════
// 6. 被点一下：一次性反应 → 自动回 idle → 恢复掷骰
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain(
    { reactMs: 1500, idleMinMs: 10000, idleMaxMs: 20000 },
    clock,
    fixedRandom([0]),
  )
  eq('构造后就排上了掷骰', clock.pending(), 1)

  brain.dispatch({ kind: 'poked' })
  eq('被点后进入 reacting 模式', brain.snapshot().mode, 'reacting')
  eq('被点的反应动作是 attack', brain.snapshot().action, 'attack')
  eq('反应期间只有一个定时器（释放计时器）', clock.pending(), 1)

  clock.advance(1499)
  eq('反应还没结束', brain.snapshot().mode, 'reacting')
  clock.advance(2)
  eq('反应结束后自动回到 idle', brain.snapshot().mode, 'idle')
  eq('回到 idle 后恢复了掷骰', clock.pending(), 1)

  // 回到 idle 之后确实能继续掷骰
  const before = brain.snapshot().revision
  clock.advance(25000)
  ok('回到 idle 后真的又掷了一次骰', brain.snapshot().revision > before)
  brain.dispose()
}

// ══════════════════════════════════════════════════════════════════════
// 7. 情绪变化：记状态 + 防抖（情绪抖一下就演一个动作会非常烦人）
//    情绪动作演不了时**退化成 idle**，不演错的姿势。
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain({ moodDebounceMs: 30000, reactMs: 1000 }, clock, fixedRandom([0]))
  brain.dispatch({ kind: 'mood-changed', mood: 'hurt' })
  eq('情绪 hurt 被记住了', brain.snapshot().mood, 'hurt')
  eq('情绪 hurt 播 hurt 动作', brain.snapshot().action, 'hurt')
  eq('情绪反应是一次性模式', brain.snapshot().mode, 'reacting')

  clock.advance(2000)
  eq('情绪反应结束后回到 idle', brain.snapshot().mode, 'idle')

  // 30 秒内的第二次情绪变化：只记状态，不演
  brain.dispatch({ kind: 'mood-changed', mood: 'happy' })
  eq('情绪被防抖挡住时仍然记录新情绪', brain.snapshot().mood, 'happy')
  eq('被防抖挡住时不产生动作', brain.snapshot().action, 'idle')

  // 过了防抖窗口就能演
  clock.advance(31000)
  const beforeExcited = brain.snapshot().revision
  brain.dispatch({ kind: 'mood-changed', mood: 'excited' })
  eq('过了防抖窗口情绪会演出来', brain.snapshot().revision > beforeExcited, true)
  eq('情绪变了就进入反应模式', brain.snapshot().mode, 'reacting')
  ok('cheer 演不了时退化成 idle，不演错的姿势',
    brain.snapshot().action !== MOOD_ACTION.excited && brain.snapshot().action === 'idle',
    `实际 ${brain.snapshot().action}`)

  // 姿势库落地后同一个情绪就有真正的动作了
  brain.setAvailable('sit', true)
  clock.advance(2000) // 让上一次反应放手
  clock.advance(31000) // 过了防抖窗口
  brain.dispatch({ kind: 'mood-changed', mood: 'down' })
  eq('姿势落地后情绪动作不再退化', brain.snapshot().action, 'sit')
  brain.dispose()
}

// ══════════════════════════════════════════════════════════════════════
// 8. 回答完成 → 庆祝 → 自动回 idle；多步回合要防抖
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain({ celebrateMs: 2000, answerDebounceMs: 6000 }, clock, fixedRandom([0]))
  brain.dispatch({ kind: 'answer-finished' })
  eq('回答完成进入 celebrating', brain.snapshot().mode, 'celebrating')
  eq('cheer 演不了时庆祝动作退化成 idle', brain.snapshot().action, 'idle')
  clock.advance(2100)
  eq('庆祝结束后回到 idle', brain.snapshot().mode, 'idle')

  // 多步回合会每步都"完成" —— 6 秒内不重复庆祝
  brain.dispatch({ kind: 'answer-finished' })
  eq('6 秒内的第二次回答完成被防抖挡住', brain.snapshot().mode, 'idle')

  // 过了防抖窗口，而且 cheer 已经能演了
  brain.setAvailable('cheer', true)
  clock.advance(6000)
  brain.dispatch({ kind: 'answer-finished' })
  eq('过了防抖窗口又能庆祝', brain.snapshot().mode, 'celebrating')
  eq('庆祝动作是 cheer', brain.snapshot().action, 'cheer')
  brain.dispose()
}

// ══════════════════════════════════════════════════════════════════════
// 9. dispose()：不留任何定时器
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain({}, clock, fixedRandom([0.5]))
  ok('构造后有定时器', clock.pending() === 1)
  brain.dispatch({ kind: 'poked' })
  ok('反应期间有定时器', clock.pending() === 1)
  brain.dispose()
  eq('dispose 之后没有残留定时器', clock.pending(), 0)

  const revision = brain.snapshot().revision
  clock.advance(120000)
  eq('dispose 之后不会再有任何回调', brain.snapshot().revision, revision)
}

// ══════════════════════════════════════════════════════════════════════
// 10. 确定性：同一 random 序列 + 同一假时钟 → 完全相同的行为序列
// ══════════════════════════════════════════════════════════════════════
function runScenario() {
  const clock = makeFakeClock()
  const random = fixedRandom([0.1, 0.9, 0.35, 0.62, 0.05, 0.77, 0.5, 0.22, 0.88, 0.41])
  const brain = new AutonomyBrain(
    { idleMinMs: 1000, idleMaxMs: 5000, reactMs: 800, celebrateMs: 900 },
    clock,
    random,
  )
  const log = []
  brain.subscribe((s) => log.push(`${s.revision}|${s.mode}|${s.action}|${s.durationMs}|${s.facing}`))
  const moods = ['happy', 'hurt', 'tired', 'excited', 'down']
  for (let i = 0; i < 12; i++) {
    clock.advance(4000)
    if (i % 3 === 0) brain.dispatch({ kind: 'poked' })
    if (i % 4 === 1) brain.dispatch({ kind: 'mood-changed', mood: moods[i % moods.length] })
    if (i % 5 === 2) brain.dispatch({ kind: 'answer-finished' })
  }
  brain.dispose()
  return log
}
const runA = runScenario()
const runB = runScenario()
ok('场景确实产生了行为序列', runA.length > 5, `实际 ${runA.length} 条`)
eq('同一 random 序列 + 同一假时钟 → 两次运行完全一致', runA, runB)

// ══════════════════════════════════════════════════════════════════════
// 11. 快照结构：接线方要能直接用
// ══════════════════════════════════════════════════════════════════════
{
  const clock = makeFakeClock()
  const brain = new AutonomyBrain({ liveliness: 1, idleMinMs: 1000, idleMaxMs: 60000 }, clock, mulberry32(5))
  const keys = Object.keys(brain.snapshot()).sort()
  eq('快照字段齐全', keys, [
    'action', 'behaviour', 'durationMs', 'facing', 'loops', 'mode', 'mood', 'revision', 'text',
  ])
  eq('初始动作是 idle', brain.snapshot().action, 'idle')
  eq('初始模式是 idle', brain.snapshot().mode, 'idle')
  ok('动作时长表覆盖了所有动作', ACTIONS.every((a) => typeof ACTION_DURATION_MS[a] === 'number'))
  ok('默认配置项齐全',
    ['idleMinMs', 'idleMaxMs', 'liveliness', 'celebrateMs', 'reactMs', 'moodDebounceMs', 'answerDebounceMs']
      .every((k) => typeof DEFAULT_CONFIG[k] === 'number'))
  brain.dispose()
}

summary()
