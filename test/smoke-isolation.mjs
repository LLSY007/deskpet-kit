/**
 * 隔离冒烟：桌宠不许改你的助手。
 *
 * 这组断言守的是一条真实的边界。插件装在 DSH profile 根层时，
 * `ctx.systemPrompt.section()` 注册出来的是**全局段**——宿主契约原文：
 * "Register an ordered prompt section in the calling context's scope"，
 * 而插件的 scope 就是宿主根。于是桌宠的人格、情绪自报说明书会漏进
 * 这个 profile 下的**每一个会话、每一个 agent、每一个子代理**。
 *
 * 漏进去的后果很具体：助手人格被改成"不是助手，一两句就够"，
 * 写代码变短、变口语、跳步骤；每个请求还要多带 9 份工具 schema。
 *
 * 所以默认必须干净：
 *   A. 人格三段在默认配置下全是空串
 *   B. 9 个工具默认注册，但对模型不可见（when() === false）
 *   C/D. 显式打开开关，它们才回来（且是热切换的，不用重启）
 *   E. 默认不把 DSH 会话内容写入桌宠记忆
 *   F. 桌宠自己的说话链路跟这三个开关无关——关掉注入它照样能说话
 *
 * F 这条最要紧：它证明"关掉污染"不是"关掉桌宠"。
 */
import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'

const { apply } = await import('../index.js')

async function boot(config = {}, { disk = null } = {}) {
  const ctx = makeCtx({ withStorage: Boolean(disk), storageDomain: disk ?? undefined })
  apply(ctx, config)
  await new Promise((r) => setTimeout(r, 40))
  return ctx
}

/** 段的值：text 可能是字符串也可能是函数。 */
function sectionText(ctx, name) {
  const def = ctx.__internals.sections.get(name)
  if (!def) return null
  return typeof def.text === 'function' ? def.text({}) : def.text
}

/** 工具对模型可见吗：宿主按 when 每步求值，false 就不进 tool set。 */
function toolVisible(ctx, name) {
  const options = ctx.__internals.toolOptions.get(name)
  if (!options?.when) return true
  return Boolean(options.when({}))
}

console.log('A. 默认配置下，人格三段是空的')
{
  const ctx = await boot({})
  const names = [...ctx.__internals.sections.keys()]
  ok('注册了三段', names.includes('deskpet-identity') && names.includes('deskpet-feel') && names.includes('deskpet-state'), names.join(','))
  eq('identity 是空串', sectionText(ctx, 'deskpet-identity'), '')
  eq('feel 是空串', sectionText(ctx, 'deskpet-feel'), '')
  eq('state 是空串', sectionText(ctx, 'deskpet-state'), '')
}

console.log('\nB. 默认配置下，工具注册了但对模型不可见')
{
  const ctx = await boot({})
  const toolNames = [...ctx.__internals.tools.keys()].filter((n) => n.startsWith('deskpet_'))
  eq('注册了 9 个工具', toolNames.length, 9)
  const visible = toolNames.filter((n) => toolVisible(ctx, n))
  eq('默认一个都不可见', visible.length, 0)
  ok('全都带 when', toolNames.every((n) => typeof ctx.__internals.toolOptions.get(n)?.when === 'function'))
}

console.log('\nC. 显式打开 injectPersona：人格段才回来')
{
  const ctx = await boot({ injectPersona: true })
  ok('identity 有内容', (sectionText(ctx, 'deskpet-identity') ?? '').length > 0)
  ok('state 有内容或为空（取决于当时心情）', typeof sectionText(ctx, 'deskpet-state') === 'string')
  eq('feel 仍是空的（它跟 exposeTools 绑）', sectionText(ctx, 'deskpet-feel'), '')
}

console.log('\nD. 显式打开 exposeTools：说明书与工具可见性一起回来')
{
  const ctx = await boot({ exposeTools: true })
  ok('feel 说明书回来了', (sectionText(ctx, 'deskpet-feel') ?? '').length > 0)
  const visible = [...ctx.__internals.tools.keys()].filter((n) => n.startsWith('deskpet_')).filter((n) => toolVisible(ctx, n))
  eq('9 个工具都可见', visible.length, 9)
}

console.log('\nE. 默认配置下，普通会话内容不进桌宠记忆')
{
  const disk = makeMemoryDisk()
  const ctx = await boot({}, { disk })
  const handler = ctx.__internals.handlers.get('session/event')
  ok('有 session/event 处理器', typeof handler === 'function')
  handler({ id: 's1' }, { type: 'user/message', message: { content: [{ type: 'text', text: '这句话不该进记忆' }] } })
  await new Promise((r) => setTimeout(r, 20))
  const api = ctx.__internals.services.deskpetApi
  await api.flush()
  const memTable = disk.__tables.get('memory')
  const rows = memTable ? await memTable.entries() : []
  const blob = rows.map(([, v]) => JSON.stringify(v)).join('\n')
  ok('记忆里没有这句', !blob.includes('这句话不该进记忆'), blob.slice(0, 200))

  // 对照组：开着的时候它就记得
  const disk2 = makeMemoryDisk()
  const ctx2 = await boot({ watchSessions: true }, { disk: disk2 })
  ctx2.__internals.handlers.get('session/event')({ id: 's2' }, { type: 'user/message', message: { content: [{ type: 'text', text: '这句话应该进记忆' }] } })
  await new Promise((r) => setTimeout(r, 20))
  await ctx2.__internals.services.deskpetApi.flush()
  const rows2 = disk2.__tables.get('memory') ? await disk2.__tables.get('memory').entries() : []
  const blob2 = rows2.map(([, v]) => JSON.stringify(v)).join('\n')
  ok('对照组记忆里有这句', blob2.includes('这句话应该进记忆'), blob2.slice(0, 200))
}

console.log('\nF. 桌宠自己的说话链路不受这些开关影响')
{
  const disk = makeMemoryDisk()
  const ctx = await boot({ injectPersona: false, exposeTools: false, watchSessions: false }, { disk })
  const res = await callRoute(ctx, '/deskpet/say', { method: 'POST', body: { text: '我最近在学吉他' } })
  eq('POST /say 仍然是 200', res.status, 200)
  const parsed = JSON.parse(res.body)
  ok('还是回了一句', typeof parsed.reply === 'string' && parsed.reply.length > 0, res.body)
  const state = JSON.parse((await callRoute(ctx, '/deskpet/state')).body)
  ok('气泡还在', Boolean(state.bubble?.text), JSON.stringify(state.bubble))
  await ctx.__internals.services.deskpetApi.flush()
  const memTable = disk.__tables.get('memory')
  const rows = memTable ? await memTable.entries() : []
  ok('它自己输入框里说的话照常进记忆', rows.map(([, v]) => JSON.stringify(v)).join('\n').includes('我最近在学吉他'))
}

summary()
