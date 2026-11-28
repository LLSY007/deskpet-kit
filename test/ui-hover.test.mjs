// 独立版渲染层「UI 按钮悬停淡入」测试（node:test）。
//
// 桌宠漫游走动时，右上角「设置」和左上角「工作台」两个按钮会跟着透明窗一起晃。
// 加强版做法：平时把这两个按钮 opacity 置 0、加 150ms 过渡；鼠标进入宠物/按钮
// （容器 mouseenter）时淡入，移出窗口（容器 mouseleave）时淡出。按钮始终保留
// pointerEvents:'auto'，所以隐藏时仍能被鼠标命中并触发 enter。
//
// 本文件把 renderer.js 原样装进迷你 React（同 pixel-action.test.mjs 的范式）：
// useState 计数 + 渲染后 walk 树断言两个按钮的 style，以及容器 enter/leave 回调
// 触发后的重渲染结果。不 mock 全局 setTimeout（用 setImmediate 代替，避免挂进程）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const proj = path.join(here, '..')
const rendererSrc = readFileSync(path.join(proj, 'standalone', 'electron', 'renderer.js'), 'utf8')

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

/**
 * 把 renderer.js 装进 vm 用迷你 React 真跑 Shell，返回最近一次渲染的树和
 * 触发容器 onMouseEnter/onMouseLeave 的方法。
 */
async function loadRenderer() {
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
    root = renderElement(rootElement, '0')
    const queued = effectQueue
    effectQueue = []
    for (const { fn } of queued) {
      const cleanup = fn()
      if (typeof cleanup === 'function') { /* 本壳无需清理 */ }
    }
  }
  let root = null
  async function settle() {
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setImmediate(r))
      if (dirty) pass()
    }
  }

  // 所有需要出现在树里的组件都给个最小实现；工作台按钮只依赖这些存在。
  const stub = () => React.createElement('div')
  const internals = {
    PixelPet: stub,
    ChatBox: stub,
    AppearanceEditor: stub,
    StatusPanel: stub,
    Workbench: stub,
    WorkbenchPet: stub,
    moodColor: () => '#7cb82e',
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    speak: () => {},
    getPixelAppearance: () => ({ image: 'data:image/png;base64,II' }),
    refreshPixelAppearance: () => Promise.resolve(),
  }

  const snap = { name: '小桌宠', mood: 'happy', visible: true, appearanceStyle: 'pixel' }
  function fakeFetch(url) {
    if (String(url).includes('/deskpet/state')) return Promise.resolve(response(200, snap))
    if (String(url).includes('/deskpet/config')) {
      return Promise.resolve(response(200, { hasKey: true, baseURL: 'x', model: 'm' }))
    }
    return Promise.resolve(response(404, {}))
  }

  const handlers = {}
  const windowObj = {
    React,
    ReactDOM: { createRoot: () => ({ render: (comp) => { rootElement = comp } }) },
    addEventListener: (t, fn) => { (handlers[t] ||= []).push(fn) },
    removeEventListener: (t, fn) => { handlers[t] = (handlers[t] || []).filter((f) => f !== fn) },
    __DESKPET__: {},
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
  await settle()

  function latest() {
    dirty = false
    pass()
    return root
  }
  // 深度优先找最外层容器：它的 props 带 onMouseEnter/onMouseLeave。
  function findHoverContainer(node) {
    if (!node || typeof node !== 'object') return null
    if (node.props && node.props.onMouseEnter && node.props.onMouseLeave
        && node.props.style && node.props.style.position === 'fixed') return node
    for (const kid of node.children || []) {
      const found = findHoverContainer(kid)
      if (found) return found
    }
    return null
  }
  // 找标题为「设置」的按钮，以及包裹「工作台」按钮的那层 div。
  function findSetupButton(node) {
    if (!node || typeof node !== 'object') return null
    if (node.type === 'button' && node.props && node.props.title === '设置') return node
    for (const kid of node.children || []) {
      const found = findSetupButton(kid)
      if (found) return found
    }
    return null
  }
  function findWorkshopWrap(node) {
    if (!node || typeof node !== 'object') return null
    if (node.type === 'div' && node.props && node.props.style
        && node.props.style.position === 'absolute' && node.props.style.left === 4
        && (node.children || []).some((k) => k.type === 'button'
          && (k.children || []).some((c) => c.text === '工作台'))) return node
    for (const kid of node.children || []) {
      const found = findWorkshopWrap(kid)
      if (found) return found
    }
    return null
  }

  return { latest, findHoverContainer, findSetupButton, findWorkshopWrap }
}

const HIDDEN = { opacity: 0, transition: 'opacity 150ms ease' }
const SHOWN = { opacity: 1, transition: 'opacity 150ms ease' }

function assertStyle(node, expect, label) {
  assert.ok(node, `${label} 存在`)
  assert.equal(node.props.style.opacity, expect.opacity, `${label} opacity=${expect.opacity}`)
  assert.equal(node.props.style.transition, expect.transition, `${label} transition`)
}

test('桌宠/按钮未悬停时两个按钮 opacity 为 0，且仍可交互', async () => {
  const h = await loadRenderer()
  const tree = h.latest()
  assertStyle(h.findSetupButton(tree), HIDDEN, '设置按钮')
  const wrap = h.findWorkshopWrap(tree)
  assertStyle(wrap, HIDDEN, '工作台按钮外层')
  assert.equal(wrap.props.style.pointerEvents, 'auto', '工作台按钮隐藏时仍可交互')
  assert.equal(h.findSetupButton(tree).props.style.pointerEvents, 'auto', '设置按钮隐藏时仍可交互')
})

test('容器 onMouseEnter/onMouseLeave 切换 uiHover，两个按钮淡入/淡出', async () => {
  const h = await loadRenderer()
  let tree = h.latest()
  const container = h.findHoverContainer(tree)
  assert.ok(container, '最外层容器有 onMouseEnter/onMouseLeave')
  assert.equal(typeof container.props.onMouseEnter, 'function')
  assert.equal(typeof container.props.onMouseLeave, 'function')

  // 鼠标进入宠物/按钮区域 → uiHover=true → 两个按钮 opacity 1
  container.props.onMouseEnter()
  tree = h.latest()
  assertStyle(h.findSetupButton(tree), SHOWN, 'hover 后设置按钮')
  assertStyle(h.findWorkshopWrap(tree), SHOWN, 'hover 后工作台按钮')

  // 鼠标移出窗口 → uiHover=false → 回到 opacity 0
  h.findHoverContainer(tree).props.onMouseLeave()
  tree = h.latest()
  assertStyle(h.findSetupButton(tree), HIDDEN, '移出后设置按钮')
  assertStyle(h.findWorkshopWrap(tree), HIDDEN, '移出后工作台按钮')
})
