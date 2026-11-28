// 档案/来源查看面板（ProfilePanel）的客户端逻辑测试。
//
// 覆盖会静默出错的地方：
//   - 首屏真的读 /deskpet/profile 与 /deskpet/sources（两条都要发）
//   - 基本/说话字段摊开，类别标签中文化
//   - rendered（注入模型的原话）原样摊开——这是"它眼里这个人"的唯一真相
//   - 素材来源按 kind 翻译成中文，不显示裸 code
//   - 授权状态、分享策略的 reasons/warnings 都显示
//   - 校验 warnings/errors 显示，让用户知道还缺什么
//   - "查看完整档案"去读 /profile.md 并把 markdown 原文摊开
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
const { ProfilePanel } = mod.internals
ok('ProfilePanel 已导出', typeof ProfilePanel === 'function')

// ── 假 fetch ──
let requests = []
let profileBody = { profile: null, rendered: '', check: null }
let sourcesBody = { sources: [], consent: null, policy: null }
let mdText = '# 未命名\n\n（空档案）'
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url, method: opts.method ?? 'GET' })
  if (url === '/deskpet/profile') return { status: 200, json: async () => profileBody }
  if (url === '/deskpet/sources') return { status: 200, json: async () => sourcesBody }
  if (url === '/deskpet/profile.md') return { status: 200, text: async () => mdText }
  return { status: 404, json: async () => ({}), text: async () => '' }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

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
const allText = (tree) => JSON.stringify(tree)

// ── 1. 首屏读两条路由，空档案显示提示 ──
hookState = []
requests = []
profileBody = { profile: null, rendered: '', check: null }
sourcesBody = { sources: [], consent: null, policy: null }
let tree = rerender(ProfilePanel)
await tick()
tree = rerender(ProfilePanel)
ok('首屏读了 /deskpet/profile', requests.some((r) => r.url === '/deskpet/profile'))
ok('首屏读了 /deskpet/sources', requests.some((r) => r.url === '/deskpet/sources'))
ok('空档案提示', allText(tree).includes('它现在只是一个通用桌宠'))
ok('空来源提示', allText(tree).includes('还没有记录素材来源'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 2. 有档案：基本/说话字段摊开 + rendered 原样 + 来源中文化 ──
hookState = []
profileBody = {
  profile: {
    identity: { name: '小林', summary: '做设计的', age: '28', occupation: '设计师', city: '', role: '', since: '', howMet: '', mbti: 'INFP', zodiac: '', aliases: [] },
    voice: { sentenceLength: 'short', catchphrases: ['害', '我先睡了'], particles: [], punctuation: '很少用句号', emoji: 'none', notes: '' },
  },
  rendered: '你扮演的是「小林」，一个真实存在的人。ta 说话的方式：\n- 口头禅：害、我先睡了',
  check: {
    ok: true,
    errors: [],
    warnings: ['voice.samples 为空：示例对话是信息密度最高的字段，没有它语气一定不准'],
  },
}
sourcesBody = {
  sources: [
    { kind: 'manual', label: '你手填的名字', at: 1 },
    { kind: 'chatlog', label: '微信聊天记录 2026-11', at: 2 },
  ],
  consent: { status: 'self', note: '' },
  policy: {
    canShare: false, canPublish: false,
    reasons: ['这是你自己的记忆，自己用没问题。', '但对方并不知情，所以**不要**分享、发布或者发给别人。'],
    warnings: [],
  },
}
tree = rerender(ProfilePanel)
await tick()
tree = rerender(ProfilePanel)
ok('显示名字', allText(tree).includes('怎么称呼：小林'))
ok('显示一句话', allText(tree).includes('一句话：做设计的'))
ok('显示 MBTI', allText(tree).includes('MBTI：INFP'))
ok('显示口头禅', allText(tree).includes('口头禅：害、我先睡了'))
ok('显示标点习惯', allText(tree).includes('标点习惯：很少用句号'))
ok('rendered 原样摊开', allText(tree).includes('你扮演的是「小林」，一个真实存在的人'))
ok('来源中文——你手填', allText(tree).includes('你手填：你手填的名字'))
ok('来源中文——聊天记录', allText(tree).includes('聊天记录：微信聊天记录 2026-11'))
ok('授权状态中文', allText(tree).includes('授权状态：你自己的记忆'))
ok('分享策略理由', allText(tree).includes('对方并不知情'))
ok('校验提醒显示', allText(tree).includes('示例对话是信息密度最高的字段'))
ok('标题正确', allText(tree).includes('它眼里的这个人'))
ok('无 [object Object]', !allText(tree).includes('[object Object]'))

// ── 3. 分享策略的 warnings（有敏感话题）显示 ──
sourcesBody.policy.warnings = ['档案里有对方标记为不想被提起的话题，即使授权也不建议公开。']
tree = rerender(ProfilePanel)
await tick()
tree = rerender(ProfilePanel)
ok('敏感话题警告显示', allText(tree).includes('即使授权也不建议公开'))

// ── 4. check.errors 显示 ──
profileBody.check = { ok: false, errors: ['identity.name 为空：这是唯一的必填项'], warnings: [] }
tree = rerender(ProfilePanel)
await tick()
tree = rerender(ProfilePanel)
ok('校验错误显示', allText(tree).includes('identity.name 为空'))
ok('有问题小标题', allText(tree).includes('有问题'))

// ── 5. 查看完整档案 → GET /profile.md，markdown 原文摊开 ──
profileBody.check = { ok: true, errors: [], warnings: [] }
mdText = '# 小林\n\n## 口头禅\n- 害\n- 我先睡了'
hookState = []
tree = rerender(ProfilePanel)
await tick()
tree = rerender(ProfilePanel)
const mdBtn = buttonByText(tree, '查看完整档案（Markdown）')
ok('有查看完整档案按钮', !!mdBtn)
requests = []
mdBtn.props.onClick()
await tick()
tree = rerender(ProfilePanel)
ok('读了 /deskpet/profile.md', requests.some((r) => r.url === '/deskpet/profile.md'))
ok('markdown 原文摊开', allText(tree).includes('## 口头禅') && allText(tree).includes('- 害'))

summary('profile-ui')
