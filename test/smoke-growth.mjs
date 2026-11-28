// 关系成长曲线：纯函数单测 + 三个路由端到端。
//   纯函数：snapshotOf / pushSnapshot / computeMilestones / renderGrowth
//   路由：  GET  /deskpet/growth         曲线+里程碑（只读）
//           POST /deskpet/reminisce/now  手动回想（不调模型，没货就 {ok:false}）
// 不碰网络、不碰真实盘：路由测试用 makeMemoryDisk 预置快照模拟"重启后"。
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'
import { snapshotOf, pushSnapshot, computeMilestones, renderGrowth } from '../src/core/growth.js'

async function main() {
  // ═══════════════ 纯函数单测 ═══════════════
  // snapshotOf
  const s1 = snapshotOf({ date: '2026-11-01', connection: 0.4, stats: { turns: 3, memories: 2, userMessages: 5, firstAt: 100, lastAt: 200 } })
  eq('snapshotOf 日期', s1.date, '2026-11-01')
  eq('snapshotOf connection 夹到 [0,1]', s1.connection, 0.4)
  eq('snapshotOf turns', s1.turns, 3)
  eq('snapshotOf at 取 lastAt', s1.at, 200)
  eq('snapshotOf 越界 connection 夹 1', snapshotOf({ date: 'x', connection: 9 }).connection, 1)

  // pushSnapshot：追加 / 同日期替换 / 升序 / 上限 365 / 不改入参
  let list = []
  list = pushSnapshot(list, snapshotOf({ date: '2026-11-02', connection: 0.2, stats: { userMessages: 1 } }))
  list = pushSnapshot(list, snapshotOf({ date: '2026-11-01', connection: 0.4, stats: { userMessages: 2 } }))
  eq('pushSnapshot 升序', list.map((s) => s.date), ['2026-11-01', '2026-11-02'])
  const before = list.length
  list = pushSnapshot(list, snapshotOf({ date: '2026-11-01', connection: 0.9, stats: { userMessages: 8 } }))
  eq('pushSnapshot 同日期替换不增条数', list.length, before)
  eq('pushSnapshot 替换保留最后一次', list[0].connection, 0.9)
  const frozen = [...list]
  pushSnapshot(list, snapshotOf({ date: '2026-11-03', connection: 0.1, stats: {} }))
  eq('pushSnapshot 不改入参', list.length, frozen.length)

  // computeMilestones：first-chat / first-reach-out / days-30 / memories-100 / 空返回 []
  const snaps = [
    snapshotOf({ date: '2026-09-01', connection: 0.3, stats: { userMessages: 4, turns: 1 } }),
    snapshotOf({ date: '2026-10-01', connection: 0.6, stats: { userMessages: 10, turns: 5 } }),
  ]
  const ms = computeMilestones({
    snapshots: snaps,
    today: { key: '2026-10-05', turns: 2, userMessages: 0 },
    memCount: 150,
    meta: { firstReachOutAt: 1750000000000 },
  })
  ok('first-chat 存在', ms.some((m) => m.id === 'first-chat'))
  ok('first-reach-out 存在', ms.some((m) => m.id === 'first-reach-out'))
  ok('days-30 存在（09-01→10-05 满 30）', ms.some((m) => m.id === 'days-30'))
  ok('memories-100 存在', ms.some((m) => m.id === 'memories-100'))
  const fc = ms.find((m) => m.id === 'first-chat')
  ok('first-chat 日期是第一天有活动', fc.at === '2026-09-01', `at=${fc.at}`)
  eq('空数据返回空里程碑', computeMilestones({}), [])

  // renderGrowth
  const rg = renderGrowth(snaps, ms)
  eq('renderGrowth days', rg.days, 2)
  eq('renderGrowth curve 映射', rg.curve.map((c) => c.date), ['2026-09-01', '2026-10-01'])
  ok('renderGrowth latest 是最后一条', rg.latest.date === '2026-10-01')
  ok('renderGrowth first 是第一条', rg.first.date === '2026-09-01')
  eq('renderGrowth milestones 透传', rg.milestones, ms)

  // ═══════════════ 路由端到端 ═══════════════
  const { apply } = await import('../index.js')
  const disk = makeMemoryDisk()
  const domain = disk
  // 预置 meta.state：一条快照 + firstReachOutAt，模拟"重启后有成长数据"
  const h = await domain.open()
  await h.table('meta').put('state', {
    growth: [
      { date: '2026-11-01', connection: 0.3, turns: 1, memories: 1, userMessages: 3, at: 100 },
    ],
    firstReachOutAt: 1750000000000,
  })

  const ctx = makeCtx({ withStorage: true, storageDomain: domain })
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 50))

  const g = await callRoute(ctx, '/deskpet/growth')
  ok('/growth 200', g.status === 200, `status=${g.status}`)
  const gbody = JSON.parse(g.body)
  ok('/growth 有 days', typeof gbody.days === 'number')
  ok('/growth 有 curve', Array.isArray(gbody.curve))
  ok('/growth 有 first-chat 里程碑', gbody.milestones.some((m) => m.id === 'first-chat'))
  ok('/growth 有 first-reach-out 里程碑（meta 里有）', gbody.milestones.some((m) => m.id === 'first-reach-out'))

  // 只读：POST /growth 应 404
  const gpost = await callRoute(ctx, '/deskpet/growth', { method: 'POST', body: {} })
  ok('POST /growth 不提供（404）', gpost.status === 404, `status=${gpost.status}`)

  // 手动回想：空记忆 → 没货
  const rm = await callRoute(ctx, '/deskpet/reminisce/now', { method: 'POST', body: {} })
  ok('/reminisce/now 200', rm.status === 200, `status=${rm.status}`)
  const rmbody = JSON.parse(rm.body)
  ok('/reminisce/now 空记忆返回 ok:false', rmbody.ok === false, JSON.stringify(rmbody))

  summary('smoke-growth')
}
main().catch((e) => { console.error(e); process.exit(1) })
