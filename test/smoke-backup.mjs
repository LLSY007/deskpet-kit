// 数据导出 / 恢复（用户 m07826 批准的工程债第一项）。
//
// 这一组测的不是"路由通不通"，而是**恢复到底有没有真的把数据换回去**：
// 备份 → 改数据 → 恢复 → 旧的回来、新的留在安全副本里、重启后还在。
// 只测状态码是测不出"恢复了一半"这种事的。
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'

const TABLES = ['memory', 'emotion', 'meta', 'profile']

/** 等惰性挂载把 domain 装好（storageDomain 是异步 open 的）。 */
const settle = () => new Promise((r) => setTimeout(r, 60))

async function boot(disk) {
  const { apply } = await import('../index.js')
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx, {})
  await settle()
  return ctx
}

async function main() {
  console.log('\nB1. 数据导出 / 恢复')

  // ── 没有存储时：导出/恢复都必须明确说 503，而不是装作成功 ──
  {
    const { apply } = await import('../index.js')
    const ctx = makeCtx({ withStorage: false })
    apply(ctx, {})
    await settle()
    const r = await callRoute(ctx, '/deskpet/backup')
    ok('无存储时 /backup 返回 503', r.status === 503, `status=${r.status}`)
    eq('无存储时 error=no-storage', JSON.parse(r.body).error, 'no-storage')
    const r2 = await callRoute(ctx, '/deskpet/restore', { method: 'POST', body: { confirm: true, data: {} } })
    ok('无存储时 /restore 返回 503', r2.status === 503, `status=${r2.status}`)
  }

  // ── 主流程：造一份数据，导出，改掉，再恢复 ──
  const disk = makeMemoryDisk()
  const ctx = await boot(disk)
  const api = ctx.__internals.services.deskpetApi

  // 用 PUT /profile 造数据（不依赖模型，确定性）
  const put1 = await callRoute(ctx, '/deskpet/profile', {
    method: 'PUT',
    body: { profile: { identity: { name: '小林', summary: '老朋友' } } },
  })
  ok('造数据：PUT /profile 成功', put1.status === 200, `status=${put1.status} body=${put1.body}`)
  await api.flush()

  // ── GET /backup ──
  const b1 = await callRoute(ctx, '/deskpet/backup')
  ok('/backup 返回 200', b1.status === 200, `status=${b1.status}`)
  const backup = JSON.parse(b1.body)
  eq('/backup version=1', backup.version, 1)
  ok('/backup 有 exportedAt（ISO 字符串）',
    typeof backup.exportedAt === 'string' && !Number.isNaN(Date.parse(backup.exportedAt)),
    `exportedAt=${backup.exportedAt}`)
  ok('/backup 带 scope', typeof backup.scope === 'string' && backup.scope.length > 0, `scope=${backup.scope}`)
  ok('/backup 四张表齐全', TABLES.every((t) => t in (backup.data ?? {})),
    `keys=${Object.keys(backup.data ?? {})}`)

  // 备份文件里绝不能有密钥。这条比"功能好不好用"更要紧：
  // 用户会把这份文件发给别人保管。
  const flat = JSON.stringify(backup)
  ok('备份里没有 apiKey', !flat.includes('apiKey'), '备份正文出现 apiKey')
  ok('备份里没有 Authorization', !/authorization/i.test(flat))
  ok('备份里没有 bearer token', !/bearer\s/i.test(flat))

  // ── 只读：POST /backup 不该是个写入口 ──
  const bPost = await callRoute(ctx, '/deskpet/backup', { method: 'POST', body: {} })
  eq('POST /backup 落到 404（只读）', bPost.status, 404)

  // ── 改掉数据：名字从 小林 → 阿强 ──
  const put2 = await callRoute(ctx, '/deskpet/profile', {
    method: 'PUT',
    body: { profile: { identity: { name: '阿强', summary: '换人了' } } },
  })
  ok('改数据：PUT /profile 成功', put2.status === 200)
  await api.flush()
  const afterChange = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('改完确实是阿强', afterChange.profile?.identity?.name, '阿强')

  // ── 恢复校验：每种拒绝都要有明确错误码 ──
  // ① 非 JSON 415
  const r415 = await callRoute(ctx, '/deskpet/restore', {
    method: 'POST', json: false, body: '{"confirm":true}',
  })
  eq('非 JSON → 415', r415.status, 415)

  // ② 没确认 422 need-confirm
  const rNoConfirm = await callRoute(ctx, '/deskpet/restore', {
    method: 'POST', body: { data: backup.data },
  })
  eq('没 confirm → 422', rNoConfirm.status, 422)
  eq('没 confirm 的错误码', JSON.parse(rNoConfirm.body).error, 'need-confirm')

  // ③ 版本不对 422
  const rBadVer = await callRoute(ctx, '/deskpet/restore', {
    method: 'POST', body: { version: 99, confirm: true, data: backup.data },
  })
  eq('错版本 → 422', rBadVer.status, 422)
  eq('错版本的错误码', JSON.parse(rBadVer.body).error, 'bad-version')

  // ④ 缺表 422，并且要点名缺哪张
  const partial = { ...backup.data }
  delete partial.emotion
  const rMissing = await callRoute(ctx, '/deskpet/restore', {
    method: 'POST', body: { version: 1, confirm: true, data: partial },
  })
  eq('缺表 → 422', rMissing.status, 422)
  const missingBody = JSON.parse(rMissing.body)
  eq('缺表的错误码', missingBody.error, 'missing-table')
  eq('缺表要点名是哪张', missingBody.table, 'emotion')

  // ⑤ 被拒绝的那几次不能动到数据
  const stillStrong = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('被拒绝的恢复没有改动数据', stillStrong.profile?.identity?.name, '阿强')

  // ── 真的恢复 ──
  const restore = await callRoute(ctx, '/deskpet/restore', {
    method: 'POST', body: { version: 1, confirm: true, data: backup.data },
  })
  ok('恢复返回 200', restore.status === 200, `status=${restore.status} body=${restore.body}`)
  const restored = JSON.parse(restore.body)
  ok('恢复返回 ok:true', restored.ok === true)
  ok('恢复报告恢复了多少条记忆（数字）', typeof restored.restored?.memory === 'number')
  ok('恢复报告档案已恢复', restored.restored?.profile === true)
  ok('恢复告知安全副本时间', typeof restored.safetyBackup?.at === 'string')

  // 数据真的回来了
  const back = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('恢复后名字回到小林', back.profile?.identity?.name, '小林')
  eq('恢复后 summary 也回到旧值', back.profile?.identity?.summary, '老朋友')

  // 渲染文本也跟着重建 —— 只换内存里的对象却忘了重算 profileText 的话，
  // 桌宠嘴上说的还是阿强，这就是"恢复了但没生效"。
  ok('恢复后注入模型的那段文本也回到小林',
    typeof back.rendered === 'string' && back.rendered.includes('小林'),
    `rendered=${String(back.rendered).slice(0, 60)}`)

  // ── 安全副本：被覆盖掉的阿强必须留得下来 ──
  const metaAfter = await disk.snapshot('meta', 'state')
  ok('恢复了 meta.preRestoreBackup', Boolean(metaAfter?.preRestoreBackup))
  ok('安全副本带时间戳', typeof metaAfter?.preRestoreBackup?.at === 'string')
  eq('安全副本里是被覆盖掉的阿强',
    metaAfter?.preRestoreBackup?.data?.profile?.identity?.name, '阿强')
  // 副本里不能再套副本（否则每恢复一次体积翻一倍）
  ok('安全副本里不嵌套安全副本',
    !metaAfter?.preRestoreBackup?.data?.meta?.preRestoreBackup,
    '副本的 meta 里还有 preRestoreBackup')

  // ── 导出里不带安全副本（用户拿到的不该是"备份的备份"）──
  const b2 = JSON.parse((await callRoute(ctx, '/deskpet/backup')).body)
  ok('导出的 meta 里剥掉了 preRestoreBackup',
    !b2.data?.meta?.preRestoreBackup,
    '导出体里带着内部账本')

  // ── 重启后还是恢复后的值（恢复必须真的落盘，不能只在内存里对）──
  await api.flush()
  const ctx2 = await boot(disk)
  const back2 = JSON.parse((await callRoute(ctx2, '/deskpet/profile')).body)
  eq('重启后仍是恢复的小林', back2.profile?.identity?.name, '小林')

  // ── 把某张表恢复成空的：null 必须真的清空 ──
  const cleared = { ...backup.data, profile: null }
  const rClear = await callRoute(ctx2, '/deskpet/restore', {
    method: 'POST', body: { version: 1, confirm: true, data: cleared },
  })
  ok('恢复成 null 的表也返回 200', rClear.status === 200, `status=${rClear.status}`)
  const afterClear = JSON.parse((await callRoute(ctx2, '/deskpet/profile')).body)
  ok('profile 恢复成 null 后档案是真的空了',
    !afterClear.profile || !afterClear.profile.identity?.name,
    `name=${afterClear.profile?.identity?.name}`)

  summary()
}

main().catch((e) => { console.error(e); process.exit(1) })
