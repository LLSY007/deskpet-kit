// 独立运行时：用 HTTP 读写本地配置（首次启动的"填 key"浮层靠这两条端点）。
//
//   GET  /deskpet/config  → { hasKey: boolean, baseURL, model }   —— 永远不含 key 本身
//   POST /deskpet/config  → body { apiKey?, baseURL?, model? }     → { ok: true, hasKey, ... }
//
// 为什么不塞进 index.js 的那条大路由：
//   index.js 是宿主半边，它拿不到"独立版才有的配置文件"这件事（宿主由 DSH 解析凭据）。
//   配置是独立运行的壳自己的事，所以放在 runtime 层，作为一条更长的前缀路由挂在
//   同一个 webServer 上。server.js 的 matchRoute 是"最长前缀优先"，'/deskpet/config'
//   比 '/deskpet' 长，天然先命中，而 index.js 一个字节都不用改。
//
// 安全面（这条路由能写盘，必须比读接口更严）：
//   1. 只允许回环 Host —— 挡 DNS rebinding（相似攻击索引里对 index.js 的硬要求）。
//   2. 带 Origin 头时必须也是本机页面；浏览器里 file:// 页面的 Origin 是字面量
//      'null'（truthy），这里显式拒绝（与 server.js 的 isLoopbackOrigin 一致）。
//   3. POST 必须 application/json（跨站表单发不出来，必须预检）。
//   4. body 上限 8KB，且只认白名单字段（见 config.js 的 WRITABLE）。
//   5. GET 的返回值由 publicConfig() 生成，结构上就没有 apiKey 这个键。

import { loadConfig, publicConfig, saveConfig } from './config.js'

const PREFIX = '/deskpet/config'
const MAX_BODY = 8 * 1024
// readBody 超限时的返回值标记：调用方据此知道"413 已写出"，不再重复回 400。
const TOO_LARGE = Symbol('body-too-large')
// verify 的超时：8 秒内拿不到模型响应就判超时，别让核对请求一直挂着。
const VERIFY_TIMEOUT_MS = 8000

/** Host / Origin 是否属于本机页面。允许省略（Node 侧 curl、Electron preload）。 */
function isLoopbackHost(hostHeader) {
  if (!hostHeader) return false
  const host = String(hostHeader).toLowerCase()
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}

function originIsLocal(origin) {
  if (!origin) return true // 没有 Origin：非浏览器发起的请求（preload 桥 / curl）
  if (origin === 'null') return false // file:// 页面的 Origin 是字面量 'null'，无法证明来源
  try {
    const u = new URL(String(origin))
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.host)
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function readBody(req, res, limit = MAX_BODY) {
  return new Promise((resolve) => {
    let size = 0
    let body = ''
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        // 超限：先写出 413 响应，等它 flush 完再断开连接。只 destroy 会让客户端
        // 收到 ECONNRESET（RST），看不到一个可读的 413。这里 res 作为参数传入，
        // 先 end 再在 finish 后 destroy，顺序保证 413 先到客户端。
        try {
          res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: 'body-too-large' }))
          res.on('finish', () => { try { req.destroy() } catch { /* 忽略 */ } })
        } catch { /* headers 已发，忽略 */ }
        finish(TOO_LARGE)
        return
      }
      body += chunk
    })
    req.on('end', () => {
      if (!body) return finish({})
      try { finish(JSON.parse(body)) } catch { finish(null) }
    })
    req.on('error', () => finish(null))
  })
}

/**
 * 验证一组模型连接参数是否可用（只读，不写盘）。
 *
 * 请求体 { apiKey?, baseURL?, model? } —— 三者都可省略，缺省的从 loadConfig 取现值。
 * 动作：POST {baseURL}/chat/completions（openai 兼容），body 只发一条 ping。
 *
 * 响应里**绝不出现 apiKey**，只回 ok / error / status / detail。
 */
async function handleVerify(req, res, configPath) {
  // 只读也守同一套安全边界：非 POST 405、非本机 403、非 JSON 415。
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
    return
  }
  if (!isLoopbackHost(req.headers?.host) || !originIsLocal(req.headers?.origin)) {
    sendJson(res, 403, { ok: false, error: 'forbidden' })
    return
  }
  const type = String(req.headers?.['content-type'] ?? '').toLowerCase()
  if (!type.includes('application/json')) {
    sendJson(res, 415, { ok: false, error: '需要 application/json' })
    return
  }
  const body = await readBody(req, res)
  if (body === TOO_LARGE) return
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: 'bad-json' })
    return
  }

  // 现值兜底：没传的字段从本机配置取，确保"不带 body 也验证已存配置"。
  const current = loadConfig(configPath)
  const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : current.apiKey
  const baseURL = typeof body.baseURL === 'string' && body.baseURL.trim()
    ? body.baseURL.trim().replace(/\/+$/, '')
    : current.baseURL
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : current.model

  if (!apiKey) {
    sendJson(res, 200, { ok: false, error: 'no-key' })
    return
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS)
  try {
    let resp
    try {
      resp = await fetch(`${baseURL}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
        signal: controller.signal,
      })
    } catch (error) {
      if (error?.name === 'AbortError') {
        sendJson(res, 200, { ok: false, error: 'timeout' })
        return
      }
      // 网络失败（DNS 解析不出来、连接被拒、TLS 握手失败……）
      const detail = String(error?.message ?? error).slice(0, 300)
      sendJson(res, 200, { ok: false, error: 'network', detail })
      return
    }

    const status = resp.status
    if (status === 401 || status === 403) {
      sendJson(res, 200, { ok: false, error: 'unauthorized', status })
      return
    }

    if (resp.ok) {
      let data = null
      try { data = await resp.json() } catch { /* 非 JSON 响应体，按结构失败处理 */ }
      if (data && Array.isArray(data.choices)) {
        sendJson(res, 200, { ok: true })
        return
      }
      // 2xx 但结构没有 choices —— 当作网络/协议异常，附上可读 detail。
      const detail = data && data.error && data.error.message
        ? String(data.error.message).slice(0, 300)
        : '接口响应里没有 choices'
      sendJson(res, 200, { ok: false, error: 'network', status, detail })
      return
    }

    // 其它非 2xx（400/404/429/5xx……）：读出错消息，内容截断，绝不把响应体整段吐出。
    let detail = ''
    try {
      const text = await resp.text()
      detail = String(text).slice(0, 300)
    } catch { /* 忽略 */ }
    sendJson(res, 200, { ok: false, error: 'network', status, detail })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把配置端点挂到 webServer 上。
 *
 * @param {{ register: Function }} webServer
 * @param {{
 *   configPath?: string|null, logger?: any,
 *   onSaved?: (result: { path: string, changedKeys: string[] }) => void,
 * }} [options]
 *   onSaved：POST 成功后的回调。runtime-host 用它把新 key 热装进已经跑起来的
 *   ctx（否则填完 key 还得重启一次桌宠才生效）。回调抛异常不影响响应。
 * @returns {Function} disposer
 */
export function registerConfigRoutes(webServer, options = {}) {
  const { configPath = null, logger = null, onSaved = null } = options

  return webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: async (req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '')

      // 只读验证端点：真的连一次模型服务（openai 兼容 chat/completions），
      // 判断"key / baseURL / model"这一组到底能不能用。不写盘、不调模型生成，
      // max_tokens:1 只发一条 ping，几乎不花额度。放在子路径判断之前，这样
      // 只有 `/deskpet/config/verify` 这个精确子路径被认领，其它子路径仍 404。
      if (pathname === PREFIX + '/verify') {
        await handleVerify(req, res, configPath)
        return
      }

      // 严格等于 /deskpet/config：注册的是前缀，但这里不接受子路径。
      if (pathname !== PREFIX) {
        sendJson(res, 404, { ok: false, error: 'not-found' })
        return
      }
      if (!isLoopbackHost(req.headers?.host) || !originIsLocal(req.headers?.origin)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const view = publicConfig(configPath)
        // 逐字段挑出来发，而不是 spread —— 将来 publicConfig 里加了别的字段，
        // 也不会顺手把敏感信息带出去。
        sendJson(res, 200, {
          hasKey: view.hasKey === true,
          baseURL: view.baseURL,
          model: view.model,
        })
        return
      }

      if (req.method === 'POST') {
        const type = String(req.headers?.['content-type'] ?? '').toLowerCase()
        if (!type.includes('application/json')) {
          sendJson(res, 415, { ok: false, error: '需要 application/json' })
          return
        }
        const body = await readBody(req, res)
        if (body === TOO_LARGE) return // 413 已在 readBody 内写出
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, error: 'bad-json' })
          return
        }
        const result = saveConfig(body, configPath)
        if (result.error) {
          logger?.warn?.(`[deskpet-runtime] 写配置失败：${result.error}`)
          sendJson(res, 500, { ok: false, error: 'write-failed', detail: result.error })
          return
        }
        logger?.info?.(`[deskpet-runtime] 配置已更新：${result.changedKeys.join(',') || '(无变化)'}`)
        // 先回调再读快照：runtime-host 会在这里把新 key 装进活着的 ctx，
        // 响应里带回的 hasKey 也就跟"下一句话能不能用上模型"一致了。
        if (typeof onSaved === 'function' && result.changedKeys.length > 0) {
          try {
            onSaved({ path: result.path, changedKeys: result.changedKeys })
          } catch (error) {
            logger?.warn?.(`[deskpet-runtime] 配置热装失败：${error?.message ?? error}`)
          }
        }
        const view = publicConfig(configPath)
        sendJson(res, 200, {
          ok: true,
          hasKey: view.hasKey === true,
          baseURL: view.baseURL,
          model: view.model,
          changed: result.changedKeys,
        })
        return
      }

      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
    },
  })
}

export default registerConfigRoutes
