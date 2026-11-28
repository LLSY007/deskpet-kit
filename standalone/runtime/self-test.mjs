#!/usr/bin/env node
// 独立 runtime 自测 —— 不依赖 DSH，验证 index.js 的 apply(ctx, config) 能在纯 Node 下跑通。
//
// 验证三件事：
//   1. apply 装配不炸（storageDomain / systemPrompt / tools / webServer / provide 全部接上）
//   2. 路由通：POST /deskpet/say {text:'你好'} 返回回复文本
//   3. 存储通：flush 后记忆落到本地 JSON 文件，文件里含用户原话「你好」
//
// 场景 1 注入 mock llm，证明 llm 契约（stream → text-delta/finish）被正确消费；
// 场景 2 不注入 llm，证明没模型也走本地台词回落、链路照常。
//
// 运行：node standalone/runtime/self-test.mjs

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../index.js'
import { createCtx } from './ctx.js'
import { createFileStorage } from './storage.js'
import { createWebServer } from './server.js'
import { loadConfig } from './config.js'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`) }
}

const MOCK_REPLY = '嗨，我在。'

async function runScenario({ label, withLlm }) {
  console.log(`\n${label}`)
  const dataDir = mkdtempSync(join(tmpdir(), 'deskpet-rt-'))
  // createCtx 的 config：给 agentDefaultModel.currentSelection() 一个可用的 provider/model，
  // 让 modelChain()（modelSource='follow' 默认）有候选可走。
  const ctxConfig = { provider: 'deepseek', model: 'deepseek-chat' }
  const storageDomain = createFileStorage({ dataDir })
  const webServer = createWebServer({ host: '127.0.0.1', port: 0 })
  const llm = withLlm
    ? {
        async *stream() {
          yield { type: 'text-delta', index: 0, text: MOCK_REPLY }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
        async resolveModelInfo() { return {} },
      }
    : null

  const ctx = createCtx({
    storageDomain,
    webServer,
    ...(llm ? { llm } : {}),
    config: ctxConfig,
  })

  // 插件配置走默认值（petName 默认「小桌宠」→ scopeKey 'deskpet:小桌宠:v1'）。
  apply(ctx, {})

  // storageDomain.open 是 apply 内部异步触发的，等它就绪 + 一小拍让 hydrate 跑完。
  await storageDomain.ready
  await new Promise((r) => setTimeout(r, 30))

  const addr = await webServer.listen()
  const base = `http://127.0.0.1:${addr.port}`
  try {
    const res = await fetch(`${base}/deskpet/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    })
    const body = await res.json()
    ok('POST /deskpet/say 返回 200', res.status === 200, `status=${res.status}`)
    ok('ok 字段为 true', body.ok === true, `body=${JSON.stringify(body)}`)
    if (withLlm) {
      ok('回复来自 mock llm', body.reply === MOCK_REPLY, `reply=${JSON.stringify(body.reply)}`)
    } else {
      ok('无 llm 也回了本地台词', typeof body.reply === 'string' && body.reply.length > 0, `reply=${JSON.stringify(body.reply)}`)
    }

    // 落盘：persistSoon 是 2 秒延迟，先 flush 立即写盘，再读文件确认。
    const api = ctx.__internals.services.deskpetApi
    ok('deskpetApi 存在', Boolean(api))
    await api.flush()

    const files = readdirSync(dataDir).filter((f) => f.endsWith('.json'))
    ok('数据目录有落盘文件', files.length >= 1, `files=${files.join(',')}`)
    const diskText = files.map((f) => readFileSync(join(dataDir, f), 'utf8')).join('\n')
    ok('记忆落盘包含用户原话「你好」', diskText.includes('你好'))
  } finally {
    await webServer.close().catch(() => {})
    rmSync(dataDir, { recursive: true, force: true })
  }
}

async function main() {
  console.log('deskpet 独立 runtime 自测（不依赖 DSH）')

  await runScenario({ label: '场景 1：mock llm —— llm 链路 + 路由 + 存储落盘', withLlm: true })
  await runScenario({ label: '场景 2：无 llm —— 本地台词回落，装配与存储链路照常', withLlm: false })

  console.log('\nconfig.js 默认值')
  const c = loadConfig(join(tmpdir(), 'deskpet-rt-nonexistent.json'))
  ok('默认 baseURL', c.baseURL === 'https://api.deepseek.com', c.baseURL)
  ok('默认 model', c.model === 'deepseek-chat', c.model)
  ok('没 key 也能加载', c.hasApiKey === false)

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error('\n自测异常：', error)
  process.exitCode = 1
})
