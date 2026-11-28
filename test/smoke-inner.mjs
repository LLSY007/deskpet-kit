// 端到端冒烟：槽位 / 承诺 / 日记三个新内核，在真实装配下的行为。
//
// 重点不是"函数算得对"（那是 run.mjs 的事），而是：
//   1. 工具真的注册上了、参数 schema 说得清；
//   2. 工具执行后数据真的进了 runtime，并且落盘；
//   3. 重启（重新 apply）之后数据还在；
//   4. 承诺到期真的会变成一次主动开口，且提过就不再提。
//
// 用法：node test/smoke-inner.mjs（需先 ln -sfn profile 的 node_modules）

import { makeCtx, makeMemoryDisk, callRoute, ok, eq, summary } from './harness.mjs'

async function main() {
  const { apply } = await import('../index.js')

  // ═══════════════════════════════════════════════
  // A. 三个工具都注册上了，schema 说得清
  // ═══════════════════════════════════════════════
  console.log('\nA. 工具注册')
  const disk = makeMemoryDisk()
  const ctx = makeCtx({ withStorage: true, storageDomain: disk })
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 50))

  const tools = ctx.__internals.tools
  ok('deskpet_slot 在', tools.has('deskpet_slot'))
  ok('deskpet_slot_read 在', tools.has('deskpet_slot_read'))
  ok('deskpet_promise 在', tools.has('deskpet_promise'))
  ok('deskpet_diary 在', tools.has('deskpet_diary'))
  ok('原有的都在', ['deskpet_feel', 'deskpet_remember', 'deskpet_recall'].every((n) => tools.has(n)))

  const feelTool = tools.get('deskpet_feel')
  const feel = await feelTool.execute({})
  eq('感受记录的工具值', feel, 'ok')
  for (const tool of tools.values()) {
    eq(`${tool.name} 的呈现符合宿主内容块契约`, tool.output.render({}, feel), [{ type: 'text', text: feel }])
  }

  const slotTool = tools.get('deskpet_slot')
  ok('slot 必填项是 domain/title/content',
    JSON.stringify(slotTool.parameters.required) === JSON.stringify(['domain', 'title', 'content']))
  ok('slot 的 domain 是枚举', Boolean(slotTool.parameters.properties.domain.enum))
  const promiseTool = tools.get('deskpet_promise')
  ok('promise 有四种 action',
    JSON.stringify(promiseTool.parameters.properties.action.enum) === JSON.stringify(['add', 'done', 'drop', 'list']))

  // ═══════════════════════════════════════════════
  // B. 槽位：记一次、更新一次、读回来
  // ═══════════════════════════════════════════════
  console.log('\nB. 槽位')
  {
    const r1 = await slotTool.execute({
      domain: 'project', title: 'ECCV 论文', summary: '在跑消融',
      content: '在跑消融实验，卡在数据加载', icon: '📄',
    })
    ok('第一次是新建', r1.includes('新建'), r1)

    const r2 = await slotTool.execute({
      domain: 'project', title: 'ECCV 论文', content: '换了新的数据集',
    })
    ok('第二次是更新', r2.includes('更新'), r2)

    const r3 = await slotTool.execute({
      domain: 'project', title: 'ECCV 论文', content: '换了新的数据集',
    })
    ok('第三次是跳过', r3.includes('没重复记') || r3.includes('已经有了'), r3)

    const read = tools.get('deskpet_slot_read')
    const idx = await read.execute({})
    ok('目录里有这条', idx.includes('ECCV 论文'), idx.slice(0, 60))
    ok('目录按域分组', idx.includes('【项目】'))

    const full = await read.execute({ id: idx.match(/\[([a-z0-9_]+)\]/)?.[1] ?? 'nope' })
    ok('能读全文', full.includes('在跑消融实验'), full.slice(0, 80))
    ok('读全文带两条记录', (full.match(/^- \[/gm) ?? []).length === 2, full)
  }

  // ═══════════════════════════════════════════════
  // C. 承诺：加、列、完成
  // ═══════════════════════════════════════════════
  console.log('\nC. 承诺')
  {
    const promise = tools.get('deskpet_promise')
    const a = await promise.execute({
      action: 'add', title: '提交论文', due: '2026-11-25', direction: 'user', source: '我下周三交',
    })
    ok('加上了', a.includes('记下了'), a)
    ok('带上日期', a.includes('2026-11-25'), a)

    const dup = await promise.execute({ action: 'add', title: '交论文' })
    ok('相似标题合并', dup.includes('之前就记着'), dup)

    const list = await promise.execute({ action: 'list' })
    ok('列表里有', list.includes('提交论文'), list)
    ok('列表标了日期', list.includes('2026-11-25'), list)

    const done = await promise.execute({ action: 'done', title: '论文交了' })
    ok('模糊完成成功', done.includes('做完了'), done)

    const after = await promise.execute({ action: 'list' })
    ok('完成后不在待办里', !after.includes('提交论文'), after)

    const again = await promise.execute({ action: 'done', title: '提交论文' })
    ok('重复完成说明原因', again.includes('之前就记过'), again)

    const miss = await promise.execute({ action: 'done', title: '压根没这事' })
    ok('找不到说明', miss.includes('没找到'), miss)
  }

  // ═══════════════════════════════════════════════
  // D. 日记：空白日不调模型、直接落一篇
  // ═══════════════════════════════════════════════
  console.log('\nD. 日记')
  {
    const diary = tools.get('deskpet_diary')
    const w = await diary.execute({ action: 'write', date: '2026-11-01' })
    ok('空白日能写', w.includes('2026-11-01'), w.slice(0, 60))
    ok('空白日写的是平静', w.includes('平静'), w.slice(0, 200))
    ok('空白日不编故事', !w.includes('开心'), w.slice(0, 300))

    const read = await diary.execute({ action: 'read', date: '2026-11-01' })
    ok('读得回来', read.includes('2026-11-01'))

    const none = await diary.execute({ action: 'read', date: '2020-01-01' })
    ok('没有就说没有', none.includes('没有日记'), none)

    const recent = await diary.execute({ action: 'recent' })
    ok('最近列表有它', recent.includes('2026-11-01'), recent)
  }

  // ═══════════════════════════════════════════════
  // E. 重启：数据要还在
  //    —— 这一条最容易假通过（内存里当然还在），
  //       所以必须用同一块 disk 重新 apply 一个全新 ctx
  // ═══════════════════════════════════════════════
  console.log('\nE. 重启后数据还在')
  {
    // 先把待落盘的东西写下去（persistSoon 有 2s 合并窗口）
    await new Promise((r) => setTimeout(r, 100))
    await ctx.deskpetApi?.flush?.()

    const ctx2 = makeCtx({ withStorage: true, storageDomain: disk })
    apply(ctx2, {})
    await new Promise((r) => setTimeout(r, 150))

    const t2 = ctx2.__internals.tools
    const idx = await t2.get('deskpet_slot_read').execute({})
    ok('槽位还在', idx.includes('ECCV 论文'), idx.slice(0, 80))

    const list = await t2.get('deskpet_promise').execute({ action: 'list' })
    ok('已完成的承诺没有复活', !list.includes('提交论文'), list)

    const read = await t2.get('deskpet_diary').execute({ action: 'read', date: '2026-11-01' })
    ok('日记还在', read.includes('平静'), read.slice(0, 80))
  }

  // ═══════════════════════════════════════════════
  // F. 承诺到期 → 真的会主动开口（端到端）
  //    这一条是整套功能的意义所在：记下来不是为了存档，
  //    是为了到点它会自己说一句。
  // ═══════════════════════════════════════════════
  console.log('\nF. 承诺到期会开口')
  {
    const disk3 = makeMemoryDisk()
    const c3 = makeCtx({ withStorage: true, storageDomain: disk3 })
    apply(c3, {})
    await new Promise((r) => setTimeout(r, 150))

    const t3 = c3.__internals.tools
    // 一件早就该做的事（相对基准日前一天）
    await t3.get('deskpet_promise').execute({ action: 'add', title: '交那个报告', due: '2026-11-22', direction: 'user' })

    // 用**固定的白天时刻**推进，不用真实时钟：
    // 真实时钟可能落在深夜，会被免打扰闸门整片拦掉，
    // 那时测试失败反映的是"我半夜跑测试"，不是代码有问题。
    // 基准取 2026-11-23 10:00 本地时间（周一下午）。
    const base = new Date(2026, 10, 23, 10, 0, 0).getTime()

    // 泊松闸门单次命中率只有 7%，所以推着时间连续投骰子，
    // 直到它开口（真实环境里几小时内会自己发生）。上限 200 拍 = 一周。
    let body = null
    let tries = 0
    for (let m = 0; m < 200 && !body; m++) {
      tries++
      await c3.deskpetApi.beat(base + m * 30 * 60_000)
      const st = JSON.parse((await callRoute(c3, '/deskpet/state')).body)
      if (st.bubble?.text) body = st.bubble
    }
    ok('到期的承诺最终被说出来了', Boolean(body?.text), `打了 ${tries} 拍还是没说`)
    ok('气泡标了 due', body?.kind === 'due', JSON.stringify(body))
    ok('说的是那件事', String(body?.text ?? '').includes('交那个报告'), body?.text)
    ok('措辞不催不指责', !/怎么还|又没|你怎么/.test(String(body?.text ?? '')), body?.text)

    // 再说一次：同一件今天已经提过，不该重复
    const before = body?.text
    let again = null
    for (let m = 200; m < 400 && !again; m++) {
      await c3.deskpetApi.beat(base + m * 30 * 60_000)
      const st = JSON.parse((await callRoute(c3, '/deskpet/state')).body)
      if (st.bubble?.text && st.bubble.text !== before) again = st.bubble
    }
    ok('不重复提同一件', again === null || again.commitmentId !== body?.commitmentId, JSON.stringify(again))
  }

  // ═══════════════════════════════════════════════
  // G. 故障隔离：llm 缺失时日记不能把插件搞死
  // ═══════════════════════════════════════════════
  console.log('\nG. 没有 llm 服务时')
  {
    const disk4 = makeMemoryDisk()
    const c4 = makeCtx({ withStorage: true, storageDomain: disk4 })
    apply(c4, {})
    await new Promise((r) => setTimeout(r, 100))
    // 空白日不调模型
    const r = await c4.__internals.tools.get('deskpet_diary').execute({ action: 'write', date: '2026-10-01' })
    ok('空白日照样能写', r.includes('2026-10-01'), r.slice(0, 50))
    // 有活动但没有 llm：要优雅失败，不是抛
    const r2 = await c4.__internals.tools.get('deskpet_diary').execute({ action: 'write', date: todayKey() })
    ok('没模型也不抛', typeof r2 === 'string', typeof r2)
  }

  summary()
}

function todayKey() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

main().catch((e) => { console.error(e); process.exit(1) })
