// 独立运行时：最小 DSH ctx。
//
// 让 index.js 的 apply(ctx, config) 在纯 Node（完全不装 DSH）下跑起来。
// 这里实现了 apply() 消费的全部宿主服务面，语义尽量贴近真宿主：
//
//   - ctx.get(name, strict)        严格 getter（optionalService 读 name 时传 false）
//   - ctx.inject(deps, callback)   惰性挂载（storageDomain 靠它装配）
//   - ctx.effect(fn)               装配副作用（fn 返回 disposer）
//   - ctx.on(type, fn)             事件总线（返回 disposer）
//   - ctx.provide(name, api)       注入服务（deskpetApi）
//   - ctx.logger                   日志
//   - ctx.systemPrompt.section()   人格注入（独立版存起来，不真注入）
//   - ctx.tools.register()         工具注册（独立版存起来，工具只在 DSH 有意义）
//   - ctx.webServer.register()     HTTP 路由（真实 node:http）
//   - ctx.connection.requestRejection()  no-op（只监听回环，不外露）
//   - 可选服务：storageDomain / llm / agentDefaultModel / settings / sessions
//
// 设计要点：
//   1. ctx 本体是一个 Proxy，读未声明的服务走 get()；声明过的直接给值。
//      optionalService() 先试 ctx.get（严格 getter），没有 get 就回落属性读取。
//      所以这里 get() 必须能对「没注入的服务」按 strict=false 返回 undefined。
//   2. llm / storageDomain / webServer 由构造参数注入，不写死在 ctx 里，
//      方便 self-test 用 mock 的 llm / 临时数据目录替换。

export function createCtx(options = {}) {
  const {
    logger = makeLogger(),
    storageDomain = null,   // 可选；传了才有持久化
    llm = null,             // 可选；传了才有模型生成
    webServer = null,       // 可选；传了才有 HTTP 路由
    config = {},            // 独立配置（provider/model 等）
  } = options

  // ── 服务表 ──
  const services = {
    // 必注（index.js 的 export const inject = ['tools','systemPrompt','sessions']）
    tools: {
      register(def) {
        toolsMap.set(def?.name, def)
        return () => toolsMap.delete(def?.name)
      },
    },
    systemPrompt: {
      section(def) {
        sections.set(def?.name, def)
        return () => sections.delete(def?.name)
      },
    },
    sessions: {},
    // 可选
    ...(storageDomain ? { storageDomain } : {}),
    ...(llm ? { llm } : {}),
    ...(webServer ? { webServer } : {}),
    // 当前对话模型：独立版固定回落到配置里的 provider/model。
    // follow 模式靠它走 LLM；custom 模式在 candidates() 里优先用 custom 配置。
    agentDefaultModel: {
      currentSelection() {
        if (!config?.model) return undefined
        return { provider: config.provider ?? 'deepseek', model: config.model }
      },
    },
    // 设置服务：独立版没有 DSH 的 settings，读写作 fallback（config.js 会处理）。
    settings: undefined,
    // 无连接面：requestRejection 返回 undefined = 不拒绝。路由 handler 第一行会调它。
    connection: {
      requestRejection() { return undefined },
    },
  }

  const sections = new Map()
  const toolsMap = new Map()
  const handlers = new Map()
  const provided = new Map()
  const disposers = []

  const ctx = {
    logger,

    // 严格 getter：读没声明的服务且 strict 不是 false 时抛 —— 和真宿主一致。
    get(name, strict) {
      if (name in services) return services[name]
      if (strict === false) return undefined
      throw new Error(`cannot get '${name}' without inject`)
    },

    // 惰性挂载：deps 全部可用才执行 callback，否则返回空 disposer。
    // index.js 用它装配 storageDomain：storageDomain 在 services 里就装配，否则跳过。
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : [deps]
      const missing = names.filter((n) => !(n in services))
      if (missing.length) return () => {}
      const sctx = new Proxy({ ...ctx, ...Object.fromEntries(names.map((n) => [n, services[n]])) }, {
        get(target, prop) {
          if (prop in target) return target[prop]
          if (prop in services) return services[prop]
          return undefined
        },
      })
      try {
        const d = callback(sctx)
        return typeof d === 'function' ? d : () => {}
      } catch {
        return () => {}
      }
    },

    // effect：立即执行 fn 拿 disposer；fn 抛了就当没发生。
    effect(fn) {
      try {
        const d = fn()
        if (typeof d === 'function') { disposers.push(d); return d }
      } catch { /* 装配副作用失败不致命 */ }
      return () => {}
    },

    // 事件总线。
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, [])
      handlers.get(type).push(fn)
      return () => {
        const list = handlers.get(type)
        const i = list?.indexOf(fn)
        if (i >= 0) list.splice(i, 1)
      }
    },
    // 手动触发一个事件（供 self-test 或外部驱动 session/event 等）。
    async emit(type, ...args) {
      const list = handlers.get(type) ?? []
      // 与 DSH 一致：waterfall 语义 —— 每个 handler 的返回值作为 next 传给下一个。
      // 但 index.js 只把 next 当「执行宿主逻辑」用，独立版没有宿主逻辑，直接链式调用。
      let payload = args
      for (const fn of list) {
        await fn(...payload, async () => payload)
      }
    },

    provide(name, api) {
      provided.set(name, api)
      services[name] = api
    },
  }

  // 用 Proxy 让 ctx.xxx 读属性也走 services（宽容读，不抛）。
  const proxied = new Proxy(ctx, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop in services) return services[prop]
      return undefined
    },
  })

  // 附加只读内省，供 self-test 检查装配结果。
  proxied.__internals = { services, sections, toolsMap, handlers, provided, disposers }

  return proxied
}

function makeLogger() {
  const noop = () => {}
  const out = (...args) => console.log(...args)
  return {
    debug: noop,
    info: noop,
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args),
    log: out,
  }
}

export default createCtx
