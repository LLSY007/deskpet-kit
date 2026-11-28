// 像素小人的动作帧（idle/walk/attack/hurt + 程序化眨眼）测试。
//
// 覆盖会静默出错的地方：
//   - assembleClips 的帧数/fps/循环标记跟素材表 characters.json 一致
//   - 每一帧都是能解开的 32×32 PNG（前端 <img>/canvas 画得出来）
//   - 同一组里相邻帧真的不一样（不然"动画"只是一张图反复闪）
//   - 眨眼色块盖住的确实是瞳孔格，且坐标不越界
//   - assembleCharacter 的输出 == idle_down 第 0 帧（静态图与动画同源）
//   - 前端播放器：选片段（情绪/拖拽/被点一下）、帧会走、眨眼会贴色块
import { ok, eq, summary } from './harness.mjs'
import { assembleCharacter, assembleClips, EYE_PUPIL, EYE_INK } from '../src/core/portrait.js'
import { decodePng } from '../src/core/png.js'

const FEATURES = {
  skin: 'skin_tan', hairStyle: 'short', hairColor: 'hair_brown', gender: 'male',
  torso: { style: 'shirt', primary: 'cloth_blue', secondary: 'leather' },
  legs: { style: 'pants', primary: 'cloth_blue', secondary: 'leather' },
}

const EXPECT = {
  idle_down: { frames: 4, fps: 6, loop: true },
  walk_down: { frames: 6, fps: 10, loop: true },
  attack_down: { frames: 4, fps: 12, loop: false },
  hurt_down: { frames: 2, fps: 8, loop: false },
}

// ── 服务端：拼帧 ──
const built = assembleClips(FEATURES)
eq('clips 数量', Object.keys(built.clips).length, 4)
eq('尺寸', [built.width, built.height], [32, 32])

for (const [name, want] of Object.entries(EXPECT)) {
  const clip = built.clips[name]
  ok(`${name} 存在`, !!clip)
  if (!clip) continue
  eq(`${name} 帧数`, clip.frames.length, want.frames)
  eq(`${name} fps`, clip.fps, want.fps)
  eq(`${name} loop`, clip.loop, want.loop)
  eq(`${name} blink 条数与帧数一致`, clip.blink.length, clip.frames.length)

  let allPng = true
  let decoded = []
  for (const b64 of clip.frames) {
    try {
      const png = decodePng(Buffer.from(b64, 'base64'))
      if (png.width !== 32 || png.height !== 32) { allPng = false; break }
      decoded.push(png.rgba)
    } catch { allPng = false; break }
  }
  ok(`${name} 每帧都是 32×32 PNG`, allPng)

  // 相邻帧必须真的不一样（不然动画是个假的）
  let moved = false
  for (let i = 1; i < decoded.length; i++) {
    let diff = 0
    for (let p = 0; p < decoded[i].length; p += 4) {
      if (decoded[i][p] !== decoded[0][p] || decoded[i][p + 1] !== decoded[0][p + 1]) diff++
    }
    if (diff > 0) moved = true
  }
  ok(`${name} 相邻帧有差异`, moved)

  // 眨眼色块：必须落在瞳孔格上，且不越界
  let patchOk = true
  let sawPupil = false
  for (let f = 0; f < clip.blink.length; f++) {
    for (const p of clip.blink[f]) {
      if (!p || p.x < 0 || p.y < 0 || p.x + p.w > 32 || p.y + p.h > 32) { patchOk = false; continue }
      if (!Array.isArray(p.color) || p.color.length !== 3) patchOk = false
    }
    const patches = clip.blink[f]
    if (!patches.length) continue
    const rgba = decoded[f]
    for (const p of patches) {
      // 每块的第一块是"肤色盖瞳孔"，第二块是"墨线眼皮"
      if (p.color[0] === EYE_PUPIL[0] && p.color[1] === EYE_PUPIL[1]) patchOk = false
    }
    // 瞳孔格确实在这个位置
    const pupilIdx = ((patches[0].y) * 32 + patches[0].x) * 4
    if (rgba[pupilIdx] === EYE_PUPIL[0] && rgba[pupilIdx + 1] === EYE_PUPIL[1] && rgba[pupilIdx + 2] === EYE_PUPIL[2]) sawPupil = true
  }
  ok(`${name} 眨眼色块坐标合法`, patchOk)
  ok(`${name} 眨眼色块盖住的是瞳孔格`, sawPupil)
}

// 眨眼块应该成对出现：肤色块 + 墨线块
const idleBlink = built.clips.idle_down.blink[0]
eq('idle 首帧眨眼块数（两只眼 × 2 块）', idleBlink.length, 4)
ok('眨眼里有墨线块', idleBlink.some((p) => p.color[0] === EYE_INK[0] && p.color[1] === EYE_INK[1]))

// 静态图 == idle 第 0 帧（同一套特征出的图，必须一致）
const stat = assembleCharacter(FEATURES)
const statPng = decodePng(Buffer.from(built.clips.idle_down.frames[0], 'base64'))
let same = stat.length === statPng.rgba.length
if (same) {
  for (let i = 0; i < stat.length; i++) {
    if (stat[i] !== statPng.rgba[i]) { same = false; break }
  }
}
ok('静态小人 == idle_down 第 0 帧', same)

// 只挑一组动作
const one = assembleClips(FEATURES, { clips: ['walk_down'] })
eq('opts.clips 只出指定的一组', Object.keys(one.clips), ['walk_down'])

// 女版也能拼
const girl = assembleClips({ ...FEATURES, gender: 'female' })
ok('女版也能出动作帧', !!girl.clips.idle_down && girl.clips.idle_down.frames.length === 4)

// ═══════════════════════════════════════════════════════════════
// 前端播放器
// ═══════════════════════════════════════════════════════════════
let hookIndex = 0
const react = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => {
    const p = props ?? {}
    // 假 react 也要把 ref 挂上去：不然组件里的 canvasRef.current 永远是 null，
    // 绘制那一段就永远走不到（测出来"没报错"其实什么都没测）。
    if (p.ref && typeof p.ref === 'object') p.ref.current = fakeCanvas
    return { type, props: p, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) }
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
const rerender = (Comp, props) => { hookIndex = 0; return Comp(props) }

const draws = []
const fills = []
const fakeCanvas = {
  width: 32, height: 32,
  getContext: () => ({
    _fill: '',
    set fillStyle(v) { this._fill = v },
    get fillStyle() { return this._fill },
    imageSmoothingEnabled: true,
    clearRect: () => {},
    drawImage: (img) => { draws.push(img.src) },
    fillRect: (x, y, w, h) => { fills.push({ x, y, w, h }) },
  }),
}

let rafCb = null
globalThis.window = {
  __ModuleLoader__: { load: (def) => { globalThis.__loaded = def } },
  requestAnimationFrame: (fn) => { rafCb = fn; return 1 },
  cancelAnimationFrame: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  innerWidth: 800,
  innerHeight: 600,
}
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
globalThis.Image = class {
  constructor() { this._src = '' }
  set src(v) { this._src = v; if (this.onload) this.onload() }
  get src() { return this._src }
}

const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = globalThis.__loaded.factory((n) => {
  if (n === 'react') return react
  throw new Error(`unexpected require(${n})`)
})
const { PixelPet, PixelSprite } = mod.internals
ok('PixelPet 已导出', typeof PixelPet === 'function')
ok('PixelSprite 已导出', typeof PixelSprite === 'function')

// 假素材：clip 名 + 帧号当 base64，一眼能看出播的是哪一帧
const FAKE_CLIPS = {
  idle_down: { fps: 6, loop: true, frames: ['I0', 'I1', 'I2', 'I3'], blink: [[], [], [], []] },
  walk_down: { fps: 10, loop: true, frames: ['W0', 'W1', 'W2', 'W3', 'W4', 'W5'], blink: [[], [], [], [], [], []] },
  attack_down: { fps: 12, loop: false, frames: ['A0', 'A1', 'A2', 'A3'], blink: [[], [], [], []] },
  hurt_down: { fps: 8, loop: false, frames: ['H0', 'H1'], blink: [[], []] },
}
const srcOf = (tag) => 'data:image/png;base64,' + tag

// 1) 有动作帧 → 走 canvas 播放器；没有 → 走静态图
const mount = (props) => {
  const tree = rerender(PixelPet, props)
  if (tree.type === PixelSprite) return rerender(PixelSprite, props)
  return tree
}
ok('有动作帧时走播放器', rerender(PixelPet, { clips: FAKE_CLIPS, size: 96 }).type === PixelSprite)
ok('没动作帧时仍然渲染 img', rerender(PixelPet, { image: 'data:image/png;base64,XX', size: 96 }).type === 'img')
ok('播放器渲染 canvas', mount({ clips: FAKE_CLIPS, size: 96 }).type === 'canvas')

// 2) 默认播 idle，并会走帧
draws.length = 0
mount({ clips: FAKE_CLIPS, size: 96 })
rafCb(1000)
ok('第一帧画的是 idle 第 0 帧', draws[0] === srcOf('I0'))
draws.length = 0
rafCb(1200) // 6fps → 一帧 166ms
ok('时间到了会换帧', draws[0] === srcOf('I1'))

// 3) 受伤情绪 → hurt_down
draws.length = 0
mount({ clips: FAKE_CLIPS, size: 96, mood: 'hurt' })
rafCb(1400)
ok('受伤时播 hurt_down', draws[0] === srcOf('H0'))

// 4) 拖着走 → walk_down
draws.length = 0
mount({ clips: FAKE_CLIPS, size: 96, dragging: true })
rafCb(1600)
ok('拖拽时播 walk_down', draws[0] === srcOf('W0'))

// 5) 被点一下 → 播一次 attack_down
draws.length = 0
mount({ clips: FAKE_CLIPS, size: 96, poke: 1 })
rafCb(1800)
ok('被点一下播 attack_down', draws[0] === srcOf('A0'))

// 6) 眨眼：到点会往画布上贴色块（盖瞳孔 + 墨线）
// fps 给 1：这样时间跳很久也不会换帧，眨眼一定落在带色块的那一帧上。
const blinkClips = {
  idle_down: {
    fps: 1, loop: true, frames: ['I0', 'I1'],
    blink: [[{ x: 13, y: 10, w: 1, h: 2, color: [181, 118, 80] }, { x: 13, y: 10, w: 1, h: 1, color: [28, 22, 38] }], []],
  },
}
fills.length = 0
const realRandom = Math.random
Math.random = () => 0 // 让"下次眨眼"落在 now+2200
mount({ clips: blinkClips, size: 96 })
rafCb(2000)
ok('没到时间不贴色块', fills.length === 0)
rafCb(5000)
ok('到点了会贴眨眼色块', fills.length === 2)
ok('眨眼色块贴在瞳孔格上', fills[0] && fills[0].x === 13 && fills[0].y === 10)
Math.random = realRandom

summary()
