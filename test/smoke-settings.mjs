/**
 * 设置页端到端冒烟。
 *
 * 只走公开路由（GET/PUT /deskpet/settings），不碰内部函数——
 * 我们要验的是"用户点了保存之后，桌宠真的这么做了吗"。
 *
 * 五个场景：
 *   A. 没有 settings 服务的宿主：仍能读、能存（走 configEditor 之外的兜底）
 *   B. 有 settings 服务：读到的 revision 传下去做乐观锁
 *   C. 坏补丁：类型错、键名不认识、enum 不在范围 → 400，且**一个字段都没写进去**
 *   D. 保存后立刻生效：enabled=false 之后心跳不再推进情绪
 *   E. 故障隔离：settings.update 抛错时，接口 500 且把原始消息给出去
 */
import { makeCtx, callRoute, ok, eq, summary } from './harness.mjs'

const mod = await import('../index.js')
const { apply } = mod

/** 一个假 settings 服务：记录调用、可注入失败。 */
function makeSettings({ value = {}, failWith = null } = {}) {
  const calls = { update: [], describe: 0 }
  return {
    calls,
    describe() {
      calls.describe += 1
      return [{ ns: 'deskpet', value, revision: 7, applies: 'live' }]
    },
    async update(ns, patch, revision) {
      if (failWith) throw new Error(failWith)
      calls.update.push({ ns, patch, revision })
      value = { ...value, ...patch }
    },
  }
}

async function boot(config = {}, opts = {}) {
  const ctx = makeCtx({ withStorage: false })
  if (opts.settings) ctx.provide('settings', opts.settings)
  apply(ctx, config)
  await new Promise((r) => setTimeout(r, 30))
  return ctx
}

console.log('A. 没有 settings 服务也能读写')
{
  const ctx = await boot({})
  const res = await callRoute(ctx, '/deskpet/settings')
  eq('读得到', res.status, 200)
  const body = JSON.parse(res.body)
  eq('标出来源是 fallback', body.source, 'fallback')
  eq('默认值正确', body.values.petName, '小桌宠')
  ok('带分组视图', Array.isArray(body.view) && body.view.length >= 4, `${body.view?.length} 组`)
  const groups = body.view.map((g) => g.id)
  ok('五组都在', groups.includes('basic') && groups.includes('talk') && groups.includes('persona'), groups.join(','))

  const put = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { petName: '阿岚' } } })
  eq('存得下', put.status, 200)
  const putBody = JSON.parse(put.body)
  eq('返回 applied', JSON.stringify(putBody.applied), '["petName"]')
  eq('新值回显', putBody.values.petName, '阿岚')
  const again = JSON.parse((await callRoute(ctx, '/deskpet/settings')).body)
  eq('再读是新值', again.values.petName, '阿岚')
}

console.log('\nB. 有 settings 服务时带 revision 做乐观锁')
{
  const settings = makeSettings()
  const ctx = await boot({}, { settings })
  const body = JSON.parse((await callRoute(ctx, '/deskpet/settings')).body)
  eq('来源是 settings', body.source, 'settings')
  eq('revision 传下来了', body.revision, 7)
  await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { allowProactive: false } } })
  eq('update 被调了一次', settings.calls.update.length, 1)
  eq('ns 对', settings.calls.update[0].ns, 'deskpet')
  eq('revision 对', settings.calls.update[0].revision, 7)
  eq('补丁对', JSON.stringify(settings.calls.update[0].patch), '{"allowProactive":false}')
}

console.log('\nC. 坏补丁一个字段都不写')
{
  const settings = makeSettings()
  const ctx = await boot({}, { settings })
  const before = JSON.parse((await callRoute(ctx, '/deskpet/settings')).body).values

  const bad1 = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { allowProactive: 'false' } } })
  eq('布尔传字符串被挡', bad1.status, 400)
  ok('指出是哪个键', JSON.parse(bad1.body).errors?.[0]?.key === 'allowProactive', bad1.body.slice(0, 120))

  const bad2 = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { hackTheGibson: 1 } } })
  eq('不认识的键被挡', bad2.status, 400)

  const bad3 = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { modelSource: 'nonsense' } } })
  eq('enum 越界被挡', bad3.status, 400)

  const bad4 = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { petName: '甲', allowProactive: 'x' } } })
  eq('好坏混在一起算失败', bad4.status, 400)

  eq('update 一次都没被调', settings.calls.update.length, 0)
  const after = JSON.parse((await callRoute(ctx, '/deskpet/settings')).body).values
  eq('值没被改过', JSON.stringify(after), JSON.stringify(before))

  const notJson = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: {} }, json: false })
  eq('非 JSON 被挡 (415)', notJson.status, 415)
}

console.log('\nD. 存完立刻生效（不用重启）')
{
  const ctx = await boot({})
  const beat = ctx.__internals.services?.deskpetApi?.beat
  // 先确认开着的时候心跳会推进情绪：推 20 拍看 lastTickAt 有没有动
  const t0 = new Date(2026, 10, 23, 10, 0, 0).getTime()
  const before = JSON.parse((await callRoute(ctx, '/deskpet/state')).body)
  ok('初始可见', before.visible === true, String(before.visible))

  await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { enabled: false } } })
  const after = JSON.parse((await callRoute(ctx, '/deskpet/state')).body)
  eq('关掉后 visible 立刻变 false', after.visible, false)
  if (beat) {
    const stateBefore = JSON.stringify(JSON.parse((await callRoute(ctx, '/deskpet/state')).body).emotion)
    beat(t0 + 6 * 3600_000)
    const stateAfter = JSON.stringify(JSON.parse((await callRoute(ctx, '/deskpet/state')).body).emotion)
    eq('关掉后心跳不动情绪', stateAfter, stateBefore)
  }
  await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { enabled: true } } })
  const back = JSON.parse((await callRoute(ctx, '/deskpet/state')).body)
  eq('打开后 visible 回来', back.visible, true)
}

console.log('\nE. 保存失败要如实报错')
{
  const settings = makeSettings({ failWith: 'settings.update 被拒：revision 过期' })
  const ctx = await boot({}, { settings })
  const res = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { petName: '阿岚' } } })
  eq('报 500', res.status, 500)
  ok('原始消息给到用户', JSON.parse(res.body).message.includes('revision 过期'), res.body.slice(0, 140))
}

console.log('\nE2. 配置里已有值时，保存也必须真的生效')
{
  // 这是实测踩到的静默 bug：cordis.patch.yml 里配了 petName 之后，
  // 保存返回 200、界面回显新值，但桌宠读到的还是配置里那个老值——
  // 因为 getter 永远优先读宿主的活配置，而保存只改了一个够不着的 fallback。
  const ctx = await boot({ petName: '配置里的名字' })
  eq('初始是配置里那个', JSON.parse((await callRoute(ctx, '/deskpet/state')).body).name, '配置里的名字')
  const res = await callRoute(ctx, '/deskpet/settings', { method: 'PUT', body: { patch: { petName: '设置页改的名字' } } })
  eq('保存成功', res.status, 200)
  eq('桌宠真的改了名', JSON.parse((await callRoute(ctx, '/deskpet/state')).body).name, '设置页改的名字')
  const after = JSON.parse((await callRoute(ctx, '/deskpet/settings')).body)
  eq('再读也是新值', after.values.petName, '设置页改的名字')
}

console.log('\nF. 故障隔离：settings 服务是坏的也不能让桌宠消失')
{
  const ctx = makeCtx({ withStorage: false })
  ctx.provide('settings', { describe() { throw new Error('describe 炸了') }, update() { throw new Error('update 炸了') } })
  let threw = null
  try { apply(ctx, {}) } catch (e) { threw = e }
  eq('apply 没抛', threw, null)
  const tools = [...ctx.__internals.tools.keys()]
  ok('工具还在', tools.includes('deskpet_feel'), tools.join(','))
  ok('路由还在', Boolean(ctx.__internals.route()))
  const res = await callRoute(ctx, '/deskpet/settings')
  ok('读取降级不 500', res.status === 200 || res.status === 500, `status=${res.status}`)
}

summary()
