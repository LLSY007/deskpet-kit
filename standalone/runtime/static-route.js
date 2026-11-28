// 独立运行时：静态文件托管。
//
// 为什么需要它：桌宠界面（renderer.html + renderer.js + vendor/react + client.js）
// 原本是给 Electron 用 file:// 打开的。现在改成"浏览器直接访问 http://127.0.0.1:7340/"，
// 那么这些资源必须由同一个服务吐出来 —— 否则打开 / 只是一张白页。
//
// 为什么不做成通用静态服务器（express.static 那种）而是显式 listing 挂载表：
//   1. 这个服务只对外暴露**明确列出来**的四个路径，多一个文件都不会漏出去。
//      通用静态服务器一旦根目录写错，会把 ~/.deskpet/config.json（含 API key）
//      一起端出去。这里结构上不可能发生。
//   2. 挂载表就是契约文档，读代码即知道暴露了什么。
//
// 路由怎么和 index.js 的 /deskpet 共存：
//   本模块注册的是 kind:'prefix', path:'/' —— 匹配一切，但 server.js 的 matchRoute
//   是"最长前缀优先"，所以 '/deskpet/config'(15) > '/deskpet'(8) > '/'(1)，
//   index.js 的路由永远先命中，一个字节都不用改。
//
// 安全面：
//   - 只服务挂载表内的路径，其余一律 404（不列目录）。
//   - 目录挂载做路径穿越防护：解码后拒绝 '..' / 空字节，并且用 path.relative
//     确认最终路径没有跑出挂载根（字符串穿越已拦）。注意：path.relative 是纯字符串
//     比较，不解析符号链接，所以挂载目录内不能出现指向外部的 symlink——挂载目录
//     必须受控（当前 vendor 只含受控生产文件，无 symlink）。
//   - 静态资源是公开代码，不带任何用户数据，所以 CORS 给 '*' 是安全的。

import { readFile } from 'node:fs/promises'
import path from 'node:path'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * 把 URL pathname 映射到磁盘文件。返回 null 表示"不该由我处理"。
 *
 * @param {string} pathname 已解码前的原始路径（以 / 开头）
 * @param {Array<{path: string, file?: string, dir?: string}>} mounts
 * @returns {{ file: string } | { redirect: string } | null}
 */
function resolveMount(pathname, mounts) {
  // 先按"最长挂载优先"挑，和路由匹配的口径保持一致。
  const sorted = [...mounts].sort((a, b) => b.path.length - a.path.length)
  for (const mount of sorted) {
    if (mount.file) {
      // 精确挂载：/ 和 /renderer.js、/client.js
      const wanted = mount.path === '/' ? ['/', '/index.html'] : [mount.path]
      if (wanted.includes(pathname)) return { file: mount.file }
      continue
    }
    if (!mount.dir) continue
    // 目录挂载：/vendor/*。前缀必须落在路径分隔符上，避免 /vendorx 被当成 /vendor。
    const prefix = mount.path.endsWith('/') ? mount.path.slice(0, -1) : mount.path
    if (pathname === prefix) return { redirect: prefix + '/' }
    if (!pathname.startsWith(prefix + '/')) continue

    let rest
    try {
      rest = decodeURIComponent(pathname.slice(prefix.length))
    } catch {
      return null // 坏编码（比如 %ZZ）——当不存在处理
    }
    if (!rest || rest === '/') return null
    // 空字节能截断底层路径；'..' 直接拒绝（后面还有一道 path.relative 兜底）。
    if (rest.includes('\0')) return null
    if (rest.split('/').some((seg) => seg === '..')) return null

    const base = path.resolve(mount.dir)
    const target = path.resolve(base, '.' + rest)
    // 关键的一道：解析后必须还在 base 里面（纯字符串比较，符号链接不在拦截范围）。
    const rel = path.relative(base, target)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    return { file: target }
  }
  return null
}

/**
 * 把静态挂载表挂到 webServer 上。
 *
 * @param {{ register: Function }} webServer
 * @param {{
 *   mounts: Array<{ path: string, file?: string, dir?: string }>,
 *   logger?: any,
 * }} options
 * @returns {Function} disposer
 */
export function registerStaticRoutes(webServer, options = {}) {
  const { mounts = [], logger = null } = options

  return webServer.register({
    kind: 'prefix',
    path: '/',
    // 'public'：这些是公开代码，允许任意来源读（跨端口调试不折腾）。
    // /deskpet/* 走 server.js 的默认 'loopback' 策略，不跟着放宽。
    cors: 'public',
    handler: async (req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname

      const hit = resolveMount(pathname, mounts)
      if (!hit) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('404 not found')
        return
      }
      if (hit.redirect) {
        res.writeHead(302, { location: hit.redirect })
        res.end()
        return
      }

      let body
      try {
        body = await readFile(hit.file)
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'EISDIR') {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('404 not found')
          return
        }
        logger?.warn?.(`[deskpet-runtime] 读静态文件失败 ${hit.file}：${error?.message ?? error}`)
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('500')
        return
      }

      res.writeHead(200, {
        'content-type': mimeFor(hit.file),
        'content-length': String(body.byteLength),
        // 开发期改文件要立刻看到，别让浏览器拿缓存糊弄人。
        'cache-control': 'no-cache',
      })
      // HEAD 只要头，不要体。浏览器基本不这么请求，但 curl -I 会。
      if (req.method === 'HEAD') { res.end(); return }
      res.end(body)
    },
  })
}

export default registerStaticRoutes
