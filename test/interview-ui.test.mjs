// 问卷/证人渠道面板（InterviewPanel）的客户端逻辑测试。
//
// 覆盖会静默出错的地方：
//   - 首屏去读 /interview-questions（题目不写死在前端，单一真相在 interview.js）
//   - 默认显示自述（内心）题，切到旁人模式显示语气题
//   - 逐题填的答案按 question.id 收集，POST 到正确的路由（self→/interview，witness→/witness）
//   - 粘贴回填模式按 reply 提交，后端宽容解析
//   - 授权勾选决定提示文案（granted vs 未确认），但未勾选不硬拦
//   - 生成表单去读 /interview-form?to=friend/self
//   - 无 [object Object]
import { ok, eq, summary } from './harness.mjs'

// ── 假 react（useEffect 立刻执行，触发首屏 load）──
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
  useEffect(fn) { fn() },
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
const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = globalThis.__loaded.factory((n) => {
  if (n === 'react') return react
  throw new Error(`unexpected require(${n})`)
})
const { InterviewPanel } = mod.internals
ok('InterviewPanel 已导出', typeof InterviewPanel === 'function')

// ── 假 fetch ──
let requests = []
let questionsResponder = () => ({
  status: 200,
  body: {
    self: [
      { id: 'name', ask: '你想让 ta 怎么称呼你？', hint: '随便一个名字', privacy: 'low', required: true, weight: 2 },
      { id: 'boundaries', ask: '有没有不想聊的？', hint: '可以不答', privacy: 'high', required: false, weight: 4 },
    ],
    witness: [
      { id: 'catchphrases', ask: 'ta 有什么口头禅？', hint: '原话最好', privacy: 'low', weight: 5 },
      { id: 'tells', ask: 'ta 嘴上说没事的样子？', hint: '这题最有用', privacy: 'low', weight: 3 },
    ],
  },
})
let actionResponder = () => ({ status: 200, body: { ok: true, consent: 'unknown', coverage: 1, nextQuestion: null } })
let formText = '我在做一个只给自己用的东西…'
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
  if (url === '/deskpet/interview-questions') {
    const r = questionsResponder(); return { status: r.status, json: async () => r.body }
  }
  if (url.startsWith('/deskpet/interview-form')) {
    return { status: 200, text: async () => formText }
  }
  const r = actionResponder(url, opts)
  return { status: r.status, json: async () => r.body }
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
const buttonByText = (tree, text) => find(tree, (n) => n.type === 'button' && n.children?.includes(text))
// 文案挂在 label 上，input 是它的子节点：先找含目标文字的 label，再取里面的 input。
const inputInLabel = (tree, text) => {
  const label = find(tree, (n) => n.type === 'label' && (n.children ?? []).some((c) => typeof c === 'string' && c.includes(text)))
  return label ? find(label, (n) => n.type === 'input') : null
}
const allText = (tree) => JSON.stringify(tree)
const textareas = (tree) => {
  const out = []
  walk(tree, (n) => { if (n.type === 'textarea') out.push(n) })
  return out
}

// ── 1. 首屏读题目，默认显示自述题 ──
hookState = []
requests = []
let tree = rerender(InterviewPanel)
await tick()
tree = rerender(InterviewPanel)
ok('首屏读了 /deskpet/interview-questions', requests.some((r) => r.url === '/deskpet/interview-questions'))
ok('默认显示自述题', allText(tree).includes('你想让 ta 怎么称呼你？'))
ok('显示必答标记', allText(tree).includes('（必答）'))
ok('显示隐私提示', allText(tree).includes('很私密（可不答）'))
ok('有两种模式按钮', !!buttonByText(tree, '问本人（内心题）') && !!buttonByText(tree, '问旁人（语气题）'))
ok('有授权勾选', allText(tree).includes('ta 知道并同意我用这些资料'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 2. 切到旁人模式，显示语气题 ──
buttonByText(tree, '问旁人（语气题）').props.onClick()
tree = rerender(InterviewPanel)
ok('旁人模式显示语气题', allText(tree).includes('ta 有什么口头禅？'))
ok('旁人模式不显示自述题', !allText(tree).includes('你想让 ta 怎么称呼你？'))
ok('旁人模式不显示授权勾选', !allText(tree).includes('ta 知道并同意我用这些资料'))

// ── 3. 旁人模式逐题填 → POST /witness，body 带 answers ──
let tas = textareas(tree)
eq('旁人模式两个输入框', tas.length, 2)
tas[0].props.onChange({ target: { value: '害、行吧' } })
tree = rerender(InterviewPanel)
tas = textareas(tree)
tas[1].props.onChange({ target: { value: '嘴上说没事其实沉默' } })
tree = rerender(InterviewPanel)
actionResponder = () => ({ status: 200, body: { ok: true } })
requests = []
buttonByText(tree, '写入语气资料').props.onClick()
await tick()
await tick()
const witnessPost = requests.find((r) => r.method === 'POST')
eq('旁人 POST 到 /deskpet/witness', witnessPost?.url, '/deskpet/witness')
eq('answers 按 question.id 收集 catchphrases', witnessPost?.body?.answers?.catchphrases, '害、行吧')
eq('answers 按 question.id 收集 tells', witnessPost?.body?.answers?.tells, '嘴上说没事其实沉默')
tree = rerender(InterviewPanel)
ok('旁人写入成功提示', allText(tree).includes('旁人补充的语气信息已写入档案'))

// ── 4. 回到自述模式，逐题填 → POST /interview ──
hookState = []
tree = rerender(InterviewPanel)
await tick()
tree = rerender(InterviewPanel)
tas = textareas(tree)
// 第一个 textarea 是逐题填的 name；填它
tas[0].props.onChange({ target: { value: '小林' } })
tree = rerender(InterviewPanel)
actionResponder = () => ({ status: 200, body: { ok: true, consent: 'unknown', coverage: 1, nextQuestion: 'boundaries' } })
requests = []
buttonByText(tree, '写入档案').props.onClick()
await tick()
await tick()
const selfPost = requests.find((r) => r.method === 'POST')
eq('自述 POST 到 /deskpet/interview', selfPost?.url, '/deskpet/interview')
eq('自述 answers.name', selfPost?.body?.answers?.name, '小林')
eq('未勾授权时 answeredBy 默认 friend', selfPost?.body?.answeredBy, 'friend')
eq('未勾授权 acknowledged=false', selfPost?.body?.acknowledged, false)
tree = rerender(InterviewPanel)
ok('未确认授权提示（只能自己用）', allText(tree).includes('授权未确认，只能自己用'))
ok('显示下一题的问句', allText(tree).includes('下一题：有没有不想聊的？'))

// ── 5. 勾选授权 + 本人确认 → granted 提示 ──
// 语义：answeredBy='friend' 表示"了解 ta 的人替 ta 答"，勾 acknowledged=ta 本人确认过用途 → granted。
// 切到 answeredBy='self'（"ta 本人填的"）时授权勾选会隐藏，不需要确认。
hookState = []
tree = rerender(InterviewPanel)
await tick()
tree = rerender(InterviewPanel)
const selfRadio = inputInLabel(tree, 'ta 本人填的')
ok('有"ta 本人填的"单选', !!selfRadio)
selfRadio.props.onChange()
tree = rerender(InterviewPanel)
ok('本人填时不显示授权勾选', !inputInLabel(tree, 'ta 知道并同意'))
// 切回"我替 ta 回忆"，勾授权 → 可 granted
const friendRadio = inputInLabel(tree, '我替 ta 回忆')
ok('有"我替 ta 回忆"单选', !!friendRadio)
friendRadio.props.onChange()
tree = rerender(InterviewPanel)
const ackBox = inputInLabel(tree, 'ta 知道并同意')
ok('有授权勾选框', !!ackBox)
ackBox.props.onChange({ target: { checked: true } })
tree = rerender(InterviewPanel)
tas = textareas(tree)
tas[0].props.onChange({ target: { value: '小林' } })
tree = rerender(InterviewPanel)
actionResponder = () => ({ status: 200, body: { ok: true, consent: 'granted', coverage: 2, nextQuestion: null } })
requests = []
buttonByText(tree, '写入档案').props.onClick()
await tick()
await tick()
const grantedPost = requests.find((r) => r.method === 'POST')
eq('本人确认时 answeredBy=friend', grantedPost?.body?.answeredBy, 'friend')
eq('授权 acknowledged=true', grantedPost?.body?.acknowledged, true)
tree = rerender(InterviewPanel)
ok('granted 提示（本人填写并确认）', allText(tree).includes('本人填写并确认'))
ok('问卷答完提示', allText(tree).includes('问卷答完了'))

// ── 6. 粘贴回填模式 → POST body 带 reply ──
hookState = []
tree = rerender(InterviewPanel)
await tick()
await tick()
tree = rerender(InterviewPanel)
const replyCheck = inputInLabel(tree, '粘贴回填的原话')
ok('有粘贴回填勾选', !!replyCheck)
replyCheck.props.onChange()
tree = rerender(InterviewPanel)
const replyArea = textareas(tree)[0]
replyArea.props.onChange({ target: { value: '【你想让 ta 怎么称呼你？】小林' } })
tree = rerender(InterviewPanel)
actionResponder = () => ({ status: 200, body: { ok: true, consent: 'unknown', coverage: 1 } })
requests = []
buttonByText(tree, '写入档案').props.onClick()
await tick()
await tick()
const replyPost = requests.find((r) => r.method === 'POST')
ok('回填模式 body.reply 带原话', String(replyPost?.body?.reply ?? '').includes('小林'))
ok('回填模式不带 answers', !replyPost?.body?.answers)

// ── 7. 生成表单 → GET /interview-form?to= ──
hookState = []
tree = rerender(InterviewPanel)
await tick()
tree = rerender(InterviewPanel)
requests = []
buttonByText(tree, '生成可以发给 ta 的表单文本').props.onClick()
await tick()
tree = rerender(InterviewPanel)
ok('生成表单读了 /interview-form?to=friend', requests.some((r) => r.url === '/deskpet/interview-form?to=friend'))
ok('表单原文摊开', allText(tree).includes('我在做一个只给自己用的东西'))

summary('interview-ui')
