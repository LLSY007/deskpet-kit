// A6 对话输入框端到端：POST /deskpet/say 必须
//   ① 记住用户说的话（memory）
//   ② 生成一句回复（有 llm 走 llm，没 llm 回落本地台词）
//   ③ 把回复推到气泡队列，让前端 poll 能刷到
// 重点不是回复内容，而是"这条链真的通了、且没有 llm 也不炸"。
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'

async function main() {
  const { apply } = await import('../index.js')

  console.log('\nA6. 对话输入框 /say')
  const disk = makeMemoryDisk()
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 50))

  // 没配 llm：应该回落本地台词，但记忆要照常落下。
  const res = await callRoute(ctx, '/deskpet/say', { method: 'POST', body: { text: '我最近在学吉他' } })
  ok('POST /say 返回 200', res.status === 200, `status=${res.status}`)
  const parsed = JSON.parse(res.body)
  ok('返回里有 reply', typeof parsed.reply === 'string' && parsed.reply.length > 0, res.body)
  ok('ok 字段为 true', parsed.ok === true)

  // ① 记忆落下了：从 /deskpet/state 拿不到记忆，直接查 runtime 的内存盘。
  //    用 GET /deskpet/recall 工具不可行（工具要模型调）。这里验证 deskpetApi.getState
  //    的气泡已更新，再直接读内存盘的 memory 表。
  const state = await callRoute(ctx, '/deskpet/state')
  const st = JSON.parse(state.body)
  ok('气泡已经出现（回复已 broadcast）', Boolean(st.bubble?.text), JSON.stringify(st.bubble))
  ok('气泡文本不是用户原话（是回复）', st.bubble?.text !== '我最近在学吉他', st.bubble?.text)

  // ② 记忆：persistSoon 是 2 秒延迟落盘，必须先 flush 再查盘。
  //    不 flush 的话 memory 表还没写入，会误判"记忆丢了"。
  const api = ctx.__internals.services.deskpetApi
  ok('deskpetApi 存在', Boolean(api))
  await api.flush()

  const memTable = disk.__tables.get('memory')
  ok('memory 表存在', Boolean(memTable))
  const rows = await memTable.entries()
  const texts = rows.map(([, v]) => JSON.stringify(v)).join('\n')
  ok('记忆里包含用户原话', texts.includes('我最近在学吉他'), texts.slice(0, 200))

  // ③ 情绪被喂了一拍：connection 应该 >= 0
  const gs = api.getState()
  ok('情绪快照里有 connection', gs.emotion?.values?.connection !== undefined)
  ok('connection 非负', (gs.emotion?.values?.connection ?? 0) >= 0)

  // 边界：空文本 / 非 JSON 都要挡
  const bad1 = await callRoute(ctx, '/deskpet/say', { method: 'POST', body: { text: '   ' } })
  ok('空文本 400', bad1.status === 400, `status=${bad1.status}`)
  const bad2 = await callRoute(ctx, '/deskpet/say', { method: 'POST', json: false, body: { text: 'x' } })
  ok('非 JSON 415', bad2.status === 415, `status=${bad2.status}`)

  summary()
}
main()
