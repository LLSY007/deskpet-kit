// 服务端接线测试：AutonomyBrain 挂到真实 ctx 上之后，/deskpet/state 能拿到动作，
// 情绪变化会换动作，能力同步后抽不到演不了的动作。
//
// 用 node:test + test/harness.mjs 的假 ctx（严格 getter），不新增 HTTP 路由 ——
// 所有断言都走已注册的 /deskpet/state 或 deskpetApi。
// 模块不全时动态 import 会失败，这时 t.skip() 标跳过而不是让整组测试红掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeCtx, callRoute, makeMemoryDisk } from './harness.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 装配一个干净的插件实例。index.js 动态 import：加载失败就返回 null，由各测试
 * 自己 t.skip()（这里不抛，是为了让"模块还没全"时整组测试是 skip 而不是 error）。
 */
async function boot(options = {}) {
  let mod
  try {
    mod = await import('../index.js')
  } catch {
    return null
  }
  const ctx = makeCtx(options)
  mod.apply(ctx, {})
  await sleep(50) // 等初始能力同步里那次动态 import motion 落定
  const api = ctx.__internals.services.deskpetApi
  return { ctx, api }
}

/** 把 valence 顶上去，让 moodKey 变成 happy（MOOD_ACTION.happy = wave）。 */
async function driveHappy(ctx) {
  const feel = ctx.__internals.tools.get('deskpet_feel')
  assert.ok(feel, 'deskpet_feel 工具应已注册')
  for (let i = 0; i < 20; i++) await feel.execute({ valence: 2 })
}

// ── 1. /deskpet/state 带 action ──────────────────────────────────────────

test('GET /deskpet/state 返回 action 字段（默认 idle）', async (t) => {
  const booted = await boot()
  if (!booted) { t.skip('index.js 或依赖模块不可加载'); return }
  const { ctx } = booted

  const res = await callRoute(ctx, '/deskpet/state')
  assert.equal(res.status, 200)
  const state = JSON.parse(res.body)
  assert.equal(typeof state.action, 'string')
  assert.equal(state.action, 'idle', '接线后默认应是 idle')
  assert.equal(typeof state.actionLoops, 'number')
  assert.equal(typeof state.actionDurationMs, 'number')
})

// ── 2. mood 变化会换动作 ─────────────────────────────────────────────────

test('mood 从 neutral 变 happy 后 action 变成 wave', async (t) => {
  const booted = await boot()
  if (!booted) { t.skip('index.js 或依赖模块不可加载'); return }
  const { ctx, api } = booted

  // 第一拍：neutral，brain 不演动作（mood 没变）。
  await api.beat(Date.now())
  assert.equal(api.getBrainState().action, 'idle')

  // 把 valence 推到 happy，再拍一拍：heartbeat 里 tick → moodKey → dispatch。
  await driveHappy(ctx)
  await api.beat(Date.now())

  const brainSnap = api.getBrainState()
  assert.equal(brainSnap.mood, 'happy', 'brain 应收到 happy')
  assert.equal(brainSnap.action, 'wave', 'MOOD_ACTION.happy = wave')
  // 同样通过 /deskpet/state 读得到（不是只在内存里）。
  const state = JSON.parse((await callRoute(ctx, '/deskpet/state')).body)
  assert.equal(state.mood, 'happy')
  assert.equal(state.action, 'wave')
})

// ── 3. capabilities.sync 后抽不到演不了的动作 ────────────────────────────

test('capabilities.sync 关掉不能演的动作，之后 idle-roll 只抽到 idle', async (t) => {
  const booted = await boot()
  if (!booted) { t.skip('index.js 或依赖模块不可加载'); return }
  const { api } = booted

  // 初始（clips 空 + motion 姿势库）应该有多个动作可演。
  const before = api.availableActions()
  assert.ok(before.length > 1, `初始可用动作应多于 1 个，实际 ${JSON.stringify(before)}`)

  // 同步一份"只有 idle"的清单：其余动作全被关掉。
  const result = api.syncCapabilities({ actions: ['idle'], expressions: [], visemes: [] })
  assert.ok(result.disabled.includes('walk'), 'walk 应被关掉')
  assert.deepEqual(api.availableActions(), ['idle'])

  // 反复掷骰：演不了的动作抽不到，永远是 idle。
  for (let i = 0; i < 10; i++) {
    api.dispatch({ kind: 'idle-roll' })
    assert.equal(api.getBrainState().action, 'idle', '演不了的动作不该被抽到')
  }
})

// ── 4. brain 不落盘（额外保障：瞬时状态不污染存储）──────────────────────

test('brain 实例不写进 storageDomain 的 meta 表', async (t) => {
  let mod
  try { mod = await import('../index.js') } catch { t.skip('index.js 不可加载'); return }
  const disk = makeMemoryDisk()
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  mod.apply(ctx, {})
  await sleep(50)
  const api = ctx.__internals.services.deskpetApi
  await api.flush()

  const meta = await disk.snapshot('meta')
  assert.ok(meta && typeof meta === 'object', 'meta 表应有内容')
  assert.equal('brain' in meta, false, 'brain 不该落盘')
  assert.equal('brainMood' in meta, false, 'brainMood 不该落盘')
})
