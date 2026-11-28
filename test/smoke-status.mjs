// Codex 联调：补的两个后端接口端到端
//   GET  /deskpet/status             状态面板汇总（§4.6 契约）
//   GET/POST /deskpet/appearance/pixel  像素形象持久化（§4.4 契约）
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'

async function main() {
  const { apply } = await import('../index.js')

  console.log('\nD3+/A2A3. 状态面板 + 像素形象持久化')
  const disk = makeMemoryDisk()
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 50))

  // ── GET /deskpet/status ──
  const s = await callRoute(ctx, '/deskpet/status')
  ok('/status 返回 200', s.status === 200, `status=${s.status}`)
  const st = JSON.parse(s.body)
  ok('emotion.values 是对象', st.emotion && typeof st.emotion.values === 'object')
  ok('emotion.mood 是字符串', typeof st.emotion.mood === 'string')
  ok('emotion.describe 是字符串（可空）', typeof st.emotion.describe === 'string')
  ok('memory.total/topics 是数字', typeof st.memory.total === 'number' && typeof st.memory.topics === 'number')
  ok('commitments 三字段齐全', 'open' in st.commitments && 'due' in st.commitments && 'done' in st.commitments)
  ok('today.turns/memories/userMessages/toolCalls 是数字', ['turns','memories','userMessages','toolCalls'].every((k) => typeof st.today[k] === 'number'))
  ok('profile 块齐全', 'hasProfile' in st.profile && 'name' in st.profile && 'usable' in st.profile)
  ok('slots.count/diaries.count 是数字', typeof st.slots.count === 'number' && typeof st.diaries.count === 'number')
  ok('status 不泄露密钥字段', !JSON.stringify(st).includes('apiKey') && !JSON.stringify(st).includes('token'))

  // ── GET /deskpet/appearance/pixel（空态）──
  const g0 = await callRoute(ctx, '/deskpet/appearance/pixel')
  ok('/appearance/pixel GET 200', g0.status === 200)
  const p0 = JSON.parse(g0.body)
  ok('空态 hasPixel=false', p0.hasPixel === false && p0.image === null && p0.kind === null)

  // ── POST /deskpet/appearance/pixel（合法 PNG）──
  // 造一张 1×1 红色透明 PNG（用 index.js 已 import 的 encodePng 不方便跨模块，直接给合法 PNG base64）
  // 1x1 红像素 PNG：iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==
  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const post = await callRoute(ctx, '/deskpet/appearance/pixel', {
    method: 'POST', body: { image: `data:image/png;base64,${tinyPng}`, kind: 'beads' },
  })
  ok('POST 合法 200', post.status === 200, `status=${post.status} body=${post.body}`)
  const pr = JSON.parse(post.body)
  ok('POST 返回 ok:true', pr.ok === true)

  // 读回
  const g1 = await callRoute(ctx, '/deskpet/appearance/pixel')
  const p1 = JSON.parse(g1.body)
  ok('存后 hasPixel=true', p1.hasPixel === true)
  ok('存后 kind=beads', p1.kind === 'beads')
  ok('存后 image 是 dataURL', typeof p1.image === 'string' && p1.image.startsWith('data:image/png'))

  // ── POST 坏 PNG 422 ──
  const bad = await callRoute(ctx, '/deskpet/appearance/pixel', {
    method: 'POST', body: { image: 'not-a-png', kind: 'pixel' },
  })
  ok('POST 坏 PNG 422', bad.status === 422, `status=${bad.status}`)

  // ── POST 缺字段 400 ──
  const missing = await callRoute(ctx, '/deskpet/appearance/pixel', {
    method: 'POST', body: { image: 'data:image/png;base64,' },
  })
  ok('POST 缺 kind 400', missing.status === 400, `status=${missing.status}`)

  // ── POST 非 JSON 415 ──
  const notJson = await callRoute(ctx, '/deskpet/appearance/pixel', {
    method: 'POST', json: false, body: 'x',
  })
  ok('POST 非 JSON 415', notJson.status === 415, `status=${notJson.status}`)

  // ── 持久化：同一块盘重启后还在（persistSoon 有 2s 合并窗口，先 flush 再重启）──
  const api = ctx.__internals.services.deskpetApi
  ok('deskpetApi 存在', Boolean(api))
  await api.flush()
  const ctx2 = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx2, {})
  await new Promise((r) => setTimeout(r, 50))
  const g2 = await callRoute(ctx2, '/deskpet/appearance/pixel')
  const p2 = JSON.parse(g2.body)
  ok('重启后像素形象还在（hasPixel=true）', p2.hasPixel === true && p2.kind === 'beads')

  summary()
}
main().catch((e) => { console.error(e); process.exit(1) })
