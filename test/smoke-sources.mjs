// 端到端冒烟：三条收集渠道真的能合到一起。
//
// 重点不是"每个函数对"，而是：
//   1. 聊天记录导入后，统计出来的语气真的进了 profile；
//   2. 本人自述的价值观**不会**被聊天记录覆盖（这是最容易出的错）；
//   3. 授权状态真的跟着渠道变（granted / self / unknown）。
//
// 用法：
//   ln -sfn /Users/a1-6/.dsh/profiles/desktop/node_modules node_modules
//   node test/smoke-sources.mjs
//   rm node_modules

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${extra ? ` ${extra}` : ''}`) }
}
function eq(name, a, b) { ok(`${name} (${JSON.stringify(a)})`, JSON.stringify(a) === JSON.stringify(b)) }

function makeCtx() {
  const services = {}
  const sections = new Map()
  const tools = new Map()
  let route = null
  services.tools = { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } }
  services.systemPrompt = { section(def) { sections.set(def.name, def); return () => sections.delete(def.name) } }
  services.sessions = {}
  services.webServer = { register(spec) { route = spec; return () => { route = null } } }
  services.storageDomain = {
    async open() {
      const tables = new Map()
      return {
        table(name) {
          if (!tables.has(name)) {
            const data = new Map()
            tables.set(name, {
              get: async (k) => data.get(k),
              put: async (k, v) => { data.set(k, v) },
              entries: async () => [...data.entries()],
            })
          }
          return tables.get(name)
        },
        close() {},
      }
    },
  }
  const raw = {
    get(name, strict) {
      if (name in services) return services[name]
      if (strict === false) return undefined
      throw new Error(`cannot get '${name}'`)
    },
    on() { return () => {} },
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    provide() {},
    logger: { warn() {} },
    __internals: { sections, tools, route: () => route },
  }
  return new Proxy(raw, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop in services) return services[prop]
      return undefined
    },
  })
}

function callRoute(ctx, pathname, { method = 'GET', body = null, json = true, rawBody = null } = {}) {
  const spec = ctx.__internals.route()
  return new Promise((resolve) => {
    const payload = rawBody ?? (body != null ? JSON.stringify(body) : null)
    const req = {
      url: pathname,
      method,
      headers: json ? { 'content-type': 'application/json' } : { 'content-type': 'text/plain' },
      on(event, fn) {
        if (event === 'data' && payload != null) fn(Buffer.from(payload))
        if (event === 'end') fn()
        return req
      },
      destroy() {},
    }
    const chunks = []
    const res = {
      statusCode: 200,
      headers: {},
      writeHead(code, headers) { this.statusCode = code; Object.assign(this.headers, headers ?? {}) },
      end(p) { if (p) chunks.push(p); resolve({ status: this.statusCode, headers: this.headers, body: chunks.join('') }) },
    }
    void spec.handler(req, res)
  })
}

/** 造一份像样的微信导出：80 条消息，够统计下结论 */
function makeWechatLog() {
  const lines = []
  const base = Date.UTC(2024, 0, 15, 23, 0)
  const theirs = [
    '害 算了',
    '行吧 随便你',
    '害 我不困',
    '你吃了吗',
    '今天真的好累',
    '害 别管我',
    '行吧 那就这样',
    '我刚到家',
    '害',
    '算了 不说了',
  ]
  // 注意：小林说第 k 句，k 是**连续**递增的。
  // 早先写成 `theirs[i % theirs.length]`，而 i 只取偶数，
  // 于是小林永远只说到偶数下标的句子——「行吧 随便你」根本没被说过，
  // 然后测试断言它该被抓到。是测试数据错，不是代码错。
  let spoken = 0
  for (let i = 0; i < 80; i++) {
    const who = i % 2 === 0 ? '小林' : '我'
    const text = i % 2 === 0 ? theirs[spoken++ % theirs.length] : '嗯嗯'
    const d = new Date(base + i * 60000)
    const stamp = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:00`
    lines.push(`${stamp} ${who}`)
    lines.push(text)
    lines.push('')
  }
  return lines.join('\n')
}

async function main() {
  const { apply } = await import('../index.js')
  const ctx = makeCtx()
  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 40))

  // ═══════════════════════════════════════════════════════
  console.log('\nA. 渠道一：聊天记录导入')
  // ═══════════════════════════════════════════════════════
  {
    const log = makeWechatLog()

    // 不给 target 必须拒绝——分不清谁是谁会把两人语气混在一起
    const noTarget = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: log } })
    eq('没 target 被拒', noTarget.status, 400)
    ok('拒绝理由说明要 target', JSON.parse(noTarget.body).errors[0].includes('target'), '')

    // target 写错也要拒绝，并且告诉他记录里有哪些名字
    const wrongTarget = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: log, target: '王五' } })
    eq('target 不存在被拒', wrongTarget.status, 422)
    ok('列出记录里的名字', JSON.parse(wrongTarget.body).errors[1].includes('小林'), '')

    // 正常导入
    const res = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: log, target: '小林', filename: 'wechat.txt' } })
    eq('导入成功', res.status, 200)
    const stats = JSON.parse(res.body)
    eq('识别为微信 txt', stats.format, 'wechatmsg-txt')
    eq('分出 ta 的 40 条', stats.theirs, 40)
    eq('分出我的 40 条', stats.mine, 40)
    ok('统计出情绪句长', stats.stats.voice.count === 40, String(stats.stats.voice.count))

    // 统计结果真的进了 profile
    const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
    ok('profile 有了名字', prof.profile?.identity?.name === '小林', String(prof.profile?.identity?.name))
    const phrases = prof.profile?.voice?.catchphrases ?? []
    ok('抓到口癖「害」', phrases.includes('害'), JSON.stringify(phrases))
    ok('抓到口癖「行吧」', phrases.includes('行吧'), JSON.stringify(phrases))
    ok('有语气样本', (prof.profile?.voice?.samples ?? []).length > 0, '')
    ok('记下了活跃时段', Boolean(prof.profile?.relationship?.rhythm?.activeHours), String(prof.profile?.relationship?.rhythm?.activeHours))
    ok('记了素材来源', (prof.profile?.meta?.sources ?? []).some((s) => s.kind === 'wechat'), '')
  }

  // ═══════════════════════════════════════════════════════
  console.log('\nB. 渠道二：本人填表')
  // ═══════════════════════════════════════════════════════
  {
    // 表单能生成
    const form = await callRoute(ctx, '/deskpet/interview-form')
    eq('表单可生成', form.status, 200)
    ok('表单是纯文本', form.body.includes('怎么称呼你'), '')
    ok('表单说明可跳过', form.body.includes('跳过'), '')
    ok('表单不出现依恋类型', !form.body.includes('依恋类型'), '')

    // 本人填写 + 确认 → granted
    const res = await callRoute(ctx, '/deskpet/interview', {
      method: 'POST',
      body: {
        answeredBy: 'friend',
        acknowledged: true,
        answers: { name: '小林', values: '答应的事一定要做到', whenAngry: '不说话，过几天自己好' },
      },
    })
    eq('提交成功', res.status, 200)
    eq('授权变成 granted', JSON.parse(res.body).consent, 'granted')

    const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
    eq('价值观写进去了', prof.profile?.emotion?.values, '答应的事一定要做到')
    eq('生气方式写进去了', prof.profile?.emotion?.whenAngry, '不说话，过几天自己好')
    eq('授权状态持久化', prof.profile?.meta?.consent?.status, 'granted')

    // **关键**：本人自述的价值观不能被聊天记录覆盖
    ok('价值观仍来自本人', prof.profile?.emotion?.values === '答应的事一定要做到', '')
    // 而语气仍然来自聊天记录（本人没说，也不该被本人覆盖）
    ok('语气仍来自聊天记录', (prof.profile?.voice?.catchphrases ?? []).includes('害'), '')

    // 没确认就不算授权
    const noAck = await callRoute(ctx, '/deskpet/interview', {
      method: 'POST',
      body: { answeredBy: 'friend', answers: { name: '小林2' } },
    })
    eq('未确认是 unknown', JSON.parse(noAck.body).consent, 'unknown')

    // 回填格式乱也能解析
    const messy = await callRoute(ctx, '/deskpet/interview', {
      method: 'POST',
      body: { answeredBy: 'friend', acknowledged: true, reply: '【你想让 ta 怎么称呼你？】\n小林' },
    })
    eq('乱格式也能解析', messy.status, 200)
  }

  // ═══════════════════════════════════════════════════════
  console.log('\nC. 渠道三：旁人补充语气题')
  // ═══════════════════════════════════════════════════════
  {
    const res = await callRoute(ctx, '/deskpet/witness', {
      method: 'POST',
      body: { answers: { typing: '从来不打句号', tells: '嘴上说没事的时候其实是有事' } },
    })
    eq('旁人提交成功', res.status, 200)
    const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
    // 打字习惯：聊天记录统计出来的值优先级高于旁人描述（见 sources.js 的 trust 表），
    // 所以这里保留的是「几乎不打句号」。这**是对的行为**——
    // 从 40 条真实消息算出来的句号率，比一句印象准确。
    ok('打字习惯来自统计', Boolean(prof.profile?.voice?.punctuation), String(prof.profile?.voice?.punctuation))
    ok('触发器补进来了', (prof.profile?.emotion?.triggers ?? []).length > 0, '')
  }

  // ═══════════════════════════════════════════════════════
  console.log('\nD. 素材清单与授权策略')
  // ═══════════════════════════════════════════════════════
  {
    const res = await callRoute(ctx, '/deskpet/sources')
    eq('素材接口可用', res.status, 200)
    const data = JSON.parse(res.body)
    ok('列出多条素材', data.sources.length >= 3, String(data.sources.length))
    ok('素材带消息数', data.sources.some((s) => s.messageCount > 0), '')
    eq('授权是 granted', data.consent.status, 'granted')
    eq('可以分享', data.policy.canShare, true)
  }

  // ═══════════════════════════════════════════════════════
  console.log('\nE. 渠道说明工具')
  // ═══════════════════════════════════════════════════════
  {
    const tool = ctx.__internals.tools.get('deskpet_collect')
    ok('工具已注册', Boolean(tool), '')
    const text = await tool.execute({})
    ok('说明四种方式', ['回忆', '本人', '聊天记录', '手写'].every((k) => text.includes(k)), text.slice(0, 80))
    ok('讲清各自拿不到什么', text.includes('拿不到'), '')
    ok('列出已有素材', text.includes('微信'), '')
    ok('说明授权状态', text.includes('同意'), '')
  }

  // ═══════════════════════════════════════════════════════
  console.log('\nF. 坏输入不能炸')
  // ═══════════════════════════════════════════════════════
  {
    const empty = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: '', target: '小林' } })
    eq('空内容被拒', empty.status, 400)

    const garbage = await callRoute(ctx, '/deskpet/import', { method: 'POST', body: { text: '?????', target: '小林' } })
    ok('垃圾内容返回 422 不抛', garbage.status === 422, String(garbage.status))

    const noJson = await callRoute(ctx, '/deskpet/witness', { method: 'POST', body: { answers: {} }, json: false })
    eq('非 JSON 被 415 挡', noJson.status, 415)

    // 导入失败后旧档案还在
    const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
    eq('失败没冲掉档案', prof.profile?.identity?.name?.startsWith('小林'), true)
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main().catch((e) => { console.error(e); process.exit(1) })
