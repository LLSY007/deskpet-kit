// 记忆管理端到端 + 纯函数层：
//   encode 的 source 缺省 / 显式覆盖
//   GET  /deskpet/memory            倒序列表 + 分页 + q 搜索 + 私有不出现
//   POST /deskpet/memory/correct    纠正（打「用户修订」标记、记 editedFrom、重启后仍在）
//   POST /deskpet/memory/remove     删（清忆起派生索引、需 confirm、重启后仍不在）
// 只覆盖记忆记录与忆起派生索引，不碰 recent / diaries / commitments / profile 等。
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'
import { createMemory, encode, correctRecord, removeRecord, recall, serialize, deserialize } from '../src/core/memory.js'
import { createReminisce, rememberLoop, serialize as serializeMemories } from '../src/core/reminisce.js'

const settle = () => new Promise((r) => setTimeout(r, 60))

async function boot(disk) {
  const { apply } = await import('../index.js')
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx, {})
  await settle()
  return ctx
}

async function main() {
  console.log('\nM1. memory.js 纯函数层：encode 的 source 缺省 / 显式覆盖')

  {
    const mem = createMemory()
    const a = encode(mem, { text: '用户说的', who: 'user' })
    const b = encode(mem, { text: '它自己想的', who: 'self' })
    const c = encode(mem, { text: '工具落的', who: 'tool' })
    const d = encode(mem, { text: '具体某人', who: 'alice', source: 'tool' })
    eq('who=user → source=chat', a.source, 'chat')
    eq('who=self → source=self', b.source, 'self')
    eq('who=tool → source=chat（非 self 一律 chat）', c.source, 'chat')
    eq('显式 source 覆盖', d.source, 'tool')
    eq('新记录 corrected=false', a.corrected, false)
    eq('新记录 correctedAt=null', a.correctedAt, null)
  }

  console.log('\nM2. 纯函数层：correctRecord / removeRecord / deserialize 缺省回填')

  {
    const mem = createMemory()
    const rec = encode(mem, { text: '旧原文', who: 'user' })
    const ok1 = correctRecord(mem, rec.id, { text: '改后的原文' })
    ok('correctRecord 返回记录', ok1 === rec)
    eq('纠正确实改文本', rec.text, '改后的原文')
    eq('corrected 置 true', rec.corrected, true)
    ok('correctedAt 是时间戳', typeof rec.correctedAt === 'number')
    eq('editedFrom 记原 source', rec.editedFrom, 'chat')
    eq('不改 source 时 source 保持', rec.source, 'chat')

    // 再纠正一次：editedFrom 保留最早那次，source 可显式覆盖
    correctRecord(mem, rec.id, { text: '再改一次', source: 'tool' })
    eq('重复纠正编辑 From 保留最早', rec.editedFrom, 'chat')
    eq('显式 source 覆盖当前 source', rec.source, 'tool')

    // removeRecord
    const r2 = encode(mem, { text: '要删的', who: 'user' })
    const removed = removeRecord(mem, r2.id)
    ok('removeRecord 返回被删记录', removed === r2)
    ok('删除后 records 里没了', !mem.records.has(r2.id))
    ok('removeRecord 不存在的 id 返回 null', removeRecord(mem, 'm-nope') === null)
    ok('correctRecord 不存在的 id 返回 null', correctRecord(mem, 'm-nope', { text: 'x' }) === null)

    // deserialize 对旧记录（不带新字段）做缺省回填
    const legacy = { v: 1, seq: 1, records: [{ id: 'm9', text: '老数据', t: 1, who: 'user', to: 'pet', topics: [], private: false, pad: 0, importance: null, access: 0, lastAccessAt: null, indexed: false }], topics: [] }
    const mem2 = deserialize(legacy)
    const old = mem2.records.get('m9')
    eq('旧记录回填 source', old.source, 'chat')
    eq('旧记录回填 corrected=false', old.corrected, false)
    eq('旧记录回填 correctedAt=null', old.correctedAt, null)
  }

  console.log('\nM3. 路由：GET /deskpet/memory 列表 / 分页 / 搜索 / 私有过滤')

  const disk = makeMemoryDisk()

  // 造四条记忆（id 分别 m1..m4），seq 从 0 起自增。
  const memSeed = createMemory()
  const r1 = encode(memSeed, { text: '我喜欢下雨天', who: 'user', t: 100 })
  const r2 = encode(memSeed, { text: '明天去杭州出差', who: 'user', t: 200 })
  const r3 = encode(memSeed, { text: '这条是私有念头 不可见', who: 'self', t: 300, private: true })
  const r4 = encode(memSeed, { text: '我的生日是三月', who: 'user', t: 400 })

  // 忆起派生索引：给 m2 挂一个 open loop，另挂一个不相关 loop 与 seen。
  const engine = createReminisce()
  rememberLoop(engine.loops, { text: '去杭州出差', dueAt: Date.now() + 3600_000, sourceId: r2.id }, Date.now())
  rememberLoop(engine.loops, { text: '不相关的事', dueAt: Date.now() + 3600_000, sourceId: 'm-not-related' }, Date.now())
  engine.seen.set(r2.id, Date.now())
  engine.seen.set('m-other', Date.now())

  {
    const h = await disk.open()
    await h.table('memory').put('state', serialize(memSeed))
    await h.table('meta').put('state', { reminisce: serializeMemories(engine) })
  }

  const ctx = await boot(disk)

  // 列表：最新在前，私有不出现
  const list = await callRoute(ctx, '/deskpet/memory')
  eq('GET 200', list.status, 200, `status=${list.status}`)
  const b = JSON.parse(list.body)
  eq('total=3（私有被过滤）', b.total, 3)
  eq('默认 limit=50', b.limit, 50)
  eq('默认 offset=0', b.offset, 0)
  eq('倒序：第一条是最新 m4', b.items[0].id, r4.id)
  eq('倒序：第二条 m2', b.items[1].id, r2.id)
  eq('倒序：第三条 m1', b.items[2].id, r1.id)
  ok('列表项带字段齐全', ['id', 'text', 't', 'who', 'private', 'topics', 'source', 'corrected', 'correctedAt'].every((k) => k in b.items[0]))
  eq('列表项 source=chat', b.items[0].source, 'chat')
  ok('私有记录不出现', !b.items.some((it) => it.id === r3.id) && JSON.stringify(b).indexOf('私有念头') < 0)

  // 分页 limit/offset
  const page = JSON.parse((await callRoute(ctx, '/deskpet/memory?limit=2&offset=0')).body)
  eq('分页 limit=2 返回 2 条', page.items.length, 2)
  eq('分页第一页第一条 m4', page.items[0].id, r4.id)
  eq('分页 total 仍是过滤后总数', page.total, 3)
  const page2 = JSON.parse((await callRoute(ctx, '/deskpet/memory?limit=2&offset=2')).body)
  eq('分页第二页只剩 1 条', page2.items.length, 1)
  eq('分页第二页是 m1', page2.items[0].id, r1.id)
  // clamp
  const clamp = JSON.parse((await callRoute(ctx, '/deskpet/memory?limit=9999')).body)
  eq('limit clamp 到 200', clamp.limit, 200)
  const clampMin = JSON.parse((await callRoute(ctx, '/deskpet/memory?limit=0')).body)
  eq('limit clamp 下限 1', clampMin.limit, 1)

  // q 搜索（大小写不敏感、中文 includes）
  const q1 = JSON.parse((await callRoute(ctx, '/deskpet/memory?q=' + encodeURIComponent('杭州'))).body)
  eq('q=杭州 命中 1 条', q1.total, 1)
  eq('命中的是 m2', q1.items[0].id, r2.id)
  const q0 = JSON.parse((await callRoute(ctx, '/deskpet/memory?q=' + encodeURIComponent('不存在的词'))).body)
  eq('q 不命中 total=0', q0.total, 0)

  console.log('\nM4. 路由：POST /deskpet/memory/correct 纠正 + 重启后仍在')

  // 纠正 m4
  const badText = await callRoute(ctx, '/deskpet/memory/correct', { method: 'POST', body: { id: r4.id, text: '  ' } })
  eq('text 空 → 422 bad-text', badText.status, 422, `status=${badText.status}`)
  eq('bad-text 错误码', JSON.parse(badText.body).error, 'bad-text')
  const noId = await callRoute(ctx, '/deskpet/memory/correct', { method: 'POST', body: { text: 'x' } })
  eq('无 id → 404', noId.status, 404)
  const unknown = await callRoute(ctx, '/deskpet/memory/correct', { method: 'POST', body: { id: 'm-nope', text: 'x' } })
  eq('不存在 id → 404 unknown-memory', unknown.status, 404)
  eq('unknown 错误码', JSON.parse(unknown.body).error, 'unknown-memory')

  const cor = await callRoute(ctx, '/deskpet/memory/correct', { method: 'POST', body: { id: r4.id, text: '我的生日是四月' } })
  eq('纠正 200', cor.status, 200, `status=${cor.status} body=${cor.body}`)
  eq('纠正返回 corrected:true', JSON.parse(cor.body).corrected, true)

  const afterCorrect = JSON.parse((await callRoute(ctx, '/deskpet/memory')).body)
  const m4after = afterCorrect.items.find((it) => it.id === r4.id)
  eq('纠正后列表里是新文本', m4after.text, '我的生日是四月')
  eq('纠正后 corrected=true', m4after.corrected, true)
  ok('纠正后 correctedAt 非空', typeof m4after.correctedAt === 'number')

  // 落盘，验证 editedFrom 记原 source、source 未覆盖
  const api = ctx.__internals.services.deskpetApi
  await api.flush()
  const snap = await disk.snapshot('memory', 'state')
  const rec4 = snap.records.find((r) => r.id === r4.id)
  eq('落盘后编辑 From = 原 source(chat)', rec4.editedFrom, 'chat')
  eq('未传 source 时 source 保持 chat', rec4.source, 'chat')

  // 重启（同一块盘重新 apply）后纠正仍在
  const ctx2 = await boot(disk)
  const afterBoot2 = JSON.parse((await callRoute(ctx2, '/deskpet/memory')).body)
  eq('重启后仍是纠正后的文本', afterBoot2.items.find((it) => it.id === r4.id).text, '我的生日是四月')
  eq('重启后 corrected 依旧 true', afterBoot2.items.find((it) => it.id === r4.id).corrected, true)

  console.log('\nM5. 路由：POST /deskpet/memory/remove 删除 + 清派生索引 + 重启后不在')

  // 校验拒绝路径
  const noConfirm = await callRoute(ctx2, '/deskpet/memory/remove', { method: 'POST', body: { id: r2.id } })
  eq('无 confirm → 422 need-confirm', noConfirm.status, 422, `status=${noConfirm.status}`)
  eq('need-confirm 错误码', JSON.parse(noConfirm.body).error, 'need-confirm')
  const rmNoId = await callRoute(ctx2, '/deskpet/memory/remove', { method: 'POST', body: { confirm: true } })
  eq('无 id → 404', rmNoId.status, 404)
  const rmUnknown = await callRoute(ctx2, '/deskpet/memory/remove', { method: 'POST', body: { id: 'm-nope', confirm: true } })
  eq('不存在 id → 404', rmUnknown.status, 404)

  const rm = await callRoute(ctx2, '/deskpet/memory/remove', { method: 'POST', body: { id: r2.id, confirm: true } })
  eq('删除 200', rm.status, 200, `status=${rm.status} body=${rm.body}`)
  const rmBody = JSON.parse(rm.body)
  eq('删除返回 removed:true', rmBody.removed, true)
  eq('affected.loops=1（只删关联的那条 loop）', rmBody.affected.loops, 1)
  eq('affected.seen=true（原在习惯化表里）', rmBody.affected.seen, true)

  // 删除后列表不含它
  const afterRemove = JSON.parse((await callRoute(ctx2, '/deskpet/memory')).body)
  ok('删除后列表不含 m2', !afterRemove.items.some((it) => it.id === r2.id))
  eq('删除后 total=2', afterRemove.total, 2)

  // 落盘 + 重启：仍不在，且 recall 召回不到
  await ctx2.__internals.services.deskpetApi.flush()
  const ctx3 = await boot(disk)
  const afterBoot3 = JSON.parse((await callRoute(ctx3, '/deskpet/memory')).body)
  ok('重启后列表仍不含 m2', !afterBoot3.items.some((it) => it.id === r2.id))
  const snap3 = await disk.snapshot('memory', 'state')
  const mem3 = deserialize(snap3)
  ok('重启后 memory.records 里也没有 m2', !mem3.records.has(r2.id))
  const hits = recall(mem3, { query: '杭州', includePrivate: false })
  ok('recall(杭州) 召回不到已删 m2', !hits.some((h) => h.rec.id === r2.id))

  // 私有记录仍在 memory.records 里，从头到尾没被误删
  ok('私有记录 m3 仍在 records 里', mem3.records.has(r3.id))
  const m3rec = mem3.records.get(r3.id)
  eq('私有记录 private 仍为 true', m3rec.private, true)

  summary()
}

main().catch((e) => { console.error(e); process.exit(1) })