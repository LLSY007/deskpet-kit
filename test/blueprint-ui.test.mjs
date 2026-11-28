// 拼豆 / 像素小人 / 导入拼豆图纸（AppearanceEditor）的客户端逻辑测试。
//
// 不引 jsdom：用假 react 让 h() 返回普通对象树，手动展开函数组件。
// 覆盖会静默出错的地方：
//   - 三种 kind 按钮都在，且切到「导入拼豆图纸」出现「每格像素数」输入框 + 裁边提示
//   - cellSize 非法（<4 / >256 / 非整数）时输入框 aria-invalid、生成按钮 disabled
//   - 选文件（blueprint 模式）后点生成 → POST /deskpet/blueprint，body 带 {png, cellSize}
//   - 返回 filled:0（全空图）→ 提示「没有识别到彩色格子」
//   - 返回 filled:>0 → 结果文案「N × M 格 · K 个彩色格」+ 预览图，设为桌宠形象可点
//   - 设为桌宠形象 → applyPixelAppearance (POST /deskpet/appearance/pixel)，
//     非 isPixel 再 PUT /deskpet/settings + onPixel()
//   - 没有 [object Object]
//
// canvas 依赖说明：readAppearancePhoto 走 URL.createObjectURL / Image / document.createElement('canvas')
// / canvas.toDataURL，suggestPortrait 走 canvas.getContext('2d').getImageData。这两个只在
// beads / pixel 模式需要真实像素；本测试用小桩让 blueprint 模式的「选文件 → setPhoto」能走通，
// 但**不碰真实像素运算**（suggestPortrait 在 blueprint 分支根本不触发）。像素校准 / 肤色取样
// 这类依赖真实 canvas 的流程，仍只能在真实窗口验证（见文件尾注释）。
import { ok, eq, summary } from './harness.mjs'

// ── 假 react ──
let hookIndex = 0
let hookState = []
const react = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.flat().filter((c) => c !== null && c !== undefined && c !== false),
  }),
  useState(initial) {
    const i = hookIndex++
    if (!(i in hookState)) hookState[i] = typeof initial === 'function' ? initial() : initial
    return [hookState[i], (next) => { hookState[i] = typeof next === 'function' ? next(hookState[i]) : next }]
  },
  useEffect() {},
  useReducer: (fn, init) => [init, () => {}],
  useRef: (v) => ({ current: v }),
}
const rerender = (Comp) => { hookIndex = 0; return Comp() }

globalThis.window = {
  __ModuleLoader__: { load: (def) => { globalThis.__loaded = def } },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}

// ── DOM / canvas 最小桩（只服务 blueprint 的 readAppearancePhoto，不做真实像素）──
const fakeCanvas = () => ({
  width: 0,
  height: 0,
  getContext: () => ({ drawImage() {}, getImageData() { return { data: new Uint8ClampedArray(4) } } }),
  toDataURL: () => 'data:image/png;base64,AAAA',
})
globalThis.document = { createElement: (tag) => (tag === 'canvas' ? fakeCanvas() : {}) }
globalThis.Image = class {
  constructor() { this.src = ''; this.naturalWidth = 32; this.naturalHeight = 32 }
  decode() { return Promise.resolve() }
}
globalThis.URL.createObjectURL = () => 'blob:fake'
globalThis.URL.revokeObjectURL = () => {}

const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = globalThis.__loaded.factory((n) => {
  if (n === 'react') return react
  throw new Error(`unexpected require(${n})`)
})
const { AppearanceEditor } = mod.internals
ok('AppearanceEditor 已导出', typeof AppearanceEditor === 'function')

// ── 假 fetch（仅 postAppearance / refreshPixelAppearance 会用到，都要求 response.ok 与 body.ok）──
let requests = []
let blueprintResponder = () => ({ ok: true, image: 'data:image/png;base64,AAAA', filled: 12, cols: 3, rows: 4 })
let pixelResponder = () => ({ ok: true, persisted: true, version: 1 })
let pixelGetResponder = () => ({ ok: true, hasPixel: true, image: 'data:image/png;base64,AAAA', kind: 'pixel' })
let settingsResponder = () => ({ ok: true, persisted: true, applied: ['appearanceStyle'] })
globalThis.fetch = async (url, opts = {}) => {
  const method = opts.method ?? 'GET'
  requests.push({ url, method, body: opts.body ? JSON.parse(opts.body) : null })
  let body
  if (url === '/deskpet/blueprint') body = blueprintResponder()
  else if (url === '/deskpet/appearance/pixel' && method === 'GET') body = pixelGetResponder()
  else if (url === '/deskpet/appearance/pixel') body = pixelResponder()
  else if (url === '/deskpet/settings' && method === 'PUT') body = settingsResponder()
  else body = { ok: true }
  const status = body.status ?? 200
  const { status: _ignored, ...rest } = body
  return { ok: status >= 200 && status < 300, status, json: async () => rest }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

// ── 树遍历助手 ──
function walk(node, fn) {
  if (!node || typeof node !== 'object') return
  fn(node)
  for (const c of node.children ?? []) walk(c, fn)
}
function find(node, pred) {
  let found = null
  walk(node, (n) => { if (!found && pred(n)) found = n })
  return found
}
function findAll(node, pred) {
  const out = []
  walk(node, (n) => { if (pred(n)) out.push(n) })
  return out
}
const buttonByText = (tree, text) => find(tree, (n) => n.type === 'button' && n.children?.includes(text))
const inputByType = (tree, type) => find(tree, (n) => n.type === 'input' && n.props?.type === type)

// 把组件带到「blueprint 已选好图纸 + 生成出结果」的状态，供 apply 相关断言用。
async function blueprintWithResult(isPixel = false, onPixel) {
  hookState = []
  requests = []
  let tree = rerender(() => AppearanceEditor({ isPixel, onPixel }))
  buttonByText(tree, '导入拼豆图纸').props.onClick()
  tree = rerender(() => AppearanceEditor({ isPixel, onPixel }))
  const fileInput = inputByType(tree, 'file')
  fileInput.props.onChange({ currentTarget: { files: [{ name: 'map.png', size: 100 }], value: '' } })
  await tick()
  await tick()
  tree = rerender(() => AppearanceEditor({ isPixel, onPixel }))
  requests = []
  buttonByText(tree, '生成预览').props.onClick()
  await tick()
  await tick()
  tree = rerender(() => AppearanceEditor({ isPixel, onPixel }))
  return tree
}

// ── 1. 初始形态（默认 beads）──
hookState = []
let tree = rerender(() => AppearanceEditor({}))
for (const label of ['拼豆', '像素小人', '导入拼豆图纸']) {
  ok(`有「${label}」按钮`, !!buttonByText(tree, label))
}
eq('默认拼豆为选中态', buttonByText(tree, '拼豆')?.props?.['aria-pressed'], true)
ok('初始「生成预览」禁用（还没选照片）', buttonByText(tree, '生成预览')?.props?.disabled === true)
ok('初始「设为桌宠形象」禁用（还没结果）', buttonByText(tree, '设为桌宠形象')?.props?.disabled === true)
// 初始是 beads：还没有蓝图才有的「每格像素数」输入框
ok('beads 模式没有每格像素数输入框', !inputByType(tree, 'number'))

// ── 2. 切到 blueprint：出现每格像素数 + 裁边提示 ──
hookState = []
tree = rerender(() => AppearanceEditor({}))
buttonByText(tree, '导入拼豆图纸').props.onClick()
tree = rerender(() => AppearanceEditor({}))
eq('切入 blueprint 后选中态切过去', buttonByText(tree, '导入拼豆图纸')?.props?.['aria-pressed'], true)
eq('拼豆不再是选中态', buttonByText(tree, '拼豆')?.props?.['aria-pressed'], false)
const cellInput = inputByType(tree, 'number')
ok('blueprint 出现每格像素数输入框', !!cellInput)
ok('裁边提示文案', JSON.stringify(tree).includes('请先裁去图例和页边'))
ok('输入框有 4–256 标签', JSON.stringify(tree).includes('每格像素数（4–256）'))
eq('默认每格像素数 20 合法', cellInput?.props?.['aria-invalid'], false)
ok('blueprint 无图纸时生成仍禁用', buttonByText(tree, '生成预览')?.props?.disabled === true)

// ── 3. cellSize 非法 → aria-invalid + 生成禁用（有图纸的情况下隔离出 cellSize 因素）──
hookState = []
tree = rerender(() => AppearanceEditor({}))
buttonByText(tree, '导入拼豆图纸').props.onClick()
tree = rerender(() => AppearanceEditor({}))
const ci = inputByType(tree, 'number')
// 先给一张合法图纸，让「生成」是否 disabled 只由 cellSize 决定
inputByType(tree, 'file').props.onChange({ currentTarget: { files: [{ name: 'map.png', size: 100 }], value: '' } })
await tick(); await tick()
tree = rerender(() => AppearanceEditor({}))
for (const bad of ['3', '257', '3.5', 'abc']) {
  inputByType(tree, 'number').props.onChange({ target: { value: bad } })
  tree = rerender(() => AppearanceEditor({}))
  ok(`cellSize=${JSON.stringify(bad)} → aria-invalid`, inputByType(tree, 'number')?.props?.['aria-invalid'] === true)
  ok(`cellSize=${JSON.stringify(bad)} → 生成禁用`, buttonByText(tree, '生成预览')?.props?.disabled === true)
}
for (const good of ['4', '256']) {
  inputByType(tree, 'number').props.onChange({ target: { value: good } })
  tree = rerender(() => AppearanceEditor({}))
  ok(`cellSize=${JSON.stringify(good)} → 合法（aria-invalid=false）`, inputByType(tree, 'number')?.props?.['aria-invalid'] === false)
  ok(`cellSize=${JSON.stringify(good)} → 生成可用`, buttonByText(tree, '生成预览')?.props?.disabled === false)
}

// ── 4. 选文件 + 生成 → POST /deskpet/blueprint，body 带 {png, cellSize} ──
hookState = []
requests = []
tree = rerender(() => AppearanceEditor({}))
buttonByText(tree, '导入拼豆图纸').props.onClick()
tree = rerender(() => AppearanceEditor({}))
inputByType(tree, 'file').props.onChange({ currentTarget: { files: [{ name: 'map.png', size: 100 }], value: '' } })
await tick(); await tick()
tree = rerender(() => AppearanceEditor({}))
ok('选文件后显示文件名', JSON.stringify(tree).includes('map.png'))
requests = []
buttonByText(tree, '生成预览').props.onClick()
await tick(); await tick()
const bp = requests.find((r) => r.url === '/deskpet/blueprint')
ok('生成发到 /deskpet/blueprint', !!bp)
eq('方法是 POST', bp?.method, 'POST')
ok('body 带 png（data URL）', typeof bp?.body?.png === 'string' && bp.body.png.startsWith('data:image/png;base64,'))
eq('body 带 cellSize（默认 20）', bp?.body?.cellSize, 20)

// ── 5. 返回 filled:0（全空图）→ 提示没有彩色格子 ──
blueprintResponder = () => ({ ok: true, image: 'data:image/png;base64,AAAA', filled: 0, cols: 0, rows: 0 })
tree = await blueprintWithResult()
ok('全空图提示「没有识别到彩色格子」', JSON.stringify(tree).includes('没有识别到彩色格子'))
ok('全空图不显示结果文案', !JSON.stringify(tree).includes('个彩色格'))

// ── 6. 返回 filled:>0 → 结果文案 + 预览图 + 设为可点 ──
blueprintResponder = () => ({ ok: true, image: 'data:image/png;base64,AAAA', filled: 12, cols: 3, rows: 4 })
tree = await blueprintWithResult(true)
ok('结果文案 N × M 格 · K 个彩色格', JSON.stringify(tree).includes('3 × 4 格 · 12 个彩色格'))
const resultImg = find(tree, (n) => n.type === 'img' && n.props?.src === 'data:image/png;base64,AAAA')
ok('显示生成结果预览图', !!resultImg)
ok('有结果后「设为桌宠形象」可点', buttonByText(tree, '设为桌宠形象')?.props?.disabled === false)
ok('没有 [object Object]', !JSON.stringify(tree).includes('[object Object]'))

// ── 7. 设为桌宠形象 → POST appearance/pixel +（非 isPixel）PUT settings + onPixel ──
let onPixelCalled = 0
blueprintResponder = () => ({ ok: true, image: 'data:image/png;base64,AAAA', filled: 12, cols: 3, rows: 4 })
tree = await blueprintWithResult(false, () => { onPixelCalled++ })
requests = []
buttonByText(tree, '设为桌宠形象').props.onClick()
await tick(); await tick()
const px = requests.find((r) => r.method === 'POST' && r.url === '/deskpet/appearance/pixel')
ok('POST /deskpet/appearance/pixel', !!px)
eq('body.kind = pixel（blueprint 恒用 pixel 渲染）', px?.body?.kind, 'pixel')
ok('body.image 是新生成结果', px?.body?.image === 'data:image/png;base64,AAAA')
const st = requests.find((r) => r.method === 'PUT' && r.url === '/deskpet/settings')
ok('非 isPixel 时 PUT /deskpet/settings', !!st)
eq('settings patch = appearanceStyle:pixel', st?.body?.patch?.appearanceStyle, 'pixel')
eq('onPixel 回调被调用', onPixelCalled, 1)
tree = rerender(() => AppearanceEditor({ isPixel: false, onPixel: () => {} }))
ok('应用成功提示「已设为桌宠形象」', JSON.stringify(tree).includes('已设为桌宠形象'))

summary('blueprint-ui')

// ── 依赖真实 canvas、Node 里不覆盖的流程（记录在案，供真实窗口手工验证）──
//   1. beads / pixel 模式的 suggestPortrait：canvas.getContext('2d').getImageData 取样肤色/发色；
//   2. pixel 模式的拖框校准脸部区域（photoPoint/calibratePhoto 依赖 getBoundingClientRect/pointer 事件）；
//   3.   >20MB 拒绝、blueprint 图纸 >2048px 拒绝 这两个错误分支（走真实 Image.decode 才有 naturalWidth）。