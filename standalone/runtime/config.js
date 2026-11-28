// 独立运行时：读本地配置（API key / 服务商 / 端口 / 数据目录）。
//
// 和 DSH 宿主版的关键区别：宿主版由 DSH 自己解析凭据（deepseekAccount.resolveToken），
// 插件从不碰 key。独立版没有宿主，key 只能落到一个本地文件里。
// 所以这里只认一个明确定义的位置，避免把凭据散得到处都是；写也只写这一个文件，
// 且权限 0600、原子替换。
//
// 配置文件位置（按优先级，第一个存在的生效）：
//   1. $DESKPET_CONFIG 指向的文件
//   2. ~/.deskpet/config.json
//
// 内容（全部可选，缺省用默认值）：
//   {
//     "apiKey":   "sk-...",                          // DeepSeek API key。留空 = 不调模型，只说本地台词
//     "baseURL":  "https://api.deepseek.com",        // openai 兼容端点
//     "model":    "deepseek-chat",                   // 默认模型
//     "provider": "deepseek",                        // 模型来源标签（给 agentDefaultModel 用）
//     "port":     7340,                              // http 服务端口
//     "host":     "127.0.0.1",                       // 只监听回环，不对外
//     "dataDir":  "~/.deskpet/data"                  // 存储数据目录
//   }
//
// 首次运行不会自动创建这个文件 —— 让用户自己决定要不要写 key。
// 用户决定的那一刻走 saveConfig()（设置浮层 → POST /deskpet/config），
// 不需要手写 JSON。

import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, chmodSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const DEFAULTS = Object.freeze({
  baseURL: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  provider: 'deepseek',
  port: 7340,
  host: '127.0.0.1',
})

/**
 * 允许监听的地址 —— 只有回环。
 *
 * 为什么 host 也走白名单（而不是"字符串随便写"）：
 * 这个文件里有 API key，而 /deskpet/config 能读 key 的存在、改 baseURL。
 * 一旦 host 能被写成 0.0.0.0，服务就监听全网卡，同网段的人就能来
 * 打这个端口。所以 host 不是"用户设置项"，是**安全边界**：
 * 只能是 127.0.0.1 / ::1 字面量，其余值一律不采纳（回落到默认值）。
 * 故意不含 localhost：别名会让 listen 与 fetch 解析落到不同 IP 栈，见 LOOPBACK_HOSTS。
 *
 * loadConfig 和 saveConfig 都要守这条 —— 前者防手改 config.json，
 * 后者防前端 POST。
 */
// 只允许 IPv4 / IPv6 的字面量回环地址。故意去掉 'localhost'：它是个别名，Node 的
// listen() 与渲染层 fetch() 对它的解析可能落到不同栈（::1 vs 127.0.0.1），极端情况下
// listen 绑了 ::1 而 fetch 解析到 127.0.0.1 会连不上。字面量 IP 两边解析一致，没有这个坑。
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1'])

/** 把 host 值夹到回环白名单内；不合法返回 undefined（表示"不采纳"）。 */
function coerceHost(value) {
  if (typeof value !== 'string') return undefined
  const v = value.trim().toLowerCase()
  if (!v) return undefined
  return LOOPBACK_HOSTS.has(v) ? v : undefined
}

export function resolveConfigPath() {
  if (process.env.DESKPET_CONFIG) return process.env.DESKPET_CONFIG
  return join(homedir(), '.deskpet', 'config.json')
}

/** 把 `~/...` 展开成 home 绝对路径；已经是绝对的直接返回。 */
function expandHome(p) {
  if (typeof p !== 'string' || !p) return join(homedir(), '.deskpet', 'data')
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

/**
 * 读配置，合并默认值。文件不存在 / 非法都不抛 —— 返回一份带默认值的纯对象，
 * 让桌宠"没配 key 也能跑，只是不说话"。
 */
export function loadConfig(path = null) {
  const file = path ?? resolveConfigPath()
  let raw = {}
  try {
    if (existsSync(file)) {
      raw = JSON.parse(readFileSync(file, 'utf8')) ?? {}
    }
  } catch {
    // 配置坏了就全用默认值。宁可这次不调模型，也别因为一个坏 JSON 起不来。
    raw = {}
  }

  const baseURL = String(raw.baseURL ?? DEFAULTS.baseURL).replace(/\/+$/, '')
  const model = raw.model ?? DEFAULTS.model
  const provider = raw.provider ?? DEFAULTS.provider
  const port = Number.isInteger(raw.port) ? raw.port : DEFAULTS.port
  // host 走白名单：手改 config.json 写成 0.0.0.0 也不采纳（见 LOOPBACK_HOSTS 注释）。
  const host = coerceHost(raw.host) ?? DEFAULTS.host
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  const dataDir = expandHome(raw.dataDir)

  return {
    ...DEFAULTS,
    ...raw,
    baseURL,
    model,
    provider,
    port,
    host,
    apiKey,
    dataDir,
    configPath: file,
    hasApiKey: apiKey.length > 0,
  }
}

// ───────────────────────────────────────────────────────────────
// 写配置：只在用户明确填了 key 的那一刻调用（设置浮层 → POST /deskpet/config）。
//
// 三条约束，都是为了"别把用户的 key 搞丢或搞乱"：
//   1. **合并写**，绝不整份覆盖。用户可能手改过文件里别的字段（dataDir 之类），
//      一次保存 key 不该把那些抹掉。
//   2. **原子写**（tmp + rename，同 storage.js），进程中途被杀不会留下半截 JSON。
//   3. 只认下面白名单里的键。前端能 POST，但写不进任意字段 —— 这个文件里有凭据，
//      写入面越小越好。
// ───────────────────────────────────────────────────────────────

const WRITABLE = new Set(['apiKey', 'baseURL', 'model', 'provider', 'port', 'host', 'dataDir'])

/** 把一个 patch 值规整成要落盘的形状；返回 undefined 表示"这条不动"。 */
function coerceField(key, value) {
  if (value === undefined) return undefined
  switch (key) {
    case 'apiKey': {
      // 空串 / null 都表示"清掉 key"，落盘时不写这个字段（loadConfig 会当没配）。
      if (value === null) return ''
      if (typeof value !== 'string') return undefined
      return value.trim()
    }
    case 'baseURL': {
      if (typeof value !== 'string') return undefined
      const v = value.trim().replace(/\/+$/, '')
      return v || undefined
    }
    case 'model':
    case 'provider':
    case 'dataDir': {
      if (typeof value !== 'string') return undefined
      const v = value.trim()
      return v || undefined
    }
    case 'host': {
      // 只能写回环。非回环值直接丢弃（返回 undefined → 这条不动）。
      return coerceHost(value)
    }
    case 'port': {
      const n = Number(value)
      return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : undefined
    }
    default:
      return undefined
  }
}

/**
 * 把一份局部补丁合并进配置文件。
 *
 * @param {object} patch   { apiKey?, baseURL?, model?, provider?, port?, host?, dataDir? }
 * @param {string|null} path  默认 resolveConfigPath()
 * @returns {{ path: string, written: object, changedKeys: string[] }}
 *
 * 不会抛 —— 目录建不出来、磁盘满了，都写进返回值让调用方回一个错误提示，
 * 而不是把异常抛到 HTTP handler 外面。
 */
export function saveConfig(patch = {}, path = null) {
  const file = path ?? resolveConfigPath()
  const changedKeys = []

  // 现有内容：读不出来（坏 JSON）就当空。用户要保存 key，不能因为历史文件
  // 里有个手滑的逗号就拒绝 —— 那样他会卡死在第一步。坏文件由这次写入覆盖。
  let raw = {}
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed
    }
  } catch {
    raw = {}
  }

  const next = { ...raw }
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!WRITABLE.has(key)) continue
    const coerced = coerceField(key, value)
    if (coerced === undefined) continue
    if (coerced === '') {
      // 清空：apiKey 空串 = 删掉这个字段，别在文件里留一个 "" 冒充已配置。
      if (key in next) { delete next[key]; changedKeys.push(key) }
      continue
    }
    if (next[key] !== coerced) changedKeys.push(key)
    next[key] = coerced
  }

  const dir = dirname(file)
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    // rename 前把权限钉死：这个文件里有 API key，不该被同机其他用户读到。
    // 先 chmod tmp 再 rename，避免出现"已经叫 config.json 但还是 644"的窗口。
    try { chmodSync(tmp, 0o600) } catch { /* 个别文件系统不支持，不因此失败 */ }
    renameSync(tmp, file)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* 忽略 */ }
    return { path: file, written: raw, changedKeys: [], error: String(error?.message ?? error) }
  }

  return { path: file, written: next, changedKeys }
}

/**
 * 给前端看的配置快照 —— **绝不包含 apiKey**。
 *
 * 前端只需要知道"配没配 / 连哪儿 / 用哪个模型"来决定要不要弹首次设置浮层。
 * key 一旦发到渲染层就等于落进 DOM/日志/截图，没有任何必要。
 */
export function publicConfig(path = null) {
  const cfg = loadConfig(path)
  return {
    hasKey: cfg.hasApiKey,
    baseURL: cfg.baseURL,
    model: cfg.model,
    provider: cfg.provider,
    configPath: cfg.configPath,
  }
}

export default { loadConfig, saveConfig, publicConfig, resolveConfigPath }
