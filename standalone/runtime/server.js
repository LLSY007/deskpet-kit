// 独立运行时：node:http 服务，实现 index.js 要的 webServer.register 契约。
//
//   webServer.register({ kind:'prefix', path:'/deskpet', handler })
//   handler(req, res)
//     req  : { url, method, headers, on(event, cb), destroy() }
//     res  : { writeHead(status, headers), end(body), on(event, cb) }
//
// 复用 DSH webServer 的 handler 已经处理了鉴权面（connection.requestRejection）——
// 独立版没有 connection，requestRejection 返回 undefined，等于只做回环监听（host 默认
// 127.0.0.1），不外露端口。路由逻辑完全由 index.js 的 handler 决定，这里只做转发。

import { createServer } from 'node:http'

/**
 * Origin 是不是本机页面（任意端口）。浏览器里的"另一个本地端口"属于这一类：
 * 有人用 5500 的 dev server 去读 7340 的接口，就是这种情况。
 * file:// 页面的 Origin 是字面量 'null'，这里**不算**本机 —— 它无法证明来源。
 */
function isLoopbackOrigin(origin) {
  if (!origin || origin === 'null') return false
  try {
    const u = new URL(origin)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const name = u.hostname
    return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
  } catch {
    return false
  }
}

/**
 * 决定这条路由要给什么样的 CORS 头。
 *
 * 为什么**不是**一律 `*`：`/deskpet/config` 是会写盘的那条路由（POST 里带 API key），
 * `/deskpet/say` 会消耗用户的模型额度。给它们 `Access-Control-Allow-Origin: *` 等于
 * 任何网页都能借用户这台机器上的服务花钱。所以：
 *
 *   cors:'public'   —— 静态资源（renderer.html / client.js / vendor）。纯公开代码，
 *                      不含任何用户数据，`*` 是安全的，也方便从任意端口调试。
 *   cors:'loopback' —— 默认。/deskpet/* 走这条：只有 Origin 是本机页面时才回显它。
 *                      从别的本地端口打开照常工作，公网网页读不到。
 *
 * 无论哪种，响应都必须带 `Vary: Origin`（按 Origin 变化，别让中间缓存串味）。
 */
function corsHeadersFor(policy, origin) {
  if (policy === 'public') {
    return { 'access-control-allow-origin': '*' }
  }
  // loopback（含未声明）：只回显本机来源。没有 Origin 的请求（curl / preload 桥）
  // 不是 CORS 请求，本来就不需要这些头。
  if (policy === 'loopback' && isLoopbackOrigin(origin)) {
    return {
      'access-control-allow-origin': origin,
      vary: 'Origin',
      // 回显了具体 Origin 就必须说清楚允不允许带凭据。
      // 本服务不用 cookie 鉴权，'true' 是为了让 credentials:'include' 的本地页面也能过。
      'access-control-allow-credentials': 'true',
    }
  }
  return policy === 'loopback' ? { vary: 'Origin' } : {}
}

const PREFLIGHT_HEADERS = {
  'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '600',
}

export function createWebServer({ host, port, logger = null }) {
  const routes = [] // { kind, path, handler, cors }

  /** 给 index.js 的 handler 用的 res 适配器：把 writeHead/end 接到原生 res。 */
  function makeRes(nativeRes) {
    return {
      writeHead(status, headers) {
        nativeRes.writeHead(status, headers ?? {})
        return this
      },
      end(body) {
        nativeRes.end(body)
        return this
      },
      on(event, cb) {
        nativeRes.on(event, cb)
        return this
      },
    }
  }

  /** 给 index.js 的 handler 用的 req 适配器：保留 url/method/headers + on/destroy。 */
  function makeReq(nativeReq) {
    return {
      url: nativeReq.url,
      method: nativeReq.method,
      headers: nativeReq.headers,
      remoteAddress: nativeReq.socket.remoteAddress,
      on(event, cb) {
        nativeReq.on(event, cb)
        return this
      },
      destroy() {
        nativeReq.destroy()
      },
    }
  }

  function register(spec) {
    routes.push(spec)
    return () => {
      const i = routes.indexOf(spec)
      if (i >= 0) routes.splice(i, 1)
    }
  }

  // 找到能处理这个 url 的路由（prefix 匹配，最长者优先）。
  function matchRoute(url) {
    let best = null
    for (const route of routes) {
      if (route.kind === 'prefix' && url.startsWith(route.path)) {
        if (!best || route.path.length > best.path.length) best = route
      }
    }
    return best
  }

  const server = createServer((nativeReq, nativeRes) => {
    const route = matchRoute(nativeReq.url ?? '/')
    if (!route) {
      nativeRes.writeHead(404)
      nativeRes.end()
      return
    }

    const cors = corsHeadersFor(route.cors ?? 'loopback', nativeReq.headers?.origin)

    // 预检：浏览器的 OPTIONS 不带 cookie/body，必须在这里答完，
    // 不能落到 index.js 的 handler 里（那些 handler 只认 GET/POST，
    // 走到最后会回 405，浏览器就把真正的请求拦下了）。
    if (nativeReq.method === 'OPTIONS') {
      // 只有真的要给 CORS 头时才回 204；非本机来源的预检一律 403，
      // 否则等于替它把跨源访问"批准"了。
      if (!cors['access-control-allow-origin']) {
        nativeRes.writeHead(403, { vary: 'Origin' })
        nativeRes.end()
        return
      }
      nativeRes.writeHead(204, { ...cors, ...PREFLIGHT_HEADERS })
      nativeRes.end()
      return
    }

    /**
     * CORS 头必须并进 handler 自己的 writeHead —— handler 是 index.js 的，
     * 它不知道也不该知道跨源这件事。包一层 res 适配器，在 writeHead 时合并，
     * 这样每个响应（包括 404/400 这些错误分支）都带上正确的头。
     */
    const nativeWriteHead = nativeRes.writeHead.bind(nativeRes)
    nativeRes.writeHead = (status, headers) => {
      const merged = { ...cors, ...(headers ?? {}) }
      return nativeWriteHead(status, merged)
    }

    // handler 是 async，但 index.js 的 handler 内部已经自己兜住。这里 catch 兜最后一层，
    // 避免 handler 抛了导致进程崩溃。
    try {
      void Promise.resolve(route.handler(makeReq(nativeReq), makeRes(nativeRes)))
        .catch((error) => {
          logger?.warn?.(`[deskpet-runtime] 路由处理失败：${error?.message ?? error}`)
          if (!nativeRes.headersSent) {
            nativeRes.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
            nativeRes.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
          } else {
            nativeRes.end()
          }
        })
    } catch (error) {
      if (!nativeRes.headersSent) {
        nativeRes.writeHead(500)
        nativeRes.end()
      }
    }
  })

  return {
    register,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          resolve(server.address())
        })
      })
    },
    close() {
      // 先关掉空闲 keep-alive 连接，否则 server.close() 要等它们 idle 到
      // keepAliveTimeout（默认 5s）才回来，Electron 退出会凭空多等几秒。
      // Node ≥18.2 有 closeIdleConnections；老版本没有就跳过（仍会等）。
      if (typeof server.closeIdleConnections === 'function') {
        try { server.closeIdleConnections() } catch { /* 忽略 */ }
      }
      return new Promise((resolve) => server.close(() => resolve()))
    },
    get server() { return server },
  }
}

export default createWebServer
