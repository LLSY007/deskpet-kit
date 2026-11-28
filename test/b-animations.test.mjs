// B 档拟人小动作冒烟测试：呼吸 / Zzz / 耸肩，全部纯本地、不联网、不碰真实 DOM。
// 硬约束：绝不做视线追踪（不读鼠标位置、不移动瞳孔）。
import { ok, eq, summary } from './harness.mjs'

const fs = await import('node:fs/promises')
const clientSource = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')

// ── ① 用 tts.test.mjs 同款方式加载 client.js ─────────────────────────────
// 假 react：factory 阶段只需极简实现；真正 hook 在组件渲染时才调。
const reactMin = {
  createElement: () => null,
  useReducer: () => [0, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useState: () => [null, () => {}],
}
let loaded = null
globalThis.window = {
  __ModuleLoader__: { load: (def) => { loaded = def } },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}
new Function('require', clientSource)(() => reactMin)
const mod = loaded.factory((name) => {
  if (name === 'react') return reactMin
  throw new Error(`unexpected require(${name})`)
})

// (a) 模块加载 + A 档回归护栏：internals 仍导出这三个符号。
ok('client.js 加载后 internals 存在', !!mod.internals)
ok('internals.PixelSprite 仍是函数', typeof mod.internals.PixelSprite === 'function')
ok('internals.playSfx 仍是函数（A 回归）', typeof mod.internals.playSfx === 'function')
ok('internals.useExpressionOverlay 仍是函数（A 回归）', typeof mod.internals.useExpressionOverlay === 'function')
ok('internals.pickPixelClip 仍是函数（A 回归）', typeof mod.internals.pickPixelClip === 'function')

// ── ② 源码级断言 ──────────────────────────────────────────────────────────
// (b-1) 呼吸：基于时间的 sin，周期 3200ms，偏移只在 [0,1]。
ok('呼吸用时间正弦 sin(now/3200)', /sin\(\s*\(now\s*\/\s*3200\s*\)\s*\*\s*Math\.PI\s*\*\s*2\s*\)/.test(clientSource))
ok('呼吸有 0..1 边界（+1 后 /2 再判定）', /\+\s*1\s*\)\s*\/\s*2/.test(clientSource))
ok('呼吸偏移判定为整像素 0/1', /wave\s*>=\s*0\.5\s*\?\s*1\s*:\s*0/.test(clientSource))
ok('呼吸只在 idle_down 生效', /calmIdle\s*=\s*clip\s*===\s*'idle_down'/.test(clientSource))
ok('底帧 drawImage 带竖直偏移 dy', /drawImage\(img,\s*0,\s*dy,\s*32,\s*32\)/.test(clientSource))

// (b-2) Zzz 只被 tired/sleep 守卫，且画的是 1px 墨色 fillRect。
ok('Zzz 只在 tired 情绪或 sleep/tired 动作下画', /mood\s*===\s*'tired'\s*\|\|\s*act\s*===\s*'sleep'\s*\|\|\s*act\s*===\s*'tired'/.test(clientSource))
ok('Zzz 用 1px 墨色 rgb(62,42,20)', /fillStyle\s*=\s*'rgb\(62,42,20\)'/.test(clientSource))
ok('Zzz 用 fillRect 画 3px 横', /fillRect\(g\.ox,\s*g\.oy,\s*g\.w,\s*1\)/.test(clientSource))
ok('Zzz 按 2500ms 周期依次出现', /now\s*%\s*2500/.test(clientSource))

// (b-3) 耸肩有发呆阈值(45s)与冷却(60s)。
ok('耸肩发呆阈值 45s', /45000/.test(clientSource))
ok('耸肩冷却 60s', /60000/.test(clientSource))
ok('耸肩持续约 600ms', /now\s*\+\s*600/.test(clientSource))
ok('耸肩上移 1px（-1）', /return\s*-1/.test(clientSource))

// (c) NO eye-gaze：PixelSprite 内不得有 mousemove 监听，也不得有 pupil+gaze 组合。
const pixelSpriteBody = (() => {
  const start = clientSource.indexOf('function PixelSprite(')
  const end = clientSource.indexOf('function hasPixelClip(', start)
  return clientSource.slice(start, end)
})()
ok('PixelSprite 内没有 mousemove 监听', !/addEventListener\(['"]mousemove/.test(pixelSpriteBody))
ok('PixelSprite 内没有 clientX/clientY', !/clientX|clientY/.test(pixelSpriteBody))
ok('PixelSprite 内没有 pupil 字样', !/pupil/i.test(pixelSpriteBody))
ok('client.js 无 pupilX 模式', !/pupilX/.test(clientSource))

// ── ③ 行为级断言：真的渲染 PixelSprite 走一帧，检查 canvas 调用 ──────────
let hookIndex = 0
const fakeCanvas = {
  width: 32, height: 32,
  getContext: () => ctx,
}
const calls = { draws: [], fills: [] }
const ctx = {
  _fill: '',
  set fillStyle(v) { this._fill = v },
  get fillStyle() { return this._fill },
  imageSmoothingEnabled: true,
  clearRect: () => {},
  drawImage: (img, x, y) => { calls.draws.push({ src: img.src, x, y }) },
  fillRect: (x, y, w, h) => { calls.fills.push({ x, y, w, h, fill: ctx._fill }) },
}
const reactFull = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props) => {
    const p = props ?? {}
    if (p.ref && typeof p.ref === 'object') p.ref.current = fakeCanvas
    return { type, props: p }
  },
  useState(initial) {
    const i = hookIndex++
    const value = typeof initial === 'function' ? initial() : initial
    return [value, () => {}]
  },
  useEffect(fn) { fn() },
  useReducer: (fn, init) => [init, () => {}],
  useRef: (v) => ({ current: v }),
}
let rafCb = null
globalThis.window.requestAnimationFrame = (fn) => { rafCb = fn; return 1 }
globalThis.window.cancelAnimationFrame = () => {}
globalThis.Image = class {
  constructor() { this._src = '' }
  set src(v) { this._src = v; if (this.onload) this.onload() }
  get src() { return this._src }
}
const mod2 = loaded.factory((name) => {
  if (name === 'react') return reactFull
  throw new Error(`unexpected require(${name})`)
})
const { PixelSprite } = mod2.internals
const CLIPS = {
  idle_down: { fps: 1, loop: true, frames: ['I0'], blink: [[]] },
}
const srcOf = (tag) => 'data:image/png;base64,' + tag
const mount = (props) => { hookIndex = 0; return PixelSprite(props) }
const realRandom = Math.random
Math.random = () => 0 // 固定眨眼时点，避免干扰 fillRect 计数

// 平静 idle：呼吸偏移恒为整数 0 或 1，走路/oneShot 时归零。
mount({ clips: CLIPS, size: 96, mood: 'neutral' })
for (const t of [0, 800, 1600, 2400, 3200, 4000, 4800]) {
  calls.draws.length = 0
  rafCb(t)
  const dy = calls.draws[0]?.y
  ok(`idle t=${t} 呼吸偏移 0/1 整数`, dy === 0 || dy === 1)
}

// 拖拽时（非 idle）不偏移。
mount({ clips: CLIPS, size: 96, dragging: true })
calls.draws.length = 0
rafCb(900)
eq('拖拽时 dy=0', calls.draws[0]?.y, 0)

// 有服务端 action 时（非 idle）不偏移。
mount({ clips: CLIPS, size: 96, action: 'walk', mood: 'neutral' })
calls.draws.length = 0
rafCb(900)
eq('有 action 时 dy=0', calls.draws[0]?.y, 0)

// tired 情绪：右上角出现墨色 Zzz（fillStyle=rgb(62,42,20)），且不在脸上。
calls.fills.length = 0
mount({ clips: CLIPS, size: 96, mood: 'tired' })
rafCb(600) // phase = 0.24 → 第 0 个 Z 显示
const zFills = calls.fills.filter((f) => f.fill === 'rgb(62,42,20)')
ok('tired 时画出 Zzz 墨色像素', zFills.length > 0)
ok('Zzz 都在右上角(x>=21,y<=9)', zFills.every((f) => f.x >= 21 && f.y <= 9))

// 非 tired 情绪：完全没有 Zzz。
calls.fills.length = 0
mount({ clips: CLIPS, size: 96, mood: 'neutral' })
rafCb(600)
eq('neutral 时无 Zzz', calls.fills.filter((f) => f.fill === 'rgb(62,42,20)').length, 0)

Math.random = realRandom
summary('b-animations')
