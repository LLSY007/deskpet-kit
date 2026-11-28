// C 档字体与设计系统 P0 前端冒烟测试：模块加载 / 6 个 @font-face / 常驻注入 / 阴影 token。
// 纯源码级 + 纯函数断言，不联网、不起服务、不碰真实 DOM。
import { ok, eq, summary } from './harness.mjs'

const fs = await import('node:fs/promises')
const clientSource = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
const rendererSource = await fs.readFile(new URL('../standalone/electron/renderer.js', import.meta.url), 'utf8')

// ── (a) 用new Function 同款方式加载 client.js，internals 仍导出 A/B 档符号 ──
const react = {
  createElement: () => null,
  useReducer: () => [0, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useState: () => [null, () => {}],
}
let loaded = null
globalThis.window = {
  __ModuleLoader__: { load: (def) => { loaded = def } },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
}
let threw = false
try {
  new Function('require', clientSource)(() => react)
} catch (_) {
  threw = true
}
ok('client.js 模块可加载（new Function 加载不抛）', !threw)
const mod = loaded.factory((name) => {
  if (name === 'react') return react
  throw new Error(`unexpected require(${name})`)
})
ok('internals 仍导出（整体存在）', !!mod.internals)
for (const key of ['PixelSprite', 'PixelPet', 'playSfx', 'unlockSfx', 'useExpressionOverlay', 'expressionUrl']) {
  ok(`internals.${key} 仍是函数（A/B 回归护栏）`, typeof mod.internals[key] === 'function')
}

// ── (b1) 六个 @font-face 指向正确的 /deskpet/font/<key> ──
const FACES = [
  ['Fusion Pixel 12px', 'fusion', 'woff2'],
  ['Z Labs Pixel 12px', 'zlabs', 'woff2'],
  ['Zpix', 'zpix', 'woff2'],
  ['Silkscreen', 'silkscreen', 'truetype'],
  ['Press Start 2P', 'pressstart', 'truetype'],
  ['VT323', 'vt323', 'truetype'],
]
eq('client.js 含 6 个 @font-face', (clientSource.match(/@font-face\s*\{/g) || []).length, 6)
for (const [family, key, format] of FACES) {
  const re = new RegExp(
    "@font-face\\s*\\{[\\s\\S]*?font-family:\\s*'" + family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'" +
    "[\\s\\S]*?src:\\s*url\\('/deskpet/font/" + key + "'\\)\\s+format\\('" + format + "'\\)" +
    '[\\s\\S]*?\\}'
  )
  ok(`@font-face '${family}' → /deskpet/font/${key} (${format})`, re.test(clientSource))
}

// ── (b2) PIXEL_FONT 栈：Fusion Pixel 开头，含 Z Labs Pixel 12px 与 Zpix 第三位 ──
const pixelFontLine = clientSource.split('\n').find((l) => /^\s*(?:const|var)\s+PIXEL_FONT\s*=/.test(l)) || ''
ok('client.js 有 PIXEL_FONT 常量定义', !!pixelFontLine)
ok('PIXEL_FONT 以 \'Fusion Pixel 12px\' 开头', /PIXEL_FONT\s*=\s*[`'"]'Fusion Pixel 12px'/.test(pixelFontLine))
ok('PIXEL_FONT 含 \'Z Labs Pixel 12px\'', pixelFontLine.includes("'Z Labs Pixel 12px'"))
ok('PIXEL_FONT Zpix 排第三位', /'Fusion Pixel 12px','Z Labs Pixel 12px','Zpix'/.test(pixelFontLine))
ok('PIXEL_FONT 保留 Cubic 11 回退', pixelFontLine.includes("'Cubic 11'"))

// ── (b3) renderer.js 的 PIXEL_FONT 与 client.js 栈一致 ──
const extractStack = (line) => {
  const m = line.match(/PIXEL_FONT\s*=\s*([`'"])([\s\S]*)\1/)
  return m ? m[2] : null
}
const clientStack = extractStack(pixelFontLine)
const rendererFontLine = rendererSource.split('\n').find((l) => /^\s*(?:const|var)\s+PIXEL_FONT\s*=/.test(l)) || ''
const rendererStack = extractStack(rendererFontLine)
ok('renderer.js 有 PIXEL_FONT 常量定义', !!rendererStack)
eq('renderer.js 与 client.js 的 PIXEL_FONT 栈一致', rendererStack, clientStack)

// ── (c) FONT_FACES 注入在 PetOverlay 返回树（而非只在 WORKSHOP_CSS） ──
const petOverlayStart = clientSource.indexOf('function PetOverlay(')
const petOverlayEnd = clientSource.indexOf('function ChatBox(', petOverlayStart)
ok('能定位 PetOverlay 函数体', petOverlayStart > -1 && petOverlayEnd > petOverlayStart)
const petOverlayBody = clientSource.slice(petOverlayStart, petOverlayEnd)
ok('PetOverlay 返回树里注入 h(\'style\', null, FONT_FACES)', /h\('style',\s*null,\s*FONT_FACES\)/.test(petOverlayBody))
const workshopCssStart = clientSource.indexOf('const WORKSHOP_CSS = ')
const workshopCssBody = workshopCssStart > -1 ? clientSource.slice(workshopCssStart) : ''
ok('WORKSHOP_CSS 模板体内不含 FONT_FACES（不在仅工作台渲染的 style 里）', !workshopCssBody.includes('FONT_FACES'))
ok('注入的 style 是 PetOverlay 根 div 的子节点（首个子节点）', /'aria-hidden':\s*'true'[\s\S]{0,400}?h\('style',\s*null,\s*FONT_FACES\)/.test(petOverlayBody))

// ── (d1) 硬阴影常量存在且被引用 ──
ok('SHADOW_POP 常量存在', /const\s+SHADOW_POP\s*=\s*'3px 3px 0 rgba\(62,42,20,\.22\)'/.test(clientSource))
ok('SHADOW_SM 常量存在', /const\s+SHADOW_SM\s*=\s*'2px 2px 0 rgba\(62,42,20,\.25\)'/.test(clientSource))
ok('SHADOW_POP 至少被引用 2 处', (clientSource.match(/boxShadow:\s*SHADOW_POP/g) || []).length >= 2)
ok('SHADOW_SM 至少被引用 2 处', (clientSource.match(/boxShadow:\s*SHADOW_SM/g) || []).length >= 2)
ok('client.js 无残留内联硬阴影字面量', !/boxShadow:\s*['"][23]px [23]px 0 rgba\(62,42,20,\.[0-9]+\)['"]/.test(clientSource))

// ── (d2) 无圆角新增 / 无新增渐变 ──
const nonzeroRadius = clientSource.match(/(?:border-?[Rr]adius|borderRadius)\s*:\s*['"]?[0-9]*[1-9][0-9]*(?:px|%|em)?/g) || []
eq('无非零圆角（全部 borderRadius: 0）', nonzeroRadius, [])
// 已知 3 处渐变全部在 WORKSHOP_CSS 的 --dp-* 木框变量体系内（P0 要求保持原样，不动）。
const gradientLines = clientSource.split('\n').filter((l) => /gradient\(/i.test(l))
ok('无新增渐变：仅 3 处 WORKSHOP_CSS 的 --dp-* 木框渐变保留', gradientLines.length === 3 && gradientLines.every((l) => /var\(--dp-|repeating-conic-gradient/.test(l)))

summary('fonts-frontend')
