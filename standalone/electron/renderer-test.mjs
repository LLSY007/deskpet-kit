// renderer-test.mjs —— 首次配置浮层的"真跑一遍"验收（不需要 Electron）。
//
// 为什么值得单独写这个：renderer.js 里的首次引导逻辑（什么时候弹、存完怎么消失）
// 是这一轮唯一"只能靠眼睛看"的部分，而 node --check 只验语法、验不了行为。
// 这里用一个 ~120 行的迷你 React（useState/useReducer/useEffect/useRef + 递归渲染，
// 够跑这个壳的全部用法），把 renderer.js 原样装进去、喂一个假 fetch，然后像用户
// 那样"填 key → 点保存"，断言浮层真的弹出来了、真的消失了、POST 真的发了。
//
// 跑法：node standalone/electron/renderer-test.mjs

import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

let failures = 0
function check(ok, label, extra = '') {
  if (ok) console.log('  ✓', label)
  else { console.log('  ✗', label + (extra ? ` — ${extra}` : '')); failures++ }
}

// ── 迷你 React ────────────────────────────────────────────────────
// 状态按 "渲染路径 + 钩子序号" 存，路径在整棵树里唯一且稳定（这个壳没有条件钩子），
// 所以重渲染时能拿回同一份 state。
const store = new Map()
let currentPath = ''
let hookIndex = 0
let effectQueue = []
let dirty = false

function hookKey() {
  hookIndex += 1
  return `${currentPath}#${hookIndex}`
}

const React = {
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

// ── 渲染器：把 element 树走一遍，函数组件就地展开 ───────────────────
let tree = null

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

function pass(root) {
  dirty = false
  effectQueue = []
  tree = renderElement(root, '0')
  const queued = effectQueue
  effectQueue = []
  for (const { fn } of queued) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
  }
}
const cleanups = []

async function settle() {
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setImmediate(r))
    if (dirty) pass(rootElement)
  }
}

function walk(node, visit) {
  if (!node) return
  visit(node)
  for (const c of node.children || []) walk(c, visit)
}

function findAll(pred) {
  const out = []
  walk(tree, (n) => { if (pred(n)) out.push(n) })
  return out
}

function byText(label) {
  return findAll((n) => n.type === 'button' && flatten(n).includes(label))[0] || null
}

function flatten(node) {
  if (!node) return ''
  if (node.text) return node.text
  return (node.children || []).map(flatten).join('')
}

const passwordInputs = () => findAll((n) => n.type === 'input' && n.props.type === 'password')

// ── 假服务：只答 renderer 需要的两条 ───────────────────────────────
const state = {
  config: { hasKey: false, baseURL: 'https://api.deepseek.com', model: 'deepseek-chat' },
  posts: [],
  verifies: [],
  speaks: [],
  gets: 0,
  appearanceStyle: 'pixel',
}
const intervals = []

function fakeFetch(url, init = {}) {
  const method = (init.method || 'GET').toUpperCase()
  // 只读验证端点单独处理：renderer.js 保存后会额外 POST /deskpet/config/verify，
  // 这里返回稳定假响应，别让它混进 config 的 posts 计数，打断下面的 POST 断言。
  if (String(url).endsWith('/deskpet/config/verify')) {
    const body = JSON.parse(init.body || '{}')
    state.verifies.push(body)
    // 没有 key 时按"还没填"回；有 key 回 ok —— 模拟后端 verify 的真实分支。
    const hasKey = state.config.hasKey === true
    return Promise.resolve(response(200, hasKey ? { ok: true } : { ok: false, error: 'no-key' }))
  }
  if (String(url).includes('/deskpet/config')) {
    if (method === 'POST') {
      const body = JSON.parse(init.body || '{}')
      state.posts.push(body)
      if (typeof body.apiKey === 'string') state.config.hasKey = body.apiKey.trim().length > 0
      if (body.model) state.config.model = body.model
      return Promise.resolve(response(200, { ok: true, ...state.config }))
    }
    state.gets += 1
    return Promise.resolve(response(200, { ...state.config }))
  }
  if (String(url).includes('/deskpet/state')) {
    return Promise.resolve(response(200, {
      name: '小桌宠', mood: 'happy', bubble: { text: '在', at: 1 }, visible: true,
      appearanceStyle: state.appearanceStyle,
      pixelSkin: '#f2c994', pixelHair: '#6b4226', pixelCloth: '#7cb82e',
      // 打开 TTS 开关，好验证 renderer.js 把 enableTTS 透传给了 speak。
      enableTTS: true,
    }))
  }
  return Promise.resolve(response(404, { ok: false }))
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

// ── 装 renderer.js ───────────────────────────────────────────────
let rootElement = null
const petRoot = { textContent: '' }

const sandbox = {
  React,
  window: {
    React,
    location: { protocol: 'http:' },
    addEventListener() {},
    removeEventListener() {},
    ReactDOM: { createRoot: (el) => ({ render: (comp) => { rootElement = comp } }) },
    __ModuleLoader__: {
      deskpet: {
        internals: {
          // 用真组件没必要（它们会渲染复杂树），这里只要"能被渲染"就够了：
          // 本测试关心的是浮层，不是像素小人。
          PixelPet: (props) => React.createElement('div', { 'data-pixelpet': true, title: props.title }),
          ChatBox: () => React.createElement('div', { 'data-chatbox': true }),
          moodColor: () => '#7cb82e',
          clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
          // renderer.js 现在会解构并调用 internals.speak（TTS 接线），
          // 这里补桩：记录调用但什么都不做，测试里不碰真 speechSynthesis。
          speak: (text, at, enabled) => { state.speaks.push({ text, at, enabled }) },
        },
      },
    },
    // 主进程桥：这里不该被用到（renderer.html 的 fetch 重写没加载），留着防崩
    __DESKPET__: undefined,
  },
  document: { getElementById: () => petRoot },
  fetch: fakeFetch,
  console,
  setInterval: (fn) => intervals.push(fn),
  clearInterval: () => {},
  setTimeout: (fn) => { setImmediate(fn); return 0 },
  clearTimeout: () => {},
  Promise,
  JSON,
  Date,
  Math,
  Object,
  Array,
  String,
  Number,
  Boolean,
  Error,
}
sandbox.globalThis = sandbox
sandbox.self = sandbox.window
vm.createContext(sandbox)

const src = readFileSync(path.join(__dirname, 'renderer.js'), 'utf8')
try {
  vm.runInContext(src, sandbox, { filename: 'renderer.js' })
  check(true, 'renderer.js 装载成功')
} catch (e) {
  check(false, 'renderer.js 装载抛异常', e?.stack ?? e)
  process.exit(1)
}

check(!!rootElement, 'ReactDOM.createRoot().render() 被调用了（挂载点是 Shell）')

console.log('\n[1] 首次启动：没 key 要弹浮层')
pass(rootElement)
await settle()

check(state.gets >= 1, `挂载后请求了 GET /deskpet/config（${state.gets} 次）`)
check(passwordInputs().length === 1, '出现了一个密码输入框', String(passwordInputs().length))
check(!!byText('保存'), '有「保存」按钮')
check(flatten(tree).includes('先给我一把钥匙'), '浮层标题在')
check(pwDisabled(), '没填 key 时「保存」是禁用的')

function pwDisabled() {
  const btn = byText('保存')
  return Boolean(btn && btn.props.disabled)
}

console.log('\n[1b] TTS 接线：首次 poll 收到新气泡要调 speak')
check(state.speaks.length === 1, `speak 被调用了一次（实际 ${state.speaks.length} 次）`, JSON.stringify(state.speaks))
check(state.speaks[0]?.text === '在', 'speak 拿到了气泡文本', state.speaks[0]?.text)
check(state.speaks[0]?.enabled === true, 'speak 透传了 enableTTS=true', JSON.stringify(state.speaks[0]))
// 同一条气泡（at 不变）再 poll 一次不能重复念：speak 内部按 at 去重。
// 这里由 renderer.js 的 prevBubbleAt 挡住重复调用（poll 每 4 秒不重复触发）。
intervals[0]()
await settle()
check(state.speaks.length === 1, '同一气泡再 poll 不重复调 speak（renderer 的 prevBubbleAt 拦住）', JSON.stringify(state.speaks))

console.log('\n[2] 填 key + 点保存')
const input = passwordInputs()[0]
input.props.onChange({ target: { value: 'sk-UI-TEST-123' } })
pass(rootElement)
check(!pwDisabled(), '填了 key 之后「保存」可点')

const saveBtn = byText('保存')
saveBtn.props.onClick()
await settle()

check(state.posts.length === 1, `POST /deskpet/config 发了 ${state.posts.length} 次`)
check(state.posts[0]?.apiKey === 'sk-UI-TEST-123', 'POST body 带上了 apiKey', JSON.stringify(state.posts[0]))
check(!('model' in (state.posts[0] || {})), '没展开「高级」时不覆盖 model')

console.log('\n[3] 存完浮层要消失')
check(passwordInputs().length === 0, '浮层已隐藏（密码框不在了）')
check(!flatten(tree).includes('先给我一把钥匙'), '标题也撤了')
check(flatten(tree).includes('已保存'), '保存后桌宠窗口显示已保存')
check(state.gets >= 2, '存完又读了一次配置（hasKey 已翻成 true）')
check(state.verifies.length >= 1, `保存成功后自动 verify 了一次（实际 ${state.verifies.length} 次）`, JSON.stringify(state.verifies))
check(state.verifies[state.verifies.length - 1] && Object.keys(state.verifies[state.verifies.length - 1]).length === 0,
  'verify 用已存配置（不带 body，不带 apiKey）', JSON.stringify(state.verifies[state.verifies.length - 1]))

console.log('\n[4] 有 key 时不该弹')
check(state.config.hasKey === true, '假服务侧 hasKey=true')

console.log('\n[5] 齿轮能再打开（换 key 用）')
const gear = findAll((n) => n.type === 'button' && n.props.title === '设置')[0]
check(!!gear, '右上角有设置入口')
gear.props.onClick()
pass(rootElement)
check(passwordInputs().length === 1, '点齿轮后浮层又出现')
check(flatten(tree).includes('API Key 已配置'), '重新打开后仍显示 API Key 已配置')
check(passwordInputs()[0].props.value === '', '重新打开时密钥框为空')

console.log('\n[6] 「取消」能关掉，不写任何东西')
const before = state.posts.length
const skip = byText('取消')
check(!!skip, '有「取消」')
skip.props.onClick()
pass(rootElement)
await settle()
check(passwordInputs().length === 0, '跳过后浮层关闭')
check(state.posts.length === before, '跳过没有 POST（不偷写配置）')

console.log('\n[7] 桌宠形象：只有像素小人这一种形态')
state.appearanceStyle = 'pixel'
intervals[0]()
await settle()
check(findAll((n) => n.props?.['data-pixelpet']).length === 1, '桌宠用像素小人渲染')

for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }

console.log('\n' + (failures === 0 ? '全部通过 ✅' : `${failures} 项失败 ❌`))
process.exit(failures === 0 ? 0 : 1)
