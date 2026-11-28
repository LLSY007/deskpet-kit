// 共享的冒烟脚手架：严格 getter 的假宿主 + 路由调用器。
// 单独抽出来是因为现在有四个冒烟文件要用它，复制四份迟早会改漏一份。
import { createServer } from 'node:http'

let pass = 0
let fail = 0
export function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${extra ? ` ${extra}` : ''}`) }
}
export function eq(name, a, b) { ok(`${name} (${JSON.stringify(a)})`, JSON.stringify(a) === JSON.stringify(b)) }
export function summary() {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
  return { pass, fail }
}

// ── 假的宿主 ctx ──
// 和真宿主一样是**严格 getter**：读没 inject 的服务要抛。
// 如果这里写成宽容的，就测不出 optionalService 兜没兜住。
/** 一块内存盘，接口和 storageDomain 的 Domain 一致。 */
export function makeMemoryDisk() {
  const tables = new Map()
  return {
    async open() {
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
    __tables: tables,
    async snapshot(name, key = 'state') {
      return tables.get(name)?.get(key)
    },
  }
}

export function makeCtx({ withStorage = false, storageDomain = null } = {}) {
  const calls = { sections: [], tools: [], routes: [] }
  const sections = new Map()
  const tools = new Map()
  // 注册选项（when 等）：要存下来，测试才能问"这个工具现在对模型可见吗"。
  const toolOptions = new Map()
  let route = null
  const handlers = new Map()

  const services = {
    tools: {
      register(def, options = {}) {
        tools.set(def.name, def)
        toolOptions.set(def.name, options)
        calls.tools.push(def.name)
        return () => { tools.delete(def.name); toolOptions.delete(def.name) }
      },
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
  // storageDomain：可以传自己的（模拟"重启后同一块盘"），
  // 不传就给一个内存后端。**盘必须由调用方持有**——不然每次 apply
  // 都拿到一块新盘，永远测不出"重启后数据还在"。
  if (withStorage) {
    services.storageDomain = storageDomain ?? makeMemoryDisk()
  }

  const ctx = {
    // 严格 getter：未知服务抛异常，跟真宿主一致
    get(name, strict) {
      if (name in services) return services[name]
      if (strict === false) return undefined
      throw new Error(`cannot get '${name}' without inject`)
    },
    on(type, fn) { handlers.set(type, fn); return () => handlers.delete(type) },
    // 惰性挂载：宿主有 inject 时，插件用它来"等服务出现再装配"。
    // 假 ctx 必须也实现，否则 storageDomain 那条路永远不走 ——
    // 这正是我踩过的坑：测试脚手架缺一个方法，被测代码就静默少跑一半。
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : [deps]
      const missing = names.filter((n) => !(n in services))
      if (missing.length) return () => {}
      const sctx = { ...ctx, ...Object.fromEntries(names.map((n) => [n, services[n]])) }
      const d = callback(sctx)
      return typeof d === 'function' ? d : () => {}
    },
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    /** provide 的服务记下来，测试可以直接拿到（比如 flush）。 */
    provide(name, api) { services[name] = api },
    logger: { warn() {} },
    // __internals 仅供测试读取
    // services 也暴露出来：测试要拿到 provide 上去的东西（比如 deskpetApi.beat 推时钟）
    __internals: { sections, tools, toolOptions, calls, handlers, services, route: () => route },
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
export function callRoute(ctx, pathname, { method = 'GET', body = null, json = true } = {}) {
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

