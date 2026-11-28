// 独立版渲染层的「像素动作接线」测试（node:test）。
//
// 这一层以前完全没接：renderer.js 只把 image 传给 PixelPet，clips/action/mood/
// dragging/poke 一个都没有 —— 用户真正安装的 app 永远只有一张静态图。
// 本文件真把 renderer.js 装进一个迷你 React 里跑一遍，断言 PixelPet 收到的
// props 确实带了这些信号；再用 client.js 导出的真 pickPixelClip 验证
// 「缺 action 时回落 mood 规则」，防止前台传了 null 就什么都不画。
//
// 这里绝不 import src/core/** —— 渲染层在 file:// 下由 Chromium 拦 ESM。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const proj = path.join(here, '..')
const rendererSrc = readFileSync(path.join(proj, 'standalone', 'electron', 'renderer.js'), 'utf8')
const clientSrc = readFileSync(path.join(proj, 'client.js'), 'utf8')

// 假帧组：组名当帧号，一眼能看出选了哪组
const FAKE_CLIPS = {
  idle_down: { fps: 6, loop: true, frames: ['I0'], blink: [[]] },
  walk_down: { fps: 10, loop: true, frames: ['W0'], blink: [[]] },
  attack_down: { fps: 12, loop: false, frames: ['A0'], blink: [[]] },
  hurt_down: { fps: 8, loop: false, frames: ['H0'], blink: [[]] },
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

/**
 * 把 renderer.js 原样装进 vm，用迷你 React 真跑 Shell。
 * 返回取「最近一次渲染时 PixelPet 收到的 props」和触发鼠标事件的方法。
 */
async function loadRenderer(snapState = {}) {
  const store = new Map()
  let currentPath = ''
  let hookIndex = 0
  let effectQueue = []
  let dirty = false
  function hookKey() { hookIndex += 1; return `${currentPath}#${hookIndex}` }

  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const flat = []
      const push = (c) => {
        if (c === null || c === undefined || c === false || c === true) return
        if (Array.isArray(c)) { c.forEach(push); return }
        flat.push(c)
      }
      push(children)
      return { type, props: { ...(props || {}), children: flat.length ? flat : undefined } }
    },
    useState(initial) {
      const key = hookKey()
      if (!store.has(key)) store.set(key, typeof initial === 'function' ? initial() : initial)
      const set = (next) => {
        const prev = store.get(key)
        const value = typeof next === 'function' ? next(prev) : next
        if (Object.is(value, prev)) return
        store.set(key, value)
        dirty = true
      }
      return [store.get(key), set]
    },
    useReducer(reducer, initialArg) {
      const key = hookKey()
      if (!store.has(key)) store.set(key, initialArg)
      const dispatch = (action) => {
        const value = reducer(store.get(key), action)
        if (Object.is(value, store.get(key))) return
        store.set(key, value)
        dirty = true
      }
      return [store.get(key), dispatch]
    },
    useRef(initial) {
      const key = hookKey()
      if (!store.has(key)) store.set(key, { current: initial })
      return store.get(key)
    },
    useEffect(fn, deps) {
      const key = hookKey()
      const prev = store.get(`${key}:deps`)
      const changed = !prev || !deps || deps.length !== prev.length
        || deps.some((d, i) => !Object.is(d, prev[i]))
      if (changed) {
        store.set(`${key}:deps`, deps ? [...deps] : null)
        effectQueue.push({ key, fn })
      }
    },
  }

  let rootElement = null
  function renderElement(el, pathName) {
    if (el === null || el === undefined || el === false || el === true) return null
    if (typeof el === 'string' || typeof el === 'number') return { text: String(el) }
    const { type, props } = el
    if (typeof type === 'function') {
      const savedPath = currentPath
      const savedIndex = hookIndex
      currentPath = pathName
      hookIndex = 0
      const out = type(props || {})
      currentPath = savedPath
      hookIndex = savedIndex
      return renderElement(out, pathName)
    }
    const kids = (props?.children || []).map((c, i) => renderElement(c, `${pathName}.${i}`))
    return { type, props: props || {}, children: kids.filter(Boolean) }
  }
  function pass() {
    dirty = false
    effectQueue = []
    currentPath = ''
    hookIndex = 0
    renderElement(rootElement, '0')
    const queued = effectQueue
    effectQueue = []
    for (const { fn } of queued) {
      const cleanup = fn()
      if (typeof cleanup === 'function') { /* 本壳无需清理 */ }
    }
  }
  async function settle() {
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setImmediate(r))
      if (dirty) pass()
    }
  }

  // 记录 PixelPet 收到的 props；不渲染真播放器（那是 client.js 的活）。
  const captured = []
  const PixelPet = (props) => {
    captured.push(props)
    return React.createElement('div', { 'data-pixelpet': true })
  }
  const internals = {
    PixelPet,
    ChatBox: () => React.createElement('div'),
    moodColor: () => '#7cb82e',
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    speak: () => {},
    // 关键：client.js 已经暴露的 internals，渲染层只能从这里拿帧组。
    getPixelAppearance: () => ({ image: 'data:image/png;base64,II', clips: FAKE_CLIPS }),
    refreshPixelAppearance: () => Promise.resolve(),
  }

  const snap = {
    name: '小桌宠', mood: 'happy', bubble: { text: '在', at: 1 },
    visible: true, appearanceStyle: 'pixel',
    ...snapState,
  }
  function fakeFetch(url) {
    if (String(url).includes('/deskpet/state')) return Promise.resolve(response(200, snap))
    if (String(url).includes('/deskpet/config')) {
      return Promise.resolve(response(200, { hasKey: true, baseURL: 'x', model: 'm' }))
    }
    return Promise.resolve(response(404, {}))
  }

  const handlers = {}
  const moves = []
  const windowObj = {
    React,
    ReactDOM: { createRoot: () => ({ render: (comp) => { rootElement = comp } }) },
    addEventListener: (t, fn) => { (handlers[t] ||= []).push(fn) },
    removeEventListener: (t, fn) => { handlers[t] = (handlers[t] || []).filter((f) => f !== fn) },
    __DESKPET__: { moveBy: (dx, dy) => moves.push({ dx, dy }) },
    __ModuleLoader__: { deskpet: { internals } },
    location: { protocol: 'http:' },
    innerWidth: 800,
    innerHeight: 600,
  }
  const sandbox = {
    React,
    window: windowObj,
    document: { getElementById: () => ({ textContent: '' }) },
    fetch: fakeFetch,
    console,
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => { setImmediate(fn); return 0 },
    clearTimeout: () => {},
    Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, Error,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(rendererSrc, sandbox, { filename: 'renderer.js' })

  pass()
  await settle() // 等 poll 的 state 和 refreshPixelAppearance 的异步帧都落进 state

  function latestProps() {
    captured.length = 0
    pass()
    return captured[captured.length - 1]
  }
  function fire(type, ev) { for (const fn of [...(handlers[type] || [])]) fn(ev) }
  return { latestProps, fire, moves, internals }
}

/** 从真 client.js 取导出的 pickPixelClip（不碰 src/core/**）。 */
function loadClientInternals() {
  let loaded = null
  const fakeReact = {
    createElement: (...args) => args,
    useState: () => [null, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useReducer: (f, i) => [i, () => {}],
  }
  const prev = globalThis.window
  globalThis.window = {
    __ModuleLoader__: { load: (def) => { loaded = def } },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: { getItem: () => null, setItem: () => {} },
  }
  try {
    new Function('require', clientSrc)(() => fakeReact)
    const mod = loaded.factory((n) => {
      if (n === 'react') return fakeReact
      throw new Error(`unexpected require(${n})`)
    })
    return mod.internals
  } finally {
    globalThis.window = prev
  }
}

test('独立版确实把 clips 传给 PixelPet（异步刷新后切到播放器）', async () => {
  const h = await loadRenderer()
  const props = h.latestProps()
  assert.ok(props, 'Shell 渲染出了 PixelPet')
  assert.ok(props.clips, 'clips 有值')
  assert.strictEqual(props.clips, FAKE_CLIPS, 'clips 就是 internals 暴露的帧组')
})

test('action / mood / dragging / poke 都传下去了', async () => {
  const h = await loadRenderer({ action: 'attack', mood: 'hurt' })
  let props = h.latestProps()
  assert.equal(props.action, 'attack', '服务端下发的 action 透传')
  assert.equal(props.mood, 'hurt', 'snap.mood 透传')
  assert.equal(props.dragging, false, '默认不拖拽')
  assert.equal(props.poke, 0, '默认 poke 为 0')

  // 拖拽：位移超过 4px → dragging=true；抬起复位，且不算点击（不 +poke）
  props.onMouseDown({ preventDefault() {}, screenX: 100, screenY: 100 })
  h.fire('mousemove', { screenX: 110, screenY: 100 })
  props = h.latestProps()
  assert.equal(props.dragging, true, '位移 >4px 时 dragging=true')
  h.fire('mouseup', {})
  props = h.latestProps()
  assert.equal(props.dragging, false, 'mouseup 后 dragging 复位')
  assert.equal(props.poke, 0, '拖拽抬起不增加 poke')

  // 原地点击：poke +1（播放器据此播一次性 attack）
  props.onMouseDown({ preventDefault() {}, screenX: 100, screenY: 100 })
  h.fire('mouseup', {})
  props = h.latestProps()
  assert.equal(props.poke, 1, '原地点击 poke +1')
})

test('缺 action 时渲染层传 null，播放器回落 mood 规则', async () => {
  // 渲染层：/deskpet/state 没有 action 字段时传的是 null，不是 undefined
  const h = await loadRenderer({ mood: 'hurt' })
  const props = h.latestProps()
  assert.strictEqual(props.action, null, '缺 action 时传 null 给播放器')

  // 播放器：action 缺失/写错都安静回落回情绪规则，绝不空着画布
  const { pickPixelClip } = loadClientInternals()
  assert.equal(typeof pickPixelClip, 'function', 'client.js 导出了 pickPixelClip')
  const pick = (live) => pickPixelClip(FAKE_CLIPS, live, {}, 0)
  assert.equal(pick({ action: null, mood: 'hurt', dragging: false }), 'hurt_down')
  assert.equal(pick({ action: null, mood: 'down', dragging: false }), 'hurt_down')
  assert.equal(pick({ action: null, mood: 'excited', dragging: false }), 'walk_down')
  assert.equal(pick({ action: null, mood: 'neutral', dragging: true }), 'walk_down')
  assert.equal(pick({ action: null, mood: 'neutral', dragging: false }), 'idle_down')
  assert.equal(pick({ action: undefined, mood: 'hurt', dragging: false }), 'hurt_down')
  assert.equal(pick({ action: 'does-not-exist', mood: 'hurt', dragging: false }), 'hurt_down', '写错的 action 也回落')
  assert.equal(pick({ action: 'attack', mood: 'hurt', dragging: false }), 'attack_down', '有效 action 优先于 mood')
})
