// A 接线复活：表情叠层 / 小音效 / roam 动画的前端接线冒烟测试。
// 全部 source 级 + 纯函数断言，不联网、不起服务、不碰真实 DOM。
import { ok, eq, summary } from './harness.mjs'

const fs = await import('node:fs/promises')

// ── ① 用 tts.test.mjs 同样的方式加载 client.js ──────────────────────────
// 假 react 只需覆盖 factory 执行期会碰到的东西：真正的 hook 只在组件渲染时
// 才调用，而我们这里只调 factory，不渲染，所以极简实现即可。
const react = {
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
  // 故意不提供 AudioContext：factory 阶段不应触碰音频 API（不在加载时发声）。
}
const clientSource = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', clientSource)(() => react)
const mod = loaded.factory((name) => {
  if (name === 'react') return react
  throw new Error(`unexpected require(${name})`)
})

// playSfx 必须挂在 internals 上，renderer.js 要复用它。
ok('internals.playSfx 存在', typeof mod.internals.playSfx === 'function')
ok('internals.unlockSfx 存在', typeof mod.internals.unlockSfx === 'function')
ok('internals.useExpressionOverlay 存在', typeof mod.internals.useExpressionOverlay === 'function')

// factory 阶段调用 playSfx 不应因缺 AudioContext / fetch 而抛（静默降级）。
let threw = false
try { mod.internals.playSfx('click') } catch (_) { threw = true }
ok('无 AudioContext 时 playSfx 不抛', !threw)

// ── ② client.js 源码级断言 ──────────────────────────────────────────────
ok('client.js 有 deskpet/expression 端点', clientSource.includes('deskpet/expression'))
ok('client.js 有 deskpet/sfx/ 端点', clientSource.includes('deskpet/sfx/'))
ok('client.js 用 canvas 2d 上下文', clientSource.includes("getContext('2d')"))
// 叠层 drawImage：画在底帧之上的那一行（ov = overlay）。
ok('client.js 把 overlay drawImage 到底帧上', /drawImage\(ov,\s*0,\s*0,\s*32,\s*32\)/.test(clientSource))
// overlay 必须贯穿 PetOverlay → PixelPet → PixelSprite。
ok('client.js 传 overlay 给 PixelPet', /h\(PixelPet,[\s\S]*?overlay,/.test(clientSource))
ok('PixelSprite 在 draw loop 里读 live.overlay', clientSource.includes('l.overlay'))

// ── ③ A4 回归护栏：pickPixelClip 仍然优先 action ────────────────────────
const pickPixelClip = mod.internals.pickPixelClip
const all = { idle_down: ['i'], walk_down: ['w'], wave_down: ['v'], wave: ['w2'], hurt_down: ['h'] }
const s = { oneShot: null, oneShotUntil: 0 }
// 有 action 时优先 action 对应的 _down。
eq('action=walk 优先 walk_down', pickPixelClip(all, { action: 'walk', mood: 'neutral', dragging: false }, s, 0), 'walk_down')
eq('action=wave 优先 wave_down', pickPixelClip(all, { action: 'wave', mood: 'neutral', dragging: false }, s, 0), 'wave_down')
// action 没有 _down 但帧组本身存在时也认。
eq('action=wave 回落到同名帧组', pickPixelClip({ idle_down: ['i'], wave: ['w'] }, { action: 'wave', mood: 'neutral', dragging: false }, s, 0), 'wave')
// action 缺失时回落到情绪规则。
eq('无 action 时 hurt 情绪生效', pickPixelClip(all, { action: null, mood: 'hurt', dragging: false }, s, 0), 'hurt_down')

// ── ④ renderer.js 源码级断言 ────────────────────────────────────────────
const rendererSource = await fs.readFile(new URL('../standalone/electron/renderer.js', import.meta.url), 'utf8')
ok('renderer.js 订阅 onRoamMove', rendererSource.includes('onRoamMove'))
ok('renderer.js 传 overlay 给 PixelPet', /h\(PixelPet,[\s\S]*?overlay:\s*overlay,/.test(rendererSource))
ok('renderer.js 用 effectiveAction 接 roam', rendererSource.includes('effectiveAction'))
ok('renderer.js 复用 playSfx', rendererSource.includes('playSfx'))
// roam 停止时清空动画（idle/resting 或 animation 以 idle 开头）。
ok('renderer.js 停下时清 roam', /indexOf\('idle'\)\s*===\s*0/.test(rendererSource))

summary('frontend-wire')
