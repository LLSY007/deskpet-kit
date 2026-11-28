#!/usr/bin/env node
// isolation-audit.mjs —— 分发前的隔离审计：把"红线"写成可自动跑的断言。
//
// 为什么需要这个文件：
// 桌宠最早是 DSH 插件形态，它往宿主的 systemPrompt 里注册了三段人格，
// 于是这个 profile 下**每一个会话、每一个 agent、每一个子代理**都吃到
// "你是小桌宠，住在用户电脑桌面上的一个存在……"，
// 把用户的助手对话污染成桌宠语气。这是真实发生过的事故
// （2026-11-23：会话转录里每个 request 都带着 9 个 deskpet_* 工具 schema）。
//
// 现在桌宠要做成独立应用分发给别人、接 DeepSeek API。分发的红线只有一条：
//
//     **桌宠不能改用户的助手。**
//
// 这个脚本查四层，每一条断言写的是**红线**（不可破的不变量），不是实现细节：
// 重构不该让这里变红；但任何一条红线被破，这里必须变红。
//
//   A 静态｜独立版目录（standalone/）：没有外网地址、没有遥测、不碰 DSH 数据目录
//   B 静态｜共享内核（index.js + src/core）：对 DSH 的读取面只限"用户自己指定的路径"
//   C 动态｜独立运行时：存而不注入、key 不外泄、只监听回环
//   D 动态｜DSH 插件形态：三道闸的默认值必须还是"关"
//
// 跑法：node test/isolation-audit.mjs

import { readdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, extname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'

import { makeCtx, ok, eq, summary } from './harness.mjs'
import { apply, Config } from '../index.js'
import { resolveConfig } from '../src/core/config.js'
import { createCtx } from '../standalone/runtime/ctx.js'
import { createWebServer } from '../standalone/runtime/server.js'
import { createFileStorage } from '../standalone/runtime/storage.js'
import { loadConfig, saveConfig, publicConfig } from '../standalone/runtime/config.js'
import { registerConfigRoutes } from '../standalone/runtime/config-route.js'
import { createLlm } from '../standalone/runtime/llm.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const STANDALONE = join(ROOT, 'standalone')
const SRC = join(ROOT, 'src', 'core')
const quiet = { log() {}, warn() {}, error() {}, debug() {}, info() {} }

// ───────────────────────────────────────────────────────────────
// 扫描工具
// ───────────────────────────────────────────────────────────────

// assets/ 是下载的第三方静态素材（美术/字体/音效/特效代码样本），不是共享内核代码。
// B4 的红线是「桌宠内核不发外部请求」，素材里的出处署名 URL（如 pixelfx 注释里的
// www.spritefusion.com）给人看的，不是请求；与 vendor/dist/node_modules 同类跳过。
const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'out', 'assets'])
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.html', '.json'])

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

/** 去掉注释：判断"这段代码真的会发起请求"时，注释里的 URL 不算。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
}

const URL_RE = /\bhttps?:\/\/([^\s'"`<>)\\]+)/g

/** 从 URL 权威段里取出主机名。 */
function hostOf(authority) {
  const a = authority.split(/[/?#]/)[0]
  const at = a.lastIndexOf('@')
  const bare = at >= 0 ? a.slice(at + 1) : a
  if (bare.startsWith('[')) {
    const close = bare.indexOf(']')
    return close >= 0 ? bare.slice(0, close + 1) : bare
  }
  const colon = bare.indexOf(':')
  return colon >= 0 ? bare.slice(0, colon) : bare
}

/** 扫一个目录里的所有 URL 主机，返回 Map<host, Set<相对路径>>。 */
function scanHosts(dir, { codeOnly = true } = {}) {
  const map = new Map()
  for (const file of walk(dir)) {
    if (codeOnly && !CODE_EXT.has(extname(file))) continue
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(URL_RE)) {
      const host = hostOf(m[1])
      if (!map.has(host)) map.set(host, new Set())
      map.get(host).add(relative(dir, file))
    }
  }
  return map
}

/** 扫一个目录里的关键字命中。 */
function scanKeyword(dir, re) {
  const hits = []
  for (const file of walk(dir)) {
    if (!CODE_EXT.has(extname(file))) continue
    const text = stripComments(readFileSync(file, 'utf8'))
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      if (re.test(line)) hits.push(`${relative(dir, file)}:${i + 1} ${line.trim().slice(0, 90)}`)
      re.lastIndex = 0
    })
  }
  return hits
}

/** 命中行前后开一个窗口，用来判断"这处引用属于哪种用途"。 */
function windowOf(file, needle, radius = 8) {
  const lines = readFileSync(file, 'utf8').split('\n')
  const hits = []
  lines.forEach((line, i) => {
    if (!line.includes(needle)) return
    const from = Math.max(0, i - radius)
    const to = Math.min(lines.length, i + radius + 1)
    hits.push({ line: i + 1, text: lines.slice(from, to).join('\n') })
  })
  return hits
}

// ───────────────────────────────────────────────────────────────
// A 静态：独立版目录
// ───────────────────────────────────────────────────────────────

console.log('\n[A] 静态：独立版目录（standalone/）')

// A1 没有 prompt 组装面。
// 这是"独立版不可能污染别人"的第一性依据：只要没有 assemble，
// 注册进 systemPrompt 的东西就没有任何出口。注释里提到不算。
const assembleHits = scanKeyword(STANDALONE, /assemble/)
ok('A1 独立版没有 prompt 组装面（无 assemble 调用）', assembleHits.length === 0, assembleHits.join(' | '))

// A2 外部主机白名单：回环 + DeepSeek 官方端点。
// 桌宠只允许往"用户自己填的 baseURL"发请求；代码里写死的地址只能是这两种。
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const SERVICE = new Set(['api.deepseek.com'])
// 保留给反例断言用的假域名：只能出现在测试/假服务器文件里。
const RESERVED_TEST = new Set(['example.test', 'evil.example.com'])
// 唯一允许的动态主机：启动器拼 baseURL 用的 ${host}，其取值被 host 白名单夹住。
const DYNAMIC_ALLOW = new Map([['${host}', 'electron/runtime-host.mjs']])

const hostMap = scanHosts(STANDALONE)
const badHosts = []
for (const [host, files] of hostMap) {
  const fileList = [...files]
  if (LOOPBACK.has(host) || SERVICE.has(host)) continue
  if (RESERVED_TEST.has(host)) {
    const outsideTest = fileList.filter((f) => !/(test|mock)/i.test(f))
    if (outsideTest.length) badHosts.push(`${host} 出现在非测试文件：${outsideTest.join(', ')}`)
    continue
  }
  if (DYNAMIC_ALLOW.has(host)) {
    const outside = fileList.filter((f) => f !== DYNAMIC_ALLOW.get(host))
    if (outside.length) badHosts.push(`${host} 出现在非预期文件：${outside.join(', ')}`)
    continue
  }
  badHosts.push(`${host} → ${fileList.join(', ')}`)
}
ok('A2 独立版只连回环与 DeepSeek 官方端点', badHosts.length === 0, badHosts.join(' | '))

// A3 没有遥测/统计/追踪。
// 分发给别人的东西一旦带统计上报，就等于把别人的使用情况送出去了。
const TELEMETRY = /telemetry|analytics|sentry|mixpanel|amplitude|posthog|umami|gtag|doubleclick|tracking|beacon|plausible|matomo|segment\.io/i
const telemetryHits = scanKeyword(STANDALONE, TELEMETRY)
ok('A3 独立版没有任何遥测/统计/追踪', telemetryHits.length === 0, telemetryHits.join(' | '))

// A4 不碰 DSH 的用户数据目录。
// DSH 的会话与设置在 ~/.dsh。桌宠独立版没有理由读它 —— 读了就是"偷看别人的对话"。
const dshHits = scanKeyword(STANDALONE, /\.dsh\b|session\.v4|DSH_HOME/)
ok('A4 独立版不引用 DSH 的会话/设置目录', dshHits.length === 0, dshHits.join(' | '))

// A5 不绑定通配地址。
// 只在测试文件里出现的 0.0.0.0 是反例断言（证明它写不进去），不是绑定。
const wildcardHits = scanKeyword(STANDALONE, /0\.0\.0\.0|INADDR_ANY/)
  .filter((h) => !/(^|\/)(test|mock|.*-test\.mjs)/i.test(h))
ok('A5 独立版不出现 0.0.0.0 之类的通配绑定', wildcardHits.length === 0, wildcardHits.join(' | '))

// A6 不依赖 DSH 运行时包。
// 独立版要能在没装 DSH 的机器上跑（schemastery 是纯 schema 库，可以有）。
const dshImportHits = scanKeyword(STANDALONE, /@deepseek-ai\/dsh-/)
ok('A6 独立版不 import DSH 运行时包', dshImportHits.length === 0, dshImportHits.join(' | '))

// ───────────────────────────────────────────────────────────────
// B 静态：共享内核（两种形态共用的 index.js + src/core）
// ───────────────────────────────────────────────────────────────

console.log('\n[B] 静态：共享内核（index.js + src/core）')

// B1 index.js 里对 ~/.dsh 的引用，只允许出现在"用户自己指定的档案路径"解析处。
// 判据：命中点前后 8 行窗口里必须出现 profilePath。
const indexPathHits = windowOf(join(ROOT, 'index.js'), 'DSH_HOME')
  .concat(windowOf(join(ROOT, 'index.js'), '.dsh'))
const strayPathHits = indexPathHits.filter((h) => !/profilePath/.test(h.text))
ok('B1 index.js 只在用户指定的档案路径处碰 ~/.dsh',
  strayPathHits.length === 0,
  strayPathHits.map((h) => `index.js:${h.line}`).join(', '))

// B2 src/core 里的 ~/.dsh 只允许出现在给用户看的提示文案里。
const coreHits = windowOf(join(SRC, 'config.js'), 'DSH_HOME')
const strayCoreHits = coreHits.filter((h) => !/hint|相对路径/.test(h.text))
ok('B2 src/core 里的 ~/.dsh 只出现在提示文案', strayCoreHits.length === 0,
  strayCoreHits.map((h) => `config.js:${h.line}`).join(', '))

// B3 共享内核不写宿主会话。
// 桌宠只读事件（记住你说的话），不往你的会话里插话/写消息。
const sessionWriteHits = scanKeyword(ROOT, /sessions\.(create|append|insert|push|write|set|add|delete|clear)\s*\(/)
  .filter((h) => !h.startsWith('standalone/') && !h.startsWith('test/') && !h.startsWith('research/'))
ok('B3 共享内核不写宿主会话', sessionWriteHits.length === 0, sessionWriteHits.join(' | '))

// B4 共享内核（去掉注释）里不留外部主机。
// github.com 只允许出现在"素材出处"这类注释里 —— 那是给人看的，不是请求。
const coreHostHits = []
for (const [host, files] of scanHosts(SRC)) {
  if (LOOPBACK.has(host) || SERVICE.has(host)) continue
  if (host === 'github.com') continue // 只在注释里，B4 之后再单独核
  coreHostHits.push(`${host} → ${[...files].join(', ')}`)
}
for (const [host, files] of scanHosts(ROOT)) {
  if (LOOPBACK.has(host) || SERVICE.has(host) || host === 'github.com') continue
  if ([...files].every((f) => f.startsWith('standalone/') || f.startsWith('test/') || f.startsWith('research/'))) continue
  coreHostHits.push(`${host} → ${[...files].join(', ')}`)
}
ok('B4 共享内核（去注释）里没有外部主机', coreHostHits.length === 0, coreHostHits.join(' | '))

const githubCodeHits = scanKeyword(SRC, /github\.com/)
ok('B4b github.com 只出现在注释里（素材出处）', githubCodeHits.length === 0, githubCodeHits.join(' | '))

// B5 独立版启动器必须关掉"用户自定义文件路径"。
// 这是红线"独立版不读 DSH 目录"的结构性保证：不靠"配置恰好是空的"这种运气。
const hostSrc = readFileSync(join(STANDALONE, 'electron', 'runtime-host.mjs'), 'utf8')
ok('B5 独立版启动时关掉了用户自定义文件路径（allowUserFilePaths: false）',
  /apply\(\s*ctx\s*,\s*\{\s*\}\s*,\s*\{\s*allowUserFilePaths:\s*false\s*(?:,\s*persistAppearanceSettings:\s*true\s*)?\}\s*\)/.test(hostSrc),
  'runtime-host.mjs 的 apply() 调用没有带 allowUserFilePaths: false')

// ───────────────────────────────────────────────────────────────
// C 动态：独立运行时
// ───────────────────────────────────────────────────────────────

console.log('\n[C] 动态：独立运行时')

const SECRET = 'sk-ISOLATION-AUDIT-DO-NOT-LEAK-0123456789'
const tmpRoot = mkdtempSync(join(tmpdir(), 'deskpet-audit-'))

try {
  // C1 独立版的 ctx 只提供"存"的面，不提供"取"的面。
  const probe = createCtx({ config: { provider: 'deepseek', model: 'deepseek-chat' }, logger: quiet })
  const sp = probe.__internals.services.systemPrompt
  ok('C1 独立版 ctx.systemPrompt 只有 section（没有 assemble）',
    typeof sp.section === 'function' && sp.assemble === undefined && sp.variable === undefined && sp.context === undefined,
    Object.keys(sp).join(','))
  const tl = probe.__internals.services.tools
  ok('C1b 独立版 ctx.tools 只有 register（没有 schemas/definitions 对外取用面）',
    typeof tl.register === 'function' && tl.schemas === undefined && tl.definitions === undefined,
    Object.keys(tl).join(','))

  // C2 关键断言：apply() 之后人格段确实存在，但**跑完一整轮对话它从未被求值**。
  // 这一条同时证明两件事：插件在独立版照样装配（功能没丢），
  // 以及人格没有任何出口能进到模型请求里（污染不可能发生）。
  const dataDir = join(tmpRoot, 'data')
  const storageDomain = createFileStorage({ dataDir })
  const webServer = createWebServer({ host: '127.0.0.1', port: 0, logger: quiet })
  const mockLlm = {
    async *stream() {
      yield { type: 'text-delta', index: 0, text: '嗨，我在。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
    async resolveModelInfo() { return {} },
  }
  const ctx = createCtx({
    storageDomain,
    webServer,
    llm: mockLlm,
    config: { provider: 'deepseek', model: 'deepseek-chat' },
    logger: quiet,
  })

  // 计数器装在 apply 之前：任何一次对人格段 text() 的求值都会被记下来。
  const evaluated = []
  const services = ctx.__internals.services
  const originalSection = services.systemPrompt.section.bind(services.systemPrompt)
  services.systemPrompt.section = (def) => {
    if (def && typeof def.text === 'function') {
      const inner = def.text
      def.text = (...args) => { evaluated.push(def.name); return inner(...args) }
    }
    return originalSection(def)
  }

  apply(ctx, {}, { allowUserFilePaths: false })
  await storageDomain.ready
  await new Promise((r) => setTimeout(r, 30))

  const sectionNames = [...ctx.__internals.sections.keys()]
  ok('C2 桌宠在独立版照样装配出人格段（功能没丢）',
    sectionNames.includes('deskpet-identity') && sectionNames.includes('deskpet-feel') && sectionNames.includes('deskpet-state'),
    sectionNames.join(','))

  const toolNames = [...ctx.__internals.toolsMap.keys()].filter((n) => n.startsWith('deskpet_'))
  ok('C3 桌宠的 9 个工具在独立版只是被登记（没有对外取用面）', toolNames.length === 9, toolNames.join(','))

  const addr = await webServer.listen()
  ok('C4 独立版只监听回环', addr.address === '127.0.0.1', `实际绑定 ${addr.address}`)

  const sayRes = await fetch(`http://127.0.0.1:${addr.port}/deskpet/say`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好' }),
  })
  const sayBody = await sayRes.json()
  ok('C5 独立版对话链路照常（POST /deskpet/say 有回复）',
    sayRes.status === 200 && typeof sayBody.reply === 'string' && sayBody.reply.length > 0,
    JSON.stringify(sayBody).slice(0, 120))

  ok('C6 人格段从未被求值 —— 独立版没有任何污染出口', evaluated.length === 0,
    `被求值的段：${evaluated.join(', ')}`)

  await webServer.close()

  // C7 配置端点不泄露 key。
  const configPath = join(tmpRoot, 'config.json')
  saveConfig({ apiKey: SECRET, baseURL: 'https://api.deepseek.com', model: 'deepseek-chat' }, configPath)
  const cfgServer = createWebServer({ host: '127.0.0.1', port: 0, logger: quiet })
  registerConfigRoutes(cfgServer, { configPath, logger: quiet })
  const cfgAddr = await cfgServer.listen()
  const cfgText = await (await fetch(`http://127.0.0.1:${cfgAddr.port}/deskpet/config`)).text()
  ok('C7 /deskpet/config 响应里没有 key 明文', !cfgText.includes(SECRET), cfgText.slice(0, 120))
  const cfgBody = JSON.parse(cfgText)
  ok('C7b /deskpet/config 只回 hasKey/baseURL/model',
    Object.keys(cfgBody).sort().join(',') === 'baseURL,hasKey,model',
    Object.keys(cfgBody).join(','))
  const pub = publicConfig(configPath)
  ok('C7c publicConfig 不吐 key', !JSON.stringify(pub).includes(SECRET))
  await cfgServer.close()

  // C8 host 不能被写成非回环（config 面是唯一能改 host 的入口）。
  const badHost = saveConfig({ host: '0.0.0.0' }, configPath)
  ok('C8 host 写不进 0.0.0.0', !badHost.changedKeys.includes('host'), badHost.changedKeys.join(','))
  writeFileSync(configPath, JSON.stringify({ apiKey: SECRET, host: '0.0.0.0' }), 'utf8')
  ok('C8b 手改 config.json 的 0.0.0.0 也不采纳', loadConfig(configPath).host === '127.0.0.1',
    loadConfig(configPath).host)

  // C9 API key 只出现在 Authorization 头里。
  // key 绝不能进 URL（会进日志/浏览器历史）或请求体（会被中间代理记下）。
  let captured = null
  const fakeApi = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      captured = {
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n')
    })
  })
  await new Promise((resolve) => fakeApi.listen(0, '127.0.0.1', resolve))
  const fakePort = fakeApi.address().port
  const llm = createLlm({
    config: { baseURL: `http://127.0.0.1:${fakePort}`, apiKey: SECRET, model: 'deepseek-chat' },
    logger: quiet,
  })
  for await (const _chunk of llm.stream({
    provider: 'deepseek',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
    maxTokens: 32,
  })) { /* 读完即可 */ }
  fakeApi.close()

  ok('C9 请求打在 /chat/completions 上', captured?.url === '/chat/completions', captured?.url)
  ok('C9b URL 里没有 key', !String(captured?.url ?? '').includes(SECRET), captured?.url)
  ok('C9c 请求体里没有 key', !String(captured?.body ?? '').includes(SECRET), captured?.body?.slice(0, 120))
  ok('C9d key 只在 Authorization 头里', captured?.headers?.authorization === `Bearer ${SECRET}`,
    String(captured?.headers?.authorization))
} catch (error) {
  ok('C 动态审计跑完没有抛异常', false, error?.stack ?? String(error))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

// ───────────────────────────────────────────────────────────────
// D 动态：DSH 插件形态的三道闸
// ───────────────────────────────────────────────────────────────

console.log('\n[D] 动态：DSH 插件形态的闸门默认值')

const defaults = resolveConfig(Config, {})
ok('D1 默认不注入人格（injectPersona=false）', defaults.injectPersona === false, String(defaults.injectPersona))
ok('D1b 默认不暴露桌宠工具（exposeTools=false）', defaults.exposeTools === false, String(defaults.exposeTools))
ok('D1c 默认不旁观你的 DSH 对话（watchSessions=false）', defaults.watchSessions === false, String(defaults.watchSessions))

const pluginCtx = makeCtx({ withStorage: true })
apply(pluginCtx, {})
const pluginSections = pluginCtx.__internals.sections
const sectionTexts = ['deskpet-identity', 'deskpet-feel', 'deskpet-state'].map((name) => {
  const def = pluginSections.get(name)
  return typeof def?.text === 'function' ? def.text({}) : def?.text
})
ok('D2 默认注册的三段人格全是空串（插件形态不会污染助手）',
  sectionTexts.every((t) => t === ''),
  JSON.stringify(sectionTexts))

const pluginToolNames = [...pluginCtx.__internals.tools.keys()].filter((n) => n.startsWith('deskpet_'))
const visibleTools = pluginToolNames.filter((n) => {
  const options = pluginCtx.__internals.toolOptions.get(n)
  return typeof options?.when === 'function' ? options.when({}) === true : true
})
ok('D3 默认 9 个桌宠工具一个都不对模型可见（不占 schema 预算）',
  pluginToolNames.length === 9 && visibleTools.length === 0,
  `注册 ${pluginToolNames.length} 个，可见 ${visibleTools.join(',')}`)

summary()
