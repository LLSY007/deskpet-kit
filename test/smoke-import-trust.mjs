/**
 * 端到端冒烟：/import 的「字段级来源信任」。
 *
 * 背景：聊天记录导入用的是 applyDecided(onlyFillEmpty:false)，它只裁决
 * 「这一批 claims 内部」谁赢，从不拿 profile 里已有值的来源参与比较。
 * 于是导入这一批全是 CHATLOG 源、批内无竞争 → CHATLOG 恒胜，会静默抹掉
 * 用户手改/本人自述的名字和口头禅。修法是 sources.js 新增
 * applyDecidedTrusted：查 profile.meta.fieldSources[field]，未知来源
 * （老档案没账本）也绝不被聊天记录覆盖。
 *
 * 用法：同其它冒烟测试，node test/smoke-import-trust.mjs
 */
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'
import { applyDecidedTrusted, SOURCE } from '../src/core/sources.js'

const mod = await import('../index.js')
const { apply } = mod

/** 造一份像样的微信导出（复用 smoke-sources.mjs 的构造，target 可换）。 */
function makeWechatLog(target = '小林') {
  const lines = []
  const base = Date.UTC(2024, 0, 15, 23, 0)
  const theirs = [
    '害 算了', '行吧 随便你', '害 我不困', '你吃了吗', '今天真的好累',
    '害 别管我', '行吧 那就这样', '我刚到家', '害', '算了 不说了',
  ]
  let spoken = 0
  for (let i = 0; i < 80; i++) {
    const who = i % 2 === 0 ? target : '我'
    const text = i % 2 === 0 ? theirs[spoken++ % theirs.length] : '嗯嗯'
    const d = new Date(base + i * 60000)
    const stamp = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:00`
    lines.push(`${stamp} ${who}`)
    lines.push(text)
    lines.push('')
  }
  return lines.join('\n')
}

async function boot() {
  const disk = makeMemoryDisk()
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 40))
  return { ctx, disk }
}

// ═══════════════════════════════════════════════════════
console.log('\nA. applyDecidedTrusted 纯函数：来源账本规则')
// ═══════════════════════════════════════════════════════
{
  const mk = () => ({ identity: { name: '' }, meta: {} })

  // 1) 空值跳过，不写、不记账
  {
    const p = mk()
    const r = applyDecidedTrusted(p, [
      { field: 'identity.name', value: '', source: SOURCE.CHATLOG },
      { field: 'identity.name', value: null, source: SOURCE.CHATLOG },
      { field: 'identity.name', value: [], source: SOURCE.CHATLOG },
    ])
    eq('空值不写', p.identity.name, '')
    eq('空值不记 applied', r.applied.length, 0)
    eq('空值不记 skipped', r.skipped.length, 0)
    eq('空值不建账本', p.meta.fieldSources, undefined)
  }

  // 2) 无既有值 → 写入 + 记来源
  {
    const p = mk()
    const r = applyDecidedTrusted(p, [
      { field: 'identity.name', value: '小林', source: SOURCE.CHATLOG },
    ])
    eq('写入新值', p.identity.name, '小林')
    eq('记 applied 一条', r.applied.length, 1)
    eq('applied 来源正确', r.applied[0].source, SOURCE.CHATLOG)
    eq('账本记下来源', p.meta.fieldSources['identity.name'], SOURCE.CHATLOG)
  }

  // 3) 已有值 + 未知来源（老档案没账本）→ 保护，不覆盖
  {
    const p = { identity: { name: '阿岚' }, meta: {} }
    const r = applyDecidedTrusted(p, [
      { field: 'identity.name', value: '小林', source: SOURCE.CHATLOG },
    ])
    eq('未知来源不覆盖', p.identity.name, '阿岚')
    eq('跳过一条', r.skipped.length, 1)
    eq('跳过原因 kept-existing', r.skipped[0].reason, 'kept-existing')
    eq('跳过来源标 unknown', r.skipped[0].source, 'unknown')
    eq('保留原值', r.skipped[0].kept, '阿岚')
    eq('不写 applied', r.applied.length, 0)
  }

  // 4) 已有值 + 来源 MANUAL → 保护，不覆盖
  {
    const p = { identity: { name: '阿岚' }, meta: { fieldSources: { 'identity.name': SOURCE.MANUAL } } }
    const r = applyDecidedTrusted(p, [
      { field: 'identity.name', value: '小林', source: SOURCE.CHATLOG },
    ])
    eq('MANUAL 不覆盖', p.identity.name, '阿岚')
    eq('跳过来源标 manual', r.skipped[0].source, SOURCE.MANUAL)
  }

  // 5) 已有值 + 来源 CHATLOG → 允许覆盖（同类低可信源互相可替换）
  {
    const p = { identity: { name: '小林' }, meta: { fieldSources: { 'identity.name': SOURCE.CHATLOG } } }
    const r = applyDecidedTrusted(p, [
      { field: 'identity.name', value: '林小林', source: SOURCE.CHATLOG },
    ])
    eq('CHATLOG 可覆盖 CHATLOG', p.identity.name, '林小林')
    eq('记 applied', r.applied.length, 1)
    eq('账本更新', p.meta.fieldSources['identity.name'], SOURCE.CHATLOG)
  }

  // 6) 数组字段（catchphrases）同样受来源账本保护
  {
    const p = { voice: { catchphrases: ['害'] }, meta: { fieldSources: { 'voice.catchphrases': SOURCE.WITNESS } } }
    const r = applyDecidedTrusted(p, [
      { field: 'voice.catchphrases', value: ['行吧', '害'], source: SOURCE.CHATLOG },
    ])
    eq('WITNESS 口癖不被 CHATLOG 覆盖', JSON.stringify(p.voice.catchphrases), '["害"]')
    eq('数组字段也跳过', r.skipped.length, 1)
  }
}

// ═══════════════════════════════════════════════════════
console.log('\nB. 端到端：本人名字不被聊天记录覆盖')
// ═══════════════════════════════════════════════════════
{
  const { ctx } = await boot()

  // 1) 非 JSON 导入 → 415（新增校验，与其它写路由一致）
  const badType = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: 'x', target: '小林' }, json: false })
  eq('非 JSON 导入被 415 挡', badType.status, 415)

  // 2) 先由本人填表把名字定下来（INTERVIEW 渠道）
  const interview = await callRoute(ctx, '/deskpet/interview', {
    method: 'POST',
    body: { answeredBy: 'friend', acknowledged: true, answers: { name: '阿岚' } },
  })
  eq('本人填表成功', interview.status, 200)

  // 3) 再导一份聊天记录，target 是另一个名字
  const log = makeWechatLog('小林')
  const res = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: log, target: '小林', filename: 'wechat.txt' } })
  eq('导入成功', res.status, 200)
  const data = JSON.parse(res.body)
  ok('响应带 applied 数组', Array.isArray(data.applied), JSON.stringify(data.applied?.slice?.(0, 3)))
  ok('响应带 skipped 数组', Array.isArray(data.skipped), JSON.stringify(data.skipped?.slice?.(0, 3)))
  // 名字 claim 只在 base.identity.name 为空时才 push，所以这里 identity.name 不该出现在 applied/skipped
  const nameSkipped = data.skipped?.some((s) => s.field === 'identity.name')
  ok('名字不在 skipped（根本没作为 claim push）', !nameSkipped, JSON.stringify(data.skipped))

  const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('本人名字保留', prof.profile?.identity?.name, '阿岚')
  // 语气类字段（catchphrases）仍来自聊天记录，正常写入
  ok('语气仍来自聊天记录', (prof.profile?.voice?.catchphrases ?? []).includes('害'), '')
}

// ═══════════════════════════════════════════════════════
console.log('\nC. 端到端：空档案时聊天记录名字照常写入')
// ═══════════════════════════════════════════════════════
{
  const { ctx } = await boot()
  const log = makeWechatLog('小林')
  const res = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: log, target: '小林', filename: 'wechat.txt' } })
  eq('导入成功', res.status, 200)
  const data = JSON.parse(res.body)
  ok('名字进了 applied', data.applied?.some((a) => a.field === 'identity.name'), JSON.stringify(data.applied?.slice?.(0, 3)))
  const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('空档案名字写入', prof.profile?.identity?.name, '小林')
}

// ═══════════════════════════════════════════════════════
console.log('\nD. 端到端：名字一旦定了，后续聊天记录不再改')
// ═══════════════════════════════════════════════════════
{
  const { ctx } = await boot()
  // 第一份：名字「小林」
  await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: makeWechatLog('小林'), target: '小林', filename: 'a.txt' } })
  let prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('第一次名字', prof.profile?.identity?.name, '小林')

  // 第二份：target 是「林小林」。但 base.identity.name 已非空，
  // /import 只在名字为空时才 push 名字 claim —— 后续聊天记录不再改名字。
  await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: makeWechatLog('林小林'), target: '林小林', filename: 'b.txt' } })
  prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
  eq('名字不被后续聊天记录改', prof.profile?.identity?.name, '小林')
}

summary()
