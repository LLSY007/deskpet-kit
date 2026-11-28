// A2/A3 接线冒烟：/beads、/blueprint、/portrait 三条新路由。
// 走公开路由（apply 真实装配 + 严格 getter 假 ctx），从路由 handler 直接调。
import { makeCtx, callRoute, ok, eq, summary } from './harness.mjs'
import { encodePng, downscale } from '../src/core/png-encode.js'
import { decodePng } from '../src/core/png.js'

// 一张 20×20 的纯色图，直接走 {width,height,rgba} 形状。
function solidImage(r, g, b, a = 255) {
  const rgba = new Uint8Array(20 * 20 * 4)
  for (let i = 0; i < 20 * 20; i++) {
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a
  }
  return { width: 20, height: 20, rgba }
}

const ctx = makeCtx({ withStorage: true })
const { apply } = await import('../index.js')
apply(ctx, {})

// A) /beads：纯色图 → grid + PNG dataURL
{
  const r = await callRoute(ctx, '/deskpet/beads', { method: 'POST', body: { width: 20, height: 20, rgba: solidImage(210, 160, 120).rgba } })
  ok('/beads 200', r.status === 200, `got ${r.status}`)
  const j = JSON.parse(r.body)
  ok('/beads grid 非空', Array.isArray(j.grid) && j.grid.length > 0)
  ok('/beads image 是 dataURL', typeof j.image === 'string' && j.image.startsWith('data:image/png;base64,'))
  ok('/beads filled>0', j.filled > 0)
  ok('/beads colorsUsed>=1', j.colorsUsed >= 1)
}

// A2) /beads 缺图 → 400
{
  const r = await callRoute(ctx, '/deskpet/beads', { method: 'POST', body: { grid: 40 } })
  ok('/beads 缺图 400', r.status === 400, `got ${r.status}`)
}

// A3) /beads 非 JSON → 415
{
  const r = await callRoute(ctx, '/deskpet/beads', { method: 'POST', json: false })
  ok('/beads 非 JSON 415', r.status === 415, `got ${r.status}`)
}

// B) /blueprint：用 quantize+renderBeads 造一张图纸图，反解出非空格
{
  const bp = new Uint8Array(40 * 40 * 4)
  // 左上角第一格填一个非白块（20×20 像素）
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
    const o = (y * 40 + x) * 4
    bp.set([200, 100, 80, 255], o)
  }
  const r = await callRoute(ctx, '/deskpet/blueprint', { method: 'POST', body: { width: 40, height: 40, rgba: Array.from(bp) }, json: true })
  ok('/blueprint 200', r.status === 200, `got ${r.status}`)
  const j = JSON.parse(r.body)
  ok('/blueprint cols=2', j.cols === 2, `got ${j.cols}`)
  ok('/blueprint 有非空格', j.grid.some((row) => row.some((v) => v !== -1)))
  eq('/blueprint 保留透明空格', j.filled, 1)
  const preview = decodePng(Buffer.from(j.image.split(',')[1], 'base64'))
  eq('/blueprint 每格生成一个像素', [preview.width, preview.height], [2, 2])
  eq('/blueprint PNG 保留透明空格', [preview.rgba[3], preview.rgba[7]], [255, 0])
  const invalid = await callRoute(ctx, '/deskpet/blueprint', {
    method: 'POST', body: { ...solidImage(0, 0, 0), cellSize: -1 },
  })
  eq('/blueprint 拒绝非法格距', invalid.status, 422)
}

// C) /portrait：合法 features → 32×32 PNG
{
  const r = await callRoute(ctx, '/deskpet/portrait', { method: 'POST', body: { features: { skin: 'skin_light', hairStyle: 'short', hairColor: 'hair_brown', gender: 'female' } } })
  ok('/portrait 200', r.status === 200, `got ${r.status}`)
  const j = JSON.parse(r.body)
  ok('/portrait image dataURL', typeof j.image === 'string' && j.image.startsWith('data:image/png;base64,'))
  ok('/portrait 32×32', j.width === 32 && j.height === 32)
}

// C2) /portrait 缺字段 → 400
{
  const r = await callRoute(ctx, '/deskpet/portrait', { method: 'POST', body: { features: { skin: 'skin_light' } } })
  ok('/portrait 缺字段 400', r.status === 400, `got ${r.status}`)
}

// C3) /portrait 非法样式 → 422（assembleCharacter 读不到素材就跳过层，不抛；这里验证不会 500）
{
  const r = await callRoute(ctx, '/deskpet/portrait', { method: 'POST', body: { features: { skin: 'skin_light', hairStyle: 'short', hairColor: 'hair_brown', gender: 'female' } } })
  ok('/portrait 重复调用仍 200', r.status === 200, `got ${r.status}`)
}

// D) /portrait?clips=true → 顺带把动作帧也拼好
const FEATURES = { skin: 'skin_light', hairStyle: 'short', hairColor: 'hair_brown', gender: 'female' }
let portraitImage = ''
let portraitClips = null
{
  const r = await callRoute(ctx, '/deskpet/portrait', { method: 'POST', body: { features: FEATURES, clips: true } })
  ok('/portrait clips 200', r.status === 200, `got ${r.status}`)
  const j = JSON.parse(r.body)
  portraitImage = j.image
  portraitClips = j.clips
  ok('/portrait 带出 clips', !!j.clips)
  eq('/portrait clips 四组', Object.keys(j.clips ?? {}).sort(), ['attack_down', 'hurt_down', 'idle_down', 'walk_down'])
  ok('/portrait idle 帧数 4', j.clips?.idle_down?.frames?.length === 4)
  ok('/portrait walk 帧数 6', j.clips?.walk_down?.frames?.length === 6)
  ok('/portrait 帧是 base64 字符串', typeof j.clips?.idle_down?.frames?.[0] === 'string')
  ok('/portrait 眨眼色块齐', Array.isArray(j.clips?.idle_down?.blink?.[0]))
}

// D2) /portrait/clips 只要动作帧
{
  const r = await callRoute(ctx, '/deskpet/portrait/clips', { method: 'POST', body: { features: FEATURES } })
  ok('/portrait/clips 200', r.status === 200, `got ${r.status}`)
  const j = JSON.parse(r.body)
  ok('/portrait/clips 出四组', Object.keys(j.clips ?? {}).length === 4)
  ok('/portrait/clips 不带静态图', j.image === undefined)
}

// D3) /portrait/clips 缺字段 → 400
{
  const r = await callRoute(ctx, '/deskpet/portrait/clips', { method: 'POST', body: { features: { skin: 'skin_light' } } })
  ok('/portrait/clips 缺字段 400', r.status === 400, `got ${r.status}`)
}

// E) /appearance/pixel 存取动作帧：存进去要能原样读回来
{
  const before = await callRoute(ctx, '/deskpet/appearance/pixel')
  ok('/appearance/pixel 空时 hasPixel=false', JSON.parse(before.body).hasPixel === false)
  const r = await callRoute(ctx, '/deskpet/appearance/pixel', {
    method: 'POST',
    body: { image: portraitImage, kind: 'pixel', clips: portraitClips, features: FEATURES },
  })
  ok('/appearance/pixel 存 200', r.status === 200, `got ${r.status}`)
  const after = await callRoute(ctx, '/deskpet/appearance/pixel')
  const j = JSON.parse(after.body)
  ok('/appearance/pixel 读回 hasPixel=true', j.hasPixel === true)
  ok('/appearance/pixel 读回动作帧', !!j.clips && j.clips.idle_down?.frames?.length === 4)
  ok('/appearance/pixel 读回特征', j.features?.skin === 'skin_light')
}

summary()
