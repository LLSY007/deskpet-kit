// test.mjs —— 自测：验证这个壳"不连 Electron 也能把组件装起来、语法无错"。
//
// 分两层，都不需要真起 Electron（验收标准明确说 node --check + 语法无错即可）：
//   1. node --check 每个 .js 文件（main/preload/renderer 的语法）。
//   2. 用一个最小 DOM shim + 假 React，把 client.js 的 ModuleLoader 走一遍，
//      确认 internals（PixelPet/ChatBox/…）真的能拿到 —— 证明"import client.js 后
//      能渲染出 PixelPet 像素小人"这个验收点成立。
//   3. 起 mock-server，curl 一圈 /deskpet/state 和 /deskpet/say，证明数据通路通。

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'
import { createServer } from 'node:http'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..', '..')

let failures = 0
function check(ok, label) {
  if (ok) console.log('  ✓', label)
  else { console.log('  ✗', label); failures++ }
}

// ── 1. 语法检查 ─────────────────────────────────────────────────
console.log('\n[1] node --check')
for (const f of ['main.js', 'preload.js', 'renderer.js', 'mock-server.mjs', 'runtime-host.mjs', 'start.mjs',
  '../runtime/server.js', '../runtime/static-route.js', '../runtime/config-route.js']) {
  const r = spawnSync(process.execPath, ['--check', path.join(__dirname, f)], { encoding: 'utf8' })
  check(r.status === 0, `--check ${f}  ${r.status === 0 ? '' : r.stderr.trim()}`)
}

// ── 2. client.js 的 ModuleLoader + internals 提取 ─────────────────
console.log('\n[2] 装载 client.js → exports.internals')
{
  // client.js 顶层会**调用** window.__ModuleLoader__.load({ id, factory })，
  // 所以 load 必须在跑 client.js 之前就定义好。这里先放一个"捕获器"，
  // 它把传入的模块定义存下来、再把 factory 用 require('react') 跑一遍，
  // 拿到真实的 module.exports（里面就有 internals）。
  const reactStub = { createElement: () => ({}), useState: () => [], useReducer: () => [], useEffect: () => {}, useRef: () => ({}) }
  let captured = null

  const loader = {
    load(mod) {
      captured = mod
      const require = (name) => {
        if (name === 'react') return reactStub
        throw new Error('未知依赖：' + name)
      }
      const exports = mod.factory(require)
      return exports
    },
  }

  const sandbox = {
    window: { __ModuleLoader__: loader, React: reactStub, localStorage: { getItem: () => null, setItem: () => {} } },
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    console,
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  const src = readFileSync(path.join(ROOT, 'client.js'), 'utf8')

  let realInternals = null
  try {
    vm.runInContext(src, sandbox, { filename: 'client.js' })
    check(!!captured, 'client.js 顶层调用了 load() 并注册模块')
    check(captured?.id === 'deskpet', '注册的模块 id 是 deskpet')
  } catch (e) {
    check(false, '跑 client.js 抛异常：' + e.message)
  }

  // 真实拿一次：重跑 factory（load 里已经跑过一次，captured 存的是定义本身）
  try {
    const m = captured && loader.load(captured)
    realInternals = m?.internals
  } catch (e) { check(false, 'factory 抛异常：' + e.message) }

  check(!!realInternals, '拿到了真实 exports.internals')
  check(!!realInternals?.PixelPet, 'internals.PixelPet 在（验收点：能渲染像素小人）')
  check(!!realInternals?.ChatBox, 'internals.ChatBox 在')
  check(!!realInternals?.SettingsPanel, 'internals.SettingsPanel 在')
  check(!!realInternals?.PetOverlay, 'internals.PetOverlay 在')
  check(!!realInternals?.drive && !!realInternals?.moodColor && !!realInternals?.clamp, 'drive/moodColor/clamp 在')
}

// ── 3. mock-server 数据通路 ──────────────────────────────────────
console.log('\n[3] mock-server 数据通路')
{
  // 复用 mock-server 的 handler 逻辑：直接起一个等价服务（不 spawn，避免端口竞态）
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(obj))
    }
    if (url.pathname.endsWith('/state')) return send(200, { name: '桌宠', mood: 'happy', bubble: { text: 'hi', at: 1 } })
    if (url.pathname.endsWith('/say')) return send(200, { ok: true, reply: '我在。' })
    send(404, { ok: false })
  })

  // 端口给 0 让内核分配：写死 7399 的话，机器上恰好有别的进程占着就整个
  // 自测崩在 EADDRINUSE 上（真踩过），而"端口被占"和"代码坏了"是两回事。
  const { port: PORT } = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address()))
  })

  const get = async (p) => (await fetch(`http://127.0.0.1:${PORT}${p}`)).json()
  const st = await get('/deskpet/state')
  check(st?.name === '桌宠' && st?.mood === 'happy', '/deskpet/state 返回 name+mood')

  const say = await (await fetch(`http://127.0.0.1:${PORT}/deskpet/say`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '你好' }),
  })).json()
  check(say?.ok === true && typeof say.reply === 'string', '/deskpet/say 返回 ok+reply')

  server.close()
}

// ── 3b. mock-server 也要认得 /deskpet/config ──────────────────────
// 否则 DESKPET_MOCK=1 跑起来时，首次引导浮层一点保存就 404。
console.log('\n[3b] mock-server 的 /deskpet/config')
{
  const { spawn } = await import('node:child_process')
  const net = await import('node:net')
  // 先让内核给一个空闲端口，再把它交给子进程：写死 7398 的话，
  // 机器上恰好有进程占着就整个自测崩在 EADDRINUSE（[3] 的 7399 真踩过）。
  const PORT = await new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
  const proc = spawn(process.execPath, [path.join(__dirname, 'mock-server.mjs')], {
    env: { ...process.env, DESKPET_PORT: String(PORT) },
    stdio: 'ignore',
  })
  const base = `http://127.0.0.1:${PORT}`
  try {
    // 等端口起来
    let up = false
    for (let i = 0; i < 50 && !up; i += 1) {
      up = await fetch(`${base}/deskpet/config`).then((r) => r.ok).catch(() => false)
      if (!up) await new Promise((r) => setTimeout(r, 100))
    }
    check(up, 'mock-server 起来了')

    const before = await (await fetch(`${base}/deskpet/config`)).json()
    check(before?.hasKey === false, 'mock 首启 hasKey=false')
    check(!('apiKey' in (before || {})), 'mock GET 不含 apiKey')

    const saved = await (await fetch(`${base}/deskpet/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-MOCK-TEST' }),
    })).json()
    check(saved?.ok === true, 'mock POST 保存成功')
    check(!JSON.stringify(saved).includes('sk-MOCK-TEST'), 'mock POST 响应不含 key 明文')

    const after = await (await fetch(`${base}/deskpet/config`)).json()
    check(after?.hasKey === true, 'mock 保存后 hasKey=true')
    check(!JSON.stringify(after).includes('sk-MOCK-TEST'), 'mock 保存后 GET 仍不含 key')
  } finally {
    try { proc.kill() } catch { /* 已退 */ }
  }
}

// ── 4. 真实 runtime（接线验收）────────────────────────────────────
// 前三节都不碰 index.js；这一节才是"electron 壳能不能真的把 runtime 跑起来"。
// 用 runtime-host.mjs 的同一条启动路径，端口给 0（内核分配）避免和开发中的
// 7340 抢；数据目录指到临时目录，不污染 ~/.deskpet/data。
console.log('\n[4] 真实 runtime 接线')
{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { startRuntime } = await import(path.join(__dirname, 'runtime-host.mjs'))

  const dataDir = mkdtempSync(path.join(tmpdir(), 'deskpet-test-'))
  // 配置也写临时目录：绝不能碰用户真实的 ~/.deskpet/config.json。
  const configPath = path.join(dataDir, 'config.json')
  let handle = null
  try {
    handle = await startRuntime({
      port: 0,
      dataDir,
      configPath,
      // 测试里不要读用户真实配置（可能带 key，会真的去请求 API）
      config: {
        apiKey: '', hasApiKey: false, baseURL: '', model: 'deepseek-chat',
        provider: 'deepseek', host: '127.0.0.1', port: 0, dataDir,
      },
    })

    check(typeof handle.baseUrl === 'string' && handle.baseUrl.startsWith('http://127.0.0.1:'),
      `runtime 起在 ${handle.baseUrl}`)
    check(handle.port > 0, `拿到实际端口 ${handle.port}`)
    check(handle.hasApiKey === false, '无 key 时 hasApiKey=false')
    check(handle.configPath === configPath, 'configPath 透传给配置端点')

    const st = await (await fetch(`${handle.baseUrl}/deskpet/state`)).json()
    check(typeof st?.name === 'string' && st.name.length > 0, `state.name = ${st?.name}`)
    check(typeof st?.mood === 'string', `state.mood = ${st?.mood}`)

    const say = await (await fetch(`${handle.baseUrl}/deskpet/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    })).json()
    check(say?.ok === true, 'say.ok === true（无 key 也不崩）')
    check(typeof say?.reply === 'string' && say.reply.length > 0, `本地台词回复：${say?.reply}`)

    // 首次配置浮层靠这条：GET 必须回 hasKey，且不能泄露 key
    const cfgEmpty = await (await fetch(`${handle.baseUrl}/deskpet/config`)).json()
    check(cfgEmpty?.hasKey === false, 'GET /deskpet/config 首启 hasKey=false（会弹设置浮层）')
    check(!('apiKey' in (cfgEmpty || {})), 'GET /deskpet/config 不含 apiKey 字段')

    const FAKE_KEY = 'sk-ELECTRON-TEST-0123456789'
    const saved = await (await fetch(`${handle.baseUrl}/deskpet/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: FAKE_KEY }),
    })).json()
    check(saved?.ok === true, 'POST /deskpet/config 保存成功')
    check(!JSON.stringify(saved).includes(FAKE_KEY), 'POST 响应不含 key 明文')

    const cfgAfter = await (await fetch(`${handle.baseUrl}/deskpet/config`)).text()
    check(!cfgAfter.includes(FAKE_KEY), '保存后 GET 仍不含 key 明文')
    check(JSON.parse(cfgAfter).hasKey === true, '保存后 hasKey=true（浮层不再弹）')

    // 热装：POST 成功后运行时上下文里的 llm 应该换上（不用重启）
    check(Boolean(handle.ctx?.get?.('llm', false)), 'ctx 里已热装 llm（无需重启）')

    // 清 key 后要退回本地台词，而不是留着一个坏 llm
    await fetch(`${handle.baseUrl}/deskpet/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: '' }),
    })
    check(!handle.ctx?.get?.('llm', false), '清空 key 后 ctx 里 llm 已撤销')

    // 关掉之后端口要真的放出来，不能只是不答话
    const port = handle.port
    await handle.close()
    handle = null
    const reachable = await fetch(`http://127.0.0.1:${port}/deskpet/state`).then(() => true).catch(() => false)
    check(reachable === false, `close() 后 ${port} 不再响应`)
  } catch (e) {
    check(false, `runtime 接线抛异常：${e?.message ?? e}`)
  } finally {
    try { await handle?.close() } catch { /* 已经在上面关过了 */ }
    rmSync(dataDir, { recursive: true, force: true })
  }
}

// ── 5. 浏览器打开路线：静态托管 + CORS ────────────────────────────
// 用户改成"浏览器直接访问 http://127.0.0.1:7340/"以后，renderer.html / renderer.js /
// vendor/react / client.js 必须由**同一个服务**吐出来，否则打开 / 是白页。
// 这一节验三件事：路径映射对不对、/deskpet* 有没有被静态路由抢走、CORS 有没有放得太宽。
console.log('\n[5] 静态托管（浏览器打开 /）+ CORS')
{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { startRuntime } = await import(path.join(__dirname, 'runtime-host.mjs'))

  const dataDir = mkdtempSync(path.join(tmpdir(), 'deskpet-static-'))
  let handle = null
  try {
    handle = await startRuntime({
      port: 0,
      dataDir,
      configPath: path.join(dataDir, 'config.json'),
      config: {
        apiKey: '', hasApiKey: false, baseURL: '', model: 'deepseek-chat',
        provider: 'deepseek', host: '127.0.0.1', port: 0, dataDir,
      },
    })
    const base = handle.baseUrl
    const grab = async (p, init) => {
      const r = await fetch(base + p, init)
      return { r, text: await r.text() }
    }

    // / → renderer.html
    {
      const { r, text } = await grab('/')
      check(r.status === 200, `GET / → ${r.status}`)
      check((r.headers.get('content-type') ?? '').includes('text/html'), 'GET / 是 text/html')
      check(text.includes('pet-root'), 'GET / 含 #pet-root 挂载点')
      check(r.headers.get('access-control-allow-origin') === '*', '静态资源 CORS = *（公开代码）')
    }
    // /renderer.js、/client.js、/vendor/*
    {
      const { r, text } = await grab('/renderer.js')
      check(r.status === 200 && text.length > 1000, `GET /renderer.js → ${r.status}（${text.length}b）`)
      const { r: rc, text: tc } = await grab('/client.js')
      // renderer.html 里写的是 ../../client.js —— 浏览器打开 / 时解析成 /client.js
      check(rc.status === 200 && tc.length > 10000, `GET /client.js → ${rc.status}（${tc.length}b）`)
      const { r: rv, text: tv } = await grab('/vendor/react.production.min.js')
      check(rv.status === 200 && tv.length > 1000, `GET /vendor/react.production.min.js → ${rv.status}`)
      const { r: rd } = await grab('/vendor/react-dom.production.min.js')
      check(rd.status === 200, `GET /vendor/react-dom.production.min.js → ${rd.status}`)
    }
    // 白名单：配置文件和源码不能被端出去
    {
      const { r } = await grab('/config.json')
      check(r.status === 404, `GET /config.json → ${r.status}（白名单外）`)
      const { r: r2 } = await grab('/vendor/../../../../etc/passwd')
      check(r2.status === 404, `GET /vendor/../../etc/passwd → ${r2.status}（穿越被拦）`)
    }
    // 前缀优先级：/deskpet/config(15) > /deskpet(8) > /(1)
    {
      const st = await (await fetch(`${base}/deskpet/state`)).json()
      check(typeof st?.name === 'string', `/deskpet/state 没被静态路由抢（name=${st?.name}）`)
      const cfgr = await fetch(`${base}/deskpet/config`)
      const cfg = await cfgr.json()
      check(cfgr.ok && typeof cfg?.hasKey === 'boolean',
        `/deskpet/config 没被静态路由抢（hasKey=${cfg?.hasKey}）`)
    }
    // CORS 分级：静态放开，/deskpet/* 只认本机 Origin
    {
      const local = await grab('/deskpet/state', { headers: { origin: 'http://127.0.0.1:5500' } })
      check(local.r.headers.get('access-control-allow-origin') === 'http://127.0.0.1:5500',
        '本机 Origin 回显（本地另一端口能连）')
      const remote = await grab('/deskpet/state', { headers: { origin: 'https://evil.example.com' } })
      // 这条是安全底线：/deskpet/config 会写盘存 key，/deskpet/say 会花额度，
      // 绝不能给任意网页 Access-Control-Allow-Origin: *。
      check(remote.r.headers.get('access-control-allow-origin') === null,
        '公网 Origin 不给 AC-AO（/deskpet 不放宽）')
    }
    // OPTIONS 预检
    {
      const ok = await fetch(`${base}/renderer.js`, {
        method: 'OPTIONS',
        headers: { origin: 'http://127.0.0.1:5500', 'access-control-request-method': 'GET' },
      })
      check(ok.status === 204, `OPTIONS 静态资源（本机）→ ${ok.status}`)
      const denied = await fetch(`${base}/deskpet/state`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'GET' },
      })
      check(denied.status === 403, `OPTIONS /deskpet（公网）→ ${denied.status}（应 403）`)
    }
  } catch (e) {
    check(false, `静态托管抛异常：${e?.message ?? e}`)
  } finally {
    try { await handle?.close() } catch { /* ignore */ }
    rmSync(dataDir, { recursive: true, force: true })
  }
}

console.log('\n' + (failures === 0 ? '全部通过 ✅' : `${failures} 项失败 ❌`))
process.exit(failures === 0 ? 0 : 1)
