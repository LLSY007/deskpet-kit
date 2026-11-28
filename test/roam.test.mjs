// 自主漫游测试：假时钟 + 固定种子，脱离 DOM / Electron 独立跑。
//
// 这个模块最容易静默出错的地方：
//   - 落点/移动越界（桌宠飞出屏幕或钻进屏幕外）
//   - 撞到左右边之后朝向不翻转，或者贴着墙原地磨
//   - 撞到上下边之后不换落点，硬顶着走
//   - 随机源没注入 ⇒ 同一个种子跑两次轨迹不一样（没法复现 = 没法调试）
//   - 速度瞬间跳变（瞬移）或者一直匀速直���（不像在溜达）
//   - 避让区域形同虚设：落点还是挑在别的窗口上
//   - liveliness=0 还动 / pause() 之后还动
//   - 长时间跑下来状态机卡死，或者偷偷跑到 bounds 外面
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createRoamer,
  resolveEdgeCrossing,
  computeRegion,
  mulberry32,
  ROAM_STATE,
  ROAM_FACING,
  ROAM_STRATEGY,
  DEFAULT_ROAM_PARAMS,
} from '../src/core/roam/roam.js'

const BOUNDS = { x: 0, y: 0, width: 1440, height: 900 }
const SIZE = { width: 260, height: 300 }
const DT = 33

/**
 * 造一个漫游器：给种子就能复现。
 * 默认把待命时间压短（不然默认参数下它大部分时间在发呆，测不到"走"）。
 */
function makeRoamer(overrides = {}) {
  const { params, ...rest } = overrides
  return createRoamer({
    bounds: BOUNDS,
    size: SIZE,
    seed: 12345,
    liveliness: 0.8,
    ...rest,
    params: { idleMinMs: 200, idleMaxMs: 600, wanderChance: 1, ...(params || {}) },
  })
}

/** 跑 n 拍，返回每拍之后的快照。 */
function run(roam, ticks, dt = DT) {
  const out = []
  for (let i = 0; i < ticks; i++) out.push(roam.tick(dt))
  return out
}

/** 位置是否在 region 内。 */
function inside(snap, snap2) {
  const r = snap2.region
  return (
    snap.position.x >= r.minX - 1e-6 &&
    snap.position.x <= r.maxX + 1e-6 &&
    snap.position.y >= r.minY - 1e-6 &&
    snap.position.y <= r.maxY + 1e-6
  )
}

// ── 纯几何 ──────────────────────────────────────────────────────

test('resolveEdgeCrossing：夹回区域并报告撞到哪条边', () => {
  const region = { minX: 0, minY: 0, maxX: 100, maxY: 50 }
  const left = resolveEdgeCrossing({ x: 50, y: 25 }, { x: -30, y: 25 }, region)
  assert.equal(left.x, 0)
  assert.equal(left.hitLeft, true)
  assert.equal(left.hit, 'left')

  const right = resolveEdgeCrossing({ x: 50, y: 25 }, { x: 400, y: 25 }, region)
  assert.equal(right.x, 100)
  assert.equal(right.hitRight, true)

  const top = resolveEdgeCrossing({ x: 50, y: 25 }, { x: 50, y: -9 }, region)
  assert.equal(top.y, 0)
  assert.equal(top.hitTop, true)

  const bottom = resolveEdgeCrossing({ x: 50, y: 25 }, { x: 50, y: 99 }, region)
  assert.equal(bottom.y, 50)
  assert.equal(bottom.hitBottom, true)

  const none = resolveEdgeCrossing({ x: 10, y: 10 }, { x: 20, y: 20 }, region)
  assert.equal(none.hit, null)
  assert.equal(none.outside, false)
})

test('computeRegion：留出边缘空当，并按窗口尺寸收缩', () => {
  const region = computeRegion(BOUNDS, SIZE, 16)
  assert.equal(region.minX, 16)
  assert.equal(region.minY, 16)
  assert.equal(region.maxX, BOUNDS.width - SIZE.width - 16)
  assert.equal(region.maxY, BOUNDS.height - SIZE.height - 16)
})

test('mulberry32：同一个种子 → 同一串随机数', () => {
  const a = mulberry32(42)
  const b = mulberry32(42)
  const c = mulberry32(43)
  const seqA = Array.from({ length: 8 }, a)
  const seqB = Array.from({ length: 8 }, b)
  const seqC = Array.from({ length: 8 }, c)
  assert.deepEqual(seqA, seqB)
  assert.notDeepEqual(seqA, seqC)
  for (const v of seqA) assert.ok(v >= 0 && v < 1, '随机数要落在 [0,1)')
})

// ── 边界：不越界 ────────────────────────────────────────────────

test('长时间模拟：位置和落点始终在可活动区域内', () => {
  const roam = makeRoamer()
  let snap = roam.snapshot()
  for (let i = 0; i < 4000; i++) {
    snap = roam.tick(DT)
    assert.ok(inside(snap, snap), `第 ${i} 拍跑出区域：${JSON.stringify(snap.position)}`)
    if (snap.target) {
      assert.ok(
        snap.target.x >= snap.region.minX - 1e-6 &&
          snap.target.x <= snap.region.maxX + 1e-6 &&
          snap.target.y >= snap.region.minY - 1e-6 &&
          snap.target.y <= snap.region.maxY + 1e-6,
        `落点跑到区域外：${JSON.stringify(snap.target)}`,
      )
    }
  }
})

test('撞到左右边：位置被夹住，朝向翻转，不越界', () => {
  // 窄走廊 + 落点在左边界外 ⇒ 必定撞左边界
  const roam = createRoamer({
    bounds: { x: 0, y: 0, width: 400, height: 400 },
    size: { width: 200, height: 100 },
    seed: 99,
    liveliness: 1,
    params: {
      peekChance: 0,
      wanderChance: 1,
      idleMinMs: 10,
      idleMaxMs: 20,
      stepJitterChance: 1,
      stepJitterRatio: 0.8,
      wanderRate: 2.4,
      decelTimeMs: 0,
      accelTimeMs: 0,
      minTravelDistance: 10,
      edgeMargin: 0,
    },
  })
  roam.setStrategy(ROAM_STRATEGY.SEEK)
  roam.setSeekTarget({ x: -500, y: 100 })
  run(roam, 400)
  const snap = roam.snapshot()
  assert.ok(snap.position.x >= snap.region.minX - 1e-6, '不许跑到左边界外')
  const left = roam.events.filter((e) => e.type === 'bounce' && e.edge === 'left')
  assert.ok(left.length >= 1, '应该撞到过左边界')
  assert.equal(left[0].facing, ROAM_FACING.RIGHT, '撞左墙时要掉头朝右')
})

test('撞到上下边：换个落点，不硬顶着走', () => {
  const roam = createRoamer({
    bounds: { x: 0, y: 0, width: 600, height: 400 },
    size: { width: 100, height: 100 },
    seed: 5,
    liveliness: 1,
    params: { peekChance: 0, wanderChance: 1, idleMinMs: 10, idleMaxMs: 20, edgeMargin: 0 },
  })
  roam.setStrategy(ROAM_STRATEGY.SEEK)
  roam.setSeekTarget({ x: 300, y: -400 })
  run(roam, 400)
  const snap = roam.snapshot()
  assert.ok(snap.position.y >= snap.region.minY - 1e-6, '不许跑到上边界外')
  const bounceEvents = roam.events.filter((e) => e.type === 'bounce')
  for (const e of bounceEvents) {
    assert.ok(['left', 'right', 'top', 'bottom'].includes(e.edge))
    if (e.edge === 'top' || e.edge === 'bottom') assert.equal(e.newTarget, true, '上下边撞了要换落点')
  }
})

// ── 区域避让 ────────────────────────────────────────────────────

test('区域避让：不落在别的窗口矩形里', () => {
  const block = { x: 400, y: 200, width: 300, height: 250 }
  const roam = makeRoamer({
    avoidRegions: [block],
    params: { peekChance: 0, obstaclePadding: 0, minTravelDistance: 30 },
  })
  const inBlock = (p) =>
    p.x >= block.x && p.x <= block.x + block.width && p.y >= block.y && p.y <= block.y + block.height
  let snap = roam.snapshot()
  for (let i = 0; i < 3000; i++) {
    snap = roam.tick(DT)
    assert.ok(!inBlock(snap.position), `第 ${i} 拍钻进别的窗口：${JSON.stringify(snap.position)}`)
    if (snap.target) {
      assert.ok(!inBlock(snap.target), `落点挑在别人的窗口上：${JSON.stringify(snap.target)}`)
    }
  }
})

test('区域避让：矩形里塞障碍后，落点避开它', () => {
  const block = { x: 0, y: 0, width: 1440, height: 900 }
  const roam = makeRoamer({
    avoidRegions: [block],
    params: { peekChance: 0 },
  })
  // 整屏都是障碍 ⇒ 找不到干净落点，但落点仍必须落在区域内（不能崩）
  const snap = roam.tick(DT)
  assert.ok(inside(snap, snap))
})

// ── 确定性 ──────────────────────────────────────────────────────

test('同一个种子跑两次：轨迹完全一致', () => {
  const a = makeRoamer({ seed: 2024 })
  const b = makeRoamer({ seed: 2024 })
  const sa = run(a, 1500)
  const sb = run(b, 1500)
  for (let i = 0; i < sa.length; i++) {
    assert.equal(sa[i].position.x, sb[i].position.x, `第 ${i} 拍 x 不一致`)
    assert.equal(sa[i].position.y, sb[i].position.y, `第 ${i} 拍 y 不一致`)
    assert.equal(sa[i].state, sb[i].state, `第 ${i} 拍状态不一致`)
  }
  const evA = a.events.map((e) => `${e.type}:${e.edge ?? ''}`).join('|')
  const evB = b.events.map((e) => `${e.type}:${e.edge ?? ''}`).join('|')
  assert.equal(evA, evB, '事件流水也要一致')
})

test('不同的种子：轨迹不一样（随机源真的在起作用）', () => {
  const a = makeRoamer({ seed: 1 })
  const b = makeRoamer({ seed: 2 })
  const sa = run(a, 800)
  const sb = run(b, 800)
  const same = sa.every((s, i) => s.position.x === sb[i].position.x && s.position.y === sb[i].position.y)
  assert.equal(same, false, '两个种子不应该走出完全一样的路')
})

// ── 速度曲线：不瞬移 ────────────────────────────────────────────

test('速度有上界：单拍位移不超过 maxStepPx', () => {
  const roam = makeRoamer({ params: { maxStepPx: 48 } })
  let prev = roam.snapshot().position
  for (let i = 0; i < 2000; i++) {
    const snap = roam.tick(DT)
    const d = Math.hypot(snap.position.x - prev.x, snap.position.y - prev.y)
    assert.ok(d <= 48 + 1e-6, `第 ${i} 拍位移 ${d} 超过上限`)
    prev = snap.position
  }
})

test('起步加速：第一拍不会一上来就全速', () => {
  const roam = makeRoamer({ params: { accelTimeMs: 420 } })
  roam.setStrategy(ROAM_STRATEGY.SEEK)
  roam.setSeekTarget({ x: 1200, y: 500 })
  const cruise = DEFAULT_ROAM_PARAMS.speedPxPerSec * (0.8 + 0.4 * 0.8) * (1 + DEFAULT_ROAM_PARAMS.speedJitter / 2)
  const first = roam.tick(DT)
  assert.ok(
    first.moveSpeed <= cruise * 0.4,
    `起步就全速了：${first.moveSpeed.toFixed(1)} vs 上限 ${(cruise * 0.4).toFixed(1)}`,
  )
  // 跑一会儿之后速度上去了
  let peak = 0
  for (let i = 0; i < 60; i++) peak = Math.max(peak, roam.tick(DT).moveSpeed)
  assert.ok(peak > cruise * 0.5, `加速之后速度应该接近巡航速度，实际 ${peak.toFixed(1)}`)
})

test('速度不会跳变：相邻两拍的等效速度变化有界', () => {
  const roam = makeRoamer()
  let prev = 0
  for (let i = 0; i < 2000; i++) {
    const snap = roam.tick(DT)
    const delta = Math.abs(snap.moveSpeed - prev)
    // 每拍最多变化 40% 全速（起步/换腿时的抖动留了余量）
    assert.ok(delta < 40, `第 ${i} 拍速度突变 ${delta.toFixed(1)} px/s`)
    prev = snap.moveSpeed
  }
})

// ── 活跃度 / 暂停 ───────────────────────────────────────────────

test('liveliness=0：永远不动', () => {
  const roam = makeRoamer({ liveliness: 0, params: { idleMinMs: 1, idleMaxMs: 2, wanderChance: 1 } })
  const start = roam.snapshot().position
  for (let i = 0; i < 2000; i++) roam.tick(DT)
  const snap = roam.snapshot()
  assert.equal(snap.position.x, start.x)
  assert.equal(snap.position.y, start.y)
  assert.equal(snap.state, ROAM_STATE.IDLE)
})

test('默认参数下大部分时间在待命（主动但不烦人）', () => {
  const roam = createRoamer({
    bounds: BOUNDS,
    size: SIZE,
    seed: 3,
    liveliness: DEFAULT_ROAM_PARAMS.liveliness,
  })
  let walking = 0
  for (let i = 0; i < 3000; i++) {
    if (roam.tick(DT).state === ROAM_STATE.WALKING) walking += 1
  }
  const ratio = walking / 3000
  assert.ok(ratio < 0.35, `默认应该大部分时间待着，实际走动占比 ${(ratio * 100).toFixed(0)}%`)
})

test('pause() 之后不再移动，resume() 之后继续', () => {
  const roam = makeRoamer({ liveliness: 1 })
  roam.setStrategy(ROAM_STRATEGY.SEEK)
  roam.setSeekTarget({ x: 1200, y: 500 })
  run(roam, 10)
  roam.pause('test')
  const frozen = roam.snapshot().position
  for (let i = 0; i < 100; i++) roam.tick(DT)
  const still = roam.snapshot().position
  assert.equal(still.x, frozen.x, '暂停期间不能动')
  assert.equal(still.y, frozen.y, '暂停期间不能动')
  roam.resume('test')
  run(roam, 30)
  const after = roam.snapshot().position
  assert.notEqual(`${after.x},${after.y}`, `${still.x},${still.y}`, '恢复之后要能接着走')
})

// ── 策略 ────────────────────────────────────────────────────────

test('seek 策略：走到指定点就停', () => {
  const roam = makeRoamer({ params: { peekChance: 0 } })
  roam.setStrategy(ROAM_STRATEGY.SEEK)
  roam.setSeekTarget({ x: 900, y: 400 })
  let snap = roam.snapshot()
  for (let i = 0; i < 4000; i++) {
    snap = roam.tick(DT)
    if (!snap.target) break // 到了之后目标就被清掉了
  }
  assert.ok(
    Math.hypot(snap.position.x - 900, snap.position.y - 400) < 20,
    `没走到 seek 目标：${JSON.stringify(snap.position)}`,
  )
})

test('patrol 策略：按顺序走巡逻点', () => {
  const points = [
    { x: 300, y: 300 },
    { x: 1000, y: 300 },
    { x: 1000, y: 500 },
  ]
  const roam = makeRoamer({ params: { peekChance: 0 } })
  roam.setStrategy(ROAM_STRATEGY.PATROL)
  roam.setPatrolPoints(points)
  const visited = []
  for (let i = 0; i < 4000; i++) {
    const snap = roam.tick(DT)
    const t = snap.target
    const key = t && t.kind === 'patrol' ? `${Math.round(t.x)},${Math.round(t.y)}` : null
    if (key && visited[visited.length - 1] !== key) visited.push(key)
  }
  assert.ok(visited.length >= 3, `巡逻点应该轮着走，实际走了 ${visited.length} 次`)
  assert.equal(visited[0], '300,300')
  assert.equal(visited[1], '1000,300')
  assert.equal(visited[2], '1000,500')
})

test('探头：落点在边缘，进入 peeking 状态并面向用户', () => {
  const roam = makeRoamer({
    liveliness: 1,
    params: { peekChance: 1, peekMinMs: 500, peekMaxMs: 800, wanderChance: 1, idleMinMs: 10, idleMaxMs: 20 },
  })
  let sawPeek = false
  for (let i = 0; i < 2000; i++) {
    const snap = roam.tick(DT)
    if (snap.state === ROAM_STATE.PEEKING) {
      sawPeek = true
      assert.equal(snap.facing, ROAM_FACING.FRONT, '探头时要面向用户')
      assert.ok(snap.peekEdge === 'left' || snap.peekEdge === 'right')
      break
    }
  }
  assert.ok(sawPeek, '应该出现过探头')
})

// ── 长时间跑不崩 ────────────────────────────────────────────────

test('长时间跑：时钟不漂移，状态机不出现非法转移，也不会卡死', () => {
  const roam = makeRoamer()
  let snap = roam.snapshot()
  let stateChanges = 0
  let lastState = snap.state
  for (let i = 0; i < 6000; i++) {
    snap = roam.tick(DT)
    if (snap.state !== lastState) {
      stateChanges += 1
      lastState = snap.state
    }
  }
  assert.equal(snap.elapsed, 6000 * DT, '内部时钟要和推进的时间一致')
  assert.ok(stateChanges >= 5, `状态机几乎没动（${stateChanges} 次切换），多半卡死了`)
  const illegal = roam.events.filter((e) => e.type === 'illegal-transition')
  assert.equal(illegal.length, 0, `出现了非法状态转移：${JSON.stringify(illegal.slice(0, 3))}`)
  assert.ok(inside(snap, snap), '最后位置仍在区域内')
})

test('长时间跑：覆盖到桌面上的多个位置（真的在到处走）', () => {
  // 把待命时间压短，让它一直在溜达（测的是"走"，不是"多安静"）
  const roam = makeRoamer({
    liveliness: 1,
    params: { idleMinMs: 200, idleMaxMs: 600, wanderChance: 1, peekChance: 0.2 },
  })
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < 4000; i++) {
    const snap = roam.tick(DT)
    minX = Math.min(minX, snap.position.x)
    maxX = Math.max(maxX, snap.position.x)
    minY = Math.min(minY, snap.position.y)
    maxY = Math.max(maxY, snap.position.y)
  }
  assert.ok(maxX - minX > 200, `横向活动范围太小：${(maxX - minX).toFixed(0)}px`)
  assert.ok(maxY - minY > 200, `纵向活动范围太小：${(maxY - minY).toFixed(0)}px`)
})
