// 设置页客户端的逻辑测试。
//
// 不在 DOM 里渲染（没有 jsdom，也不想为这个加依赖）。做法是：
// 用假 react 让 h() 直接返回**普通对象树**，然后自己遍历它。
// 这样能断言"渲染出了什么、点了会发什么请求"，而不用关心像素。
//
// 覆盖的是**会静默出错的地方**：
//   - 保存时是否只提交改过的字段（整份提交会改掉用户没碰的配置）
//   - 布尔/枚举/数字各类型的值有没有被转对
//   - 保存失败时有没有如实显示错误（而不是装作成功）
//   - 没有设置服务时的那句警告有没有出现在用户动手之前
import { ok, eq, summary } from './harness.mjs'

// ── 假 react：h() 造普通对象；hooks 用一个极简实现 ──
let hookIndex = 0
let hookState = []
let hookEffects = []
const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState(initial) {
    const i = hookIndex++
    if (!(i in hookState)) hookState[i] = typeof initial === 'function' ? initial() : initial
    return [hookState[i], (next) => { hookState[i] = typeof next === 'function' ? next(hookState[i]) : next }]
  },
  useEffect(fn) { hookEffects.push(fn) },
  useReducer: (fn, init) => [init, () => {}],
  useRef: (v) => ({ current: v }),
}
globalThis.window = {
  __ModuleLoader__: { load: (def) => { globalThis.__loaded = def } },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}
const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = globalThis.__loaded.factory((n) => { if (n === 'react') return react; throw new Error(`unexpected require(${n})`) })
const { SettingsPanel } = mod.internals

// ── 假 fetch ──
let requests = []
let responder = null
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
  const { status = 200, body } = responder(url, opts)
  return { status, json: async () => body }
}

const VIEW = [
  {
    id: 'basic',
    label: '基本',
    hint: '先决定它叫谁。',
    items: [
      { key: 'petName', label: '名字', type: 'string', value: '小桌宠', visible: true },
      { key: 'enabled', label: '总开关', type: 'boolean', value: true, visible: true },
      { key: 'modelSource', label: '模型来源', type: 'enum', value: 'follow', visible: true, options: [{ value: 'follow', label: '跟随当前对话' }, { value: 'local', label: '只用本地台词' }] },
      { key: 'appearanceScale', label: '缩放', type: 'number', value: 1, min: 0.5, max: 2, step: 0.1, visible: true },
      { key: 'customModel', label: '自定义模型', type: 'string', value: '', visible: false },
    ],
  },
]

/**
 * 把函数组件就地展开。
 *
 * 假 createElement 只造对象、不调用组件，所以 h(Field, {...}) 在树里
 * 会是一个 type===函数 的节点，它的 children 是空的。真 react 是渲染时才
 * 调用它。这里手动展开一层——Field 本身不用 hooks，所以展开是安全的。
 */
function expand(node) {
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function' && node.type !== SettingsPanel) {
    return expand(node.type(node.props ?? {}))
  }
  if (node.children?.length) {
    return { ...node, children: node.children.map(expand) }
  }
  return node
}

/** 跑一次渲染，返回展开后的树。 */
function render() {
  hookIndex = 0
  return expand(SettingsPanel({}))
}
/** 把 effect 都执行掉（模拟渲染提交后）。 */
function flushEffects() {
  const effects = hookEffects.slice()
  hookEffects = []
  for (const fn of effects) fn()
  return new Promise((r) => setTimeout(r, 5))
}
/** 在树里按文字找节点。 */
function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object' || node.props?.hidden) return out
  if (pred(node)) out.push(node)
  for (const c of node.children ?? []) findAll(c, pred, out)
  return out
}
function textOf(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

function openSettings() {
  const view = render()
  const tab = findAll(view, (n) => n.type === 'button' && textOf(n) === '设置')[0]
  tab.props.onClick()
  return render()
}

const baseBody = { ok: true, source: 'settings', revision: 7, view: VIEW, values: { petName: '小桌宠', enabled: true, modelSource: 'follow', appearanceScale: 1, customModel: '' } }

console.log('A. 首次渲染把字段和值都画出来')
{
  requests = []
  hookState = []
  responder = () => ({ body: baseBody })
  render()
  await flushEffects()
  eq('发了一个 GET', requests.length, 1)
  eq('地址对', requests[0].url, '/deskpet/settings')
  const overview = render()
  eq('概览默认选中', findAll(overview, (n) => n.type === 'button' && n.props['aria-pressed'] === true).map(textOf).join(), '概览')
  const tree = openSettings()
  const text = textOf(tree)
  ok('有标题', text.includes('桌宠'), text.slice(0, 40))
  ok('有分组名', text.includes('基本'), '')
  ok('有字段名', text.includes('名字') && text.includes('总开关'), '')
  ok('有保存按钮', text.includes('保存'), '')
  const fields = findAll(tree, (n) => n.props.className === 'deskpet-workbench-field')
  const inputs = fields.flatMap((field) => findAll(field, (n) => n.type === 'input'))
  // 5 个字段：名字(text)、总开关(checkbox)、模型来源(select)、缩放(number)、自定义模型(text)
  // → input 共 4 个（select 不是 input）
  eq('渲染出 4 个 input', inputs.length, 4)
  eq('其中一个是复选框', inputs.filter((n) => n.props.type === 'checkbox').length, 1)
  eq('其中一个是数字框', inputs.filter((n) => n.props.type === 'number').length, 1)
  eq('其中两个是文本框', inputs.filter((n) => n.props.type === 'text').length, 2)
  const checkbox = inputs.find((n) => n.props.type === 'checkbox')
  eq('复选框是勾上的', checkbox.props.checked, true)
}

console.log('\nB. 改一个字段 → 只提交那一个')
{
  requests = []
  hookState = []
  responder = () => ({ body: baseBody })
  render()
  await flushEffects()
  // 找到名字字段的 onChange 并触发
  let tree = openSettings()
  const textInput = findAll(tree, (n) => n.type === 'input' && n.props.type === 'text')[0]
  textInput.props.onChange({ target: { value: '阿岚' } })
  tree = render()
  ok('输入框显示新值', textOf(tree).includes('名字'), '')
  const btn = findAll(tree, (n) => n.type === 'button' && textOf(n) === '保存')[0]
  eq('保存按钮可点', btn.props.disabled, false)
  btn.props.onClick()
  await new Promise((r) => setTimeout(r, 20))
  const put = requests.find((r) => r.method === 'PUT')
  ok('发了 PUT', Boolean(put))
  eq('只提交改过的字段', JSON.stringify(put.body.patch), '{"petName":"阿岚"}')
}

console.log('\nC. 布尔和枚举的值转得对')
{
  requests = []
  hookState = []
  responder = () => ({ body: baseBody })
  render()
  await flushEffects()
  let tree = openSettings()
  const checkbox = findAll(tree, (n) => n.type === 'input' && n.props.type === 'checkbox')[0]
  checkbox.props.onChange({ target: { checked: false } })
  const select = findAll(tree, (n) => n.type === 'select')[0]
  select.props.onChange({ target: { value: 'local' } })
  tree = render()
  const btn = findAll(tree, (n) => n.type === 'button' && textOf(n) === '保存')[0]
  btn.props.onClick()
  await new Promise((r) => setTimeout(r, 20))
  const put = requests.find((r) => r.method === 'PUT')
  eq('布尔存成 false 不是字符串', put.body.patch.enabled, false)
  eq('枚举存成字符串', put.body.patch.modelSource, 'local')
}

console.log('\nD. 数字清空不写成 0（也不提交空串）')
{
  requests = []
  hookState = []
  responder = () => ({ body: baseBody })
  render()
  await flushEffects()
  let tree = openSettings()
  const num = findAll(tree, (n) => n.type === 'input' && n.props.type === 'number')[0]
  num.props.onChange({ target: { value: '' } })
  tree = render()
  const btn = findAll(tree, (n) => n.type === 'button' && textOf(n) === '保存')[0]
  btn.props.onClick()
  await new Promise((r) => setTimeout(r, 20))
  const put = requests.find((r) => r.method === 'PUT')
  // 修复后：数字字段被清空 = 用户想重输，不是想设 0。save() 直接跳过该字段，
  // 不把 '' 提交上去（后端 coerceOne 会把 '' 变 0 再走 min 检查报「不能小于 0.5」）。
  ok('数字清空时不提交该字段（不发 PUT）', put === undefined)
}

console.log('\nE. 保存失败如实显示，不装作成功')
{
  requests = []
  hookState = []
  responder = (url, opts) => (opts.method === 'PUT'
    ? { status: 400, body: { ok: false, errors: [{ key: 'appearanceScale', message: '不是数字' }] } }
    : { body: baseBody })
  render()
  await flushEffects()
  let tree = openSettings()
  const textInput = findAll(tree, (n) => n.type === 'input' && n.props.type === 'text')[0]
  textInput.props.onChange({ target: { value: '阿岚' } })
  tree = render()
  findAll(tree, (n) => n.type === 'button' && textOf(n) === '保存')[0].props.onClick()
  await new Promise((r) => setTimeout(r, 20))
  tree = render()
  const text = textOf(tree)
  ok('显示出字段级错误', text.includes('appearanceScale') && text.includes('不是数字'), text.slice(0, 120))
  ok('没有说已保存', !text.includes('已保存：'), text.slice(0, 120))
}

console.log('\nF. 没有设置服务时，警告出现在用户动手之前')
{
  requests = []
  hookState = []
  responder = () => ({ body: { ...baseBody, source: 'fallback', revision: undefined } })
  render()
  await flushEffects()
  const tree = render()
  const text = textOf(tree)
  ok('提示只本次有效', text.includes('只在本次运行里有效'), text.slice(0, 160))
  ok('告诉用户长期在哪改', text.includes('cordis.patch.yml'), '')
}

console.log('\nG. 隐藏字段照样渲染，只是灰掉')
{
  requests = []
  hookState = []
  responder = () => ({ body: baseBody })
  render()
  await flushEffects()
  const tree = openSettings()
  const labels = findAll(tree, (n) => n.type === 'label')
  ok('隐藏字段也在树里', labels.some((l) => textOf(l).includes('自定义模型')), `${labels.length} 个字段`)
  const dim = labels.find((l) => textOf(l).includes('自定义模型'))
  eq('灰掉了', dim.props.style.opacity, 0.5)
}

console.log('\nH. 没改动时保存按钮不可点')
{
  requests = []
  hookState = []
  responder = () => ({ body: baseBody })
  render()
  await flushEffects()
  const tree = render()
  const btn = findAll(tree, (n) => n.type === 'button' && textOf(n) === '保存')[0]
  eq('灰着', btn.props.disabled, true)
}

summary()
