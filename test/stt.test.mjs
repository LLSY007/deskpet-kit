// STT 语音输入：createRecognizer() 用浏览器 SpeechRecognition 把语音转文字。
// 三条硬约束：①不支持的浏览器返回 null（按钮置灰）②识别结果只交给 onText、
// 绝不自动发送 ③start 抛错/onerror 都不崩，转成 onState('error', …)。
import { ok, eq, summary } from './harness.mjs'

const react = {
  createElement: () => null,
  useReducer: () => [0, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}
// 记录每一次 new SpeechRecognition 构造出来的实例，好手动触发它的回调。
const instances = []
class FakeRecognition {
  constructor() { instances.push(this); this.started = false }
  start() { this.started = true; this.starts = (this.starts ?? 0) + 1 }
  stop() { this.stopped = true }
}
let loaded = null
globalThis.window = {
  __ModuleLoader__: { load: (def) => { loaded = def } },
  SpeechRecognition: FakeRecognition,
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}
const fs = await import('node:fs/promises')
const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
new Function('require', source)(() => react)
const mod = loaded.factory((name) => {
  if (name === 'react') return react
  throw new Error(`unexpected require(${name})`)
})
const { createRecognizer } = mod.internals

// ── 有构造器时返回可用识别器 ──
const rec = createRecognizer()
ok('有 SpeechRecognition 时返回识别器', rec && typeof rec.start === 'function' && typeof rec.stop === 'function')
ok('构造了 1 个实例', instances.length === 1)
const inst = instances[0]
eq('lang 设成 zh-CN', inst.lang, 'zh-CN')
eq('continuous=true（持续识别）', inst.continuous, true)
eq('interimResults=false（只要最终稿）', inst.interimResults, false)

// ── start() 触发底层 start + 回调接线 ──
const events = []
const texts = []
rec.start({
  onText: (t) => texts.push(t),
  onState: (s, d) => events.push([s, d]),
})
ok('start() 调用了底层 start', inst.started === true)

// onstart → listening
inst.onstart?.()
eq('onstart → listening', events[events.length - 1][0], 'listening')

// onresult → 取 transcript 并 trim 交给 onText
inst.onresult?.({ results: [[{ transcript: '  今天有点冷  ' }]] })
eq('识别结果交给 onText 且去首尾空格', texts[texts.length - 1], '今天有点冷')

// 空结果不崩、不交空文本
let threw = false
try { inst.onresult?.({ results: [] }) } catch (_) { threw = true }
ok('results 为空不抛', !threw)

// 引擎提前结束一轮，仍保持听写，再起一轮。
inst.onend?.()
await new Promise((resolve) => setTimeout(resolve, 220))
eq('引擎提前结束后续接', inst.starts, 2)
eq('识别中不提前回到 idle', events[events.length - 1][0], 'listening')
const final = [{ transcript: '第二段' }]
const more = [{ transcript: '第三段' }]
inst.onresult?.({ resultIndex: 0, results: [final, more] })
inst.onresult?.({ resultIndex: 1, results: [final, more] })
eq('最终结果逐段接收且不重复', texts.join(' / '), '今天有点冷 / 第二段 / 第三段')

rec.stop()
ok('stop() 调用了底层 stop', inst.stopped === true)
inst.onend?.()
eq('用户停止后才回到 idle', events[events.length - 1][0], 'idle')
await new Promise((resolve) => setTimeout(resolve, 220))
eq('停止后不会恢复识别', inst.starts, 2)

// onerror → error + 错误码透传
rec.start({ onState: (s, d) => events.push([s, d]) })
inst.onerror?.({ error: 'not-allowed' })
eq('onerror → error', events[events.length - 1][0], 'error')
eq('onerror 透传错误码 not-allowed', events[events.length - 1][1], 'not-allowed')
rec.start({ onState: (s, d) => events.push([s, d]) })
inst.onerror?.({})
eq('onerror 无 error 时给兜底文案', events[events.length - 1][1], '语音识别失败')

// ── 底层 start 抛错 → 转成 error，不向上抛 ──
instances.length = 0
const bad = new FakeRecognition()
bad.start = () => { throw new Error('boom') }
globalThis.window.SpeechRecognition = class extends FakeRecognition {
  start() { throw new Error('boom') }
}
const rec2 = createRecognizer()
const ev2 = []
let threw2 = false
try { rec2.start({ onText: () => {}, onState: (s, d) => ev2.push([s, d]) }) } catch (_) { threw2 = true }
ok('start 抛异常不向上抛', !threw2)
eq('start 抛异常转 error', ev2[ev2.length - 1][0], 'error')
eq('start 抛异常带兜底文案', ev2[ev2.length - 1][1], '语音识别启动失败')

// ── 无构造器时返回 null（按钮置灰的依据）──
globalThis.window.SpeechRecognition = undefined
globalThis.window.webkitSpeechRecognition = undefined
eq('无 SpeechRecognition 时返回 null', createRecognizer(), null)

// ── 有 webkit 前缀时也认 ──
globalThis.window.webkitSpeechRecognition = FakeRecognition
ok('有 webkitSpeechRecognition 前缀时可用', createRecognizer() !== null)

// ── Electron 独立版（有 __DESKPET__ + dictationStart）走原生听写 ──
// Electron 31 的 webkitSpeechRecognition 是永远 not-allowed 的空桩，不用它；
// macOS 原生 on-device 识别通过 preload 暴露的 dictationStart 桥进来，
// createNeedRecognizer() 里只要有 dictationStart 就返回原生识别器（按钮不置灰）。
globalThis.window.__DESKPET__ = { baseUrl: 'http://127.0.0.1:7399', dictationStart: () => Promise.resolve({ ok: true }), dictationStop: () => {}, dictationCancel: () => {}, onDictationEvent: () => () => {} }
const nativeRec = createRecognizer()
ok('Electron 下（有 dictationStart）返回原生识别器', nativeRec && typeof nativeRec.start === 'function' && typeof nativeRec.stop === 'function')

// Electron 下没接 dictationStart 桥（老 preload）时才算不可用。
globalThis.window.__DESKPET__ = { baseUrl: 'http://127.0.0.1:7399' }
eq('Electron 下（无 dictationStart 桥）判不可用', createRecognizer(), null)
delete globalThis.window.__DESKPET__
ok('无 __DESKPET__ 时恢复浏览器识别', createRecognizer() !== null)

summary('stt')
