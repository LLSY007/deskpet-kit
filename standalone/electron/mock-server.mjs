// mock-server.mjs —— 一个最小可用的 /deskpet 服务兜底。
//
// 用途：当子智能体 A 的本地服务没起（或还在开发）时，让这个 Electron 壳
// 能独立跑起来、渲染出界面、并且真的能聊几句。契约照 A 的实现来：
//   GET  /deskpet/state        → 当前桌宠状态（气泡 + 情绪 + 像素配色）
//   POST /deskpet/say          → body {text}，返回一句固定/简单回复，并把它变成气泡
//   GET  /deskpet/settings     → 设置项；PUT /deskpet/settings → 保存（内存态）
//   GET  /deskpet/config       → { hasKey, baseURL, model }（只读，绝不含 key）
//   POST /deskpet/config       → 内存里记一下（**不写盘**），让首次引导浮层能被点通
//
// 这只是兜底，不替代 A 的真实现。真实现一旦连上（同端口），Electron 壳自动用真服务。

import { createServer } from 'node:http'

const PORT = Number(process.env.DESKPET_PORT || 7340)

let bubble = { text: '我是独立桌宠，填个 API key 就能自己跑～', at: Date.now() }
const settings = { petName: '桌宠', appearanceStyle: 'pixel' }
// 仅内存态：mock 不做持久化，重启就回到"没配 key"。
const mockConfig = { hasKey: false, baseURL: 'https://api.deepseek.com', model: 'deepseek-chat' }

// 简单回复池：按情绪给一句话。够自测用，不代表真模型。
const REPLIES = [
  '我在。',
  '嗯，我在听。',
  '好呀，我记下了。',
  '这话有点意思。',
  '我陪着你。',
]

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(obj))
}

async function readJson(req) {
  let raw = ''
  for await (const chunk of req) raw += chunk
  try { return JSON.parse(raw || '{}') } catch { return {} }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')

  if (url.pathname.endsWith('/state') && req.method === 'GET') {
    json(res, 200, {
      name: settings.petName,
      mood: 'happy',
      emotion: null,
      bubble,
      visible: true,
      appearanceStyle: settings.appearanceStyle,
      pixelSkin: '#f2c994',
      pixelHair: '#6b4226',
      pixelCloth: '#7cb82e',
      at: Date.now(),
    })
    return
  }

  if (url.pathname.endsWith('/say') && req.method === 'POST') {
    const body = await readJson(req)
    const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 200) : ''
    if (!text) { json(res, 400, { ok: false, message: 'empty text' }); return }
    const reply = REPLIES[Math.floor(Math.random() * REPLIES.length)]
    bubble = { text: reply, at: Date.now() }
    json(res, 200, { ok: true, reply })
    return
  }

  if (url.pathname.endsWith('/config')) {
    if (req.method === 'GET') {
      // 和真实现一样：只回这三个字段，不回 key。
      json(res, 200, mockConfig)
      return
    }
    if (req.method === 'POST') {
      const body = await readJson(req)
      const patch = body && typeof body === 'object' ? body : {}
      if (typeof patch.apiKey === 'string') {
        mockConfig.hasKey = patch.apiKey.trim().length > 0
      }
      if (typeof patch.baseURL === 'string' && patch.baseURL.trim()) mockConfig.baseURL = patch.baseURL.trim()
      if (typeof patch.model === 'string' && patch.model.trim()) mockConfig.model = patch.model.trim()
      json(res, 200, { ok: true, hasKey: mockConfig.hasKey, baseURL: mockConfig.baseURL, model: mockConfig.model })
      return
    }
    json(res, 405, { ok: false, message: 'method not allowed' })
    return
  }

  if (url.pathname.endsWith('/settings')) {
    if (req.method === 'GET') {
      json(res, 200, {
        ok: true,
        view: [],
        values: settings,
        source: 'fallback',
      })
      return
    }
    if (req.method === 'PUT') {
      const body = await readJson(req)
      Object.assign(settings, body?.patch ?? {})
      json(res, 200, { ok: true, applied: Object.keys(body?.patch ?? {}), persisted: false })
      return
    }
  }

  json(res, 404, { ok: false, message: 'not found' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[deskpet mock] listening on http://127.0.0.1:${PORT}/deskpet`)
})
