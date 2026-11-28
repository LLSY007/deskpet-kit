#!/usr/bin/env node
// start.mjs —— 命令行起真实 runtime，不开 Electron。
//
// 用途有两个：
//   1. 调试：想看 /deskpet/state 到底返回什么、日志里说了什么，不用开窗口。
//   2. 冒烟：`node start.mjs --check` 起一遍、打一次接口、立刻退，退出码即结果。
//
// 它和 Electron 走**同一条**启动路径（runtime-host.mjs 的 startRuntime），
// 所以这里能跑通就说明 Electron 里那套也能跑通——两者唯一的差别是外面包了个窗口。
//
// 用法：
//   node start.mjs                 前台跑，Ctrl-C 退出
//   node start.mjs --check         起 → 自测一次 → 退出（CI / 验收用）
//   node start.mjs --port 8080     指定端口（被占会自动换）
//   DESKPET_CONFIG=/tmp/x.json node start.mjs   用别的配置文件
//   DESKPET_BASE_URL=http://127.0.0.1:7340 node start.mjs --check
//                                  不自起服务，只按 main.js 的同一套覆盖逻辑
//                                  去探一个已经在跑的服务（验收向后兼容用）。

import { startRuntime } from './runtime-host.mjs'

const argv = process.argv.slice(2)
const checkMode = argv.includes('--check')
function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`)
  if (i === -1) return fallback
  const v = argv[i + 1]
  return v && !v.startsWith('--') ? v : fallback
}

const portFlag = flag('port')
const port = portFlag === null ? undefined : Number(portFlag)
if (portFlag !== null && (!Number.isInteger(port) || port < 0 || port > 65535)) {
  console.error(`[deskpet] --port 不是合法端口：${portFlag}`)
  process.exit(2)
}

// DESKPET_BASE_URL：和 main.js 里同一条优先级规则——有它就指哪打哪，自己不服务。
// 这样才能在命令行上验"配置了外部地址时 electron 壳还能不能开窗说话"。
const externalBase = process.env.DESKPET_BASE_URL ? process.env.DESKPET_BASE_URL.replace(/\/+$/, '') : null

let handle = null
let exiting = false

async function shutdown(code) {
  if (exiting) return
  exiting = true
  try {
    await handle?.close()
  } catch (error) {
    console.error(`[deskpet] 关闭失败：${error?.message ?? error}`)
  }
  process.exit(code)
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { shutdown(0) })
}

try {
  if (externalBase) {
    // 不自起服务：只探一下目标是不是真的活着，活着就用它。
    // close() 是空操作 —— 那个进程不是我们起的，不该由我们关。
    await fetch(`${externalBase}/deskpet/state`).catch((error) => {
      throw new Error(`DESKPET_BASE_URL 指向的服务连不上（${externalBase}）：${error?.message ?? error}`)
    })
    console.log(`[deskpet] 使用外部服务：${externalBase}（不自起 runtime，DESKPET_BASE_URL 生效）`)
    handle = { baseUrl: externalBase, hasApiKey: true, close: async () => {} }
  } else {
    handle = await startRuntime({ ...(port === undefined ? {} : { port }) })
  }
} catch (error) {
  console.error(`[deskpet] runtime 启动失败：${error?.stack ?? error}`)
  process.exit(1)
}

// baseUrl 是**实际**地址，端口被占时和 config.port 不一样。
const { baseUrl } = handle

if (!checkMode) {
  console.log('')
  console.log(`  状态：  curl ${baseUrl}/deskpet/state`)
  console.log(`  说话：  curl -X POST ${baseUrl}/deskpet/say \\`)
  console.log(`           -H 'content-type: application/json' -d '{"text":"你好"}'`)
  console.log('')
  console.log('  Ctrl-C 退出')
  // 刻意不注册 SIGINT 之外的退出逻辑：前台进程靠信号走 shutdown。
} else {
  let failures = 0
  const check = (ok, label) => {
    if (ok) console.log('  ✓', label)
    else { console.log('  ✗', label); failures += 1 }
  }

  console.log('[check] 打接口')
  try {
    const stateRes = await fetch(`${baseUrl}/deskpet/state`)
    const state = await stateRes.json()
    check(stateRes.ok, `GET /deskpet/state → ${stateRes.status}`)
    check(typeof state?.name === 'string', `state.name 是字符串（${state?.name}）`)
    check(typeof state?.mood === 'string', `state.mood 是字符串（${state?.mood}）`)

    const sayRes = await fetch(`${baseUrl}/deskpet/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    })
    const said = await sayRes.json()
    check(sayRes.ok, `POST /deskpet/say → ${sayRes.status}`)
    check(said?.ok === true, 'say.ok === true')
    check(typeof said?.reply === 'string' && said.reply.length > 0, `拿到回复："${said?.reply}"`)
    // 没 key 时这句应该来自本地台词池；有 key 也可能回落到本地台词，所以不断言来源。
    if (!handle.hasApiKey) check(true, '（未配置 API key，回复来自本地台词池）')

    // 配置端点：只读地验一遍（GET 不该改任何东西，也不该回 key）。
    const cfgRes = await fetch(`${baseUrl}/deskpet/config`)
    const cfgText = await cfgRes.text()
    const cfg = JSON.parse(cfgText || 'null')
    check(cfgRes.ok, `GET /deskpet/config → ${cfgRes.status}`)
    check(typeof cfg?.hasKey === 'boolean', `config.hasKey 是布尔（${cfg?.hasKey}）`)
    check(!('apiKey' in (cfg || {})), 'GET /deskpet/config 不含 apiKey 字段')
    const fieldNames = Object.keys(cfg || {}).sort().join(',')
    check(fieldNames === 'baseURL,hasKey,model', `只回三个字段（实际：${fieldNames || '空'}）`)

    // 写入只在配置指向临时文件时才测 —— 否则会改到用户真实的 ~/.deskpet/config.json。
    if (process.env.DESKPET_CONFIG) {
      const saveRes = await fetch(`${baseUrl}/deskpet/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek-chat' }),
      })
      const saved = await saveRes.json()
      check(saveRes.ok && saved?.ok === true, `POST /deskpet/config → ${saveRes.status}`)
    } else {
      check(true, '（未设 DESKPET_CONFIG，跳过写入测试以免动到真实配置）')
    }
  } catch (error) {
    check(false, `请求抛异常：${error?.message ?? error}`)
  }

  console.log('')
  console.log(failures === 0 ? '[check] 全部通过 ✅' : `[check] ${failures} 项失败 ❌`)
  await shutdown(failures === 0 ? 0 : 1)
}
