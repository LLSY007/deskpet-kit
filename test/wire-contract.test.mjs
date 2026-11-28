// A 档接线契约 —— 源码级不变量检查。
//
// 这不是端到端测试：其它 agent 正在并行改 A1(表情贴层)/A2(音效)/A3(漫游动画)，
// 本文件只断言"接线骨架"存在，不锁定具体实现写法。因此正则刻意宽松，
// 允许对方换变量名/换行/加注释，但能抓住"整条链没接上"的回归。
//
// 注意：本文件在集成完成前预期是红的（A1/A2/A3 尚未落地）。
// 这是预期状态，不要为了让测试变绿去改源码 —— 本 agent 只有文档/测试写权限。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { ok, eq, summary } from './harness.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

const client = read('client.js')
const renderer = read('standalone/electron/renderer.js')
const server = read('index.js')
const autonomyIndex = read('src/core/autonomy/index.js')

/** 从一个标识符出现处向后取一大段，用来在"函数体内"做宽松匹配。 */
function regionAfter(src, identifier, window = 12000) {
  const m = src.search(new RegExp(`\\b${identifier}\\b`))
  return m < 0 ? '' : src.slice(m, m + window)
}

console.log('\n[A4] brain.snapshot() → pickPixelClip：四个接线点')

// 1) 服务端 currentState() 把 action / actionLoops / actionDurationMs 下发。
ok('A4 服务端 currentState() 存在',
  /function\s+currentState\s*\(/.test(server) || /\bcurrentState\s*=/.test(server))
ok('A4 服务端读取 brain.snapshot()', /brain[^;\n]*\.\s*snapshot[^;\n]*\(/.test(server))
ok('A4 服务端下发 action 字段', /\baction\s*:/.test(server) && /brainSnap\??\.action/.test(server))
ok('A4 服务端下发 actionLoops', /\bactionLoops\s*:/.test(server))
ok('A4 服务端下发 actionDurationMs', /\bactionDurationMs\s*:/.test(server))

// 2) 前端 PetOverlay 把 action 透传给 PixelPet（缺失回落 null）。
ok('A4 前端 PetOverlay 存在', /\bPetOverlay\b/.test(client))
ok('A4 前端把 snap.action 传给 PixelPet',
  /snap\??\.action\s*\?\?\s*null/.test(client) || /action\s*:\s*snap\??\.action/.test(client))

// 3) pickPixelClip(all, live, s, now) 读 live.action 决定片段。
ok('A4 pickPixelClip 带 live 入参',
  /function\s+pickPixelClip\s*\([^)]*\blive\b/.test(client) ||
  /pickPixelClip\s*=\s*\([^)]*\blive\b/.test(client))
ok('A4 pickPixelClip 读取 live.action', /\blive\??\.action\b/.test(client))

// 4) 独立版 renderer 把 s.action 透传给 PixelPet。
ok('A4 独立版 renderer 把 s.action 传给 PixelPet',
  /action\s*:\s*s\??\.action/.test(renderer) || /s\??\.action\s*\?\?\s*null/.test(renderer))

console.log('\n[A4 周边] autonomy 出口 与 capabilities 缺口（事实记录，非接线断言）')
ok('autonomy/index.js 导出 AutonomyBrain', /AutonomyBrain/.test(autonomyIndex))
ok('autonomy/index.js 导出清单能力构建入口', /buildCapabilities/.test(autonomyIndex))
// 已知剩余缺口：渲染层不调用 capabilities.sync / resolveAction。
// 这是"记录事实"，不是要求：因此断言的是"当前确实没用"，集成后若对方补上，
// 这条会变红 —— 届时请把它改成正向断言，而不是删掉整段。
eq('已知缺口：client.js 未 import capabilities.js', /capabilities\.js/.test(client), false)
eq('已知缺口：renderer.js 未 import capabilities.js', /capabilities\.js/.test(renderer), false)

console.log('\n[A1] 表情贴层：服务端 URL + 浏览器 drawImage + renderer 透传')
ok('A1 client.js 引用 deskpet/expression 路由', /deskpet\/expression/.test(client))
const pixelSpriteRegion = regionAfter(client, 'PixelSprite')
ok('A1 PixelSprite 区域含 drawImage',
  /\bdrawImage\s*\(/.test(pixelSpriteRegion) || /\bdrawImage\s*\(/.test(client))
ok('A1 PixelSprite 区域含 overlay 贴层',
  /\boverlay\b/i.test(pixelSpriteRegion) || /\boverlay\b/i.test(client))
ok('A1 renderer.js 把 overlay 传给 PixelPet',
  /\boverlay\b/.test(renderer) && /\bPixelPet\b/.test(renderer))

console.log('\n[A2] 音效：client 定义并暴露 playSfx，renderer 引用')
ok('A2 client.js 定义 playSfx',
  /\b(?:function|const|let|var)\s+playSfx\b/.test(client) ||
  /\bplaySfx\s*=/.test(client))
const internalsBlock = regionAfter(client, 'exports.internals', 2000)
ok('A2 client.js internals 暴露 playSfx', /\bplaySfx\b/.test(internalsBlock))
ok('A2 renderer.js 引用 playSfx', /\bplaySfx\b/.test(renderer))

console.log('\n[A3] 漫游动画订阅：仅 renderer 订阅，client（DSH 插件）无 roam IPC')
ok('A3 renderer.js 订阅 onRoamMove', /\bonRoamMove\b/.test(renderer))
eq('A3 client.js 不含 onRoamMove（插件无 roam IPC）', /\bonRoamMove\b/.test(client), false)

summary()
