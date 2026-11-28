// runtime-host.mjs —— 在纯 Node 里把 index.js 的 apply() 真正跑起来的启动器。
//
// 为什么单独一个文件：Electron 的主进程（main.js）和命令行调试入口（start.mjs）
// 必须走**同一条**启动路径，否则"Electron 里能跑、命令行里跑不起来"这类分叉
// 永远查不完。这里是唯一实现，两个入口都只是调它。
//
// 启动顺序（顺序本身是契约，别调换）：
//   1. loadConfig()                     读 ~/.deskpet/config.json（没有就用默认值）
//   2. createFileStorage({ dataDir })   本地 JSON 存储；构造时就 mkdir
//   3. createWebServer({ host, port })  node:http 适配器（此时还没 listen）
//   4. createLlm({ config })            有 apiKey 才建；没有就不注入 → index.js 走本地台词
//   5. createCtx({ storageDomain, webServer, llm?, config })
//   6. apply(ctx, {}, options)          注册 /deskpet 路由、装配内核并限制文件读取
//   7. await storageDomain.ready        等 storageDomain.open() 完成（内部异步触发）
//   8. await 30ms                       让 hydrate()/kickProfile() 那一拍跑完
//   9. await listen()                   最后才监听 —— 先有路由再开门
//
// 为什么 7、8 在 9 之前：listen 一旦成功，渲染层立刻开始轮询 /deskpet/state。
// 如果存储还没 hydrate 完就开门，第一次拿到的是空情绪/空记忆的状态，界面上会
// 闪一下"刚出生"的样子再跳回真实状态。宁可晚 30ms 开门。
//
// 端口：先用 config.port；被占用（EADDRINUSE）就退到 port 0（内核分配），
// 并把**实际端口**报回去。退回时复用同一个 server 实例，路由不受影响。

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, resolveConfigPath } from '../runtime/config.js'
import { createCtx } from '../runtime/ctx.js'
import { createLlm } from '../runtime/llm.js'
import { createFileStorage } from '../runtime/storage.js'
import { createWebServer } from '../runtime/server.js'
import { registerConfigRoutes } from '../runtime/config-route.js'
import { registerStaticRoutes } from '../runtime/static-route.js'
import { apply } from '../../index.js'

/** 等 storageDomain.ready 的上限。超时不致命：这次运行不落盘，但界面照开。 */
const STORAGE_READY_TIMEOUT_MS = 5000

/** hydrate 之后给的一小拍，与 runtime/self-test.mjs 的 runScenario 一致。 */
const HYDRATE_SETTLE_MS = 30

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 浏览器打开 / 时要吐出来的那几个文件。
 *
 * 全部用 fileURLToPath 算绝对路径，不手写 '../..' 这类字符串：
 * 本文件在 standalone/electron/ 下，往上一级是 standalone/，再往上是项目根
 * （deskpet-kit/）。用 URL 解析的话，将来挪文件只会在这里报错，而不是
 * 悄悄把某个挂载点指到空目录、浏览器打开一张白页。
 *
 * 为什么要挂 client.js：renderer.html 里写的是 <script src="../../client.js">，
 * 那是给 file:// 准备的相对路径。浏览器访问 http://127.0.0.1:7340/ 时，
 * '/renderer.html' 的 '../../client.js' 会被解析成 '/client.js' —— 所以这里
 * 必须提供同名路由，页面才不用改。client.js 在项目根（受保护，只读不改）。
 *
 * 挂载表是**白名单**：这个服务只对外吐这四项，多一个文件都不会漏出去。
 * 通用静态服务器一旦根目录写错，会把 ~/.deskpet/config.json（含 API key）端出去，
 * 这里结构上不可能发生。
 */
function buildStaticMounts() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return [
    { path: '/', file: path.join(here, 'renderer.html') },
    { path: '/renderer.js', file: path.join(here, 'renderer.js') },
    { path: '/vendor/', dir: path.join(here, 'vendor') },
    { path: '/client.js', file: fileURLToPath(new URL('../../client.js', import.meta.url)) },
  ]
}

/**
 * 在同一个 server 实例上再 listen 一次，拿一个内核分配的端口。
 *
 * 为什么不新建 createWebServer：apply() 已经把路由注册进这个适配器的闭包里
 * （register 是闭包内的 routes 数组）。换实例等于把 /deskpet 全丢了，窗口打开
 * 只会 404。而 Node 的 http.Server 在 listen 失败（EADDRINUSE）之后仍可再次
 * listen —— 它并没有进入 listening 状态，所以直接复用是安全的。
 */
function listenOnEphemeral(webServer, host) {
  return new Promise((resolve, reject) => {
    const server = webServer.server
    server.once('error', reject)
    server.listen(0, host, () => {
      server.off('error', reject)
      resolve(server.address())
    })
  })
}

async function listenWithFallback(webServer, host, port) {
  try {
    const address = await webServer.listen()
    return { address, fellBack: false }
  } catch (error) {
    if (error?.code !== 'EADDRINUSE') throw error
    const address = await listenOnEphemeral(webServer, host)
    return { address, fellBack: true }
  }
}

async function waitReady(ready, ms) {
  let timer = null
  try {
    return await Promise.race([
      ready,
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 起 runtime。成功返回句柄；失败时自己收拾干净（关 server、关 storage）再抛。
 *
 * 契约（传 options.config 内联对象时）：必须**成对**提供 configPath 与 dataDir，
 * 否则抛错。原因见函数体内的断言——漏传 configPath 会让 configPath 回落到
 * resolveConfigPath()（真实 ~/.deskpet/config.json），用户在界面 POST 填 key 就写进
 * 真实档案；漏传 dataDir 会让 createFileStorage 里 mkdirSync(undefined) 抛 TypeError。
 * 不传 options.config（走 loadConfig 默认路径）则无此约束。
 *
 * @param {object} [options]
 * @param {string} [options.configPath]  配置文件的读+写位置（$DESKPET_CONFIG 覆盖优先）
 * @param {object} [options.config]      内联配置对象；传它必须同时给 configPath + dataDir
 * @param {string} [options.dataDir]     存储数据目录
 * @param {string} [options.host]        监听地址（回环白名单）
 * @param {number} [options.port]        监听端口（0 = 内核分配）
 * @param {object} [options.logger]      日志器（默认 console）
 * @param {number} [options.settleMs]    hydrate 后等待毫秒
 * @returns {Promise<{
 *   baseUrl: string, host: string, port: number, fellBack: boolean,
 *   hasApiKey: boolean, config: object, ctx: object,
 *   close: () => Promise<void>,
 * }>}
 */
export async function startRuntime(options = {}) {
  // 配置文件位置：$DESKPET_CONFIG 覆盖优先，否则 ~/.deskpet/config.json。
  // 配置端点和热装都钉在同一个文件上，避免"写进 A、读的是 B"。
  //
  // 注意 options.configPath 必须**同时**作用于"读"和"写"。
  // 早先这里写的是 `options.config ?? loadConfig()`，于是传了 configPath 只影响
  // 配置端点写哪个文件，loadConfig() 照样读默认的 ~/.deskpet/config.json
  // —— 调用方以为自己隔离到临时目录了，实际 dataDir 还是用户真实的，
  // 测试数据直接写进用户的档案和记忆（实测踩过一次，污染了真档案）。
  const explicitConfigPath = options.configPath
    ?? (typeof options.config?.configPath === 'string' ? options.config.configPath : null)
  const config = options.config ?? loadConfig(explicitConfigPath ?? undefined)
  const host = options.host ?? config.host ?? '127.0.0.1'
  const port = Number.isInteger(options.port) ? options.port : (config.port ?? 7340)
  const dataDir = options.dataDir ?? config.dataDir
  const logger = options.logger ?? console
  const settleMs = Number.isInteger(options.settleMs) ? options.settleMs : HYDRATE_SETTLE_MS
  const configPath = explicitConfigPath ?? config.configPath ?? resolveConfigPath()

  // P1-1：内联 config 契约闭合。传 options.config 裸对象时，configPath 与 dataDir
  // 都必须显式解析到非空值。否则 configPath 会回落到 resolveConfigPath()（真实
  // ~/.deskpet/config.json），用户在界面 POST 填 key 就写进真实档案；dataDir 为
  // undefined 则 createFileStorage 里 mkdirSync(undefined) 直接抛 TypeError。
  // 早先这里只挡了"configPath 读 A 写 B"的一半，漏了这条内联路径。
  if (options.config) {
    const providedConfigPath = options.configPath ?? config.configPath
    const providedDataDir = options.dataDir ?? config.dataDir
    if (typeof providedConfigPath !== 'string' || !providedConfigPath) {
      throw new Error('startRuntime: 传 config 时必须同时给 configPath（options.configPath 或 config.configPath），避免污染真实档案')
    }
    if (typeof providedDataDir !== 'string' || !providedDataDir) {
      throw new Error('startRuntime: 传 config 时必须同时给 dataDir（options.dataDir 或 config.dataDir），避免污染真实档案')
    }
  }

  const log = (msg) => (logger.log ?? console.log).call(logger, msg)
  const warn = (msg) => (logger.warn ?? console.warn).call(logger, msg)

  const storageDomain = createFileStorage({ dataDir })
  const webServer = createWebServer({ host, port, logger })

  // 有 key 才注入 llm。没 key 时**不注入**，于是 index.js 的 optionalService(ctx,'llm')
  // 拿到 undefined，reply() 直接走 localLine(mood) —— 不报错、不打警告、不清空记忆。
  // 反过来如果强行注入一个没 key 的 llm，每说一句话都会走一次失败链路并 warn 一行，
  // 日志噪音大且无意义。
  // 只信一个真值源：apiKey 是否非空。hasApiKey 本就是从 apiKey 派生，手工传入的
  // 内联 config 若只填 apiKey 漏了 hasApiKey，双重条件会静默判 false，明明有 key
  // 却不注入 llm、桌宠退回本地台词还不报错。
  const hasApiKey = typeof config.apiKey === 'string' && config.apiKey.trim().length > 0
  let activeLlm = hasApiKey ? createLlm({ config, logger }) : null

  // index.js 的 modelChain() 靠这两个字段算候选（follow 模式）。这里用**可变对象**：
  // 用户在设置浮层里改了 model，热装时原地改写，模型链下一次调用就读到新值，
  // 不用重建 ctx（重建等于把内核状态全丢了）。
  const runtimeConfig = {
    provider: config.provider ?? 'deepseek',
    model: config.model ?? 'deepseek-chat',
  }

  const ctx = createCtx({
    ...(activeLlm ? { llm: activeLlm } : {}),
    storageDomain,
    webServer,
    config: runtimeConfig,
    logger,
  })

  /**
   * 用户刚在设置浮层里存了 key（POST /deskpet/config 成功）→ 装进活着的 ctx。
   *
   * 不热装的后果是"填完还得好重启一次"，而重启这件事用户根本不会想到。
   * 装法是 ctx.provide('llm', …)：这是 ctx 的公开接口，index.js 的
   * optionalService(ctx,'llm') 走 ctx.get()，读的就是同一张 services 表。
   * 所以下一次 whisper()/generateReply() 立刻能用上模型，记忆和情绪状态一个都不丢。
   *
   * 换 key 时直接换一个 llm 实例（createLlm 把 baseURL/apiKey/model 闭在闭包里，
   * 改不动），旧实例没有需要释放的资源，交给 GC 即可。
   */
  const applySavedConfig = () => {
    const next = loadConfig(configPath ?? null)
    runtimeConfig.provider = next.provider ?? runtimeConfig.provider
    runtimeConfig.model = next.model ?? runtimeConfig.model
    if (next.hasApiKey && next.apiKey) {
      activeLlm = createLlm({ config: next, logger })
      ctx.provide('llm', activeLlm)
      log(`[deskpet] 已接入模型：${next.model} @ ${next.baseURL}`)
    } else if (activeLlm) {
      activeLlm = null
      ctx.provide('llm', null)
      log('[deskpet] API key 已清除，回到本地台词')
    }
  }

  // storageDomain.ready 会在 open() 成功时 resolve 出 domain 对象。即使我们等超时了，
  // 它稍后仍可能 resolve —— 记下来，退出时才有东西可关。
  let domain = null
  let closed = false
  storageDomain.ready.then((d) => { domain = d }).catch(() => {})

  const close = async () => {
    if (closed) return
    closed = true
    // 顺序：先关门（不再接新请求），再落盘关存储。
    // 反过来会让最后一个 inflight 请求撞上已关闭的 domain。
    try { await webServer.close() } catch (error) { warn(`[deskpet] 关服务失败：${error?.message ?? error}`) }
    // apply 的 effect disposer 也会关一次；domain.close() 自带 closed 幂等检查，安全。
    try { await domain?.close?.() } catch (error) { warn(`[deskpet] 关存储失败：${error?.message ?? error}`) }
  }

  try {
    // 配置端点必须在 listen 之前挂上：webServer.register 只是往闭包的 routes
    // 数组里塞一条，开门后再注册也能用，但会有一段"打开页面时 404"的窗口。
    // 前缀 '/deskpet/config' 比 index.js 的 '/deskpet' 长，matchRoute 最长前缀
    // 优先，所以这条先命中，index.js 一个字节都不用改。
    registerConfigRoutes(webServer, {
      configPath,
      logger,
      onSaved: applySavedConfig,
    })

    // 静态资源：让浏览器打开 http://127.0.0.1:<port>/ 就能直接见到桌宠。
    // 注册的是 path:'/'，靠 server.js 的 matchRoute「最长前缀优先」排在
    // '/deskpet/config' 和 '/deskpet' 之后 —— index.js 一个字节都不用改。
    registerStaticRoutes(webServer, { mounts: buildStaticMounts(), logger })

    apply(ctx, {}, { allowUserFilePaths: false, persistAppearanceSettings: true })

    // apply 里 open() 是 fire-and-forget，只等第一次成功。
    domain = await waitReady(storageDomain.ready, STORAGE_READY_TIMEOUT_MS)
    if (!domain) {
      warn('[deskpet] 存储 5 秒内没就绪，继续启动（这次运行不落盘）')
    }
    // 让 hydrate / kickProfile / loadAppearance 那几拍跑完开门。
    await sleep(settleMs)

    const { address, fellBack } = await listenWithFallback(webServer, host, port)
    const actualPort = address.port
    const baseUrl = `http://${host}:${actualPort}`

    if (fellBack) {
      warn(`[deskpet] 端口 ${port} 被占用，已改用 ${actualPort}`)
    }
    log(`[deskpet] runtime 已就绪：${baseUrl}/deskpet （数据目录 ${dataDir}）`)
    if (!hasApiKey) {
      log('[deskpet] 未配置 API key，桌宠只会说本地台词')
      log(`[deskpet] 想接模型：用桌宠界面里的设置浮层填（写入 ${configPath}）`)
    }

    return {
      baseUrl,
      host,
      port: actualPort,
      fellBack,
      hasApiKey,
      config,
      configPath,
      ctx,
      get domain() { return domain },
      close,
    }
  } catch (error) {
    // 起不来也别把半开的东西留在进程里（端口泄漏会让下次启动直接失败）。
    await close()
    throw error
  }
}

export default startRuntime
