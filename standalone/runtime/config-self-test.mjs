// config-self-test.mjs —— 首次配置引导的验收脚本（只跑 Node，不需要 Electron）。
//
// 证明三件事：
//   1. saveConfig() 能把 key 写进任意路径的临时目录（不碰用户真实的 ~/.deskpet）
//   2. loadConfig() 能把刚写的读回来，且 hasApiKey 正确
//   3. GET /deskpet/config 的响应体里**没有** apiKey 的任何痕迹
//
// 跑法：node standalone/runtime/config-self-test.mjs

import { mkdtempSync, rmSync, readdirSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'

import { loadConfig, saveConfig, publicConfig } from './config.js'
import { createWebServer } from './server.js'
import { registerConfigRoutes } from './config-route.js'

let passed = 0
let failed = 0

function ok(name, cond, extra = '') {
  if (cond) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

function eq(name, actual, expected) {
  ok(name, actual === expected, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}

const SECRET = 'sk-SELF-TEST-DO-NOT-LEAK-0123456789'

const dir = mkdtempSync(join(tmpdir(), 'deskpet-cfg-'))
const configPath = join(dir, 'nested', 'config.json') // nested：顺带验目录会自己建

/** 裸 http 客户端：fetch 不允许改 Host 头，验 403 只能自己拼请求。 */
function rawStatus(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
}

// 静音 logger，避免测试输出被服务日志淹没
const quiet = { log() {}, warn() {}, error() {} }
let webServer = null

try {
  // ── 1. saveConfig 写进临时目录 ─────────────────────────────────────
  console.log('\n[1] saveConfig 写入')

  const first = saveConfig({ apiKey: SECRET, model: 'deepseek-chat' }, configPath)
  ok('没有 error', !first.error, first.error)
  eq('返回写入路径', first.path, configPath)
  ok('文件真的存在', existsSync(configPath))
  ok('changedKeys 含 apiKey', first.changedKeys.includes('apiKey'))
  ok('目录被自动创建', existsSync(join(dir, 'nested')))

  const mode = statSync(configPath).mode & 0o777
  eq('权限 0600（同机其他用户读不到 key）', mode.toString(8), '600')

  // 没传的字段不应该被抹掉：这是"合并"，不是"覆盖"
  saveConfig({ baseURL: 'https://example.test/v1' }, configPath)
  const onDisk = JSON.parse(readFileSync(configPath, 'utf8'))
  eq('第二次写没有抹掉 apiKey', onDisk.apiKey, SECRET)
  eq('baseURL 已更新', onDisk.baseURL, 'https://example.test/v1')

  // 原子写：tmp 是写了一半的残骸，正常成功后不该留在目录里
  const strayTmp = readdirSync(join(dir, 'nested')).filter((n) => n.includes('.tmp-'))
  eq('没有残留 .tmp 文件', strayTmp.length, 0)

  // 坏 JSON 不能卡死用户：当场覆盖成好的
  writeFileSync(configPath, '{ oops not json ', 'utf8')
  const recovered = saveConfig({ apiKey: SECRET }, configPath)
  ok('坏 JSON 也能存进去', !recovered.error, recovered.error)
  eq('坏 JSON 被覆盖为可解析内容', JSON.parse(readFileSync(configPath, 'utf8')).apiKey, SECRET)

  // 空串 = 清除
  saveConfig({ apiKey: '' }, configPath)
  ok('空串删掉了 apiKey', !('apiKey' in JSON.parse(readFileSync(configPath, 'utf8'))))
  // 坏 JSON 那一步丢掉了 baseURL（整份被覆盖），这里补回来供第 3 段断言用
  saveConfig({ apiKey: SECRET, baseURL: 'https://example.test/v1' }, configPath)

  // ── 2. loadConfig 读回来 ──────────────────────────────────────────
  console.log('\n[2] loadConfig 读回')

  const back = loadConfig(configPath)
  eq('apiKey 原样读回', back.apiKey, SECRET)
  eq('hasApiKey 为 true', back.hasApiKey, true)
  eq('model 读回', back.model, 'deepseek-chat')
  eq('configPath 指向测试文件', back.configPath, configPath)
  eq('未写的字段落回默认值（port）', back.port, 7340)

  // publicConfig 不吐 key
  const pub = publicConfig(configPath)
  ok('publicConfig 没有 apiKey 字段', !('apiKey' in pub))
  ok('publicConfig 序列化后不含 key 明文', !JSON.stringify(pub).includes(SECRET))
  eq('publicConfig.hasKey', pub.hasKey, true)

  // ── 3. HTTP：GET 不泄露 key，POST 能存 ────────────────────────────
  console.log('\n[3] HTTP /deskpet/config')

  webServer = createWebServer({ host: '127.0.0.1', port: 0, logger: quiet })
  registerConfigRoutes(webServer, { configPath, logger: quiet })
  const addr = await webServer.listen()
  const base = `http://127.0.0.1:${addr.port}`

  const getRes = await fetch(`${base}/deskpet/config`)
  const getText = await getRes.text()
  eq('GET 200', getRes.status, 200)
  ok('GET 正文里没有 key 明文', !getText.includes(SECRET), getText)

  const getBody = JSON.parse(getText)
  ok('GET 没有 apiKey 字段', !('apiKey' in getBody), JSON.stringify(getBody))
  eq('GET.hasKey', getBody.hasKey, true)
  eq('GET.baseURL', getBody.baseURL, 'https://example.test/v1')
  eq('GET.model', getBody.model, 'deepseek-chat')
  ok('GET 字段集合就只有这三个', Object.keys(getBody).sort().join(',') === 'baseURL,hasKey,model',
    Object.keys(getBody).join(','))

  // POST 换一把新 key
  const NEW_KEY = 'sk-SECOND-KEY-abcdef'
  const postRes = await fetch(`${base}/deskpet/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: NEW_KEY }),
  })
  const postBody = await postRes.json()
  eq('POST 200', postRes.status, 200)
  eq('POST ok=true', postBody.ok, true)
  ok('POST 响应也不含 key 明文', !JSON.stringify(postBody).includes(NEW_KEY))
  eq('新 key 落盘', loadConfig(configPath).apiKey, NEW_KEY)

  // 清 key → hasKey 变 false，前端就靠这个决定要不要弹浮层
  await fetch(`${base}/deskpet/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: '' }),
  })
  const afterClear = await (await fetch(`${base}/deskpet/config`)).json()
  eq('清空后 hasKey=false', afterClear.hasKey, false)

  // 越权面：非 application/json 拒；非本机 Host / Origin 拒
  const wrongType = await fetch(`${base}/deskpet/config`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '{"apiKey":"x"}',
  })
  eq('非 JSON content-type → 415', wrongType.status, 415)

  const badJson = await fetch(`${base}/deskpet/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ nope',
  })
  eq('坏 JSON body → 400', badJson.status, 400)

  // Host 是 fetch 的禁止头（浏览器和 undici 都会忽略它），要验 DNS rebinding
  // 防护只能走裸 http 客户端自己拼头。
  const foreignHost = await rawStatus(addr.port, '/deskpet/config', { host: 'evil.example.com' })
  eq('非本机 Host → 403', foreignHost, 403)

  const foreignOrigin = await rawStatus(addr.port, '/deskpet/config', { origin: 'http://evil.example.com' })
  eq('非本机 Origin → 403', foreignOrigin, 403)

  const del = await fetch(`${base}/deskpet/config`, { method: 'DELETE' })
  eq('DELETE → 405', del.status, 405)

  const otherPath = await fetch(`${base}/deskpet/config/extra`)
  eq('同前缀的其他子路径 → 404', otherPath.status, 404)

  // ── 4. host 只能回环 ───────────────────────────────────────────────
  // host 不是"用户设置项"，是安全边界：这个文件里有 API key，
  // 一旦能监听 0.0.0.0，同网段的人就能来打这个端口。
  console.log('\n[4] host 白名单（只监听回环）')

  const beforeHost = JSON.parse(readFileSync(configPath, 'utf8'))
  const badHost = saveConfig({ host: '0.0.0.0' }, configPath)
  ok('写 0.0.0.0 不报错（只是不采纳）', !badHost.error, badHost.error)
  ok('changedKeys 不含 host', !badHost.changedKeys.includes('host'), badHost.changedKeys.join(','))
  ok('磁盘上没多出 host 字段', !('host' in JSON.parse(readFileSync(configPath, 'utf8'))),
    JSON.stringify(JSON.parse(readFileSync(configPath, 'utf8'))))
  eq('已有字段没被这次写入弄坏', JSON.parse(readFileSync(configPath, 'utf8')).apiKey, beforeHost.apiKey)

  const goodHost = saveConfig({ host: '::1' }, configPath)
  ok('changedKeys 含 host', goodHost.changedKeys.includes('host'))
  eq('IPv6 回环 host 落盘', JSON.parse(readFileSync(configPath, 'utf8')).host, '::1')
  eq('loadConfig 回读 host', loadConfig(configPath).host, '::1')

  // localhost 是别名（listen 与 fetch 可能解析到不同 IP 栈），不采纳，避免双栈连不上
  const aliasHost = saveConfig({ host: 'localhost' }, configPath)
  ok('写 localhost 不报错（只是不采纳）', !aliasHost.error, aliasHost.error)
  ok('changedKeys 不含 localhost', !aliasHost.changedKeys.includes('host'), aliasHost.changedKeys.join(','))
  eq('localhost 未落盘，仍是 ::1', loadConfig(configPath).host, '::1')

  // 手改 config.json 写 0.0.0.0 —— 加载时也要挡住
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, 'utf8')), host: '0.0.0.0' }), 'utf8')
  eq('手改的 0.0.0.0 被忽略', loadConfig(configPath).host, '127.0.0.1')
} catch (error) {
  failed += 1
  console.log(`  FAIL 抛异常：${error?.stack ?? error}`)
} finally {
  try { await webServer?.close() } catch { /* 忽略 */ }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
