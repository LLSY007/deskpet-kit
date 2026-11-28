// 日记只读路由端到端：
//   GET /deskpet/diaries           列表（newest first，含标题/情绪/统计）
//   GET /deskpet/diary.md?date=..  某天全文（Markdown）
// 用一块预置了 meta.state.diaries 的内存盘模拟"重启后有日记"。
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'
import { serialize as diaryTo } from '../src/core/diary.js'

async function main() {
  const { apply } = await import('../index.js')
  const disk = makeMemoryDisk()
  // 预置两篇日记到 meta.state（hydrate 只读 meta.state 一个键）
  const diaries = [
    { date: '2026-11-24', title: '安静的一天', mood: { emoji: '🌫', label: '平静', valence: 0 },
      narrative: '今天几乎没怎么说话。', highlights: [], stats: { turns: 0, memories: 0 } },
    { date: '2026-11-23', title: '聊到很晚', mood: { emoji: '😊', label: '开心', valence: 0.6 },
      narrative: '聊了很多，很开心。', highlights: ['一句话'], stats: { turns: 12, memories: 3 } },
  ]
  const domain = disk
  // 先 open 一次拿到 table 写入（与 apply 内部共用同一 tables）
  const h = await domain.open()
  await h.table('meta').put('state', { diaries: diaryTo(diaries) })

  const ctx = makeCtx({ withStorage: true, storageDomain: domain })
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 50))

  const list = await callRoute(ctx, '/deskpet/diaries')
  ok('/diaries 200', list.status === 200, `status=${list.status}`)
  const body = JSON.parse(list.body)
  eq('两篇日记', body.count, 2)
  eq('newest first', body.diaries[0].date, '2026-11-24')
  ok('含标题', body.diaries[0].title === '安静的一天')
  ok('含情绪', body.diaries[0].mood?.label === '平静')
  ok('含统计', body.diaries[1].stats?.turns === 12)
  ok('含 recent 摘要', typeof body.recent === 'string' && body.recent.includes('2026-11-24'))
  ok('列表不含全文 narrative 之外的多余字段泄漏', !JSON.stringify(body).includes('apiKey'))

  // 某天全文
  const md = await callRoute(ctx, '/deskpet/diary.md?date=2026-11-23')
  ok('/diary.md 200', md.status === 200, `status=${md.status}`)
  ok('Markdown 含日期标题', md.body.includes('2026-11-23'))
  ok('Markdown 含正文', md.body.includes('聊了很多'))
  ok('Markdown 含 highlights', md.body.includes('一句话'))

  // 不存在的日期
  const miss = await callRoute(ctx, '/deskpet/diary.md?date=1999-01-01')
  ok('不存在日期 404', miss.status === 404, `status=${miss.status}`)

  // 只读：没有写路由（POST 应 404）
  const post = await callRoute(ctx, '/deskpet/diaries', { method: 'POST', body: {} })
  ok('POST /diaries 不提供（404）', post.status === 404, `status=${post.status}`)

  summary('smoke-diary')
}
main().catch((e) => { console.error(e); process.exit(1) })
