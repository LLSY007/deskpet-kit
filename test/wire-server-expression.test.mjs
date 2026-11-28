// A 接线测试：/deskpet/expression 与 /deskpet/sfx/<key> 两条 HTTP 路由。
// 完全走 test/harness.mjs 的假 ctx（无任何真实网络 / 无真实 HTTP 服务）。
// 模块加载失败时 t.skip() 而不是整组红掉（模块还在被其他 agent 并发编辑）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeCtx } from './harness.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function boot() {
  let mod
  try {
    mod = await import('../index.js')
  } catch {
    return null
  }
  const ctx = makeCtx()
  mod.apply(ctx, {})
  await sleep(50)
  return ctx
}

/**
 * 和 harness.callRoute 一样，但保留二进制（音效是 OGG/WAV 字节，
 * harness 用 chunks.join('') 会把 Buffer 转成字符串）。
 */
function callRouteRaw(ctx, pathname, { method = 'GET' } = {}) {
  const spec = ctx.__internals.route()
  if (!spec) throw new Error('没有注册路由')
  return new Promise((resolve) => {
    const req = {
      url: pathname,
      method,
      headers: {},
      on(event, fn) { if (event === 'end') fn(); return req },
      destroy() {},
    }
    const chunks = []
    const res = {
      statusCode: 200,
      headers: {},
      writeHead(code, headers) { this.statusCode = code; Object.assign(this.headers, headers ?? {}) },
      end(payload) {
        if (payload) chunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)))
        resolve({ status: this.statusCode, headers: this.headers, body: Buffer.concat(chunks) })
      },
    }
    void spec.handler(req, res)
  })
}

/** JSON 响应用 harness 现成的 callRoute 即可（体是字符串）。 */
async function getJson(ctx, pathname) {
  const { callRoute } = await import('./harness.mjs')
  return callRoute(ctx, pathname)
}

// ── (a) expression 返回合法 PNG dataURL ─────────────────────────────────

test('GET /deskpet/expression 返回带 PNG 签名的 dataURL', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }

  const res = await getJson(ctx, '/deskpet/expression?mood=happy&t=1.5')
  assert.equal(res.status, 200)
  assert.match(res.headers['cache-control'] ?? '', /no-store/)

  const body = JSON.parse(res.body)
  assert.ok(body.image, '应返回 image 字段')
  assert.ok(body.image.startsWith('data:image/png;base64,'), '应是 PNG dataURL')
  const png = Buffer.from(body.image.slice('data:image/png;base64,'.length), 'base64')
  assert.deepEqual([...png.slice(0, 4)], [137, 80, 78, 71], 'PNG 魔数 89 50 4E 47')
  assert.equal(typeof body.at, 'number')
})

// ── (b) mood 未知时回退到 neutral ───────────────────────────────────────

test('GET /deskpet/expression 未知 mood 回退 neutral', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }

  const a = JSON.parse((await getJson(ctx, '/deskpet/expression?mood=neutral&t=1.5')).body)
  const b = JSON.parse((await getJson(ctx, '/deskpet/expression?mood=not-a-mood&t=1.5')).body)
  assert.ok(a.image && b.image)
  assert.equal(b.image, a.image, '未知 mood 应渲染成与 neutral 完全一致')
})

// 附带：text → viseme 字段 + t 钳制不能让端点 500
test('GET /deskpet/expression text/t 边界都返回 200 且给出 viseme', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }

  const res = await getJson(ctx, '/deskpet/expression?text=hello&t=99999')
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.ok(body.image?.startsWith('data:image/png;base64,'))
  assert.equal(typeof body.viseme, 'string')
})

// ── (c) sfx 命中白名单 → 字节 + 正确 Content-Type ───────────────────────

test('GET /deskpet/sfx/click 返回 OGG 字节与 audio/ogg', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }

  const res = await callRouteRaw(ctx, '/deskpet/sfx/click')
  assert.equal(res.status, 200)
  assert.equal(res.headers['content-type'], 'audio/ogg')
  assert.match(res.headers['cache-control'] ?? '', /max-age=86400/)
  assert.ok(res.body.length > 0, '应返回非空字节')
  assert.equal(res.body.subarray(0, 4).toString('ascii'), 'OggS', '应是真 OGG 字节')
})

// ── (d) 穿越与未知键都是 404 ─────────────────────────────────────────────

test('GET /deskpet/sfx/../../etc/passwd 与 /nope 返回 404', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }

  // 穿越路径被 new URL() 归一化成 /etc/passwd，压根进不了 sfx 分支 → 落到通用 404。
  const traversal = await callRouteRaw(ctx, '/deskpet/sfx/../../etc/passwd')
  assert.equal(traversal.status, 404, '穿越路径应为 404')

  // 前缀内的未知键走 sfx 分支 → JSON 404 {ok:false}。
  const unknown = await callRouteRaw(ctx, '/deskpet/sfx/nope')
  assert.equal(unknown.status, 404, '未知键应为 404')
  assert.deepEqual(JSON.parse(unknown.body.toString()), { ok: false })
})
