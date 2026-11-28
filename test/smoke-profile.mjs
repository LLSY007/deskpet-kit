// 端到端冒烟：真装配 index.js，走 HTTP 路由，验证 profile 从录入到注入的完整链路。
//
// 这不是单元测试。目的是抓住"每一块单独都对、拼起来不对"的问题——
// 尤其是我已经踩过的那个：loadProfile 挂在 storageDomain 回调里，
// 于是没有数据库时读档案那条路根本不会走。
//
// 用法：
//   ln -sfn /Users/a1-6/.dsh/profiles/desktop/node_modules node_modules
//   node test/smoke-profile.mjs
//   rm node_modules

import { createServer } from 'node:http'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${extra ? ` ${extra}` : ''}`) }
}
function eq(name, a, b) { ok(`${name} (${JSON.stringify(a)})`, JSON.stringify(a) === JSON.stringify(b)) }

// ── 假的宿主 ctx ──
// 和真宿主一样是**严格 getter**：读没 inject 的服务要抛。
// 如果这里写成宽容的，就测不出 optionalService 兜没兜住。
function makeCtx({ withStorage = false } = {}) {
  const calls = { sections: [], tools: [], routes: [] }
  const sections = new Map()
  const tools = new Map()
  let route = null
  const handlers = new Map()

  const services = {
    tools: {
      register(def) { tools.set(def.name, def); calls.tools.push(def.name); return () => tools.delete(def.name) },
    },
    systemPrompt: {
      section(def) {
        sections.set(def.name, def)
        calls.sections.push(def.name)
        return () => sections.delete(def.name)
      },
    },
    sessions: {},
    webServer: {
      register(spec) { route = spec; calls.routes.push(spec.path); return () => { route = null } },
    },
  }
  if (withStorage) {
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
  }

  const ctx = {
    // 严格 getter：未知服务抛异常，跟真宿主一致
    get(name, strict) {
      if (name in services) return services[name]
      if (strict === false) return undefined
      throw new Error(`cannot get '${name}' without inject`)
    },
    on(type, fn) { handlers.set(type, fn); return () => handlers.delete(type) },
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    provide() {},
    logger: { warn() {} },
    // __internals 仅供测试读取
    __internals: { sections, tools, calls, handlers, route: () => route },
  }
  // 让 ctx.xxx 也走 get（严格 getter 语义）
  return new Proxy(ctx, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop in services) return services[prop]
      return undefined
    },
  })
}

/** 从路由 handler 里取一层，模拟一次请求。 */
function callRoute(ctx, pathname, { method = 'GET', body = null, json = true } = {}) {
  const spec = ctx.__internals.route()
  if (!spec) throw new Error('没有注册路由')
  return new Promise((resolve) => {
    const req = {
      url: pathname,
      method,
      headers: json ? { 'content-type': 'application/json' } : {},
      on(event, fn) {
        if (event === 'data' && body != null) fn(Buffer.from(JSON.stringify(body)))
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
      end(payload) {
        if (payload) chunks.push(payload)
        resolve({ status: this.statusCode, headers: this.headers, body: chunks.join('') })
      },
    }
    void spec.handler(req, res)
  })
}

async function main() {
  const { apply, Config } = await import('../index.js')

  // ═══════════════════════════════════════════════════════
  // 场景 A：没有 storageDomain，也没有 profilePath
  //   → 必须回落通用桌宠人格，且插件的其他部分照常在位
  // ═══════════════════════════════════════════════════════
  console.log('\nA. 没有数据库、没有档案')
  {
    const ctx = makeCtx({ withStorage: false })
    // injectPersona: true —— 这一组要验的是"身份段里是什么内容"，
    // 所以得先把人格注入打开。默认是关的（这是隔离要求，
    // 见 test/smoke-isolation.mjs），默认关时身份段是空串。
    apply(ctx, { injectPersona: true })
    const id = ctx.__internals.sections.get('deskpet-identity')
    ok('身份段已注册', Boolean(id), '')
    const text = typeof id.text === 'function' ? id.text() : id.text
    ok('回落到通用人格', text.includes('住在用户电脑桌面上'), text.slice(0, 40))
    ok('三个工具都在', ['deskpet_feel', 'deskpet_remember', 'deskpet_recall', 'deskpet_intake']
      .every((n) => ctx.__internals.tools.has(n)), [...ctx.__internals.tools.keys()].join(','))
    ok('路由已注册', ctx.__internals.calls.routes.includes('/deskpet'), '')
  }

  // ═══════════════════════════════════════════════════════
  // 场景 B：走录入 → 保存 → 身份段真的变了
  //   这是 m00889 那条路线的核心，必须端到端验证
  // ═══════════════════════════════════════════════════════
  console.log('\nB. 录入 → 保存 → 注入')
  {
    const ctx = makeCtx({ withStorage: true })
    // 同 A：这一组验的是"档案改了 → 身份段跟着变"，
    // 所以人格注入必须开着（默认关的理由见 smoke-isolation.mjs）。
    apply(ctx, { injectPersona: true })
    await new Promise((r) => setTimeout(r, 30)) // 等 storageDomain 惰性挂载完成

    // B1. 空档案时问进度
    const before = await callRoute(ctx, '/deskpet/profile')
    eq('还没档案时 GET 返回 null', JSON.parse(before.body).profile, null)

    // B2. 交答案
    const answers = {
      name: '小林',
      samples: '你昨晚又熬夜了吧\n害 我也没睡，陪你',
      voice: '害 行吧 啊 哦',
      summary: '大学同学，做设计的，在杭州',
      role: '朋友 认识八年了',
      boundaries: '不喜欢被拿来跟别人比',
    }
    const saved = await callRoute(ctx, '/deskpet/profile/answers', { method: 'POST', body: { answers } })
    eq('保存成功', saved.status, 200)
    const savedBody = JSON.parse(saved.body)
    ok('保存后给出进度', savedBody.completeness?.usable === true, JSON.stringify(savedBody.completeness))
    ok('保存后指出下一个问题', typeof savedBody.nextQuestion === 'string', String(savedBody.nextQuestion))

    // B3. 身份段必须已经变成 profile 渲染出来的内容
    const id = ctx.__internals.sections.get('deskpet-identity')
    const text = typeof id.text === 'function' ? id.text() : id.text
    ok('身份段变成小林', text.includes('「小林」'), text.slice(0, 50))
    ok('身份段带上示例对话', text.includes('你昨晚又熬夜了吧'), '')
    ok('身份段带上边界', text.includes('不喜欢被拿来跟别人比'), '')

    // B4. GET 能读到渲染文本与校验结果
    const after = await callRoute(ctx, '/deskpet/profile')
    const afterBody = JSON.parse(after.body)
    eq('GET 拿得到名字', afterBody.profile?.identity?.name, '小林')
    ok('GET 带渲染文本', afterBody.rendered.includes('小林'), '')
    ok('GET 带校验（有 consent 警告）', afterBody.check?.warnings?.some((w) => w.includes('consent')), '')

    // B5. 导出 Markdown
    const md = await callRoute(ctx, '/deskpet/profile.md')
    eq('导出 md 状态 200', md.status, 200)
    ok('导出内容是 markdown', md.body.startsWith('---'), md.body.slice(0, 20))
    ok('导出含口头禅', md.body.includes('害'), '')

    // B6. 导出再导入，内容不丢（分发路径的关键）
    const mod = await import('../src/core/profile.js')
    const roundtrip = mod.profileFromMarkdown(md.body)
    eq('往返名字', roundtrip.identity.name, '小林')
    eq('往返示例', roundtrip.voice.samples.length, 2)

    // B7. PUT 整体替换
    const put = await callRoute(ctx, '/deskpet/profile', {
      method: 'PUT',
      body: { profile: { identity: { name: '小周', summary: '同事' } } },
    })
    eq('PUT 成功', put.status, 200)
    const id2 = ctx.__internals.sections.get('deskpet-identity')
    const text2 = typeof id2.text === 'function' ? id2.text() : id2.text
    ok('PUT 之后身份段换成小周', text2.includes('「小周」'), text2.slice(0, 40))
    ok('PUT 之后不再是小林', !text2.includes('小林'), '')
  }

  // ═══════════════════════════════════════════════════════
  // 场景 C：坏档案不能让人消失
  // ═══════════════════════════════════════════════════════
  console.log('\nC. 坏档案')
  {
    const ctx = makeCtx({ withStorage: true })
    apply(ctx, {})
    await new Promise((r) => setTimeout(r, 30))

    // 没有名字的档案要 400，而不是把旧档案冲掉
    await callRoute(ctx, '/deskpet/profile/answers', {
      method: 'POST',
      body: { answers: { name: '小林', samples: '在的' } },
    })
    const bad = await callRoute(ctx, '/deskpet/profile', { method: 'PUT', body: { profile: { identity: {} } } })
    eq('坏档案返回 400', bad.status, 400)
    ok('坏档案给出原因', JSON.parse(bad.body).errors.some((e) => e.includes('name')), '')
    const still = await callRoute(ctx, '/deskpet/profile')
    eq('坏档案没冲掉旧档案', JSON.parse(still.body).profile?.identity?.name, '小林')

    // 非 JSON content-type 被 415 挡住
    const noJson = await callRoute(ctx, '/deskpet/profile', {
      method: 'PUT', body: { profile: { identity: { name: 'X' } } }, json: false,
    })
    eq('非 JSON 被 415 挡', noJson.status, 415)
  }

  // ═══════════════════════════════════════════════════════
  // 场景 D：摄入工具
  // ═══════════════════════════════════════════════════════
  console.log('\nD. deskpet_intake 工具')
  {
    const ctx = makeCtx({ withStorage: true })
    apply(ctx, {})
    await new Promise((r) => setTimeout(r, 30))
    const tool = ctx.__internals.tools.get('deskpet_intake')
    ok('工具已注册', Boolean(tool), '')

    // 不带参数：给下一个问题
    const first = await tool.execute({})
    ok('第一次调用给第一个问题', first.includes('你怎么称呼'), first.slice(0, 60))
    ok('第一次调用带问题 id', first.includes('name'), '')

    // 带部分答案：给下一个
    const second = await tool.execute({ answers: { name: '小林' } })
    ok('第二次跳到示例对话', second.includes('具体说过的话'), second.slice(0, 60))

    // finish 保存
    const done = await tool.execute({
      answers: { name: '小林', samples: '在的', voice: '害' },
      finish: true,
    })
    ok('保存成功', done.includes('已保存'), done.slice(0, 60))
    const check = await callRoute(ctx, '/deskpet/profile')
    eq('工具保存的档案能读到', JSON.parse(check.body).profile?.identity?.name, '小林')
  }

  // ═══════════════════════════════════════════════════════
  // 场景 E：故障隔离仍然成立
  //   把 systemPrompt 换成必抛，apply 不能抛
  // ═══════════════════════════════════════════════════════
  console.log('\nE. 故障隔离')
  {
    const ctx = makeCtx({ withStorage: false })
    // 覆盖成必抛
    ctx.get = (name, strict) => {
      if (name === 'systemPrompt') {
        return { section() { throw new TypeError('ctx.systemPrompt.section is not a function') } }
      }
      if (strict === false) return undefined
      return { tools: ctx.__internals, sessions: {}, webServer: { register: () => () => {} } }[name]
    }
    let threw = null
    try { apply(ctx, {}) } catch (e) { threw = e }
    eq('apply 不抛', threw, null)
    ok('工具仍在位', ctx.__internals.tools.size >= 4, String(ctx.__internals.tools.size))
    ok('路由仍在位', ctx.__internals.calls.routes.length > 0, '')
  }

  // ═══════════════════════════════════════════════════════
  // 场景 F：追问得来的信息必须能在界面上看到、点一下能撤
  //   这是「没说的不能变成事实」的最后一道防线：
  //   我们判断不了用户那句话是不是在回答桌宠，所以把判断权交回去。
  // ═══════════════════════════════════════════════════════
  console.log('\nF. 出处账本：可见、可撤')
  {
    const ctx = makeCtx({ withStorage: true })
    apply(ctx, {})
    await new Promise((r) => setTimeout(r, 30))

    const { makeClaim, pushClaim, ORIGIN } = await import('../src/core/provenance.js')
    const claim = makeClaim({
      path: 'identity.summary', value: '总爱说没事其实很有事', text: '他总说没事，其实很有事',
      origin: ORIGIN.ASK, question: 'summary', at: Date.now(), id: 'smoke1',
    })

    // 造一份"追问写进去过东西"的档案，从公开接口写进去
    const seeded = {
      version: 1, id: 'smoke',
      meta: { createdAt: 1, updatedAt: 1, sources: [], consent: { status: 'unknown', note: '' } },
      identity: { name: '小林', summary: '总爱说没事其实很有事' },
      voice: { samples: ['害 就这样吧'] },
    }
    seeded.meta.claims = pushClaim([], claim)
    const put = await callRoute(ctx, '/deskpet/profile', { method: 'PUT', body: seeded })
    eq('档案写进去了', put.status, 200)

    const before = JSON.parse((await callRoute(ctx, '/deskpet/claims')).body)
    eq('记录出现在列表里', before.claims.length, 1)
    eq('待确认计数正确', before.pending, 1)
    ok('带人话摘要', before.claims[0].label.includes('一句话介绍'), before.claims[0].label)

    const prof = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
    eq('档案接口也带上待确认项', prof.claims.length, 1)

    // 撤掉它：字段跟着清空
    const dropped = await callRoute(ctx, '/deskpet/claims/drop', { method: 'POST', body: { id: 'smoke1' } })
    eq('撤销成功', dropped.status, 200)
    const dropBody = JSON.parse(dropped.body)
    eq('撤销后没有待确认项', dropBody.pending, 0)
    ok('字段被清掉了', dropBody.removed === true, String(dropBody.reason))

    const after = JSON.parse((await callRoute(ctx, '/deskpet/profile')).body)
    eq('档案里的那句话没了', String(after.profile?.identity?.summary ?? ''), '')
    ok('但名字还在（只撤那一条）', after.profile?.identity?.name === '小林', String(after.profile?.identity?.name))

    const ledger = JSON.parse((await callRoute(ctx, '/deskpet/claims')).body)
    eq('记录还在但已撤销', ledger.claims[0].state, 'dropped')

    // 不认识 404、非 JSON 415
    eq('陌生 id 返回 404',
      (await callRoute(ctx, '/deskpet/claims/drop', { method: 'POST', body: { id: 'nope' } })).status, 404)
    eq('非 JSON 被挡',
      (await callRoute(ctx, '/deskpet/claims/drop', { method: 'POST', body: { id: 'smoke1' }, json: false })).status, 415)
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main().catch((e) => { console.error(e); process.exit(1) })
