// 桌宠小音效（SFX）音量面板测试。
// 只控制 SFX，不碰 TTS 朗读。覆盖：
//   (a) internals 导出 5 个新 API 且类型正确
//   (b) getSfxVolume 默认 0.5 / setSfxVolume 钳制 / getSfxMuted 默认 false / setSfxMuted 切换
//   (c) 源码级断言：playSfx 门禁、gain 公式、MENU_ITEMS、组件内容、浮层 zIndex 高于菜单
//   (d) 模块加载不抛异常、既有 A/B internals 仍导出
// 另附一次真实渲染 SfxVolumePanel，验证 range/checkbox/试听/关闭的交互。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')

// ── 最小假 react（够组件渲染用，参照 contextmenu-ui.test.mjs）──
function makeReact() {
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
		_reset() { hookIndex = 0; hookState = [] },
	}
	return react
}
const react = makeReact()

function makeLocalStorage(seed = {}) {
	const data = { ...seed }
	return {
		getItem: (k) => (k in data ? String(data[k]) : null),
		setItem: (k, v) => { data[k] = String(v) },
		removeItem: (k) => { delete data[k] },
		_data: data,
	}
}

// 每次调用都以一份干净的全局环境重新加载模块（模块级缓存随之重置）。
function loadClient(store) {
	let def = null
	const ls = makeLocalStorage(store)
	globalThis.localStorage = ls
	globalThis.window = {
		__ModuleLoader__: { load: (d) => { def = d } },
		localStorage: ls,
		setInterval: () => 0,
		clearInterval: () => {},
		addEventListener: () => {},
		removeEventListener: () => {},
		innerWidth: 800,
		innerHeight: 600,
	}
	globalThis.setInterval = () => 0
	globalThis.clearInterval = () => {}
	globalThis.fetch = async () => ({ ok: false, status: 404 })
	// 模块加载本身不应抛异常
	new Function('require', source)(() => react)
	assert.ok(def, 'window.__ModuleLoader__.load 被调用')
	const mod = def.factory((n) => {
		if (n === 'react') return react
		throw new Error(`unexpected require(${n})`)
	})
	return { mod, ls }
}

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

// ── (a) 导出契约 ──
test('internals 导出 5 个新 API 且类型正确', () => {
	const { mod } = loadClient()
	const api = mod.internals
	assert.equal(typeof api.getSfxVolume, 'function', 'getSfxVolume 是函数')
	assert.equal(typeof api.setSfxVolume, 'function', 'setSfxVolume 是函数')
	assert.equal(typeof api.getSfxMuted, 'function', 'getSfxMuted 是函数')
	assert.equal(typeof api.setSfxMuted, 'function', 'setSfxMuted 是函数')
	assert.equal(typeof api.SfxVolumePanel, 'function', 'SfxVolumePanel 是函数组件')
})

// ── (d) 模块加载不抛 + 既有 A/B internals 仍导出 ──
test('模块加载不抛异常，既有 A/B internals 仍导出', () => {
	const { mod } = loadClient()
	for (const name of ['playSfx', 'unlockSfx', 'useExpressionOverlay', 'expressionUrl']) {
		assert.equal(typeof mod.internals[name], 'function', `${name} 仍导出`)
	}
	assert.equal(typeof mod.apply, 'function', 'apply 仍导出')
	assert.ok(Array.isArray(mod.inject), 'inject 仍导出')
})

// ── (b) 默认值与钳制 ──
test('getSfxVolume 默认 0.5，getSfxMuted 默认 false', () => {
	const { mod } = loadClient()
	assert.equal(mod.internals.getSfxVolume(), 0.5)
	assert.equal(mod.internals.getSfxMuted(), false)
})

test('setSfxVolume 钳制负数→0、>1→1、NaN→默认 0.5，并写回 localStorage', () => {
	const { mod, ls } = loadClient()
	const { setSfxVolume, getSfxVolume } = mod.internals
	setSfxVolume(-3)
	assert.equal(getSfxVolume(), 0, '负数钳到 0')
	assert.equal(ls.getItem('deskpet:sfx-volume'), '0', '写回 localStorage')
	setSfxVolume(5)
	assert.equal(getSfxVolume(), 1, '>1 钳到 1')
	setSfxVolume(0.73)
	assert.equal(getSfxVolume(), 0.73, '区间内的值原样保留')
	setSfxVolume(NaN)
	assert.equal(getSfxVolume(), 0.5, 'NaN 回默认 0.5')
})

test('setSfxMuted 切换并写回 localStorage', () => {
	const { mod, ls } = loadClient()
	const { setSfxMuted, getSfxMuted } = mod.internals
	setSfxMuted(true)
	assert.equal(getSfxMuted(), true)
	assert.equal(ls.getItem('deskpet:sfx-muted'), '1')
	setSfxMuted(false)
	assert.equal(getSfxMuted(), false)
	assert.equal(ls.getItem('deskpet:sfx-muted'), '0')
})

test('坏值/异常回默认，不抛异常', () => {
	// 坏字符串 → 默认 0.5
	const bad = loadClient({ 'deskpet:sfx-volume': 'oops' })
	assert.equal(bad.mod.internals.getSfxVolume(), 0.5)
	// localStorage 抛异常 → 默认 0.5 / false，且 set 不抛
	const throwing = loadClient()
	globalThis.localStorage = {
		getItem() { throw new Error('privacy mode') },
		setItem() { throw new Error('privacy mode') },
	}
	const { getSfxVolume, getSfxMuted, setSfxVolume, setSfxMuted } = throwing.mod.internals
	assert.equal(getSfxVolume(), 0.5)
	assert.equal(getSfxMuted(), false)
	assert.doesNotThrow(() => { setSfxVolume(0.8); setSfxMuted(true) })
	assert.equal(getSfxVolume(), 0.8, '写失败仍生效于本次运行')
	assert.equal(getSfxMuted(), true)
})

// ── (c) 源码级断言 ──
test('源码：playSfx 有 muted/volume 门禁，gain 公式含 0.36 * getSfxVolume()', () => {
	assert.match(source, /function playSfx\(key\)[\s\S]{0,200}getSfxMuted\(\)\s*\|\|\s*getSfxVolume\(\)\s*<=\s*0/,
		'playSfx 开头有静音/音量门禁')
	assert.match(source, /gain\.gain\.value\s*=\s*0\.36\s*\*\s*getSfxVolume\(\)/,
		'gain 用 0.36 * getSfxVolume()')
	assert.ok(!/gain\.gain\.value\s*=\s*0\.18\b/.test(source), '写死的 0.18 已移除')
})

test('源码：MENU_ITEMS 含「🔈 音量」，菜单处理器存在', () => {
	assert.match(source, /const MENU_ITEMS\s*=\s*\[[^\]]*'🔈 音量'/, 'MENU_ITEMS 含 🔈 音量')
	assert.match(source, /'🔈 音量'\s*:\s*\(\)\s*=>\s*\{\s*setMenu\(null\);\s*setVolumeOpen\(true\)\s*\}/,
		'菜单处理器打开音量面板')
})

test('源码：SfxVolumePanel 组件含 range/checkbox/试听/关闭，浮层 zIndex 高于菜单', () => {
	assert.match(source, /function SfxVolumePanel\(\{/, 'SfxVolumePanel 组件存在')
	const panel = source.slice(source.indexOf('function SfxVolumePanel('))
	assert.match(panel, /type:\s*'range'/, 'range 滑块')
	assert.match(panel, /setSfxVolume\(Number\(e\.target\.value\)\s*\/\s*100\)/, '滑块 onChange 写音量')
	assert.match(panel, /type:\s*'checkbox'/, '静音 checkbox')
	assert.match(panel, /setSfxMuted\(e\.target\.checked\)/, 'checkbox onChange 写静音')
	assert.match(panel, /'试听'/, '试听按钮')
	assert.match(panel, /unlockSfx\(\);\s*playSfx\('blip'\)/, '试听播放 blip')
	assert.match(panel, /'关闭'/, '关闭按钮')
	assert.match(panel, /zIndex:\s*250/, '浮层 zIndex 250')
	const menu = source.slice(0, source.indexOf('function SfxVolumePanel('))
	assert.match(menu, /key:\s*'context-menu'[\s\S]{0,400}zIndex:\s*200/, '右键菜单 zIndex 200')
})

// ── 真实渲染：交互 ──
test('SfxVolumePanel 渲染出 range/checkbox/试听/关闭并可交互', () => {
	const { mod } = loadClient()
	const { SfxVolumePanel, getSfxVolume, getSfxMuted } = mod.internals
	let closed = false
	react._reset()
	const tree = SfxVolumePanel({ onClose: () => { closed = true } })

	const root = find(tree, (n) => n.props?.key === 'sfx-volume-panel')
	assert.ok(root, '浮层根节点渲染')
	assert.equal(root.props.style.zIndex, 250)
	assert.equal(root.props.style.pointerEvents, 'auto')
	assert.equal(root.props.style.borderRadius, 0)

	const range = find(tree, (n) => n.type === 'input' && n.props.type === 'range')
	assert.ok(range, 'range 滑块渲染')
	assert.equal(range.props.value, 50, '默认 50%')
	assert.equal(range.props.min, '0')
	assert.equal(range.props.max, '100')
	assert.equal(range.props.step, '1')
	range.props.onChange({ target: { value: '75' } })
	assert.equal(getSfxVolume(), 0.75, '拖动滑块更新音量')

	const checkbox = find(tree, (n) => n.type === 'input' && n.props.type === 'checkbox')
	assert.ok(checkbox, '静音 checkbox 渲染')
	assert.equal(checkbox.props.checked, false)
	checkbox.props.onChange({ target: { checked: true } })
	assert.equal(getSfxMuted(), true, '切换静音')

	const preview = find(tree, (n) => n.type === 'button' && n.children?.includes('试听'))
	assert.ok(preview, '试听按钮渲染')
	assert.doesNotThrow(() => preview.props.onClick(), '试听点击不抛（无 AudioContext 也静默）')

	const close = find(tree, (n) => n.type === 'button' && n.children?.includes('关闭'))
	assert.ok(close, '关闭按钮渲染')
	close.props.onClick()
	assert.equal(closed, true, '关闭按钮触发 onClose')
})
