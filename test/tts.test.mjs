// TTS 朗读：speak() 用系统 speechSynthesis，不联网不花钱。
// 三条硬约束：enableTTS 才念 / 同一气泡(at)只念一次 / 不支持静默降级。
import { ok, eq, summary } from './harness.mjs'

const react = {
  createElement: () => null,
  useReducer: () => [0, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}
const spoken = []
class FakeUtterance {
  constructor(text) { this.text = text }
}
const synth = {
  cancel() {},
  speak(u) { spoken.push(u.text) },
}
let loaded = null
globalThis.window = {
  __ModuleLoader__: { load: (def) => { loaded = def } },
  speechSynthesis: synth,
  SpeechSynthesisUtterance: FakeUtterance,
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
const { speak } = mod.internals

// 关闭时不念
spoken.length = 0
speak('你好', 1, false)
eq('enableTTS=false 不念', spoken.length, 0)

// 开启时念一次
speak('你好呀', 100, true)
eq('开启念一次', spoken.length, 1)
eq('念的是原文', spoken[0], '你好呀')

// 同一个 at 再调（poll 重复刷）不重复念
speak('你好呀', 100, true)
eq('同一 at 不重复念', spoken.length, 1)

// 新 at 念
speak('今天怎么样', 200, true)
eq('新 at 念', spoken.length, 2)
eq('第二条内容', spoken[1], '今天怎么样')

// 空文本不念
speak('', 300, true)
eq('空文本不念', spoken.length, 2)

// 无 at 不念
speak('无时间戳', 0, true)
eq('无 at 不念', spoken.length, 2)

// 不支持 speechSynthesis：静默降级不抛
globalThis.window.speechSynthesis = undefined
let threw = false
try { speak('降级测试', 400, true) } catch (_) { threw = true }
ok('无 speechSynthesis 不抛异常', !threw)
eq('无语音不念', spoken.length, 2)

summary('tts')
