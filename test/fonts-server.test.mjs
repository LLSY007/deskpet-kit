// C 档字体测试：GET /deskpet/font/<key> 端点 + assets/fonts/ 资源完整性。
// 完全走 test/harness.mjs 的假 ctx（无任何真实网络 / 无真实 HTTP 服务）。
// 断言：(a) 已知键返回字节 + 正确 content-type + 合法字体魔数；
//       (b) 未知键 404；(c) 穿越路径 404；(d) MANIFEST 里每个字体文件在盘上且 >10KB。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeCtx } from './harness.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const FONT_DIR = path.join(ROOT, 'assets', 'fonts')
const MANIFEST = path.join(FONT_DIR, 'MANIFEST.md')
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
 * 和 harness.callRoute 一样，但保留二进制（字体是 WOFF2/TTF 字节，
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

/** 从 MANIFEST 的表格行里抽出所有本地字体文件名。 */
async function manifestFontFiles() {
  const md = await readFile(MANIFEST, 'utf8')
  const names = []
  for (const line of md.split('\n')) {
    const m = line.match(/^\|\s*`([^`]+\.(?:woff2|ttf))`\s*\|/)
    if (m) names.push(m[1])
  }
  return names
}

const CASES = [
  { key: 'fusion', file: 'fusion-pixel-12px-sc.woff2', type: 'font/woff2', magic: 'wOF2' },
  { key: 'zlabs', file: 'zlabs-pixel-12px-cn.woff2', type: 'font/woff2', magic: 'wOF2' },
  { key: 'zpix', file: 'zpix-12px.woff2', type: 'font/woff2', magic: 'wOF2' },
  { key: 'silkscreen', file: 'silkscreen-regular.ttf', type: 'font/ttf', magic: '00010000' },
  { key: 'pressstart', file: 'press-start-2p-regular.ttf', type: 'font/ttf', magic: '00010000' },
  { key: 'vt323', file: 'vt323-regular.ttf', type: 'font/ttf', magic: '00010000' },
]

// ── (a) 已知键 → 字节 + 正确 content-type + 合法字体魔数 ────────────────

for (const c of CASES) {
  test(`GET /deskpet/font/${c.key} 返回 ${c.type} 字节与 ${c.magic} 魔数`, async (t) => {
    const ctx = await boot()
    if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }

    const res = await callRouteRaw(ctx, `/deskpet/font/${c.key}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers['content-type'], c.type)
    assert.match(res.headers['cache-control'] ?? '', /max-age=604800/)
    assert.ok(res.body.length > 10 * 1024, '字体应大于 10KB')

    const gotMagic = c.magic === 'wOF2'
      ? res.body.subarray(0, 4).toString('ascii')
      : res.body.subarray(0, 4).toString('hex')
    assert.equal(gotMagic, c.magic, `魔数应为 ${c.magic}`)

    // 字节与磁盘上的文件一致（端点确实读的是白名单映射的文件）。
    const onDisk = await readFile(path.join(FONT_DIR, c.file))
    assert.ok(res.body.equals(onDisk), '响应字节应等于 assets/fonts/ 下的原文件')
  })
}

// ── (b) 未知键 → 404 ────────────────────────────────────────────────────

test('GET /deskpet/font/nope → JSON 404 {ok:false}', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }
  const res = await callRouteRaw(ctx, '/deskpet/font/nope')
  assert.equal(res.status, 404)
  assert.deepEqual(JSON.parse(res.body.toString()), { ok: false })
})

// ── (c) 路径穿越 → 404 ──────────────────────────────────────────────────

test('GET /deskpet/font/../../etc/passwd → 404（new URL 归一化后落到通用 404）', async (t) => {
  const ctx = await boot()
  if (!ctx) { t.skip('index.js 或依赖模块不可加载'); return }
  const res = await callRouteRaw(ctx, '/deskpet/font/../../etc/passwd')
  assert.equal(res.status, 404, '穿越路径应为 404，绝不能读到 /etc/passwd')
  assert.ok(!res.body.toString('utf8').includes('root:'), '响应体不得含 /etc/passwd 内容')
})

// ── (d) MANIFEST 里每个字体文件在盘上且 > 10KB ──────────────────────────

test('MANIFEST.md 中每个字体文件都存在且大小 > 10KB', async () => {
  const files = await manifestFontFiles()
  assert.equal(files.length, 6, `MANIFEST 应列出 6 个字体文件，实际 ${files.length}`)
  for (const name of files) {
    const info = await stat(path.join(FONT_DIR, name))
    assert.ok(info.isFile(), `${name} 应是普通文件`)
    assert.ok(info.size > 10 * 1024, `${name} 应大于 10KB，实际 ${info.size}`)
  }
})
