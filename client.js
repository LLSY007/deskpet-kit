// deskpet —— 浏览器半边：桌面浮层（立绘 + 气泡 + 拖拽）。
//
// 模块格式必须是 ModuleLoader 单文件模块（与同机 dsh-mindmap-xmind 一致）：
//   window.__ModuleLoader__.load({ id, factory: (require) => { ... return module.exports } })
// react 由 factory 的 require 注入，不要自己 import。
//
// ⚠️ 挂载点选择（有一手实测证据，别改）：
//   本机 dsh-mindmap-xmind 的排障记录（client.js:7-9、8215-8217）写明：
//   **shell.overlay 方案实测未渲染，已弃用**，作者改为挂在
//   conversation.session.header.actions，由组件自己起一个 position:fixed 宿主层
//   （better-sidebar 同款"fixed 宿主层自举"）。
//   所以这里也走这条路。只有在没有会话的页面上才回落到 shell.overlay。
//
//   另一个硬约束（dsh-pet 踩过）：**绝不自挂 document.body**。
//   body 的直接子级会命中宿主 macOS 的 no-drag 规则，并会越级盖住宿主模态框。
//
// 数据通路：轮询 GET /deskpet/state（同源 fetch，cookie 鉴权由宿主负责）。
// 为什么不用 SSE/WebSocket：桌宠刷新频率低（气泡几秒变一次），轮询足够，
// 且省掉 webServer.registerUpgrade 的握手与重连状态机。

window.__ModuleLoader__.load({
	id: 'deskpet',
	factory: (require) => {
		var module = { exports: {} }
		var exports = module.exports
		var react = require('react')

		const inject = ['slots']
		const POLL_MS = 4000
		const BUBBLE_MS = 5000
		const POS_KEY = 'deskpet:position'
		const PIXEL_IMAGE_KEY = 'deskpet:pixel-image'
		// 音量面板：只控制桌宠的小音效（SFX），与 TTS 朗读（speak / enableTTS）完全无关。
		const SFX_VOLUME_KEY = 'deskpet:sfx-volume'
		const SFX_MUTED_KEY = 'deskpet:sfx-muted'
		const PIXEL_IMAGE_URL = '/deskpet/appearance/pixel'

		// 气泡到期时间：普通气泡用后端 durationMs 或默认 BUBBLE_MS；
		// 提问气泡（kind==='ask'）不自动消失——后端 broadcast(text,0,{kind:'ask'})
		// @index.js 的注释明写「提问气泡不该自动消失」，此前前端统一 5 秒吞掉等于废了提问。
		function bubbleDeadline(entry) {
			if (!entry) return 0
			if (entry.kind === 'ask') return Infinity
			const duration = Number(entry.durationMs)
			return Date.now() + (duration > 0 ? duration : BUBBLE_MS)
		}

		// ── SFX 音量 / 静音状态 ─────────────────────────────────────────
		// 只影响 playSfx 的小音效，绝不碰 TTS 的 speak()/enableTTS 路径。
		// 模块级缓存 + 惰性读：启动时读一次；隐私模式 localStorage 抛异常时回默认值，
		// 写回失败只影响持久化，本次运行内的音量/静音仍然生效。
		let sfxVolumeLoaded = false
		let sfxVolumeValue = 0.5
		let sfxMutedLoaded = false
		let sfxMutedValue = false
		const sfxListeners = new Set()

		function loadSfxVolume() {
			if (sfxVolumeLoaded) return sfxVolumeValue
			sfxVolumeLoaded = true
			try {
				const raw = localStorage.getItem(SFX_VOLUME_KEY)
				if (raw !== null && raw !== '') {
					const n = Number(raw)
					// NaN / 非数字回默认 0.5；有效值钳到 0..1。
					sfxVolumeValue = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5
				}
			} catch {
				/* 隐私模式下 localStorage 会抛 */
			}
			return sfxVolumeValue
		}

		function loadSfxMuted() {
			if (sfxMutedLoaded) return sfxMutedValue
			sfxMutedLoaded = true
			try {
				const raw = localStorage.getItem(SFX_MUTED_KEY)
				sfxMutedValue = raw === '1' || raw === 'true'
			} catch {
				/* 隐私模式下 localStorage 会抛 */
			}
			return sfxMutedValue
		}

		function getSfxVolume() {
			return loadSfxVolume()
		}

		function setSfxVolume(v) {
			const n = Number(v)
			const next = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5
			sfxVolumeLoaded = true
			sfxVolumeValue = next
			try {
				localStorage.setItem(SFX_VOLUME_KEY, String(next))
			} catch {
				/* 持久化失败不影响本次运行 */
			}
			for (const fn of sfxListeners) {
				try { fn() } catch { /* 单个订阅者异常不阻断其他订阅者 */ }
			}
		}

		function getSfxMuted() {
			return loadSfxMuted()
		}

		function setSfxMuted(b) {
			sfxMutedLoaded = true
			sfxMutedValue = Boolean(b)
			try {
				localStorage.setItem(SFX_MUTED_KEY, sfxMutedValue ? '1' : '0')
			} catch {
				/* 持久化失败不影响本次运行 */
			}
			for (const fn of sfxListeners) {
				try { fn() } catch { /* 单个订阅者异常不阻断其他订阅者 */ }
			}
		}

		// TTS：用系统自带的 speechSynthesis 念气泡文字，不联网、不花钱。
		// 三条硬约束：
		//   ① 只在 enableTTS 开启时念，且必须用户先和页面有过交互（浏览器自动播放策略）；
		//   ② 同一条气泡（按 at 时间戳）只念一次，poll 每 4 秒刷一次不能重复念；
		//   ③ 任何一步不支持都静默降级——念不出来不能让气泡/桌宠出问题。
		let spokenAt = 0
		function speak(text, at, enabled) {
			if (!enabled || !text) return
			if (!at || at === spokenAt) return
			const synth = typeof window !== 'undefined' ? window.speechSynthesis : null
			if (!synth || typeof window.SpeechSynthesisUtterance === 'undefined') return
			try {
				synth.cancel()
				const u = new window.SpeechSynthesisUtterance(String(text))
				u.lang = 'zh-CN'
				u.rate = 1
				u.onend = null
				u.onerror = null // 念失败也要把 spokenAt 推进，别卡着一直重试
				synth.speak(u)
				spokenAt = at
			} catch (_) {
				// 语音合成在部分无音频设备的机器上会抛异常，静默降级。
				spokenAt = at
			}
		}

		// ── 小音效（A2）────────────────────────────────────────────────────
		// /deskpet/sfx/<key> 回一小段 OGG/WAV，白名单 click|coin|level|hurt|step|sleep|blip|confirm。
		// 四条硬约束：
		//   ① 单个惰性 AudioContext，不提前建；② 浏览器自动播放策略——没手势就 resume()；
		//   ③ 任何一步失败都静默（音效是锦上添花，绝不能让桌宠崩）；④ 绝不在页面加载时自动发声。
		let sfxCtx = null
		let sfxReady = false
		function getSfxContext() {
			if (typeof window === 'undefined') return null
			if (sfxCtx) return sfxCtx
			const ACtor = window.AudioContext || window.webkitAudioContext
			if (!ACtor) return null
			try { sfxCtx = new ACtor() } catch { sfxCtx = null }
			return sfxCtx
		}
		function unlockSfx() {
			const ctx = getSfxContext()
			if (!ctx) return
			sfxReady = true
			if (ctx.state === 'suspended') {
				try { void ctx.resume().catch(() => {}) } catch { /* 自动播放仍被拦，下次手势再试 */ }
			}
		}
		function playSfx(key) {
			// 音量面板门禁：静音或音量为 0 时直接不发声（TTS 朗读不受此影响）。
			if (getSfxMuted() || getSfxVolume() <= 0) return
			try {
				const ctx = getSfxContext()
				if (!ctx || !sfxReady) return // 没用户手势前不发声
				if (ctx.state === 'suspended') {
					try { void ctx.resume().catch(() => {}) } catch { /* 忽略 */ }
				}
				fetch('/deskpet/sfx/' + encodeURIComponent(String(key)), { credentials: 'same-origin' })
					.then((res) => { if (!res.ok) throw new Error('sfx ' + res.status); return res.arrayBuffer() })
					.then((buf) => new Promise((resolve, reject) => {
						const p = ctx.decodeAudioData(buf, resolve, reject)
						if (p && typeof p.then === 'function') p.then(resolve, reject)
					}))
					.then((decoded) => {
						const src = ctx.createBufferSource()
						const gain = ctx.createGain()
						gain.gain.value = 0.36 * getSfxVolume() // 默认 0.5 → 0.18，保持原听感；1.0 → 0.36 不刺耳
						src.buffer = decoded
						src.connect(gain)
						gain.connect(ctx.destination)
						src.start()
					})
					.catch(() => { /* 404 / 解码失败 / 无音频设备，一律静默 */ })
			} catch (_) {
				/* 同上 */
			}
		}

		// ── 表情叠层（A1）────────────────────────────────────────────────────
		// /deskpet/expression?mood=..&text=..&t=.. 回 JSON
		// `{ image: "data:image/png;base64,<32×32 RGBA>", viseme, at }`，image 可能 null。
		// 叠层只在脸的位置有像素，身体透明。t 是气泡出现后的秒数（口型/表情随时间变）。
		// 服务端还没接上时 404/解码失败都当作"没有叠层"，继续画底帧。
		function expressionUrl(mood, text, t) {
			return '/deskpet/expression?mood=' + encodeURIComponent(String(mood ?? 'neutral'))
				+ '&text=' + encodeURIComponent(String(text ?? ''))
				+ '&t=' + encodeURIComponent(String(t))
		}

		/**
		 * 气泡可见时按 ~120ms 取一次表情叠层；同一 URL 只请求一次。
		 * 端点是 JSON `{ image: dataURL, viseme, at }`（image 可能为 null），
		 * 不是裸图片，所以必须先 fetch().json() 再把 image 喂给 Image。
		 * 返回 HTMLImageElement 或 null，交给 PixelSprite 在底帧之上 drawImage。
		 */
		function useExpressionOverlay(mood, text, bubbleAt, visible) {
			const [overlay, setOverlay] = react.useState(null)
			// URL → Promise<HTMLImageElement|null>：缓存"取 JSON + 解码"这件事本身，
			// 120ms 的 tick 命中同一个 t 就直接复用，不重复 fetch。
			const cache = react.useRef(new Map())
			const lastUrl = react.useRef('')
			react.useEffect(() => {
				if (!visible || !bubbleAt) { setOverlay(null); return }
				let alive = true
				const load = (url) => {
					const map = cache.current || (cache.current = new Map())
					let p = map.get(url)
					if (!p) {
						p = fetch(url, { credentials: 'same-origin' })
							.then((res) => { if (!res.ok) throw new Error('expr ' + res.status); return res.json() })
							.then((json) => new Promise((resolve) => {
								const src = json && json.image
								if (!src) { resolve(null); return }
								const img = new Image()
								img.onload = () => resolve(img)
								img.onerror = () => resolve(null)
								img.src = src
							}))
							.catch(() => null) // 404 / 服务没接上 / 坏图：当作没有叠层
						map.set(url, p)
						// 气泡几秒就换一条，缓存别无限涨。
						if (map.size > 64) {
							const oldest = map.keys().next().value
							if (oldest !== undefined) map.delete(oldest)
						}
					}
					return p
				}
				const tick = () => {
					if (!alive) return
					// t 取 0.1 秒精度：够口型用，又不会每次 120ms 轮询都换 URL。
					const t = Math.max(0, (Date.now() - Number(bubbleAt)) / 1000).toFixed(1)
					const url = expressionUrl(mood, text, t)
					if (url === lastUrl.current) return
					lastUrl.current = url
					load(url).then((img) => {
						if (alive && img && lastUrl.current === url) setOverlay(img)
					})
				}
				tick()
				const timer = setInterval(tick, 120)
				return () => { alive = false; clearInterval(timer); lastUrl.current = '' }
			}, [mood, text, bubbleAt, visible])
			return overlay
		}

		// Electron 独立版的原生听写：通过 preload 桥调用 macOS SFSpeechRecognizer 子进程。
		// 为什么走子进程：Electron 31 的 window.webkitSpeechRecognition 是永远 not-allowed 的空桩，
		// 没有真实识别后端；而 macOS 自带 on-device 普通话转录模型（com.apple.speech.asr.transcription.cmn）。
		// 主进程 spawn standalone/electron/dictation/dictate（Swift 编译的 arm64 二进制），
		// 子进程走 stdin/stdout 行协议，事件经 preload 的 onDictationEvent 流回这里。
		function createNativeRecognizer() {
			const dskp = typeof window !== 'undefined' ? window.__DESKPET__ : null
			if (!dskp || typeof dskp.dictationStart !== 'function') return null
			let recording = false
			let onState
			let offEvent = null
			let sentIdle = false
			const cleanup = () => {
				if (offEvent) { try { offEvent() } catch { /* 已解绑 */ } }
				offEvent = null
			}
			return {
				start({ onText, onState: report }) {
					if (recording) return
					onState = report
					recording = true
					sentIdle = false
					offEvent = dskp.onDictationEvent((msg) => {
						if (msg?.type === 'status') {
							if (msg.state === 'listening') onState?.('listening')
							else if (msg.state === 'error') {
								recording = false
								cleanup()
								onState?.('error', msg.detail || '语音识别失败')
							}
						} else if (msg?.type === 'partial' && msg.text) {
							onText?.(String(msg.text).trim())
						} else if (msg?.type === 'final') {
							if (msg.text) onText?.(String(msg.text).trim())
						} else if (msg?.type === 'exit') {
							recording = false
							cleanup()
							if (!sentIdle) { sentIdle = true; onState?.('idle') }
						}
					})
					dskp.dictationStart().then((res) => {
						if (recording && (!res || !res.ok)) {
							recording = false
							cleanup()
							onState?.('error', res?.error || '语音识别启动失败')
						}
					}).catch((e) => {
						if (recording) {
							recording = false
							cleanup()
							onState?.('error', String(e?.message ?? e) || '语音识别启动失败')
						}
					})
				},
				stop() {
					recording = false
					try { dskp.dictationStop() } catch { /* 已停 */ }
					// 不要立即 onState('idle')：等子进程 endAudio → final → exit 的事件回来，
					// 这样最后一段识别到的文字才能完整回填进输入框。
				},
				cancel() {
					recording = false
					cleanup()
					try { dskp.dictationCancel?.() } catch { /* 已停 */ }
				},
			}
		}

		// 浏览器插件版（无 __DESKPET__）用 window.SpeechRecognition / webkitSpeechRecognition。
		// Electron 独立版（有 __DESKPET__）走上面的原生听写。
		function createRecognizer() {
			const inElectron = typeof window !== 'undefined' && !!window.__DESKPET__
			if (inElectron) return createNativeRecognizer()
			const Ctor = typeof window !== 'undefined'
				? (window.SpeechRecognition || window.webkitSpeechRecognition)
				: null
			if (!Ctor) return null
			let rec
			try { rec = new Ctor() } catch { return null }
			rec.lang = 'zh-CN'
			rec.continuous = true
			rec.interimResults = false
			let recording = false
			let running = false
			let restart
			let stopTimeout
			let shortRounds = 0
			let roundStartedAt = 0
			let onState
			function finish(state, detail) {
				recording = false
				running = false
				clearTimeout(restart)
				clearTimeout(stopTimeout)
				rec.onresult = rec.onstart = rec.onend = rec.onerror = null
				onState?.(state, detail)
			}
			function begin() {
				roundStartedAt = Date.now()
				running = true
				try { rec.start() }
				catch { finish('error', '语音识别启动失败') }
			}
			return {
				start({ onText, onState: report }) {
					if (recording || running) return
					onState = report
					recording = true
					shortRounds = 0
					let nextResult = 0
					rec.onresult = (ev) => {
						const results = ev?.results
						for (let i = Math.max(nextResult, ev?.resultIndex ?? 0); i < (results?.length ?? 0); i++) {
							if (results[i]?.isFinal === false) break
							nextResult = i + 1
							const text = String(results[i]?.[0]?.transcript ?? '').trim()
							if (text) { shortRounds = 0; onText?.(text) }
						}
					}
					rec.onstart = () => { if (recording) onState?.('listening') }
					rec.onend = () => {
						running = false
						if (!recording) { finish('idle'); return }
						shortRounds = Date.now() - roundStartedAt < 4500 ? shortRounds + 1 : 0
						if (shortRounds >= 5) { finish('error', '语音识别多次中断，请重试'); return }
						nextResult = 0
						restart = setTimeout(begin, 180)
					}
					rec.onerror = (ev) => {
						if (ev?.error === 'no-speech' && recording) return
						if (!recording && ['aborted', 'no-speech'].includes(ev?.error)) { finish('idle'); return }
						finish('error', ev?.error || '语音识别失败')
					}
					begin()
				},
				stop() {
					recording = false
					clearTimeout(restart)
					if (!running) { finish('idle'); return }
					stopTimeout = setTimeout(() => {
						finish('idle')
						try { rec.abort?.() } catch { /* 已停止 */ }
					}, 2500)
					try { rec.stop() } catch { finish('idle') }
				},
				cancel() {
					onState = null
					finish('idle')
					try { rec.abort ? rec.abort() : rec.stop() } catch { /* 已停止 */ }
				},
			}
		}

		// ───────────────────────────────────────────────────────────
		// 星露谷主题（用户 m03988 定的材质方向，已按草图确认）
		// 奶油米底 + 深棕描边 + 木色内衬 + 草绿点缀。
		// 像素中文字库少，字体栈把开源像素字体放最前，装不上就退回等宽/圆体。
		// ───────────────────────────────────────────────────────────
		const SV = {
			cream: '#f5e6c8',   // 奶油米底
			ink: '#3e2a14',     // 深棕描边 / 主文字
			wood: '#7a5a2e',    // 木色内衬 / 次级描边
			grass: '#7cb82e',   // 草绿（发送按钮 / 选中态）
			paper: '#fffdf4',   // 输入框纸面
			muted: '#8a6a3e',   // 次级文字
			outer: '#6b4423',   // 暖木外框（面板）
		}
		// C 档像素字体：6 个 @font-face 走 DSH Web 的 GET /deskpet/font/<key>（键白名单见 index.js）。
		// style 节点放进常驻的 PetOverlay 根层：@font-face 是文档级规则，一次注入对气泡/浮层/工作台全生效。
		// ⚠️ 独立 Electron 版是 file:// 加载，CSS 的 url('/deskpet/font/...') 无法走 preload 的 JS fetch 桥，
		//    会加载失败并优雅降级回退到系统字体（与 A 档表情叠层在独立版的降级一致）；
		//    不给独立版强行改 CSP 或写绝对端口 URL。主战场 DSH Web GUI 字体完全生效。
		const FONT_FACES = `
			@font-face {
			  font-family: 'Fusion Pixel 12px';
			  src: url('/deskpet/font/fusion') format('woff2');
			  font-display: swap;
			}
			@font-face {
			  font-family: 'Z Labs Pixel 12px';
			  src: url('/deskpet/font/zlabs') format('woff2');
			  font-display: swap;
			}
			/* ⚠️ 仅个人/教育用途（Zpix 自定义授权，商用需购买授权或移除该字体） */
			@font-face {
			  font-family: 'Zpix';
			  src: url('/deskpet/font/zpix') format('woff2');
			  font-display: swap;
			}
			/* 以下三款是拉丁点缀字体（accent）：只作数字/标题点缀，不进中文正文栈 */
			@font-face {
			  font-family: 'Silkscreen';
			  src: url('/deskpet/font/silkscreen') format('truetype');
			  font-display: swap;
			}
			@font-face {
			  font-family: 'Press Start 2P';
			  src: url('/deskpet/font/pressstart') format('truetype');
			  font-display: swap;
			}
			@font-face {
			  font-family: 'VT323';
			  src: url('/deskpet/font/vt323') format('truetype');
			  font-display: swap;
			}
		`
		const PIXEL_FONT = `'Fusion Pixel 12px','Z Labs Pixel 12px','Zpix','Cubic 11','Sarasa Mono SC',ui-monospace,'SFMono-Regular',Menlo,monospace`
		// 设计系统 P0：硬阴影收敛到命名常量，未来调风格只改一处
		// （星露谷风纪律：直角 / 2px ink 描边 / 硬阴影 / 无渐变缓动）。
		const SHADOW_POP = '3px 3px 0 rgba(62,42,20,.22)'
		const SHADOW_SM = '2px 2px 0 rgba(62,42,20,.25)'
		const BODY_FONT = `system-ui, 'PingFang SC', 'Microsoft YaHei', sans-serif`
		let pixelAppearance = readPixelAppearance()
		let pixelRevision = 0

		// 右键菜单八项（顺序即显示顺序）
		const MENU_ITEMS = ['聊天', '看档案', '看日记', '撤销记录', '换形象', '设置', '🔈 音量', '让它说说最近想起什么']

		// 模块级信号总线：右键菜单 → SettingsPanel 定位某个分组。
		// 二者都在同一个 client.js 模块里，共享这个单例即可互通，无需宿主导航 API。
		const uiBus = {
			listeners: new Set(),
			emit(payload) {
				for (const fn of this.listeners) {
					try { fn(payload) } catch { /* 单个订阅者的异常不阻断其他订阅者 */ }
				}
			},
			on(fn) {
				this.listeners.add(fn)
				return () => this.listeners.delete(fn)
			},
		}

		function apply(ctx) {
			const state = {
				snap: null,
				bubbleUntil: 0,
				pos: readPos(),
			}

			const subscribers = new Set()
			const notify = () => { for (const fn of subscribers) fn() }
			const subscribe = (fn) => { subscribers.add(fn); return () => subscribers.delete(fn) }

			async function poll() {
				try {
					const res = await fetch('/deskpet/state', { credentials: 'same-origin' })
					if (!res.ok) return
					const next = await res.json()
					const prevBubble = state.snap?.bubble?.at
					// A2：心情变化要在覆盖 snap 之前抓住上次的 mood。
					const prevMood = state.snap?.mood
					state.snap = next
					// TTS 开关存 state 级：聊天可能发生在第一次 poll 完成前，
					// 那时 snap 还是 null，从 snap 里读会漏念第一句。
					state.enableTTS = Boolean(next?.enableTTS)
					if (next?.bubble?.at && next.bubble.at !== prevBubble) {
						state.bubbleUntil = bubbleDeadline(next.bubble)
						// TTS：新气泡念一次。onSaid 即时回显时可能已经念过（同一个 at），
						// speak() 内部按 at 去重，这里不会重复念。
						speak(next.bubble.text, next.bubble.at, next.enableTTS)
						// A2：新气泡来了播一声 blip。
						playSfx('blip')
					}
					// A2：心情变化时播对应音效（happy/excited → coin，hurt/down → hurt）。
					if (next?.mood && next.mood !== prevMood) {
						if (next.mood === 'happy' || next.mood === 'excited') playSfx('coin')
						else if (next.mood === 'hurt' || next.mood === 'down') playSfx('hurt')
					}
					notify()
				} catch {
					// 宿主还没装配好 / 页面刚刷新：静默重试，绝不弹错误
				}
			}

			let timer = null
			if (typeof window !== 'undefined') {
				timer = window.setInterval(poll, POLL_MS)
				void poll()
				void refreshPixelAppearance().then(notify)
			}

			ctx.on?.('dispose', () => {
				if (timer) clearInterval(timer)
			})

			// 主挂载点：会话头部动作栏（有会话时一定存在）
			ctx.slots.inject('conversation.session.header.actions', () =>
				ctx.slots.register(
					{
						name: 'conversation.session.header.actions',
						id: 'deskpet',
						order: 900,
					},
					() => react.createElement(PetOverlay, { state, subscribe }),
				),
			)

			// 设置页：settings.section（list 槽、root scope）——设置界面左栏多一项。
			//
			// id 必须自取新值。槽文档原话是"reusing a shipped id puts you in THAT cell
			// and replaces it"，复用别人的 id 会把人家整页顶掉。
			ctx.slots.inject('settings.section', () =>
				ctx.slots.register(
					{
						name: 'settings.section',
						id: 'deskpet',
						order: 60,
						// label 写成 thunk：宿主每次投影都会重读，将来接上多语言时
						// 改语言不用重新注册。
						label: () => '桌宠',
					},
					() => react.createElement(SettingsPanel, {}),
				),
			)
		}

		/** 桌宠浮层。自己起 fixed 宿主层，不碰 document.body。 */
		function PetOverlay({ state, subscribe }) {
			const h = react.createElement
			const [, force] = react.useReducer((n) => n + 1, 0)
			// A6 对话输入框：点击立绘（不拖拽）弹出，再点收起。
			const [chatOpen, setChatOpen] = react.useState(false)
			// 音量面板：右键菜单「🔈 音量」打开，只控制 SFX。
			const [volumeOpen, setVolumeOpen] = react.useState(false)

			react.useEffect(() => subscribe(force), [])
			react.useEffect(() => {
				const t = setInterval(force, 1000) // 气泡到期需要一次重渲染
				return () => clearInterval(t)
			}, [])

			const snap = state.snap
			const showBubble = state.bubbleUntil > Date.now()
			const mood = snap?.mood ?? 'neutral'

			// A1：气泡可见时每 ~120ms 取一次表情叠层（t 随气泡年龄推进）。
			const overlay = useExpressionOverlay(mood, snap?.bubble?.text, snap?.bubble?.at, showBubble)

			// 点击 vs 拖拽：mousedown 记起点，位移超过 4px 才算拖拽；
			// 否则（原地抬起）当一次点击，切换输入框。这样"点一下聊天"和"拖着走"不打架。
			//
			// dragging / poke 是给像素小人用的两个信号：
			//   dragging=true → 播走路动作；poke 变化 → 播一下扑击动作。
			const [dragging, setDragging] = react.useState(false)
			const [poke, setPoke] = react.useState(0)
			const onMouseDown = (e) => {
				e.preventDefault()
				// A2：第一次真实手势到这里，解锁 AudioContext（自动播放策略）。
				unlockSfx()
				const startX = e.clientX
				const startY = e.clientY
				const base = { ...state.pos }
				let dragged = false
				const move = (ev) => {
					const dx = ev.clientX - startX
					const dy = ev.clientY - startY
					if (!dragged && Math.abs(dx) <= 4 && Math.abs(dy) <= 4) return
					if (!dragged) { dragged = true; setDragging(true) }
					state.pos = {
						right: base.right - dx,
						bottom: base.bottom - dy,
					}
					force()
				}
				const up = () => {
					window.removeEventListener('mousemove', move)
					window.removeEventListener('mouseup', up)
					setDragging(false)
					if (dragged) writePos(state.pos)
					else {
						// A2：戳一下桌宠播 click。
						playSfx('click')
						setPoke((n) => n + 1); setChatOpen((o) => !o)
					}
				}
				window.addEventListener('mousemove', move)
				window.addEventListener('mouseup', up)
			}

			// 右键快捷菜单：preventDefault 阻止原生菜单，开自绘菜单。
			// 菜单位置用 clientX/clientY 边界夹取，不超出视口。
			const [menu, setMenu] = react.useState(null)
			const onContextMenu = (e) => {
				e.preventDefault()
				const vw = window.innerWidth || 400
				const vh = window.innerHeight || 400
				const menuW = 190
				const menuH = MENU_ITEMS.length * 30 + 14
				setMenu({
					x: Math.max(4, Math.min(e.clientX, vw - menuW - 4)),
					y: Math.max(4, Math.min(e.clientY, vh - menuH - 4)),
				})
			}

			// Esc 关闭菜单
			react.useEffect(() => {
				if (!menu) return
				const onKey = (ev) => {
					if (ev.key === 'Escape') setMenu(null)
				}
				window.addEventListener('keydown', onKey)
				return () => window.removeEventListener('keydown', onKey)
			}, [menu])

			// 让它说说最近想起什么：POST /deskpet/reminisce/now，text 直接写进气泡，
			// 不调模型、不等 poll。
			const reminisce = async () => {
				setMenu(null)
				try {
					const r = await fetch('/deskpet/reminisce/now', { method: 'POST' })
					const body = await r.json()
					const text = body?.text
					if (text) {
						const at = Date.now()
						state.snap = { ...(state.snap ?? {}), bubble: { text: String(text), at } }
						state.bubbleUntil = at + BUBBLE_MS
						speak(String(text), at, state.enableTTS)
						force()
					}
				} catch { /* 回忆失败静默，不打断用户 */ }
			}

			const menuHandlers = {
				聊天: () => { setMenu(null); setChatOpen(true) },
				看档案: () => { setMenu(null); uiBus.emit({ type: 'open-panel', group: 'persona', panel: 'profile' }) },
				看日记: () => { setMenu(null); uiBus.emit({ type: 'open-panel', group: 'memory', panel: 'diary' }) },
				撤销记录: () => { setMenu(null); uiBus.emit({ type: 'open-panel', group: 'persona', panel: 'claims' }) },
				换形象: () => { setMenu(null); uiBus.emit({ type: 'open-panel', group: 'shape', panel: 'shape' }) },
				设置: () => { setMenu(null); uiBus.emit({ type: 'open-panel', panel: 'settings' }) },
				'🔈 音量': () => { setMenu(null); setVolumeOpen(true) },
				'让它说说最近想起什么': () => void reminisce(),
			}

			return h(
				'div',
				{
					style: {
						position: 'fixed',
						right: clamp(state.pos.right, 0, 400) + 'px',
						bottom: clamp(state.pos.bottom, 0, 400) + 'px',
						zIndex: 60,
						pointerEvents: 'none', // 只有立绘本体吃鼠标事件
						userSelect: 'none',
					},
					'aria-hidden': 'true', // 默认纯装饰：不进无障碍树、不被读屏念出来
				},
				// 常驻注入点：@font-face 是文档级规则，style 在 DOM 即全局生效（气泡/浮层/工作台）。
				// 不要只放进 WORKSHOP_CSS —— 那个 style 只在工作台打开时才渲染。
				h('style', null, FONT_FACES),
				showBubble && snap?.bubble
					? h(
							'div',
							{
								style: {
									// 星露谷对话框：奶油米底 + 深棕描边 + 像素字体
									pointerEvents: 'none',
									maxWidth: '220px',
									marginBottom: '10px',
									padding: '10px 12px',
									background: SV.cream,
									color: SV.ink,
									border: '2.5px solid ' + SV.ink,
									boxShadow: SHADOW_POP,
									fontFamily: PIXEL_FONT,
									fontSize: '13px',
									lineHeight: 1.6,
								},
							},
							snap.bubble.text,
						)
					: null,
				// A6：对话输入框。开在气泡同一列，跟着立绘走。
				chatOpen
					? h(ChatBox, {
							name: snap?.name ?? '桌宠',
							onClose: () => setChatOpen(false),
							// 后端 /say 已把回复 broadcast 成气泡，但 poll 最多要 4 秒才刷到；
							// 这里把 body.reply 直接塞进 state.snap.bubble 即时回显，不再等轮询。
							onSaid: (reply) => {
								if (reply != null) {
									const at = Date.now()
									state.snap = { ...(state.snap ?? {}), bubble: { text: String(reply), at } }
									state.bubbleUntil = at + BUBBLE_MS
									// TTS：即时回显时先念一次，poll 拿到同一条气泡时按 at 去重。
									speak(String(reply), at, state.enableTTS)
								}
								force()
							},
						})
					: null,
				// 桌宠只有像素小人这一种形态：上传真人照片生成像素画，或直接调肤色/发色/衣服。
				h(PixelPet, {
						skin: snap?.pixelSkin ?? '#f2c994',
						hair: snap?.pixelHair ?? '#6b4226',
						cloth: snap?.pixelCloth ?? SV.grass,
						size: 96,
						image: pixelAppearance?.image,
						clips: pixelAppearance?.clips,
						mood,
						dragging,
						poke,
						// 服务端下发的动作（'/deskpet/state' 的 action 字段）。
						// 这个字段可能还不存在 —— 缺失就按 null 传，播放器回落到情绪规则。
						action: snap?.action ?? null,
						// A1：气泡可见时随 t 推进的表情叠层（HTMLImageElement 或 null）。
						overlay,
						onMouseDown,
						onContextMenu,
						title: snap?.name ?? '桌宠',
					}),
				// 右键快捷菜单：fixed 浮动，点菜单外 backdrop 关闭
				menu
					? h('div', {
							key: 'context-menu',
							onClick: (e) => { e.stopPropagation(); setMenu(null) },
							style: {
								position: 'fixed',
								left: menu.x + 'px',
								top: menu.y + 'px',
								zIndex: 200,
								pointerEvents: 'auto',
								background: SV.paper,
								color: SV.ink,
								border: '2px solid ' + SV.ink,
								boxShadow: SHADOW_POP,
								fontFamily: PIXEL_FONT,
								fontSize: '13px',
								padding: '6px 0',
								borderRadius: 0, // 星露谷纪律：直角，无圆角
								minWidth: '180px',
							},
						},
						MENU_ITEMS.map((label) =>
							h('div', {
								key: label,
								onClick: (e) => { e.stopPropagation(); menuHandlers[label]?.() },
								style: {
									padding: '6px 14px',
									cursor: 'pointer',
									whiteSpace: 'nowrap',
								},
							}, label),
						),
					)
					: null,
				// 音量面板：zIndex 250 高于右键菜单 200，贴着桌宠定位。
				volumeOpen
					? h(SfxVolumePanel, { onClose: () => setVolumeOpen(false), pos: state.pos })
					: null,
			)
		}

		/**
		 * 小音效（SFX）音量面板。星露谷木框风格，贴着桌宠浮层显示。
		 * 只控制 SFX，与 TTS 朗读无关。自身订阅 sfxListeners，拖动滑块/切换静音实时重渲染。
		 */
		function SfxVolumePanel({ onClose, pos }) {
			const h = react.createElement
			const anchor = pos ?? { right: 24, bottom: 120 }
			const [, setTick] = react.useState(0)
			react.useEffect(() => {
				const bump = () => setTick((t) => t + 1)
				sfxListeners.add(bump)
				return () => sfxListeners.delete(bump)
			}, [])
			const vol = getSfxVolume()
			const muted = getSfxMuted()
			const pct = Math.round(vol * 100)
			const btn = {
				fontSize: 13,
				padding: '6px 14px',
				borderRadius: 0,
				border: '2px solid ' + SV.ink,
				background: SV.paper,
				color: SV.ink,
				cursor: 'pointer',
				fontFamily: PIXEL_FONT,
				boxShadow: SHADOW_SM,
			}
			return h(
				'div',
				{
					key: 'sfx-volume-panel',
					style: {
						position: 'fixed',
						right: clamp(anchor.right, 0, 400) + 'px',
						bottom: clamp(anchor.bottom + 120, 0, 500) + 'px',
						zIndex: 250,
						pointerEvents: 'auto',
						width: '240px',
						padding: '12px 14px',
						background: SV.cream,
						color: SV.ink,
						border: '2px solid ' + SV.ink,
						outline: '2px solid ' + SV.outer,
						boxShadow: SHADOW_POP,
						borderRadius: 0,
						fontFamily: PIXEL_FONT,
						fontSize: '13px',
					},
				},
				h('div', { style: { fontWeight: 700, marginBottom: 10 } }, '音量'),
				h('input', {
					type: 'range',
					min: '0',
					max: '100',
					step: '1',
					value: pct,
					onChange: (e) => setSfxVolume(Number(e.target.value) / 100),
					style: { width: '100%', accentColor: SV.wood },
				}),
				h('div', { style: { marginTop: 6, color: SV.muted } }, pct + '%'),
				h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 } },
					h('input', {
						type: 'checkbox',
						checked: muted,
						onChange: (e) => setSfxMuted(e.target.checked),
					}),
					'静音'),
				h('div', { style: { display: 'flex', gap: 8, marginTop: 12 } },
					h('button', {
						style: btn,
						onClick: () => { unlockSfx(); playSfx('blip') },
					}, '试听'),
					h('button', { style: btn, onClick: onClose }, '关闭')),
			)
		}

		/**
		 * A6 对话输入框。挂在浮层内部，跟着桌宠位置走，不碰 document.body。
		 *
		 * 提交走 POST /deskpet/say —— 后端那条路径已经改成"落记忆/情绪 → 生成回复 → 气泡"。
		 * 用户说一句，桌宠的回复会以气泡形式出现（poll 4 秒内刷到）。
		 */
		function ChatBox({ name, onClose, onSaid }) {
			const h = react.createElement
			const [text, setText] = react.useState('')
			const [busy, setBusy] = react.useState(false)
			const [error, setError] = react.useState(null)
			const [voiceState, setVoiceState] = react.useState('idle')
			const [elapsed, setElapsed] = react.useState(0)
			const inputRef = react.useRef(null)
			const recRef = react.useRef(null)
			const listening = voiceState === 'listening'
			const starting = voiceState === 'starting'
			const stopping = voiceState === 'stopping'
			// 支持性只在首帧判断一次：构造识别器纯属探测，反复构造没有意义。
			const [sttSupported] = react.useState(() => createRecognizer() !== null)

			react.useEffect(() => { inputRef.current?.focus?.() }, [])
			// 面板可能被父级随时关掉；不 stop 的话浏览器会继续占着麦克风。
			react.useEffect(() => () => recRef.current?.cancel(), [])
			react.useEffect(() => {
				if (!listening) return
				const startedAt = Date.now()
				const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000)
				return () => clearInterval(timer)
			}, [listening])

			// 麦克风只把识别结果写进输入框，**不自动发送**：语音识别错字很常见，
			// 直接发出去往往是一句没法撤回的怪话，让人先看一眼再点发送。
			const toggleListening = () => {
				if (stopping) return
				if (recRef.current) {
					setVoiceState('stopping')
					recRef.current?.stop?.()
					return
				}
				const rec = createRecognizer()
				recRef.current = rec
				if (!rec) {
					setError('当前环境不支持语音输入')
					return
				}
				setError(null)
				setElapsed(0)
				setVoiceState('starting')
				rec.start({
					onText: (t) => setText((prev) => (prev ? prev + ' ' + t : t)),
					onState: (state, detail) => {
						if (recRef.current !== rec) return
						if (state === 'listening') {
							setVoiceState((previous) => previous === 'starting' ? 'listening' : previous)
							return
						}
						recRef.current = null
						setVoiceState('idle')
						if (state === 'error') {
							const inElectron = typeof window !== 'undefined' && !!window.__DESKPET__
							const messages = {
								// Electron 31 不带 Chromium Web Speech 后端：webkitSpeechRecognition 是桩，
								// .start() 必回 not-allowed，与用户是否授权麦克风无关。别再让用户去查权限。
								'not-allowed': inElectron
									? '当前环境没有内置语音识别服务，请改用键盘输入。'
									: '无法使用麦克风，请检查权限后重试。',
								'service-not-allowed': inElectron
									? '当前环境没有内置语音识别服务，请改用键盘输入。'
									: '当前环境无法使用语音识别服务，可以继续打字。',
								'audio-capture': '没有找到可用的麦克风。',
								network: '语音识别服务连接失败，可以重试或继续打字。',
							}
							setError(messages[detail] ?? detail ?? '语音识别失败')
						}
					},
				})
			}

			const submit = () => {
				const line = text.trim()
				if (!line || busy || recRef.current) return
				setBusy(true)
				setError(null)
				fetch('/deskpet/say', {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ text: line }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status !== 200 || !body?.ok) {
							const detail = Array.isArray(body?.errors)
								? body.errors.join('；')
								: (body?.message ?? '发送失败，请重试。')
							setError(detail)
							return
						}
						setText((current) => current === text ? '' : current)
						setError(null)
						onSaid?.(body.reply ?? null)
					})
					.catch((e) => setError(String(e?.message ?? e) || '发送失败，请重试。'))
					.finally(() => setBusy(false))
			}

			return h('div', {
				style: {
					pointerEvents: 'auto',
					marginBottom: '8px',
					width: '240px',
					padding: '10px',
					background: SV.cream,
					color: SV.ink,
					border: '2.5px solid ' + SV.ink,
					boxShadow: SHADOW_POP,
					fontFamily: PIXEL_FONT,
					display: 'flex',
					flexDirection: 'column',
					gap: '8px',
				},
			},
				h('div', {
					style: { fontSize: '12px', opacity: 0.85, display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
				},
					h('span', null, `跟 ${name} 说话`),
					h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
						h('button', {
							onClick: toggleListening,
							disabled: !sttSupported || stopping,
							'aria-pressed': starting || listening,
							title: sttSupported
								? (starting || listening ? '停止语音输入' : '语音输入')
								: '当前环境不支持语音输入',
							style: {
								...styles.btn, padding: '0 7px', fontSize: '13px',
								border: '2px solid ' + SV.ink,
								background: listening ? SV.grass : SV.paper,
								color: SV.ink, borderRadius: 0,
								opacity: sttSupported ? 1 : 0.45,
								cursor: sttSupported ? 'pointer' : 'default',
							},
						}, stopping ? '正在转写' : starting || listening ? '结束录音' : '开始录音'),
						h('button', {
							onClick: onClose,
							style: {
								...styles.btn, padding: '0 7px', fontSize: '13px',
								border: '2px solid ' + SV.ink, background: SV.paper, color: SV.ink, borderRadius: 0,
							},
						}, '×'))),
				h('input', {
					ref: inputRef,
					type: 'text',
					value: text,
					placeholder: '说点什么…',
					style: {
						...styles.input, minWidth: 0, width: '100%',
						background: SV.paper, color: SV.ink,
						border: '2px solid ' + SV.ink, borderRadius: 0, fontFamily: PIXEL_FONT,
					},
					onChange: (e) => setText(e.target.value),
					onKeyDown: (e) => {
						if (e.key === 'Enter') submit()
						if (e.key === 'Escape') onClose()
					},
				}),
				h('button', {
					onClick: submit,
					disabled: busy || starting || listening || stopping,
					style: {
						alignSelf: 'flex-end',
						padding: '5px 18px',
						fontFamily: PIXEL_FONT, fontSize: '13px',
						background: busy ? '#a8a080' : SV.grass,
						color: SV.ink,
						border: '2.5px solid ' + SV.ink,
						borderRadius: 0,
						cursor: busy ? 'default' : 'pointer',
						boxShadow: SHADOW_SM,
					},
				}, busy ? '…' : '发送'),
				starting ? h('div', { role: 'status', style: { fontSize: '12px' } }, '正在开启麦克风…') : null,
				listening ? h('div', { style: { fontSize: '12px' } },
					h('span', { role: 'status' }, '正在录音'), ' · ',
					Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0')) : null,
				error ? h('div', { role: 'alert', style: { fontSize: '12px', color: '#a33', lineHeight: 1.5 } }, error) : null,
			)
		}

		/**
		 * 星露谷像素小人（A3 形态的默认呈现）。
		 *
		 * 32×32 是素材本体的分辨率，这里画一个 16×16 的默认小人放大，
		 * 与 assets/pixelpack 同一套"色块 + 深棕描边"语言。颜色可参数化，
		 * 将来接上 /deskpet/portrait 的组装结果就是同一个 slot。
		 *
		 * 诚实的局限：16×16 的脸只有几格，**不承载表情**（眨眼/口型都放不下），
		 * 所以桌宠只保留像素这一种形态，表情靠动作帧（clips）来带。
		 *
		 * 有动作帧（clips）时交给 PixelSprite 播动画；没有就退回静态图，
		 * 旧宿主/旧存档一律走这条路。
		 */
		function PixelPet(props) {
			if (props.clips && Object.keys(props.clips).length) {
				return react.createElement(PixelSprite, props)
			}
			const { skin, hair, cloth, size, onMouseDown, onContextMenu, title, image } = props
			if (isPngDataUrl(image)) {
				return react.createElement('img', {
					src: image, draggable: false, alt: title ?? '桌宠', title, onMouseDown, onContextMenu,
					width: size, height: size,
					style: { display: 'block', pointerEvents: 'auto', cursor: 'grab', objectFit: 'contain', imageRendering: 'pixelated' },
				})
			}
			const h = react.createElement
			// 16×16 像素图：. 透明  H 头发  S 皮肤  C 衣服  E 眼睛/嘴（墨色）
			const SPRITE = [
				'....HHHHHHHH....',
				'...HHHHHHHHHH...',
				'..HHHHHHHHHHHH..',
				'..HHHHHHHHHHHH..',
				'..HSSSSSSSSSSH..',
				'..SSSSSSSSSSSS..',
				'..SSEEESSSEEESS..',
				'..SSEEESSSEEESS..',
				'..SSSSSSSSSSSS..',
				'...SSSEEEESSS...',
				'....SSSSSSSS....',
				'.....SSSSSS.....',
				'.....CCCCCC.....',
				'....CCCCCCCC....',
				'...CCCCCCCCCC...',
				'..CCCCCCCCCCCC..',
			]
			const color = {
				H: hair, S: skin, C: cloth, E: SV.ink,
			}
			const cell = Math.round(size / 16)
			const rects = []
			SPRITE.forEach((row, y) => {
				for (let x = 0; x < row.length; x++) {
					const c = row[x]
					if (c === '.') continue
					rects.push(h('rect', {
						key: `${x}-${y}`,
						x: x * cell, y: y * cell, width: cell, height: cell,
						fill: color[c] ?? SV.ink,
					}))
				}
			})
			return h('svg', {
				width: size, height: size, viewBox: `0 0 ${size} ${size}`,
				onMouseDown, onContextMenu, title,
				style: {
					pointerEvents: 'auto', cursor: 'grab',
					filter: 'drop-shadow(0 4px 10px rgba(0,0,0,.28))',
				},
			}, rects)
		}

		/**
		 * 会动的像素小人：把服务端拼好的多帧精灵播成动画。
		 *
		 * 帧从哪来（不是抄 GitHub 的播放器）：
		 *   素材包 JaiGod/rpg-pixel-pack（CC0）的精灵表是「6 列 × 18 行」，
		 *   行=动作（idle/walk/run/attack/hurt/death），列=帧；
		 *   服务端 src/core/portrait.js 的 assembleClips 按 characters.json
		 *   里写明的行号/帧数/fps/loop 把每帧切好、叠好层、上好色、编成 PNG，
		 *   顺带算出"眨眼时该贴哪几个色块"。前端只负责播。
		 *   （GitHub 上 sprite-player 类项目都是"整张表 + 帧配置"的 web component，
		 *   形态对不上，拖进来反而更重——详见 docs/像素动作-实现说明.md。）
		 *
		 * 情绪 → 动作：
		 *   常态 idle_down；被拖着走时 walk_down；受伤/低落 hurt_down；
		 *   兴奋 walk_down；被点一下 attack_down（一次性，播完回常态）。
		 *
		 * action（服务端下发，可为 null）：**优先级高于情绪**。
		 *   先试 '<action>_down'（'walk' → 'walk_down'），再试 '<action>' 本身
		 *   （万一帧组就叫这个名字）。两个都找不到就安静回落回情绪规则 ——
		 *   action 缺失或写错时绝不能让桌宠变成"什么都不画"。
		 *
		 * 眨眼：每 3~7 秒眨一次，130ms。眨眼不是另画一帧（那要重出一整套动作），
		 *   而是往当前帧上贴两块：肤色盖住瞳孔 + 一条墨线当闭着的眼皮。
		 */
		function PixelSprite({ clips, size = 96, mood = 'neutral', dragging = false, poke = 0, action = null, overlay = null, title, onMouseDown, onContextMenu }) {
			const h = react.createElement
			const canvasRef = react.useRef(null)
			// 循环里读的是"当前值"：mood 每几秒变一次、dragging 跟着鼠标变、
			// action 由服务端 /deskpet/state 下发（可能几秒后才来），
			// overlay 是气泡表情叠层（可能异步加载完才到位），
			// 放进闭包就等于把这些值冻结在 effect 建立的那一刻（这里也踩过同样的坑）。
			const live = react.useRef({ mood, dragging, poke, action, overlay })
			live.current = { mood, dragging, poke, action, overlay }
			const st = react.useRef({
				images: new Map(), clip: '', frame: 0, acc: 0, last: 0,
				oneShot: null, oneShotUntil: 0, poke: 0, nextBlink: 0, blinkUntil: 0,
				// B 档拟人小动作（不做视线追踪，绝不读鼠标位置）：
				//   lastIdleStartedAt  最近一次进入平静 idle 的时刻——用来数"发呆多久"；
				//   stretchAt / stretchUntil / nextStretchAt  罕见耸肩的触发点与冷却；
				//   breathingY          当前呼吸偏移（0 或 1，整数像素）。
				lastIdleStartedAt: 0, stretchAt: 0, stretchUntil: 0, nextStretchAt: 0, breathingY: 0,
			})

			// 预载所有帧（dataURL → Image）。没加载完之前那一格先空着，等下一帧再画。
			react.useEffect(() => {
				const s = st.current
				s.images.clear()
				let alive = true
				for (const [name, clip] of Object.entries(clips || {})) {
					;(clip.frames || []).forEach((src, i) => {
						const img = new Image()
						img.onload = () => { if (alive) s.images.set(name + '#' + i, img) }
						img.src = 'data:image/png;base64,' + src
					})
				}
				return () => { alive = false; s.images.clear() }
			}, [clips])

			react.useEffect(() => {
				const s = st.current
				let cancel = null
				const tick = (now) => {
					cancel = scheduleFrame(tick)
					drawPixelFrame(now)
				}
				cancel = scheduleFrame(tick)
				return () => { if (cancel) cancel() }

				function drawPixelFrame(now) {
					const canvas = canvasRef.current
					if (!canvas) return
					const ctx = canvas.getContext('2d')
					if (!ctx) return
					const s2 = st.current
					const l = live.current
					const all = clips || {}

					// 点一下 → 播一次 attack_down（播完自动回常态）
					if (l.poke !== s2.poke) {
						s2.poke = l.poke
						if (all.attack_down) { s2.oneShot = 'attack_down'; s2.oneShotUntil = now + 400 }
					}

					const want = pickPixelClip(all, l, s2, now)
					if (want !== s2.clip) { s2.clip = want; s2.frame = 0; s2.acc = 0 }
					const clip = all[s2.clip]
					if (!clip || !clip.frames || !clip.frames.length) return

					// 推进帧
					if (!s2.last) s2.last = now
					const dt = Math.min(now - s2.last, 250)
					s2.last = now
					s2.acc += dt
					const step = 1000 / (clip.fps || 6)
					while (s2.acc >= step) {
						s2.acc -= step
						if (s2.frame + 1 < clip.frames.length) s2.frame++
						else if (clip.loop) s2.frame = 0
						else {
							// 一次性动作播完：停在最后一帧一小会儿，然后回常态
							if (s2.oneShot === s2.clip) s2.oneShotUntil = now + 220
						}
					}

					const img = s2.images.get(s2.clip + '#' + s2.frame)
					if (!img) return
					ctx.clearRect(0, 0, 32, 32)
					ctx.imageSmoothingEnabled = false

					// B 档：呼吸 + 发呆耸肩，都是整只精灵的整数像素竖直位移。
					// 只在平静 idle 生效，走路 / 一次性动作一律不偏移。
					let dy = 0
					try {
						dy = pixelIdleOffset(s2, l, now, s2.clip) + pixelStretchOffset(s2, l, now, s2.clip)
					} catch (_) {
						dy = 0
					}
					ctx.drawImage(img, 0, dy, 32, 32)

					// 眨眼：到点了就在当前帧上贴色块（眨眼色块跟随身体一起偏移）
					if (!s2.nextBlink) s2.nextBlink = now + 2200 + Math.random() * 3600
					if (now >= s2.nextBlink && !s2.blinkUntil) {
						s2.blinkUntil = now + 130
						s2.nextBlink = now + 2600 + Math.random() * 4200
					}
					if (now < s2.blinkUntil) {
						const patches = (clip.blink && clip.blink[s2.frame]) || []
						for (const p of patches) {
							if (!p || !Array.isArray(p.color)) continue
							ctx.fillStyle = 'rgb(' + p.color.join(',') + ')'
							ctx.fillRect(p.x, p.y + dy, p.w, p.h)
						}
					}

					// B 档：困倦时右上角画 Zzz（1px 墨色小 Z，依次冒出）。
					// 与底帧同画布坐标，不跟呼吸位移；别的情绪一点都不画。
					drawPixelZzz(ctx, l, now)

					// A1：气泡表情叠层画在底帧和眨眼之上。透明区域不会盖住身体。
					// 加载失败 / 服务端没接上就跳过，绝不让底帧渲染崩掉。
					try {
						const ov = l.overlay
						if (ov && ov.complete && ov.naturalWidth) {
							ctx.imageSmoothingEnabled = false
							ctx.drawImage(ov, 0, 0, 32, 32)
						}
					} catch (_) {
						/* 坏图 / 没加载完：忽略，继续画底帧 */
					}
				}
			}, [clips])

			return h('canvas', {
				ref: canvasRef, width: 32, height: 32,
				title,
				onMouseDown, onContextMenu,
				style: {
					width: size + 'px', height: size + 'px',
					display: 'block', pointerEvents: 'auto', cursor: 'grab',
					imageRendering: 'pixelated',
					filter: 'drop-shadow(0 4px 10px rgba(0,0,0,.28))',
				},
			})
		}

		/**
		 * B 档拟人小动作——都是**程序化**的，不依赖新帧、不读鼠标位置。
		 *
		 * 1) 呼吸：只有平静 idle（无服务端 action、没被拖、没在播一次性动作）
		 *    才做。sin 周期 3.2s，偏移 0..1px（整数像素），像慢慢起伏的胸口。
		 *    任何非 idle 状态一来就归零，绝不让走路/一次性动作错位。
		 * 2) 耸肩（stretch）：发呆够久（>=45s）才来一次，整只精灵上移 1px、
		 *    约 600ms 后落回；之后至少冷却 60s。用位移而不是新画手脚，
		 *    是因为底帧身体几何我们看不见——贴图补丁很容易盖脸/错位，
		 *    1px 位移是跟呼吸同款的安全整数变换，像素风也不违和。
		 * 3) Zzz：tired 情绪或 sleep/tired 动作才画，右上角 3×3 的小 Z，
		 *    依次淡入（按像素显隐，不用透明度），周期 ~2.5s，绝不盖脸。
		 *
		 * 三段全是算术 + fillRect，包在 try/catch 之外也不会让底帧崩掉：
		 * 每个 helper 自己 return 正常值，坏输入最多让效果不出现。
		 */

		// 呼吸 / 耸肩共用的竖直偏移：返回整数 0..1（耸肩时 0..-1）。
		// 只有 calm idle 才允许呼吸；耸肩是一次性短位移，独立于 idle 判定。
		function pixelIdleOffset(s, l, now, clip) {
			let y = 0
			const act = typeof l?.action === 'string' ? l.action.trim() : ''
			const calmIdle = clip === 'idle_down' && !act && !l?.dragging &&
				!(s.oneShot && now < s.oneShotUntil)
			try {
				if (calmIdle) {
					// 3.2s 一个周期；sin → [0,1]，四舍五入到整像素（0 或 1）。
					const wave = (Math.sin((now / 3200) * Math.PI * 2) + 1) / 2
					y = wave >= 0.5 ? 1 : 0
				}
			} catch (_) {
				y = 0
			}
			s.breathingY = y
			return y
		}

		// 发呆耸肩：返回本次要叠加的额外竖直偏移（0 或 -1）。
		// 只在平静 idle、且距上次交互/动作变更 >= 45s 时触发一次，
		// 持续 ~600ms，之后冷却 >= 60s。任何非 idle 立刻清零。
		function pixelStretchOffset(s, l, now, clip) {
			const act = typeof l?.action === 'string' ? l.action.trim() : ''
			const calmIdle = clip === 'idle_down' && !act && !l?.dragging &&
				!(s.oneShot && now < s.oneShotUntil)
			try {
				if (!calmIdle) {
					// 非 idle：结束任何进行中的耸肩，重新开始计发呆时间。
					s.stretchUntil = 0
					s.lastIdleStartedAt = now
					return 0
				}
				if (!s.lastIdleStartedAt) s.lastIdleStartedAt = now
				// poke 变化意味着"刚互动过"：重新计发呆时间。
				if (s.poke !== l?.poke) s.lastIdleStartedAt = now
				if (s.stretchUntil && now < s.stretchUntil) return -1
				if (s.stretchUntil && now >= s.stretchUntil) s.stretchUntil = 0
				if (!s.nextStretchAt) s.nextStretchAt = now + 45000
				if (now >= s.nextStretchAt && now - s.lastIdleStartedAt >= 45000) {
					s.stretchUntil = now + 600
					s.stretchAt = now
					s.nextStretchAt = now + 60000
					return -1
				}
			} catch (_) {
				return 0
			}
			return 0
		}

		// Zzz：3×3 像素 Z，按顺序出现（第 0/1/2 个），周期 2.5s。
		// 只在 tired 情绪 / sleep、tired 动作下画；别的 mood 一点都不画。
		function drawPixelZzz(ctx, l, now) {
			const mood = l?.mood
			const act = typeof l?.action === 'string' ? l.action.trim().toLowerCase() : ''
			const sleeping = mood === 'tired' || act === 'sleep' || act === 'tired'
			if (!sleeping) return
			try {
				ctx.fillStyle = 'rgb(62,42,20)' // SV.ink 的 rgb 写法，1px 墨色
				// Z 的像素模板：顶横 3px、斜线、底横 3px，围在 3×3 格里。
				const glyphs = [
					{ ox: 21, oy: 3, w: 2 },  // 小 Z
					{ ox: 25, oy: 5, w: 2 },  // 中 Z
					{ ox: 29, oy: 7, w: 2 },  // 大 Z（右下，不盖脸）
				]
				const phase = ((now % 2500) / 2500) * glyphs.length // 0..3
				for (let i = 0; i < glyphs.length; i++) {
					// 每个 Z 在自己那 1/3 周期里显示，其余时间隐藏 → "依次冒出"。
					if (phase < i || phase >= i + 1) continue
					const g = glyphs[i]
					ctx.fillRect(g.ox, g.oy, g.w, 1)             // 顶横
					ctx.fillRect(g.ox + g.w - 1, g.oy + 1, 1, 1) // 斜线中段
					ctx.fillRect(g.ox, g.oy + 2, g.w, 1)         // 底横
				}
			} catch (_) {
				/* 坏 ctx / 坏数值：Zzz 不出现，底帧照常 */
			}
		}

		/**
		 * 帧组存在吗？
		 * 用 hasOwnProperty 而不是直接 all[name]：all 是普通对象，
		 * all['toString'] / all['constructor'] 会撞上原型链上的东西，
		 * 结果就是"选了一个不存在的帧组"，桌宠直接不画了。
		 */
		function hasPixelClip(all, name) {
			return Boolean(name) && Object.prototype.hasOwnProperty.call(all || {}, name)
		}

		/**
		 * 选当前该播哪一组动作。
		 *
		 * 顺序：一次性动作（被点一下的 attack_down）→ 服务端下发的 action → 情绪规则。
		 *
		 * action 优先于情绪：'walk' → 'walk_down'，'wave' → 'wave_down'；
		 * 帧组就叫 'wave'（没有 _down 后缀）也认。**找不到就安静回落**回情绪规则 ——
		 * action 缺失、写错、帧组还没生成，都不该让桌宠变成"什么都不画"。
		 *
		 * 任何分支都不返回空名字：空名字 = 画布上一帧都不画 = 桌宠凭空消失。
		 */
		function pickPixelClip(all, live, s, now) {
			if (s.oneShot && now < s.oneShotUntil && hasPixelClip(all, s.oneShot)) return s.oneShot
			const act = typeof live?.action === 'string' ? live.action.trim() : ''
			if (act) {
				if (hasPixelClip(all, act + '_down')) return act + '_down'
				if (hasPixelClip(all, act)) return act
			}
			if (live.dragging && hasPixelClip(all, 'walk_down')) return 'walk_down'
			if ((live.mood === 'hurt' || live.mood === 'down') && hasPixelClip(all, 'hurt_down')) return 'hurt_down'
			if (live.mood === 'excited' && hasPixelClip(all, 'walk_down')) return 'walk_down'
			if (hasPixelClip(all, 'idle_down')) return 'idle_down'
			return Object.keys(all || {})[0] || 'idle_down'
		}

		/**
		 * 排下一帧。没有 requestAnimationFrame 的环境（测试、部分内嵌浏览器）
		 * 退化成 16ms 定时器——动画慢一点也比不动画强。
		 */
		function scheduleFrame(fn) {
			if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
				const id = window.requestAnimationFrame(fn)
				return () => window.cancelAnimationFrame(id)
			}
			const id = setTimeout(() => fn(Date.now()), 16)
			return () => clearTimeout(id)
		}

		// ═══════════════════════════════════════════════════════════
		// 设置页
		// ═══════════════════════════════════════════════════════════
		//
		// 设计取舍：**整页只有一次 fetch，一次保存**。
		// 不做"每改一个 input 就存一次"——那会在用户还没想清楚时反复写盘，
		// 且中途非法值（比如把数字清空）会把上一次的好配置冲掉。
		//
		// 字段结构与分组由宿主下发（GET /deskpet/settings 的 view 字段），
		// 前端不硬编码字段名。这样以后加一个配置项只改宿主侧一处。
		/**
		 * 长文本导入：从微信等软件复制聊天记录，一次性灌进人物档案。
		 *
		 * 和 ChatBox 的分工（用户 m05899 定的）：
		 *   ChatBox  = 日常零碎信息，一句话一句，走 /say；
		 *   ImportPanel = 大批量资料，贴长文本或拖文件，走 /import。
		 * 后端已做完全部解析（认 5 种格式、按 target 分清谁说的、按字段信任度合并），
		 * 这里只负责"贴/拖 + 提交 + 把提取结果摆给人看"。不直连 HTTP 给终端用户用。
		 */
		function ImportPanel() {
			const h = react.createElement
			const [text, setText] = react.useState('')
			const [target, setTarget] = react.useState('')
			const [filename, setFilename] = react.useState('')
			const [dragging, setDragging] = react.useState(false)
			const [busy, setBusy] = react.useState(false)
			const [result, setResult] = react.useState(null)
			const [error, setError] = react.useState(null)

			const readFile = async (file) => {
				if (!file) return
				try {
					if (file.size != null && file.size > 20 * 1024 * 1024) {
						setError('文件太大（上限 20MB），请换成更小的导出文件。')
						return
					}
					const content = typeof file.text === 'function' ? await file.text() : String(file)
					setText(content)
					setFilename(file?.name ?? '')
					setError(null)
				} catch (e) {
					setError('读文件失败：' + String(e?.message ?? e))
				}
			}

			const submit = () => {
				const raw = String(text ?? '').trim()
				const who = String(target ?? '').trim()
				if (!raw) { setError('先把聊天记录贴进来，或拖一个文件进来。'); return }
				if (!who) { setError('填一下 ta 在这份记录里叫什么——不告诉我是谁，就没法把两个人分开。'); return }
				setBusy(true)
				setError(null)
				setResult(null)
				fetch('/deskpet/import', {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ text: raw, target: who, filename: String(filename ?? '') }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status !== 200 || !body?.ok) {
							const detail = Array.isArray(body?.errors)
								? body.errors.join('；')
								: (body?.message ?? '导入失败')
							setError(detail)
							return
						}
						setResult(body)
					})
					.catch((e) => setError(String(e?.message ?? e)))
					.finally(() => setBusy(false))
			}

			const stats = result?.stats

			// 后端 /import 返回的 applied/skipped 是「真的写进/没写进档案」的字段清单。
			// field 是点号路径（identity.name / voice.catchphrases / …），这里换成中文名给人看。
			// 只认这几个后端真的会产出的字段；未知字段回退成原路径，不吞信息。
			const FIELD_LABEL = {
				'identity.name': '名字',
				'voice.catchphrases': '口头禅',
				'voice.samples': '说话样本',
				'voice.sentenceLength': '说话长度',
				'voice.punctuation': '标点习惯',
				'voice.emoji': 'emoji 习惯',
				'relationship.rhythm.activeHours': '活跃时段',
			}
			const labelOfField = (field) => FIELD_LABEL[field] ?? field
			const appliedLabels = (result?.applied ?? []).map((item) => labelOfField(item?.field)).filter(Boolean)
			const skippedLabels = (result?.skipped ?? []).map((item) => labelOfField(item?.field)).filter(Boolean)

			// 兼容旧后端：没有 applied/skipped 时退化为按 stats 推断（阈值只用于预览，不作写入结论）。
			const legacyWritten = [
				`名字「${String(target ?? '').trim()}」`,
				stats?.catchphrases?.length ? `口头禅 ${stats.catchphrases.length} 个` : null,
				stats?.samples?.length ? `说话样本 ${stats.samples.length} 条` : null,
				stats?.rhythm?.activeHours ? '活跃时段' : null,
				stats?.voice?.count >= 20 ? '说话长度 / 标点 / emoji 习惯' : null,
			].filter(Boolean)
			const hasAppliedMeta = Array.isArray(result?.applied) || Array.isArray(result?.skipped)
			const writtenLabels = hasAppliedMeta
				? (appliedLabels.length ? appliedLabels : (result?.applied?.length === 0 ? [] : legacyWritten))
				: legacyWritten

			return h('div', { className: 'deskpet-workbench-card', style: styles.importBox },
				h('div', { style: styles.groupLabel }, '从聊天记录导入'),
				h('div', { style: styles.groupHint },
					'从微信等软件复制一段聊天记录贴进来，或把导出的 .txt/.csv/.html/.json 拖进来。导入会更新上面这份人物档案；ta 的名字必须填，不然分不清哪句是 ta 说的。'),
				h('div', {
					style: { ...styles.dropZone, ...(dragging ? styles.dropZoneActive : {}) },
					onDragOver: (e) => { e.preventDefault(); setDragging(true) },
					onDragLeave: () => setDragging(false),
					onDrop: (e) => {
						e?.preventDefault?.()
						setDragging(false)
						void readFile(e?.dataTransfer?.files?.[0])
					},
				}, filename ? `已选文件：${filename}（再拖一个可替换）` : '把导出的记录文件拖到这里'),
				h('textarea', {
					style: { ...styles.importTextarea, marginTop: 8 },
					value: text,
					rows: 7,
					placeholder: '在这儿粘贴聊天记录…\n\n认「小林 20:30」换行「内容」，也认「小林：内容」逐行格式。',
					onChange: (e) => setText(e.target.value),
				}),
				h('div', { style: { ...styles.field, marginTop: 6 } },
					h('input', {
						style: styles.input,
						value: target,
						placeholder: 'ta 在记录里叫什么（如：小林）',
						onChange: (e) => setTarget(e.target.value),
					}),
					h('button', {
						style: { ...styles.btn, ...styles.btnPrimary },
						disabled: busy || !text.trim() || !target.trim(),
						onClick: submit,
					}, busy ? '导入中…' : '导入到档案')),
				error ? h('div', { style: styles.error }, error) : null,
				result ? h('div', { style: styles.importPreview },
					h('div', { style: styles.groupLabel }, '这段记录里认出来的：'),
					h('div', { style: styles.previewRow },
						`共 ${result.total ?? 0} 条，其中 ta 说的 ${result.theirs ?? 0} 条、你的 ${result.mine ?? 0} 条。`),
					stats?.catchphrases?.length ? h('div', { style: styles.previewRow },
						'口头禅：', ...stats.catchphrases.map((w, i) => h('span', { key: i, style: styles.previewTag }, w))) : null,
					stats?.rhythm?.activeHours ? h('div', { style: styles.previewRow }, '活跃时段：' + stats.rhythm.activeHours) : null,
					stats?.samples?.length ? h('div', { style: styles.previewRow },
						'说话样本：', ...stats.samples.slice(0, 3).map((s, i) => h('div', { key: i, style: styles.previewRow }, '「' + s + '」'))) : null,
					writtenLabels.length
						? h('div', { style: { ...styles.previewRow, color: '#3f6b12', fontWeight: 'bold', marginTop: 8 } },
							'✓ 已写入人物档案：' + writtenLabels.join('、'))
						: null,
					skippedLabels.length
						? h('div', { style: { ...styles.previewRow, color: SV.muted } },
							`${skippedLabels.length} 项因档案里已有更可信的值而保留原样：${skippedLabels.join('、')}`)
						: null
				) : null
			)
		}

		/**
		 * 撤销面板（ClaimsPanel）：把桌宠"自己记下的东西"摊给人看，逐条留 / 撤。
		 *
		 * 后端三条路由早就备好了（/claims /claims/drop /claims/keep），
		 * 但前端一次都没接过——用户看不见，这套"可纠正的记忆"就等于不存在。
		 *
		 * 契约（index.js @1639-1695）：
		 *   GET  /claims            → { claims:[{id,path,value,text,origin,at,state,label}], pending }
		 *   POST /claims/drop|keep  → { ok, removed, reason, pending, rendered }
		 *     drop 只有在值还清清楚楚等于当初记的那个时才清档案；
		 *     用户后来手改过就只标状态、不动他的编辑（reason='field-changed-since'）。
		 * 所以界面上必须把"值清掉了"和"只标了状态"分开说，别谎报。
		 */
		function ClaimsPanel() {
			const h = react.createElement
			const [claims, setClaims] = react.useState([])
			const [pending, setPending] = react.useState(0)
			const [busyId, setBusyId] = react.useState(null)
			const [loaded, setLoaded] = react.useState(false)
			const [error, setError] = react.useState(null)
			const [notice, setNotice] = react.useState(null)

			// guard 让卸载后的过期回调丢弃：快速进出设置页时，上一次请求
			// 可能落在已卸载的面板上 setState（真实 React 会警告，假 react 无感）。
			function load(guard = { current: true }, keepError = false) {
				fetch('/deskpet/claims', { credentials: 'same-origin' })
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (!guard.current) return
						if (status !== 200 || body?.ok === false) throw new Error(body?.message ?? '读取失败')
						setClaims(Array.isArray(body.claims) ? body.claims : [])
						setPending(Number(body.pending) || 0)
						setLoaded(true)
						// 404 后的刷新要留住刚才那句"记录已不在"，否则错误一闪就没了，
						// 用户以为点了个寂寞（真 bug，实测踩到：load 成功把 error 清掉了）。
						if (!keepError) setError(null)
					})
					.catch((e) => { if (guard.current) setError(String(e?.message ?? e)) })
			}

			react.useEffect(() => {
				const guard = { current: true }
				load(guard)
				return () => { guard.current = false }
			}, [])

			function act(claim, action) {
				setBusyId(claim?.id ?? null)
				setError(null)
				setNotice(null)
				fetch('/deskpet/claims/' + action, {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ id: claim?.id }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status === 404) {
							setError('这条记录已经不在了，重新读一下。')
							load({ current: true }, true)
							return
						}
						if (status !== 200 || !body?.ok) {
							throw new Error(body?.error ?? body?.message ?? '操作失败')
						}
						setPending(Number(body.pending) || 0)
						if (action === 'drop') {
							setNotice(body.removed
								? '已撤掉：写进档案的那一项也清掉了。'
								: body.reason === 'field-changed-since'
									? '标成已撤掉了：这一项你后来改过，没动你的编辑。'
									: '已标成已撤掉。')
						} else {
							setNotice('已确认留着。')
						}
						load()
					})
					.catch((e) => setError(String(e?.message ?? e)))
					.finally(() => setBusyId(null))
			}

			const stateLabel = (state) => state === 'pending' ? '待你确认' : state === 'dropped' ? '已撤掉' : '已留着'

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '它自己记下的事'),
				h('div', { style: styles.groupHint },
					'这些都是它从对话里自己捡回来的，每条都留着你的原话。哪条记错了就撤掉——只清那一条，不会动你手填的内容。'),
				loaded ? h('div', { style: styles.previewRow },
					`共 ${claims.length} 条记录${pending ? `，其中 ${pending} 条等你过目` : ''}。`) : null,
				error ? h('div', { style: styles.error }, error) : null,
				notice ? h('div', { style: styles.ok }, notice) : null,
				!loaded && !error ? h('div', { style: styles.hint }, '读取中…') : null,
				loaded && claims.length === 0 ? h('div', { style: styles.hint }, '它还没记下什么。') : null,
				...claims.map((claim) => {
					const state = claim?.state
					const canAct = state !== 'dropped'
					const badgeStyle = state === 'pending'
						? { ...styles.claimState, ...styles.claimStatePending }
						: state === 'dropped'
							? { ...styles.claimState, ...styles.claimStateDropped }
							: styles.claimState
					return h('div', { key: claim?.id, style: styles.claimRow },
						h('div', { style: styles.claimHead },
							h('span', { style: styles.fieldLabel }, String(claim?.label ?? claim?.path ?? '一条记录')),
							h('span', { style: badgeStyle }, stateLabel(state))),
						claim?.text ? h('div', { style: styles.claimText }, '原话：「' + String(claim.text) + '」') : null,
						h('div', { style: styles.claimText }, '写进档案：' + String(JSON.stringify(claim?.value ?? ''))),
						Number.isFinite(claim?.at) && claim.at > 0
							? h('div', { style: styles.claimText }, '记于：' + new Date(claim.at).toLocaleString())
							: null,
						canAct ? h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
							h('button', {
								style: { ...styles.btn, ...styles.btnSmall },
								disabled: busyId === claim?.id,
								onClick: () => act(claim, 'keep'),
							}, '留着'),
							h('button', {
								style: { ...styles.btn, ...styles.btnSmall, ...styles.btnDanger },
								disabled: busyId === claim?.id,
								onClick: () => act(claim, 'drop'),
							}, '撤掉')) : null)
				}),
				h('button', { style: { ...styles.btn, marginTop: 8 }, onClick: () => load() }, '刷新')
			)
		}

		// 档案/来源查看：把后端 /profile 与 /sources 摊开给人看。
		// 两个"账本"要分开讲清楚：
		//   - rendered 是真正注入模型、决定它怎么演的那段话（唯一真相）；
		//   - sources 是这份档案的素材来源清单 + 授权状态 + 分享策略。
		const SOURCE_LABEL = {
			'self-memory': '你的回忆', witness: '旁人补充', interview: '本人自述',
			chatlog: '聊天记录', manual: '你手填',
		}
		const CONSENT_LABEL = { self: '你自己的记忆', granted: '对方知情同意', unknown: '还没确认' }

		function ProfilePanel() {
			const h = react.createElement
			const [profile, setProfile] = react.useState(null)
			const [rendered, setRendered] = react.useState('')
			const [check, setCheck] = react.useState(null)
			const [sources, setSources] = react.useState([])
			const [consent, setConsent] = react.useState(null)
			const [policy, setPolicy] = react.useState(null)
			const [markdown, setMarkdown] = react.useState(null)
			const [loaded, setLoaded] = react.useState(false)
			const [error, setError] = react.useState(null)

			function load(guard = { current: true }) {
				Promise.all([
					fetch('/deskpet/profile', { credentials: 'same-origin' }).then((r) => r.json()),
					fetch('/deskpet/sources', { credentials: 'same-origin' }).then((r) => r.json()),
				])
					.then(([p, s]) => {
						if (!guard.current) return
						setProfile(p?.profile ?? null)
						setRendered(typeof p?.rendered === 'string' ? p.rendered : '')
						setCheck(p?.check ?? null)
						setSources(Array.isArray(s?.sources) ? s.sources : [])
						setConsent(s?.consent ?? null)
						setPolicy(s?.policy ?? null)
						setLoaded(true)
						setError(null)
					})
					.catch((e) => { if (guard.current) setError(String(e?.message ?? e)) })
			}

			react.useEffect(() => {
				const guard = { current: true }
				load(guard)
				return () => { guard.current = false }
			}, [])

			function showMarkdown() {
				setMarkdown('读取中…')
				fetch('/deskpet/profile.md', { credentials: 'same-origin' })
					.then((r) => r.text())
					.then((text) => setMarkdown(text))
					.catch((e) => setMarkdown('读不出来：' + String(e?.message ?? e)))
			}

			const identityBits = []
			if (profile?.identity) {
				const id = profile.identity
				for (const [key, label] of [
					['name', '怎么称呼'], ['summary', '一句话'], ['age', '年龄'],
					['occupation', '职业'], ['city', '城市'], ['role', '关系'],
					['since', '认识多久'], ['howMet', '怎么认识'], ['mbti', 'MBTI'], ['zodiac', '星座'],
				]) {
					const value = id[key]
					if (value !== '' && value != null && !(Array.isArray(value) && value.length === 0)) {
						identityBits.push([label, Array.isArray(value) ? value.join('、') : String(value)])
					}
				}
			}
			const voice = profile?.voice ?? {}
			const voiceBits = []
			if (voice.sentenceLength) voiceBits.push(['句子长度', String(voice.sentenceLength)])
			if (voice.catchphrases?.length) voiceBits.push(['口头禅', voice.catchphrases.join('、')])
			if (voice.particles?.length) voiceBits.push(['语气词', voice.particles.join('、')])
			if (voice.punctuation) voiceBits.push(['标点习惯', String(voice.punctuation)])
			if (voice.emoji) voiceBits.push(['emoji', Array.isArray(voice.emojiSet) && voice.emojiSet.length ? voice.emojiSet.join(' ') : String(voice.emoji)])
			if (voice.notes) voiceBits.push(['打字习惯', String(voice.notes)])

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '它眼里的这个人'),
				h('div', { style: styles.groupHint },
					'这份档案决定它像不像 ta。下面这段是真正喂给它的原话——改档案后这里会同步变。'),
				error ? h('div', { style: styles.error }, error) : null,
				!loaded && !error ? h('div', { style: styles.hint }, '读取中…') : null,
				loaded ? h('div', null,
					identityBits.length ? h('div', { style: styles.importPreview },
						h('div', { style: styles.fieldLabel }, '基本'),
						...identityBits.map(([label, value], i) => h('div', { key: i, style: styles.previewRow }, label + '：' + value))) : null,
					voiceBits.length ? h('div', { style: { ...styles.importPreview, marginTop: 8 } },
						h('div', { style: styles.fieldLabel }, '说话的样子'),
						...voiceBits.map(([label, value], i) => h('div', { key: i, style: styles.previewRow }, label + '：' + value))) : null,
					// rendered = 注入模型的那段，唯一真相，原样摊开。
					h('div', { style: { ...styles.importPreview, marginTop: 8 } },
						h('div', { style: styles.fieldLabel }, '它据此扮演（注入模型的原话）'),
						rendered
							? h('pre', { style: styles.renderedBlock }, rendered)
							: h('div', { style: styles.hint }, '（档案还没填，它现在只是一个通用桌宠）')),
					// 素材来源 + 授权 + 分享策略
					h('div', { style: { ...styles.importPreview, marginTop: 8 } },
						h('div', { style: styles.fieldLabel }, '这些资料从哪来'),
						...(sources.length
							? sources.map((s, i) => h('div', { key: i, style: styles.previewRow },
								(SOURCE_LABEL[s?.kind] ?? String(s?.kind ?? '某处')) + (s?.label ? '：' + String(s.label) : '')))
							: [h('div', { style: styles.hint }, '还没有记录素材来源。')]),
						consent ? h('div', { style: styles.previewRow },
							'授权状态：' + (CONSENT_LABEL[consent.status] ?? String(consent.status))) : null,
						policy?.reasons?.length
							? h('div', { style: styles.previewRow }, policy.reasons.join(' ')) : null,
						policy?.warnings?.length
							? h('div', { style: { ...styles.previewRow, color: '#a33' } }, policy.warnings.join(' ')) : null),
					// 校验提醒：让用户知道还缺什么（比如"没填说话样本，语气一定不准"）
					check?.warnings?.length
						? h('div', { style: { ...styles.importPreview, marginTop: 8, borderColor: '#a33' } },
							h('div', { style: styles.fieldLabel }, '还差一点'),
							...check.warnings.map((w, i) => h('div', { key: i, style: styles.previewRow }, '· ' + String(w))))
						: null,
					check?.errors?.length
						? h('div', { style: { ...styles.importPreview, marginTop: 8, borderColor: '#a33' } },
							h('div', { style: styles.fieldLabel }, '有问题'),
							...check.errors.map((e, i) => h('div', { key: i, style: styles.previewRow }, '· ' + String(e))))
						: null,
					h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
						h('button', { style: { ...styles.btn, ...styles.btnSmall }, onClick: showMarkdown }, '查看完整档案（Markdown）'),
						h('button', { style: { ...styles.btn, ...styles.btnSmall }, onClick: () => load() }, '刷新')),
					markdown !== null
						? h('pre', { style: styles.renderedBlock }, markdown)
						: null
				) : null
			)
		}

		// 问卷 / 证人渠道：把后端现成的三条收集渠道接到界面上。
		// 两种问卷问的是不同的人，所以分开：
		//   - 自述问卷（INTERVIEW_QUESTIONS）：问本人（或代替本人回忆），走 /interview；
		//     只有本人填 + 明确勾选知情，授权状态才算 granted。
		//   - 旁人语气题（WITNESS_QUESTIONS）：问了解 ta 的人，走 /witness。
		// 题目不写死在前端，从 /interview-questions 读，单一真相在 interview.js。
		const PRIVACY_LABEL = { low: '普通', medium: '较私密', high: '很私密（可不答）' }

		function InterviewPanel() {
			const h = react.createElement
			const [mode, setMode] = react.useState('self') // self | witness
			const [questions, setQuestions] = react.useState({ self: [], witness: [] })
			const [answers, setAnswers] = react.useState({})
			const [answeredBy, setAnsweredBy] = react.useState('friend')
			const [acknowledged, setAcknowledged] = react.useState(false)
			const [reply, setReply] = react.useState('')
			const [useReply, setUseReply] = react.useState(false)
			const [busy, setBusy] = react.useState(false)
			const [notice, setNotice] = react.useState(null)
			const [error, setError] = react.useState(null)
			const [formText, setFormText] = react.useState(null)
			const [loaded, setLoaded] = react.useState(false)

			react.useEffect(() => {
				const guard = { current: true }
				fetch('/deskpet/interview-questions', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((body) => {
						if (!guard.current) return
						setQuestions({
							self: Array.isArray(body?.self) ? body.self : [],
							witness: Array.isArray(body?.witness) ? body.witness : [],
						})
						setLoaded(true)
					})
					.catch((e) => { if (guard.current) setError(String(e?.message ?? e)) })
				return () => { guard.current = false }
			}, [])

			function setAnswer(id, value) {
				setAnswers((prev) => ({ ...prev, [id]: value }))
			}

			async function submit() {
				setError(null)
				setNotice(null)
				const isSelf = mode === 'self'
				const filled = {}
				for (const [k, v] of Object.entries(answers)) {
					if (typeof v === 'string' && v.trim()) filled[k] = v.trim()
				}
				if (!useReply && !Object.keys(filled).length) {
					setError('还没填任何答案。')
					return
				}
				if (isSelf && answeredBy === 'friend' && !acknowledged) {
					// 不是硬拦：可以填，但授权状态只会是 unknown（自己用没问题，不能分享）。
					// 这里只提醒一次，仍允许提交。
				}
				setBusy(true)
				try {
					const url = isSelf ? '/deskpet/interview' : '/deskpet/witness'
					const payload = useReply
						? { reply, answeredBy, acknowledged }
						: { answers: filled, answeredBy, acknowledged }
					const res = await fetch(url, {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(payload),
					})
					const body = await res.json().catch(() => ({}))
					if (res.status !== 200 || !body?.ok) {
						setError((body?.errors ?? []).join('；') || '提交失败，请重试。')
						return
					}
					setAnswers({})
					setReply('')
					if (isSelf) {
						const who = body.consent === 'granted' ? '本人填写并确认' : '已记下（授权未确认，只能自己用）'
						const next = questions.self.find((question) => question.id === body.nextQuestion)
						const progress = next ? `下一题：${next.ask}` : body.nextQuestion ? '可以继续填写剩余题目。' : '问卷答完了。'
						setNotice(`${who}。${progress}`)
					} else {
						setNotice('旁人补充的语气信息已写入档案。')
					}
				} catch (e) {
					setError(String(e?.message ?? e))
				} finally {
					setBusy(false)
				}
			}

			async function generateForm() {
				setError(null)
				try {
					const to = answeredBy === 'self' ? 'self' : 'friend'
					const res = await fetch('/deskpet/interview-form?to=' + to, { credentials: 'same-origin' })
					setFormText(await res.text())
				} catch (e) {
					setError(String(e?.message ?? e))
				}
			}

			const list = questions[mode] ?? []
			const isSelf = mode === 'self'

			// 答题方式切换：逐题填 / 整段原话粘贴（朋友回填的场景）
			const modeSwitch = h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
				h('label', { style: styles.previewRow },
					h('input', { type: 'checkbox', checked: !useReply, onChange: () => setUseReply(false) }), ' 逐题填'),
				h('label', { style: styles.previewRow },
					h('input', { type: 'checkbox', checked: useReply, onChange: () => setUseReply(true) }), ' 粘贴回填的原话'))

			let answerArea
			if (useReply) {
				answerArea = h('div', null,
					h('div', { style: styles.fieldHint },
						'把朋友发回来的整段文字贴进来，后端会按问题原文宽容切分，认不出的丢掉，不报错。'),
					h('textarea', {
						style: styles.importTextarea, value: reply,
						placeholder: '【你想让 ta 怎么称呼你？】\n小林\n\n【用一句话介绍你自己】\n…',
						onChange: (e) => setReply(e.target.value),
					}))
			} else {
				answerArea = h('div', null, ...list.map((q, i) => h('div', { key: q.id, style: styles.importPreview },
					h('div', { style: styles.fieldLabel }, (i + 1) + '. ' + q.ask + (q.required ? '（必答）' : '')),
					q.hint ? h('div', { style: styles.fieldHint }, q.hint) : null,
					q.privacy && q.privacy !== 'low'
						? h('div', { style: styles.fieldHint }, '隐私：' + (PRIVACY_LABEL[q.privacy] ?? q.privacy)) : null,
					h('textarea', {
						style: styles.importTextarea, value: answers[q.id] ?? '',
						placeholder: '可以不答，跳过就行',
						onChange: (e) => setAnswer(q.id, e.target.value),
					}))))
			}

			// 只有自述问卷需要授权勾选；旁人题不涉及本人授权
			let identityArea = null
			if (isSelf) {
				identityArea = h('div', null,
					h('div', { style: styles.previewRow }, '这份是谁填的？'),
					h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
						h('label', { style: styles.previewRow },
							h('input', { type: 'radio', name: 'answeredBy', checked: answeredBy === 'friend', onChange: () => setAnsweredBy('friend') }), ' 我替 ta 回忆'),
						h('label', { style: styles.previewRow },
							h('input', { type: 'radio', name: 'answeredBy', checked: answeredBy === 'self', onChange: () => setAnsweredBy('self') }), ' ta 本人填的')),
					// granted 需要"了解 ta 的人替 ta 答 + ta 本人确认用途"（consentFromSubmission 的真实语义）
					answeredBy === 'friend'
						? h('div', null,
							h('label', { style: styles.previewRow },
								h('input', { type: 'checkbox', checked: acknowledged, onChange: (e) => setAcknowledged(e.target.checked) }),
								' ta 知道并同意我用这些资料（勾选后授权算 granted，可分享；不勾也能用，但只能自己留着）'),
							h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
								h('button', { style: { ...styles.btn, ...styles.btnSmall }, onClick: generateForm }, '生成可以发给 ta 的表单文本')))
						: null)
			}

			const formArea = formText !== null ? h('pre', { style: styles.renderedBlock }, formText) : null
			const submitArea = h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
				h('button', {
					style: styles.btnPrimary, disabled: busy,
					onClick: submit,
				}, busy ? '写入中…' : (isSelf ? '写入档案' : '写入语气资料')))

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '问卷 / 证人渠道'),
				h('div', { style: styles.groupHint },
					'聊天记录看不见内心，语气题本人也答不准。所以分两拨问：本人答内心题，了解 ta 的人答语气题。'),
				// 模式切换
				h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
					h('button', {
						style: { ...styles.btn, ...styles.btnSmall, ...(isSelf ? styles.btnPrimary : {}) },
						onClick: () => { setMode('self'); setNotice(null); setError(null) },
					}, '问本人（内心题）'),
					h('button', {
						style: { ...styles.btn, ...styles.btnSmall, ...(!isSelf ? styles.btnPrimary : {}) },
						onClick: () => { setMode('witness'); setNotice(null); setError(null) },
					}, '问旁人（语气题）')),
				!loaded && !error ? h('div', { style: styles.hint }, '题目读取中…') : null,
				error ? h('div', { style: styles.error }, error) : null,
				notice ? h('div', { style: styles.ok }, notice) : null,
				loaded ? h('div', null, modeSwitch, answerArea, identityArea, formArea, submitArea) : null
			)
		}

		// 日记查看：桌宠自己写给自己的东西，只读。
		// 关键：日记里写的是"它"而不是"你"——这是内核铁律，界面如实摊开即可。
		function DiaryPanel() {
			const h = react.createElement
			const [diaries, setDiaries] = react.useState([])
			const [selected, setSelected] = react.useState(null)
			const [markdown, setMarkdown] = react.useState(null)
			const [loaded, setLoaded] = react.useState(false)
			const [error, setError] = react.useState(null)

			react.useEffect(() => {
				const guard = { current: true }
				fetch('/deskpet/diaries', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((body) => {
						if (!guard.current) return
						setDiaries(Array.isArray(body?.diaries) ? body.diaries : [])
						setLoaded(true)
					})
					.catch((e) => { if (guard.current) setError(String(e?.message ?? e)) })
				return () => { guard.current = false }
			}, [])

			function openDay(date) {
				setError(null)
				setMarkdown(null)
				setSelected(date)
				fetch('/deskpet/diary.md?date=' + encodeURIComponent(date), { credentials: 'same-origin' })
					.then((r) => { if (!r.ok) throw new Error('读不到这一天的日记'); return r.text() })
					.then((text) => setMarkdown(text))
					.catch((e) => setError(String(e?.message ?? e)))
			}

			const hint = h('div', { style: styles.groupHint },
				'这些是它自己记下的日子，不是写给你的话。点一天看看它当时在想什么。')

			let listArea = null
			if (loaded && diaries.length) {
				listArea = h('div', { style: styles.importPreview },
					...diaries.map((d) => {
						const mood = [d.mood?.emoji, d.mood?.label].filter(Boolean).join(' ')
						const s = d.stats ?? {}
						const stat = [s.turns ? s.turns + ' 轮对话' : null, s.memories ? s.memories + ' 条记忆' : null]
							.filter(Boolean).join(' · ')
						return h('button', {
							key: d.date,
							style: { ...styles.btn, ...styles.btnSmall, ...(selected === d.date ? styles.btnPrimary : {}) },
							onClick: () => openDay(d.date),
						}, d.date + ' ' + d.title + (mood ? ' · ' + mood : '') + (stat ? '（' + stat + '）' : ''))
					}))
			} else if (loaded) {
				listArea = h('div', { style: styles.hint }, '还没有日记。等它记下第一天。')
			} else if (!error) {
				listArea = h('div', { style: styles.hint }, '日记读取中…')
			}

			const detail = markdown !== null
				? h('div', null,
					h('div', { style: styles.fieldLabel }, selected + ' 的日记'),
					h('pre', { style: styles.renderedBlock }, markdown))
				: null

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '日记'),
				hint,
				error ? h('div', { style: styles.error }, error) : null,
				listArea,
				detail
			)
		}

		/**
		 * 记忆管理面板：把后端 /deskpet/memory 的记忆摊开，支持纠正与移除。
		 *
		 * 契约（与后端约定）：
		 *   GET   /deskpet/memory?offset&limit&q
		 *         → { total, offset, limit, items:[{id,text,t,who,private,topics,source,corrected,correctedAt}] }
		 *   POST  /deskpet/memory/correct  { id, text, source? }
		 *         → 200 {ok:true,corrected:true} / 404 unknown-memory / 422 bad-text
		 *   POST  /deskpet/memory/remove   { id, confirm:true }
		 *         → 200 {ok:true,removed:true,affected:{loops,seen}} / 404 / 422 need-confirm
		 * source 是后端给的英文值，这里映射成中文展示：chat=对话 / tool=手动记录 / self=它自己的念头。
		 */
		function MemoryPanel() {
			const h = react.createElement
			const PAGE = 20
			const [items, setItems] = react.useState([])
			const [total, setTotal] = react.useState(0)
			const [q, setQ] = react.useState('')
			const [loaded, setLoaded] = react.useState(false)
			const [error, setError] = react.useState(null)
			const [notice, setNotice] = react.useState(null)
			const [selectedId, setSelectedId] = react.useState(null)
			const [editingId, setEditingId] = react.useState(null)
			const [editText, setEditText] = react.useState('')
			const [busyId, setBusyId] = react.useState(null)
			const [confirmId, setConfirmId] = react.useState(null)
			const [confirmChecked, setConfirmChecked] = react.useState(false)
			const seqRef = react.useRef(0)

			function buildUrl(off, query) {
				const params = new URLSearchParams()
				params.set('offset', String(off ?? 0))
				params.set('limit', String(PAGE))
				if (query) params.set('q', query)
				return '/deskpet/memory?' + params.toString()
			}

			// seq 让“后发请求覆盖先发”成立：搜索连续敲字时，旧响应回来不会盖掉新结果。
			function load(off = 0, query = q, append = false) {
				const seq = ++seqRef.current
				fetch(buildUrl(off, query), { credentials: 'same-origin' })
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (seq !== seqRef.current) return
						if (status !== 200) throw new Error(body?.message ?? '读取失败')
						const next = Array.isArray(body.items) ? body.items : []
						setItems((prev) => (append ? prev.concat(next) : next))
						setTotal(Number(body.total) || 0)
						setLoaded(true)
						setError(null)
					})
					.catch((e) => { if (seq === seqRef.current) setError(String(e?.message ?? e)) })
			}

			react.useEffect(() => {
				load(0, '')
				return () => { seqRef.current++ }
			}, [])

			function sourceLabel(s) {
				return { chat: '对话', tool: '手动记录', self: '它自己的念头' }[s] || String(s ?? '记忆')
			}
			function truncate(text, n) {
				const s = String(text ?? '')
				return s.length > n ? s.slice(0, n) + '…' : s
			}

			function onSearch(value) {
				setQ(value)
				setSelectedId(null)
				load(0, value)
			}

			function startEdit(item) {
				setEditingId(item.id)
				setEditText(String(item.text ?? ''))
				setNotice(null)
			}
			function saveEdit(item) {
				const text = String(editText ?? '').trim()
				if (!text) { setError('改完的内容不能为空。'); return }
				setBusyId(item.id)
				fetch('/deskpet/memory/correct', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ id: item.id, text }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status === 404) { setError('这条记忆已经不在了。'); load(0, q); return }
						if (status !== 200 || body?.ok !== true) throw new Error(body?.message ?? '修订失败')
						setNotice('已修订。')
						setEditingId(null)
						setEditText('')
						load(0, q)
					})
					.catch((e) => setError(String(e?.message ?? e)))
					.finally(() => setBusyId(null))
			}
			function requestRemove(item) {
				setConfirmId(item.id)
				setConfirmChecked(false)
				setNotice(null)
			}
			function doRemove(item) {
				if (!confirmChecked) return
				setBusyId(item.id)
				fetch('/deskpet/memory/remove', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ id: item.id, confirm: true }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status === 404) { setError('这条记忆已经不在了。'); load(0, q); return }
						if (status === 422) { setError('需要再确认一下才能移除。'); return }
						if (status !== 200 || body?.ok !== true) throw new Error(body?.message ?? '移除失败')
						const loops = body?.affected?.loops
						setItems((prev) => prev.filter((x) => x.id !== item.id))
						setTotal((n) => Math.max(0, n - 1))
						setNotice(loops ? '已移除，并已同步清理心里的挂念。' : '已移除。')
						setConfirmId(null)
						setSelectedId((s) => (s === item.id ? null : s))
					})
					.catch((e) => setError(String(e?.message ?? e)))
					.finally(() => setBusyId(null))
			}

			const hasMore = loaded && items.length < total
			const selectedItem = items.find((item) => item.id === selectedId)
			const editing = selectedItem && selectedItem.id === editingId
			const confirming = selectedItem && selectedItem.id === confirmId

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '记忆'),
				h('div', { style: styles.groupHint }, '这里记录的每条都是它记得的。记错了就纠正，不想让它再想起就移除。'),
				h('input', {
					type: 'text',
					value: q,
					placeholder: '搜索记忆…',
					style: styles.input,
					onChange: (e) => onSearch(e.target.value),
				}),
				error ? h('div', { style: styles.error }, error) : null,
				notice ? h('div', { style: styles.ok }, notice) : null,
				loaded ? h('div', { style: styles.previewRow }, `共 ${total} 条记忆。`) : null,
				!loaded && !error ? h('div', { style: styles.hint }, '记忆读取中…') : null,
				loaded && items.length === 0 && !q ? h('div', { style: styles.hint }, '还没有记忆。') : null,
				loaded && items.length === 0 && q ? h('div', { style: styles.hint }, '没有找到相关记忆。') : null,
				h('div', { className: 'deskpet-memory-layout' },
					h('div', { className: 'deskpet-memory-list' },
						...items.map((item) => h('button', {
							key: item.id, type: 'button', className: 'deskpet-workshop-button deskpet-memory-entry',
							'aria-pressed': item.id === selectedId,
							onClick: () => setSelectedId(item.id === selectedId ? null : item.id),
						}, h('span', null, truncate(item.text, 40)),
						h('small', null, sourceLabel(item.source), ' · ', new Date(item.t).toLocaleString()))),
						hasMore ? h('button', { type: 'button', className: 'deskpet-workshop-button', onClick: () => load(items.length, q, true) }, '加载更多') : null),
					selectedItem ? h('section', { className: 'deskpet-memory-detail', 'aria-label': '记忆详情' },
							h('h3', null, '记忆详情'),
							h('div', { style: styles.renderedBlock }, String(selectedItem.text ?? '')),
							h('div', { style: styles.claimText }, new Date(selectedItem.t).toLocaleString(), ' · ', sourceLabel(selectedItem.source)),
							selectedItem.corrected ? h('div', { style: styles.claimState }, '已由你修订') : null,
							editing ? h('div', null,
								h('textarea', {
									value: editText,
									style: { ...styles.importTextarea, minHeight: 80 },
									onChange: (e) => setEditText(e.target.value),
								}),
								h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
									h('button', { style: { ...styles.btn, ...styles.btnSmall }, disabled: busyId === selectedItem.id, onClick: () => saveEdit(selectedItem) }, '保存修订'),
									h('button', { style: { ...styles.btn, ...styles.btnSmall }, onClick: () => setEditingId(null) }, '取消'))) : null,
							!confirming ? h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
								h('button', { style: { ...styles.btn, ...styles.btnSmall }, onClick: () => startEdit(selectedItem) }, '纠正'),
								h('button', { style: { ...styles.btn, ...styles.btnSmall, ...styles.btnDanger }, onClick: () => requestRemove(selectedItem) }, '移除')) : null,
							confirming ? h('div', null,
								h('div', { style: styles.claimText }, '移除后它在记忆里就没了，之后也不会再被提起；不影响聊天记录、日记、承诺和备份。'),
								h('label', { style: { ...styles.claimText, display: 'block', marginTop: 6 } },
									h('input', { type: 'checkbox', checked: confirmChecked, onChange: (e) => setConfirmChecked(e.target.checked) }),
									' 我确认移除这条记忆'),
								h('div', { className: 'deskpet-panel-actions', style: styles.claimActions },
									h('button', { style: { ...styles.btn, ...styles.btnSmall, ...styles.btnDanger }, disabled: !confirmChecked || busyId === selectedItem.id, onClick: () => doRemove(selectedItem) }, '确认移除'),
									h('button', { style: { ...styles.btn, ...styles.btnSmall }, onClick: () => setConfirmId(null) }, '取消'))) : null) : null),
			)
		}

		/**
		 * 备份 / 恢复。放在 memory 组（日记之后），因为这里动的正是那四张表。
		 *
		 * 契约（与后端约定）：
		 *   GET  /deskpet/backup  → { data: { memory, emotion, meta, profile } }
		 *   POST /deskpet/restore { version:1, data, confirm:true }
		 * 导出文件整份就是 /backup 返回的 JSON，恢复时按同一形状校验，不另造格式。
		 *
		 * 面板里**不出现 apiKey、也不提供配置恢复**：配置属于"这个分身怎么跑"，
		 * 记忆属于"它记得什么"，两件事混在一次恢复里，风险不对等。
		 */
		function BackupPanel() {
			const h = react.createElement
			const [exportBusy, setExportBusy] = react.useState(false)
			const [exportError, setExportError] = react.useState(null)
			const [exportNotice, setExportNotice] = react.useState(null)
			const [restoreBusy, setRestoreBusy] = react.useState(false)
			const [restoreError, setRestoreError] = react.useState(null)
			const [restoreNotice, setRestoreNotice] = react.useState(null)
			const [acknowledged, setAcknowledged] = react.useState(false)
			// pending：已经读出来并通过形状校验、只等用户确认的整份备份。
			const [pending, setPending] = react.useState(null)
			const [pickedName, setPickedName] = react.useState(null)

			const backupFileName = () => {
				const d = new Date()
				const pad = (n) => String(n).padStart(2, '0')
				return `deskpet-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`
			}

			const exportBackup = () => {
				if (exportBusy) return
				setExportBusy(true)
				setExportError(null)
				setExportNotice(null)
				fetch('/deskpet/backup', { credentials: 'same-origin' })
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status !== 200 || !body?.data) {
							const detail = body?.error ?? body?.message
							setExportError(detail ? String(detail) : '导出失败')
							return
						}
						// 原样导出整份响应（version + data）：恢复时能拿同一份文件回灌。
						const text = JSON.stringify(body, null, 2)
						const blob = new Blob([text], { type: 'application/json' })
						const url = URL.createObjectURL(blob)
						const link = document.createElement('a')
						link.href = url
						link.download = backupFileName()
						link.click()
						URL.revokeObjectURL(url)
						setExportNotice('已导出。这份文件里有全部记忆和档案，放好。')
					})
					.catch((e) => setExportError(String(e?.message ?? e) || '导出失败'))
					.finally(() => setExportBusy(false))
			}

			const pickBackup = (event) => {
				const file = event?.target?.files?.[0]
				if (!file) return
				setPickedName(file.name ?? null)
				setPending(null)
				setAcknowledged(false)
				setRestoreError(null)
				setRestoreNotice(null)
				const read = typeof file.text === 'function' ? file.text() : Promise.resolve(String(file))
				read
					.then((text) => {
						let parsed
						try {
							parsed = JSON.parse(text)
						} catch {
							setRestoreError('这不是一个 JSON 文件')
							return
						}
						if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
							setRestoreError('不是可用的备份：需要 version 1 的备份文件')
							return
						}
						if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
							setRestoreError('备份里没有可恢复的数据（data 不是对象）')
							return
						}
						// 四张表缺一不可；缺哪个就点名哪个，别让用户猜文件坏在哪。
						const missing = ['memory', 'emotion', 'meta', 'profile']
							.filter((key) => !Object.prototype.hasOwnProperty.call(parsed.data, key))
						if (missing.length) {
							setRestoreError(`备份缺少这些表：${missing.join('、')}。文件可能不完整。`)
							return
						}
						setPending(parsed)
					})
					.catch((e) => setRestoreError('读不了这个文件：' + String(e?.message ?? e)))
			}

			const restoreBackup = () => {
				if (!pending || !acknowledged || restoreBusy) return
				setRestoreBusy(true)
				setRestoreError(null)
				setRestoreNotice(null)
				fetch('/deskpet/restore', {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ version: 1, data: pending.data, confirm: true }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status !== 200 || body?.ok === false) {
							const detail = body?.error ?? body?.message
							setRestoreError(detail ? String(detail) : '恢复失败')
							return
						}
						setRestoreNotice('已恢复，正在重新载入…')
						// 测试环境没有 location，别为了一句提示让整个面板崩掉。
						if (typeof location !== 'undefined') {
							setTimeout(() => { location.reload() }, 800)
						}
					})
					.catch((e) => setRestoreError(String(e?.message ?? e)))
					.finally(() => setRestoreBusy(false))
			}

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '备份'),
				h('div', { style: styles.groupHint },
					'导出是一份 JSON 文件；恢复会整份覆盖。两步都只在这台机器上做，不上传。'),

				// 导出
				h('div', { style: styles.importPreview },
					h('div', { style: styles.fieldLabel }, '导出备份'),
					h('div', { style: styles.fieldHint },
						'把全部记忆、档案、情绪和里程碑收成一个文件，自己放好。'),
					exportError ? h('div', { style: styles.error }, exportError) : null,
					exportNotice ? h('div', { style: styles.ok }, exportNotice) : null,
					h('button', {
						style: { ...styles.btn, marginTop: 8 },
						disabled: exportBusy,
						onClick: exportBackup,
					}, exportBusy ? '导出中…' : '导出备份')),

				// 恢复：视觉上明确标成危险操作。
				h('div', { style: { ...styles.importPreview, border: '2px solid #a03a2a', background: '#f9eee8' } },
					h('div', { style: styles.fieldLabel }, '恢复'),
					h('div', { style: { ...styles.warn, marginBottom: 8 } },
						'恢复会覆盖当前全部记忆、档案、情绪、里程碑。'),
					h('div', { style: { ...styles.warn, marginBottom: 8 } },
						'当前数据会自动留一份在档案里（preRestoreBackup），但仍建议先导出备份。'),
					h('input', {
						type: 'file',
						accept: 'application/json,.json',
						onChange: pickBackup,
						style: { fontSize: 13, fontFamily: PIXEL_FONT, marginBottom: 8 },
					}),
					pickedName ? h('div', { style: styles.fieldHint }, '已选择：' + pickedName) : null,
					restoreError ? h('div', { style: styles.error }, restoreError) : null,
					restoreNotice ? h('div', { style: styles.ok }, restoreNotice) : null,
					h('label', {
						style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: SV.ink, margin: '4px 0 8px' },
					},
						h('input', {
							type: 'checkbox',
							checked: acknowledged,
							onChange: (e) => setAcknowledged(Boolean(e?.target?.checked)),
						}),
						'我明白这会覆盖现在的数据'),
					h('button', {
						style: {
							...styles.btn, ...styles.btnDanger, marginTop: 4,
							opacity: pending && acknowledged && !restoreBusy ? 1 : 0.45,
						},
						disabled: !pending || !acknowledged || restoreBusy,
						onClick: restoreBackup,
					}, restoreBusy ? '恢复中…' : '恢复')),
			)
		}


		/**
		 * 成长面板。挂在 persona 组，首屏 GET /deskpet/growth，纯 SVG 折线。
		 * connection ∈ [0,1] 映射到 y（1 在上、0 在下）；里程碑是后端从真实数据
		 * 算出的既成事实（第一次聊天/主动找你/认识 30 天/记住 100 件事）。
		 * 「让它说说最近想起什么」POST /deskpet/reminisce/now 直接显示 text。
		 */
		function GrowthPanel() {
			const h = react.createElement
			const [data, setData] = react.useState(null)
			const [loaded, setLoaded] = react.useState(false)
			const [error, setError] = react.useState(null)
			const [said, setSaid] = react.useState(null)

			react.useEffect(() => {
				const guard = { current: true }
				fetch('/deskpet/growth', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((body) => {
						if (!guard.current) return
						setData(body ?? null)
						setLoaded(true)
					})
					.catch((e) => { if (guard.current) setError(String(e?.message ?? e)) })
				return () => { guard.current = false }
			}, [])

			const reminisce = () => {
				setError(null)
				setSaid(null)
				fetch('/deskpet/reminisce/now', { method: 'POST', credentials: 'same-origin' })
					.then((r) => r.json())
					.then((body) => setSaid(body?.text ?? null))
					.catch((e) => setError(String(e?.message ?? e)))
			}

			const curve = Array.isArray(data?.curve) ? data.curve : []
			const hasData = loaded && data && curve.length > 0

			// 纯 SVG 折线：宽度固定 260，高 96，两侧留白画日期标签。
			const W = 260
			const H = 96
			const PAD = 6
			let chart = null
			if (hasData) {
				const n = curve.length
				const span = n > 1 ? n - 1 : 1
				const pts = curve.map((p, i) => {
					const x = PAD + (i / span) * (W - PAD * 2)
					const y = PAD + (1 - (Number(p.connection) || 0)) * (H - PAD * 2)
					return [x, y]
				})
				const pointsAttr = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
				const yLabel = (label, top) => h('text', {
					x: PAD - 2, y: top, textAnchor: 'end', fontSize: '8',
					fill: SV.muted, fontFamily: PIXEL_FONT,
				}, label)
				chart = h('svg', {
					width: W, height: H, viewBox: `0 0 ${W} ${H}`,
					style: { display: 'block', background: SV.paper, border: '2px solid ' + SV.ink },
				},
					yLabel('1', PAD + 3),
					yLabel('0', H - PAD),
					h('polyline', {
						points: pointsAttr, fill: 'none', stroke: SV.grass,
						strokeWidth: 2.5, strokeLinejoin: 'round', strokeLinecap: 'round',
					}),
					...pts.map(([x, y], i) => h('circle', {
						key: curve[i].date, cx: x, cy: y, r: 2.5, fill: SV.wood,
					})),
					// 只标首尾两个日期标签，中间点太密标不下
					h('text', { x: pts[0][0], y: H - 2, textAnchor: 'middle', fontSize: '7', fill: SV.muted, fontFamily: PIXEL_FONT }, curve[0].date),
					n > 1 ? h('text', { x: pts[n - 1][0], y: H - 2, textAnchor: 'middle', fontSize: '7', fill: SV.muted, fontFamily: PIXEL_FONT }, curve[n - 1].date) : null,
				)
			}

			const latestPct = data?.latest && typeof data.latest.connection === 'number'
				? Math.round((Number(data.latest.connection) || 0) * 100) + '%'
				: null

			return h('div', { className: 'deskpet-workbench-card', style: styles.claimsBox },
				h('div', { style: styles.groupLabel }, '相处成长'),
				h('div', { style: styles.groupHint }, '这条曲线是从真实相处记录里长出来的，不指挥它演戏。'),
				error ? h('div', { style: styles.error }, error) : null,
				!loaded ? h('div', { style: styles.hint }, '成长记录读取中…')
					: !hasData ? h('div', { style: styles.hint }, '还没有足够的相处记录。')
					: h('div', null,
						h('div', { style: styles.fieldText },
							`已经认识 ${data.days} 天` + (data.first?.date ? `，从 ${data.first.date} 开始` : '') + (latestPct ? `，最新亲密度 ${latestPct}` : '')),
						chart,
						Array.isArray(data.milestones) && data.milestones.length
							? h('div', { style: { marginTop: '10px' } },
								...data.milestones.map((m) => h('div', {
									key: m.id, style: { ...styles.field, display: 'block', margin: '6px 0' },
								},
									h('div', { style: styles.fieldLabel }, m.title),
									m.detail ? h('div', { style: styles.fieldHint }, m.detail) : null,
									h('div', { style: styles.groupHint }, String(m.at ?? '')))))
							: null),
				h('button', { style: { ...styles.btn, ...styles.btnSmall, marginTop: '10px' }, onClick: reminisce }, '让它说说最近想起什么'),
				said ? h('div', { style: { ...styles.renderedBlock, marginTop: '8px' } }, said) : null,
			)
		}

		const WORKBENCH_PAGES = ['概览', '形象', '记忆', '档案', '设置']
		const SETTINGS_PAGES = { basic: '设置', talk: '设置', isolation: '设置', persona: '档案', memory: '记忆', shape: '形象' }

		function Workbench({ tab, onTab, pages, actions, notice }) {
			const h = react.createElement
			return h('div', { className: 'deskpet-workshop deskpet-workbench-board' },
				h('header', { className: 'deskpet-workbench-header' },
					h('h2', null, '桌宠工作台'),
					h('div', { className: 'deskpet-workbench-header-actions' }, actions, h(Decor, { name: 'star' }))),
				h('nav', { className: 'deskpet-workshop-nav', 'aria-label': '工作台' },
					...WORKBENCH_PAGES.map((name) => h('button', {
						key: name, type: 'button', className: 'deskpet-workshop-button',
						'aria-pressed': tab === name, onClick: () => onTab(name),
					}, name))),
				notice ? h('div', { className: 'deskpet-workbench-notice' }, notice) : null,
				...WORKBENCH_PAGES.map((name) => h('section', {
					key: name, className: 'deskpet-workshop-page', hidden: tab !== name, 'aria-label': name,
				}, pages[name])),
				h(DeskpetTheme))
		}

		function WorkbenchPet({ name, image, skin, hair, cloth, isPixel, onTab }) {
			const h = react.createElement
			return h('section', { className: 'deskpet-workbench-card deskpet-workbench-pet' },
				h('div', { className: 'deskpet-workshop-avatar' }, h(PixelPet, { image, skin, hair, cloth, size: 48, title: name })),
				h('div', null, h('h3', null, name || '当前桌宠'),
					h('p', null, '像素小人'),
					h('div', { className: 'deskpet-workbench-actions' },
						h('button', { type: 'button', className: 'deskpet-workshop-button', onClick: () => onTab('形象') }, '换形象'),
						h('button', { type: 'button', className: 'deskpet-workshop-button', onClick: () => onTab('记忆') }, '查看记忆'))))
		}

		function SettingsPanel() {
			const h = react.createElement
			const [view, setView] = react.useState(null)
			const [draft, setDraft] = react.useState({})
			const [saving, setSaving] = react.useState(false)
			const [notice, setNotice] = react.useState(null)
			const [loadError, setLoadError] = react.useState(null)
			const [statusOpen, setStatusOpen] = react.useState(false)
			const [tab, setTab] = react.useState('概览')
			// 右键菜单「看档案/看日记/撤销记录/换形象」会经 uiBus 定位到对应分组，
			// 这里高亮并滚动到该分组。SettingsPanel 与 PetOverlay 同在 settings.section，
			// 用模块级 uiBus 单例互通，无需宿主导航 API。
			const [focusGroup, setFocusGroup] = react.useState(null)
			react.useEffect(() => uiBus.on((payload) => {
				if (payload?.type !== 'open-panel') return
				// 「设置」菜单项 emit 时只带 panel:'settings' 不带 group，这里把它定位到 basic 组
				// （第一个分组），这样右键「设置」也能让设置浮层定位到可见位置。
				const group = payload.group ?? (payload.panel === 'settings' ? 'basic' : null)
				if (group) {
					setTab(SETTINGS_PAGES[group] ?? '设置')
					setFocusGroup({ id: group, at: Date.now() })
				}
			}), [])

			const load = () => {
				setLoadError(null)
				fetch('/deskpet/settings', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((body) => {
						if (!body || body.ok === false) throw new Error(body?.message ?? '读取失败')
						setView(body.view ?? null)
						setDraft(body.values ?? {})
						// 没有设置服务的宿主上，改动只在本次运行有效。
						// 这句话必须在用户动手前就看到，不能等他存完才发现。
						if (body.source === 'fallback') {
							setNotice({
								kind: 'warn',
								text: '这台宿主没有设置服务：改动只在本次运行里有效，重启会回到原样。要长期生效请编辑 cordis.patch.yml 里 deskpet 那一项的 config。',
							})
						} else {
							setNotice(null)
						}
					})
					.catch((e) => setLoadError(String(e?.message ?? e)))
			}

			react.useEffect(() => {
				// 快速进出设置页时，上一次 fetch 回调可能落在已卸载的组件上；
				// cancelled 旗标让过期的回调直接丢弃，不往死掉的组件里 setState。
				let cancelled = false
				;(async () => {
					try {
						const response = await fetch('/deskpet/settings', { credentials: 'same-origin' })
						const body = await response.json()
						if (cancelled) return
						if (!body || body.ok === false) throw new Error(body?.message ?? '读取失败')
						setView(body.view ?? null)
						setDraft(body.values ?? {})
						// 没有设置服务的宿主上，改动只在本次运行有效。
						// 这句话必须在用户动手前就看到，不能等他存完才发现。
						if (body.source === 'fallback') {
							setNotice({
								kind: 'warn',
								text: '这台宿主没有设置服务：改动只在本次运行里有效，重启会回到原样。要长期生效请编辑 cordis.patch.yml 里 deskpet 那一项的 config。',
							})
						} else {
							setNotice(null)
						}
					} catch (e) {
						if (cancelled) return
						setLoadError(String(e?.message ?? e))
					}
				})()
				return () => { cancelled = true }
			}, [])

			const dirty = Boolean(view) && view.length > 0
				&& view.some((group) => group.items.some((item) => draft[item.key] !== undefined && item.value !== draft[item.key]))

			const save = () => {
				// 只提交真正改过的字段。整份提交会把用户没碰过的字段也写一遍，
				// 一旦宿主版本的默认值与我们这份不同，就会悄悄改掉别人的配置。
				const patch = {}
				for (const group of view ?? []) {
					for (const item of group.items) {
						const next = draft[item.key]
						if (next === undefined || item.value === next) continue
						// number 字段被清空时 draft 是 ''：后端 coerceOne 会把 '' 变 0，
						// 走 min 检查报「不能小于 0.5」。清空是想重输，不是想设 0——
						// 这里直接不提交该字段，保留原值。
						if (item.type === 'number' && next === '') continue
						patch[item.key] = next
					}
				}
				if (!Object.keys(patch).length) return
				setSaving(true)
				fetch('/deskpet/settings', {
					method: 'PUT',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ patch }),
				})
					.then((r) => r.json().then((body) => ({ status: r.status, body })))
					.then(({ status, body }) => {
						if (status !== 200 || !body?.ok) {
							const detail = Array.isArray(body?.errors)
								? body.errors.map((e) => `${e.key}：${e.message}`).join('；')
								: (body?.message ?? '保存失败')
							setNotice({ kind: 'error', text: detail })
							return
						}
						setNotice(body.persisted === false
							? { kind: 'warn', text: body.message ?? '改动只在本次运行里有效' }
							: { kind: 'ok', text: `已保存：${(body.applied ?? []).join('、')}` })
						load()
					})
					.catch((e) => setNotice({ kind: 'error', text: String(e?.message ?? e) }))
					.finally(() => setSaving(false))
			}

			if (loadError) {
				return h('div', { style: styles.page },
					h('div', { style: styles.error }, `设置读不出来：${loadError}`),
					h('button', { style: styles.btn, onClick: load }, '重试'))
			}
			if (!view) return h('div', { style: styles.page }, h('div', { style: styles.hint }, '读取中…'))

			const groups = (page) => view.filter((group) => (SETTINGS_PAGES[group.id] ?? '设置') === page).map((group) => h('section', {
					key: group.id,
					className: 'deskpet-workbench-card',
					style: {
						...styles.group,
						// 右键菜单定位到的分组给一圈高亮描边，几秒后淡出。
						...(focusGroup?.id === group.id
							? { outline: '2px solid ' + SV.grass, outlineOffset: '4px', transition: 'outline-color .6s' }
							: {}),
					},
					ref: focusGroup?.id === group.id
						? (node) => { if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }
						: null,
				},
					h('div', { style: styles.groupHead },
						h('div', { style: styles.groupLabel }, group.label),
						group.hint ? h('div', { style: styles.groupHint }, group.hint) : null),
					...group.items.map((item) => h(Field, {
						key: item.key,
						item,
						value: draft[item.key] ?? item.value,
						onChange: (next) => setDraft((prev) => ({ ...prev, [item.key]: next })),
					})),
					group.id === 'shape' ? h(AppearanceEditor, {
						// 用 draft（用户正在改的形态）而非原始 view 推导，避免切换形态时闪一下旧值。
						isPixel: true,
						onPixel: () => {
							setDraft((previous) => ({ ...previous, appearanceStyle: 'pixel' }))
							setView((previous) => previous.map((row) => row.id === 'shape'
								? { ...row, items: row.items.map((item) => item.key === 'appearanceStyle'
									? { ...item, value: 'pixel' } : item) } : row))
						},
					}) : null))
			return h(Workbench, {
				tab, onTab: setTab,
				actions: h('button', { type: 'button', className: 'deskpet-workshop-button is-primary', disabled: !dirty || saving, onClick: save }, saving ? '保存中…' : '保存'),
				notice: notice ? h('div', { role: notice.kind === 'error' ? 'alert' : 'status', style: notice.kind === 'error' ? styles.error : notice.kind === 'warn' ? styles.warn : styles.ok }, notice.text) : null,
				pages: {
					概览: [h(WorkbenchPet, { key: 'pet', name: draft.petName, image: pixelAppearance?.image, skin: draft.pixelSkin, hair: draft.pixelHair, cloth: draft.pixelCloth, isPixel: true, onTab: setTab }),
						h(StatusPanel, { key: 'status', open: statusOpen, onToggle: () => setStatusOpen((open) => !open) }), h(GrowthPanel, { key: 'growth' })],
					形象: groups('形象'),
					记忆: [h(MemoryPanel, { key: 'memory' }), h(DiaryPanel, { key: 'diary' }), ...groups('记忆')],
					档案: [h(InterviewPanel, { key: 'interview' }), h(ImportPanel, { key: 'import' }), h(ProfilePanel, { key: 'profile' }), h(ClaimsPanel, { key: 'claims' }), ...groups('档案')],
					设置: [...groups('设置'), h(BackupPanel, { key: 'backup' })],
				},
			})
		}

		function isPngDataUrl(value) {
			return typeof value === 'string' && value.startsWith('data:image/png;base64,')
		}

		function readPixelAppearance() {
			try {
				const raw = window.localStorage.getItem(PIXEL_IMAGE_KEY)
				if (isPngDataUrl(raw)) return { image: raw, kind: 'pixel' }
				const value = JSON.parse(raw)
				return isPngDataUrl(value?.image) ? value : null
			} catch {
				return null
			}
		}

		async function refreshPixelAppearance() {
			const revision = pixelRevision
			try {
				const response = await fetch(PIXEL_IMAGE_URL, { credentials: 'same-origin' })
				if (!response.ok) return pixelAppearance
				const body = await response.json()
				if (revision === pixelRevision && !pixelAppearance?.pending && body?.hasPixel && isPngDataUrl(body.image)) {
					pixelAppearance = { image: body.image, kind: body.kind, clips: body.clips ?? null, features: body.features ?? null }
				}
			} catch { /* 旧宿主继续使用本地形象。 */ }
			return pixelAppearance
		}

		async function applyPixelAppearance(value) {
			pixelRevision++
			pixelAppearance = { ...value, pending: true }
			let storedOnHost = false
			try {
				const body = await postAppearance(PIXEL_IMAGE_URL, value)
				storedOnHost = body.persisted !== false
			} catch { /* 旧宿主用浏览器存储。 */ }
			pixelAppearance = { ...value, pending: !storedOnHost }
			try {
				window.localStorage.setItem(PIXEL_IMAGE_KEY, JSON.stringify(pixelAppearance))
				return true
			} catch { return storedOnHost }
		}

		async function postAppearance(path, value, method = 'POST') {
			const response = await fetch(path, {
				method, credentials: 'same-origin', headers: { 'content-type': 'application/json' },
				body: JSON.stringify(value),
			})
			const body = await response.json().catch(() => null)
			if (!response.ok || !body?.ok) {
				throw new Error(body?.message || body?.errors?.filter((item) => typeof item === 'string').join('；') || '请求未成功，请重试。')
			}
			return body
		}

		const SKIN_CHOICES = [
			['skin_porcelain', '白皙', '#f2c3a7'], ['skin_light', '浅肤', '#e9af8b'], ['skin_tan', '小麦', '#d39a6c'],
			['skin_olive', '橄榄', '#bf8656'], ['skin_brown', '棕肤', '#9c6644'], ['skin_deep', '深肤', '#734431'],
		]
		const HAIR_CHOICES = [
			['hair_black', '黑色', '#2f2836'], ['hair_brown', '棕色', '#7d5130'], ['hair_blonde', '金色', '#e2b75a'],
			['hair_red', '红色', '#c4502e'], ['hair_silver', '银色', '#c4c1cf'], ['hair_blue', '蓝色', '#4f78d0'],
			['hair_pink', '粉色', '#dc6eac'], ['hair_green', '绿色', '#4d9a50'],
		]
		const HAIR_STYLES = [
			['short', '短发'], ['spiky', '短刺发'], ['long', '长发'], ['ponytail', '马尾'], ['bob', '波波头'],
			['bun', '丸子头'], ['mohawk', '莫霍克'], ['braids', '辫发'], ['bald', '无发'], ['curly', '卷发'],
			['sidepart', '侧分'], ['pigtails', '双马尾'],
		]
		const DEFAULT_FEATURES = { skin: 'skin_light', hairColor: 'hair_brown', hairStyle: 'short', gender: 'female' }

		function Decor({ name }) {
			return react.createElement('span', { className: 'deskpet-decor', 'data-art': name, 'aria-hidden': true })
		}

		function WorkshopFrame({ title, mascot, action, children }) {
			const h = react.createElement
			return h('section', { className: 'deskpet-workshop', 'aria-label': title },
				h('header', { className: 'deskpet-workshop-header' },
					h('h3', null, title),
					h('div', { className: 'deskpet-workshop-edges' },
						h(Decor, { name: mascot }), h(Decor, { name: 'star' }), action)),
				children)
		}

		function closestColor(rgb, palette) {
			let best = palette[0][0]
			let distance = Infinity
			for (const [name, , hex] of palette) {
				const candidate = /^#(..)(..)(..)$/.exec(hex).slice(1).map((part) => parseInt(part, 16))
				const next = candidate.reduce((sum, value, channel) => sum + (rgb[channel] - value) ** 2, 0)
				if (next < distance) { best = name; distance = next }
			}
			return best
		}

		// 两颊和发际线取亮度中位数，沿用 src/core/face.js 的采样思路。
		// 没有原生人脸检测时，按已居中的单人照取样，保留可调整的颜色和模板控件。
		function samplePhotoColor(canvas, x, y, radius) {
			const left = clamp(Math.round(x - radius), 0, canvas.width - 1)
			const top = clamp(Math.round(y - radius), 0, canvas.height - 1)
			const width = Math.min(radius * 2 + 1, canvas.width - left)
			const height = Math.min(radius * 2 + 1, canvas.height - top)
			const rgba = canvas.getContext('2d').getImageData(left, top, width, height).data
			const samples = []
			for (let i = 0; i < rgba.length; i += 4) {
				if (rgba[i + 3] > 127) samples.push([rgba[i], rgba[i + 1], rgba[i + 2]])
			}
			const luminance = ([red, green, blue]) => red * .299 + green * .587 + blue * .114
			samples.sort((a, b) => luminance(a) - luminance(b))
			return samples[Math.floor(samples.length / 2)] ?? null
		}

		async function readAppearancePhoto(file, blueprint = false) {
			if (!file || file.size > 20 * 1024 * 1024) throw new Error('请选择 20 MB 以内的照片。')
			const address = URL.createObjectURL(file)
			try {
				const image = new Image()
				image.src = address
				await image.decode()
				const longest = Math.max(image.naturalWidth, image.naturalHeight)
				if (blueprint && longest > 2048) throw new Error('图纸宽高最多 2048 像素。')
				const scale = blueprint ? 1 : Math.min(1, 768 / longest)
				const canvas = document.createElement('canvas')
				canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
				canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
				canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
				return { canvas, png: canvas.toDataURL('image/png') }
			} finally { URL.revokeObjectURL(address) }
		}

		async function suggestPortrait(canvas, selection) {
			let face = selection
			try {
				if (!face && typeof window.FaceDetector === 'function') {
					const faces = await new window.FaceDetector({ maxDetectedFaces: 1, fastMode: true }).detect(canvas)
					face = faces[0]?.boundingBox
				}
			} catch { /* 浏览器或当前运行端没有可用检测器。 */ }
			const { x, y, width, height } = face ?? {
				x: canvas.width * .28, y: canvas.height * .24, width: canvas.width * .44, height: canvas.height * .55,
			}
			const radius = Math.max(1, Math.round(Math.min(width, height) * .045))
			const cheek = samplePhotoColor(canvas, x + width * .31, y + height * .64, radius)
			const hair = samplePhotoColor(canvas, x + width * .5, y - height * .07, radius)
			return {
				features: {
					...DEFAULT_FEATURES,
					skin: cheek ? closestColor(cheek, SKIN_CHOICES) : DEFAULT_FEATURES.skin,
					hairColor: hair ? closestColor(hair, HAIR_CHOICES) : DEFAULT_FEATURES.hairColor,
				},
				faceShape: face ? (height / width > 1.22 ? '偏长' : '偏圆') : null,
			}
		}

		function AppearanceEditor({ isPixel = true, onPixel }) {
			const h = react.createElement
			const [kind, setKind] = react.useState('beads')
			const [cellSize, setCellSize] = react.useState('20')
			const [photo, setPhoto] = react.useState(null)
			const [features, setFeatures] = react.useState(DEFAULT_FEATURES)
			const [result, setResult] = react.useState(null)
			const [phase, setPhase] = react.useState('')
			const [notice, setNotice] = react.useState('')
			const [failed, setFailed] = react.useState(false)
			const fileInput = react.useRef(null)
			const photoCanvas = react.useRef(null)
			const dragStart = react.useRef(null)
			const busy = Boolean(phase)
			const blueprint = kind === 'blueprint'
			const validCell = Number.isInteger(Number(cellSize)) && Number(cellSize) >= 4 && Number(cellSize) <= 256

			function resetPreview() {
				setResult(null)
				setNotice('')
				setFailed(false)
			}

			async function choosePhoto(file) {
				if (!file) return
				resetPreview()
				setPhase('正在读取照片…')
				try {
					const source = await readAppearancePhoto(file, blueprint)
					const suggestion = blueprint ? { features: DEFAULT_FEATURES } : await suggestPortrait(source.canvas)
					photoCanvas.current = source.canvas
					setPhoto({ name: file.name, png: source.png, faceShape: suggestion.faceShape })
					setFeatures(suggestion.features)
				} catch {
					photoCanvas.current = null
					setPhoto(null)
					setFailed(true)
					setNotice(blueprint ? '请选择 20 MB 以内、宽高不超过 2048 像素的图纸。' : '照片读取失败，请重新选择 20 MB 以内的 PNG、JPEG 或 WebP。')
				} finally { setPhase('') }
			}

			function photoPoint(event) {
				const canvas = photoCanvas.current
				const rect = event.currentTarget.getBoundingClientRect()
				const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
				return {
					x: clamp((event.clientX - rect.left - (rect.width - canvas.width * scale) / 2) / scale, 0, canvas.width),
					y: clamp((event.clientY - rect.top - (rect.height - canvas.height * scale) / 2) / scale, 0, canvas.height),
				}
			}

			async function calibratePhoto(event) {
				const start = dragStart.current
				dragStart.current = null
				if (!start || !photoCanvas.current) return
				const end = photoPoint(event)
				const width = Math.abs(end.x - start.x)
				const height = Math.abs(end.y - start.y)
				if (Math.min(width, height) < 8) return
				const suggestion = await suggestPortrait(photoCanvas.current, {
					x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height,
				})
				resetPreview()
				setPhoto((current) => ({ ...current, faceShape: suggestion.faceShape }))
				setFeatures((current) => ({ ...current, skin: suggestion.features.skin, hairColor: suggestion.features.hairColor }))
			}

			async function generate() {
				resetPreview()
				setPhase('正在生成预览…')
				try {
					let body
					if (blueprint) {
						body = await postAppearance('/deskpet/blueprint', { png: photo.png, cellSize: Number(cellSize) })
						if (!body.filled) throw new Error('没有识别到彩色格子。请检查图纸和每格像素数。')
					} else {
						body = kind === 'beads'
							? await postAppearance('/deskpet/beads', { png: photo.png })
							// 像素形态顺带把动作帧要回来（clips:true）：形象和动作出自同一套特征，
							// 一次生成就能存；拼豆那张是格子图，没有"动作"可言。
							: await postAppearance('/deskpet/portrait', { features, clips: kind === 'pixel' })
					}
					if (!isPngDataUrl(body.image)) throw new Error('生成结果缺少预览图片，请重试。')
					setResult(body)
				} catch (error) { setFailed(true); setNotice(error.message) }
				finally { setPhase('') }
			}

			async function apply() {
				setPhase('正在应用…')
				setFailed(false)
				try {
					// 连动作帧和特征一起存：动作帧丢了还能用特征重拼（照片早就不在了）。
					const persisted = await applyPixelAppearance({
						image: result.image,
						kind: blueprint ? 'pixel' : kind,
						clips: result.clips ?? null,
						features: result.features ?? (kind === 'pixel' ? features : null),
					})
					if (!isPixel) {
						try {
							await postAppearance('/deskpet/settings', { patch: { appearanceStyle: 'pixel' } }, 'PUT')
						} catch {
							setFailed(true)
							setNotice(persisted ? '图片已保存，切换桌宠形态失败。可以重试应用。' : '切换桌宠形态失败。预览仍在，可以重试应用。')
							return
						}
						onPixel?.()
					}
					// 应用成功后立即从 host 回拉一次，别等 4 秒轮询：localStorage 失败、
					// 仅靠 host 持久化时，这样马上确认到持久版本，PetOverlay 的 1 秒 tick 随即重绘。
					void refreshPixelAppearance()
					setNotice(persisted ? '已设为桌宠形象。' : '已应用到当前窗口，关闭后需要重新选择。')
				} catch (error) {
					setFailed(true)
					setNotice(String(error?.message ?? error) || '应用失败，请重试。')
				}
				finally { setPhase('') }
			}

			function select(label, key, options) {
				return h('label', { key, style: shapeStyles.field }, label,
				h('select', {
						className: 'deskpet-workshop-select', value: features[key], disabled: busy,
						onChange: (event) => { resetPreview(); setFeatures({ ...features, [key]: event.target.value }) },
					}, options.map(([value, name]) => h('option', { key: value, value }, name))))
			}
			const calibration = kind === 'pixel' && !busy && photo ? {
				draggable: false,
				onPointerDown: (event) => {
					event.currentTarget.setPointerCapture(event.pointerId)
					dragStart.current = photoPoint(event)
				},
				onPointerUp: calibratePhoto,
				onPointerCancel: () => { dragStart.current = null },
			} : null

			return h(WorkshopFrame, { title: '制作桌宠形象', mascot: 'mint' },
				h('div', { className: 'deskpet-workshop-body' },
				h('div', { style: shapeStyles.actions }, [['beads', '拼豆'], ['pixel', '像素小人'], ['blueprint', '导入拼豆图纸']].map(([value, label]) =>
					h('button', {
						key: value, type: 'button', disabled: busy, 'aria-pressed': kind === value,
						className: 'deskpet-workshop-button',
						onClick: () => {
							if (kind === value) return
							resetPreview()
							if (blueprint || value === 'blueprint') { setPhoto(null); photoCanvas.current = null }
							setKind(value)
						},
					}, h(Decor, { name: kind === value ? 'heart' : 'star' }), label))),
				h('div', { style: shapeStyles.fileRow },
					h('input', {
						ref: fileInput, type: 'file', accept: 'image/png,image/jpeg,image/webp', disabled: busy, hidden: true,
						onChange: (event) => { const file = event.currentTarget.files[0]; event.currentTarget.value = ''; void choosePhoto(file) },
					}),
					h('button', { type: 'button', disabled: busy, className: 'deskpet-workshop-button', onClick: () => fileInput.current?.click() },
						blueprint ? (photo ? '更换图纸' : '选择图纸') : (photo ? '更换照片' : '选择照片')),
					photo?.name ? h('span', { style: { ...shapeStyles.note, overflowWrap: 'anywhere' } }, photo.name) : null),
				blueprint ? h('div', null,
					h('p', { style: shapeStyles.note }, '请先裁去图例和页边，从左上角第一格开始。填写原图中每格的像素数。'),
					h('label', { style: shapeStyles.field }, '每格像素数（4–256）',
						h('input', { type: 'number', min: 4, max: 256, step: 1, value: cellSize, disabled: busy,
							'aria-invalid': !validCell,
							onChange: (event) => { resetPreview(); setCellSize(event.target.value) } }))) : null,
				photo && kind === 'pixel' ? h('div', null,
					h('p', { style: shapeStyles.note }, photo.faceShape
						? `脸部比例${photo.faceShape}。可在原图重框脸部，或手动调整颜色和模板。`
						: '颜色取自照片中央附近。可在原图拖框选中脸部，也可以直接调整颜色。'),
					h('div', { className: 'deskpet-workshop-fields' }, [
						select('肤色', 'skin', SKIN_CHOICES), select('发色', 'hairColor', HAIR_CHOICES),
						select('发型', 'hairStyle', HAIR_STYLES), select('角色模板', 'gender', [['female', '模板一'], ['male', '模板二']]),
					])) : null,
				h('div', { className: 'deskpet-workshop-grid' }, [
					['原图', photo?.png], ['生成结果', result?.image],
				].map(([label, source], index) => h('figure', { key: label, style: shapeStyles.figure },
					h('figcaption', { className: 'deskpet-workshop-tag' }, label),
					h('div', { className: 'deskpet-workshop-preview', 'data-result': index ? '' : undefined }, source
						? h('div', { className: 'deskpet-workshop-avatar' }, h('img', {
							alt: label, src: source, ...(!index ? calibration : null),
							style: {
								...shapeStyles.image, imageRendering: index ? 'pixelated' : 'auto',
								...(!index && calibration ? { cursor: 'crosshair', touchAction: 'none' } : null),
							},
						}))
						: h('span', { style: shapeStyles.note }, index ? '生成后在这里预览' : blueprint ? '选择一张图纸' : '选择一张照片'))))),
				result && kind === 'beads' ? h('p', { style: shapeStyles.note },
					`${result.filled ?? '—'} 颗豆 · ${result.colorsUsed ?? '—'} 种颜色`) : null,
				result && blueprint ? h('p', { style: shapeStyles.note }, `${result.cols} × ${result.rows} 格 · ${result.filled} 个彩色格`) : null,
				h('div', { style: shapeStyles.actions },
					h('button', { type: 'button', disabled: busy || !photo || (blueprint && !validCell), className: 'deskpet-workshop-button', onClick: generate }, '生成预览'),
					h('button', { type: 'button', disabled: busy || !result, className: 'deskpet-workshop-button is-primary', onClick: apply },
						h(Decor, { name: 'check' }), '设为桌宠形象')),
				phase || notice ? h('p', { role: failed ? 'alert' : 'status', style: failed ? styles.error : shapeStyles.note }, phase || notice) : null))
		}

		const MOOD_LABELS = { neutral: '平静', happy: '心情不错', excited: '有点兴奋', down: '有点低落', tired: '有点累', hurt: '有点受伤' }

		async function readStatus() {
			for (const path of ['/deskpet/status', '/deskpet/state']) {
				try {
					const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' })
					if (!response.ok) continue
					const body = await response.json()
					if (!body || body.ok === false || typeof body !== 'object') continue
					if (path.endsWith('/status')) return { body, partial: false }
					return { body: { emotion: { ...body.emotion, mood: body.mood } }, partial: true }
				} catch { /* 兼容还没有状态汇总接口的宿主。 */ }
			}
			return null
		}

		function StatusPanel({ open = true, onToggle } = {}) {
			const h = react.createElement
			const [result, setResult] = react.useState(null)
			const [availability, setAvailability] = react.useState(null)
			react.useEffect(() => {
				if (!open) return
				let alive = true
				let loading = false
				async function update() {
					if (loading) return
					loading = true
					const next = await readStatus()
					loading = false
					if (!alive) return
					setAvailability(next ? (next.partial ? 'partial' : 'full') : 'offline')
					if (next) setResult((previous) => {
						if (next.partial && previous && !previous.partial) return previous
						return { ...next, at: Date.now() }
					})
				}
				void update()
				const timer = window.setInterval(update, POLL_MS)
				return () => { alive = false; window.clearInterval(timer) }
			}, [open])
			const data = result?.body
			const mood = data?.emotion?.mood
			const label = data?.emotion?.describe || MOOD_LABELS[mood] || '—'
			const number = (value) => Number.isFinite(value) ? String(value) : '—'
			const fraction = (value) => Number.isFinite(value) ? Math.round(clamp(value, 0, 1) * 100) : null
			const connection = fraction(data?.emotion?.values?.connection)
			const fatigue = fraction(data?.emotion?.values?.fatigue)
			const groups = [
				['情绪', 'heart', [['状态', label], ['亲近感', connection, 'connection'], ['困倦', fatigue, 'fatigue']]],
				['记忆', 'star', [['记下的事', number(data?.memory?.total)], ['话题', number(data?.memory?.topics)]]],
				['承诺', 'check', [['待完成', number(data?.commitments?.open)], ['到期', number(data?.commitments?.due)], ['已完成', number(data?.commitments?.done)]]],
				['今日活动', 'sun', [['对话轮次', number(data?.today?.turns)], ['用户消息', number(data?.today?.userMessages)],
					['新增记忆', number(data?.today?.memories)], ['工具调用', number(data?.today?.toolCalls)]]],
			]
			let detail = null
			if (availability === 'offline') detail = '暂时无法刷新'
			if (availability === 'partial') detail = result?.partial ? '其他数据等待状态接口接入' : '汇总暂时无法刷新，显示上次数据'
			const cards = groups.map(([heading, art, entries]) => h('section', { key: heading, className: 'deskpet-workshop-card' },
				h('h4', { className: 'deskpet-workshop-tag' }, heading),
				h('span', { className: 'deskpet-workshop-tile', 'aria-hidden': true }, h(Decor, { name: art })),
				h('dl', null, entries.map(([key, value, track]) => h('div', { key, className: 'deskpet-workshop-metric' },
					h('dt', null, key),
					h('dd', null, track && value !== null ? `${value}%` : value ?? '—'),
					track && value !== null ? h('div', { className: 'deskpet-workshop-meter', 'data-track': track, 'aria-hidden': true },
						h('span', { style: { width: `${value}%` } })) : null)))))
			const action = onToggle ? h('button', {
				type: 'button', className: 'deskpet-workshop-button', 'aria-expanded': open, onClick: onToggle,
			}, h(Decor, { name: open ? 'close' : 'check' }), open ? '收起状态' : '查看状态') : null
			return h(WorkshopFrame, { title: '桌宠状态', mascot: 'cat', action },
				open ? h('div', { className: 'deskpet-workshop-body' },
					h('div', { className: 'deskpet-workshop-grid' }, cards),
					h('p', { className: 'deskpet-workshop-updated' }, [
						detail, result?.at ? `更新于 ${new Date(result.at).toLocaleTimeString()}` : null,
					].filter(Boolean).join(' · ') || '正在读取…')) : null)
		}

		/** 一个字段。类型只有五种，全部在这里收口。 */
		function Field({ item, value, onChange }) {
			const h = react.createElement
			const dim = item.visible === false

			let control = null
			if (item.type === 'boolean') {
				control = h('input', {
					type: 'checkbox',
					checked: Boolean(value),
					onChange: (e) => onChange(e.target.checked),
				})
			} else if (item.type === 'enum') {
				control = h('select', {
					value: String(value ?? ''),
					style: styles.input,
					onChange: (e) => onChange(e.target.value),
				}, (item.options ?? []).map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label ?? opt.value)))
			} else if (item.type === 'text') {
				control = h('textarea', {
					value: String(value ?? ''),
					rows: 3,
					placeholder: item.placeholder ?? '',
					style: { ...styles.input, resize: 'vertical', minHeight: 62 },
					onChange: (e) => onChange(e.target.value),
				})
			} else if (item.type === 'number') {
				control = h('input', {
					type: 'number',
					value: value ?? '',
					min: item.min,
					max: item.max,
					step: item.step ?? 1,
					style: { ...styles.input, width: 120 },
					onChange: (e) => {
						// 空字符串不能变成 0 —— 用户清空输入框是想重输，不是想设成 0。
						// 传 '' 上去由宿主侧 coercePatch 挡下来，比偷偷写个 0 好。
						const raw = e.target.value
						onChange(raw === '' ? '' : Number(raw))
					},
				})
			} else if (item.type === 'color') {
				// 颜色：一个小色块 + 一个十六进制输入框。两个控件写同一个值。
				control = h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
					h('input', {
						type: 'color',
						value: String(value ?? '#000000'),
						title: item.label,
						style: { width: 30, height: 30, padding: 0, border: '2px solid ' + SV.ink, borderRadius: 0, background: SV.paper, cursor: 'pointer' },
						onChange: (e) => onChange(e.target.value),
					}),
					h('input', {
						type: 'text',
						value: String(value ?? ''),
						placeholder: item.placeholder ?? '#rrggbb',
						style: { ...styles.input, width: 90 },
						onChange: (e) => onChange(e.target.value),
					}),
				)
			} else {
				control = h('input', {
					type: 'text',
					value: String(value ?? ''),
					placeholder: item.placeholder ?? '',
					style: styles.input,
					onChange: (e) => onChange(e.target.value),
				})
			}

			return h('label', { className: 'deskpet-workbench-field', style: { ...styles.field, opacity: dim ? 0.5 : 1 } },
				h('div', { style: styles.fieldText },
					h('div', { style: styles.fieldLabel }, item.label ?? item.key),
					item.hint ? h('div', { style: styles.fieldHint }, item.hint) : null),
				h('div', { style: styles.fieldControl }, control))
		}

		const styles = {
			page: { padding: '20px 24px 56px', maxWidth: 820, fontFamily: PIXEL_FONT, color: SV.ink },
			titleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
			title: { fontSize: 18, fontWeight: 700, margin: 0, color: SV.ink },
			group: { marginBottom: 24, borderTop: '2px solid ' + SV.wood, paddingTop: 14 },
			groupHead: { marginBottom: 12 },
			groupLabel: { fontSize: 15, fontWeight: 700, color: SV.ink },
			groupHint: { fontSize: 12, color: SV.muted, marginTop: 3, lineHeight: 1.5 },
			field: { display: 'flex', gap: 14, alignItems: 'flex-start', padding: '8px 0' },
			fieldText: { flex: '1 1 auto', minWidth: 0 },
			fieldLabel: { fontSize: 13, lineHeight: 1.5, color: SV.ink },
			fieldHint: { fontSize: 12, color: SV.muted, marginTop: 2, lineHeight: 1.55 },
			fieldControl: { flex: '0 0 auto', display: 'flex', alignItems: 'center', paddingTop: 2 },
			input: { fontSize: 13, padding: '5px 8px', borderRadius: 0, border: '2px solid ' + SV.ink, background: SV.paper, color: SV.ink, minWidth: 200, fontFamily: PIXEL_FONT },
			btn: { fontSize: 13, padding: '6px 14px', borderRadius: 0, border: '2px solid ' + SV.ink, background: SV.paper, color: SV.ink, cursor: 'pointer', fontFamily: PIXEL_FONT, boxShadow: SHADOW_SM },
			btnPrimary: { borderColor: SV.ink, background: SV.grass, color: SV.ink },
			hint: { fontSize: 13, color: SV.muted },
			error: { fontSize: 13, color: '#a33', padding: '8px 10px', borderRadius: 0, border: '2px solid #a33', background: '#f6e2d8', marginBottom: 12, lineHeight: 1.55, fontFamily: PIXEL_FONT },
			warn: { fontSize: 13, color: '#8a5a00', padding: '8px 10px', borderRadius: 0, border: '2px solid #8a5a00', background: '#f6ecc8', marginBottom: 12, lineHeight: 1.55, fontFamily: PIXEL_FONT },
			ok: { fontSize: 13, color: '#2f6d3f', padding: '8px 10px', borderRadius: 0, border: '2px solid #2f6d3f', background: '#e2efd8', marginBottom: 12, lineHeight: 1.55, fontFamily: PIXEL_FONT },
			// 长文本导入（聊天记录）：一大块贴文本的地方 + 拖文件区 + 提取预览。
			importBox: { borderTop: '2px dashed ' + SV.wood, paddingTop: 16, marginTop: 20 },
			dropZone: { border: '2px dashed ' + SV.wood, padding: '12px', textAlign: 'center', background: SV.paper, marginTop: 8 },
			dropZoneActive: { background: '#e2efd8', borderColor: SV.grass },
			importPreview: { border: '2px solid ' + SV.wood, background: SV.paper, padding: '10px 12px', marginTop: 12 },
			importTextarea: { fontSize: 12, padding: 8, borderRadius: 0, border: '2px solid ' + SV.ink, background: SV.paper, color: SV.ink, fontFamily: PIXEL_FONT, width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 120, lineHeight: 1.5 },
			previewRow: { fontSize: 12, color: SV.ink, marginTop: 4, lineHeight: 1.6 },
			previewTag: { display: 'inline-block', fontSize: 12, padding: '2px 8px', margin: '2px 4px 2px 0', border: '1px solid ' + SV.wood, background: SV.cream },
			// 撤销面板：一条条摊开"它自己记下的事"，逐条留/撤。
			claimsBox: { borderTop: '2px dashed ' + SV.wood, paddingTop: 16, marginTop: 20 },
			claimRow: { border: '2px solid ' + SV.wood, background: SV.paper, padding: '8px 10px', marginTop: 8 },
			claimHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
			claimState: { fontSize: 11, padding: '1px 6px', border: '1px solid ' + SV.muted, color: SV.muted, whiteSpace: 'nowrap' },
			claimStatePending: { borderColor: '#8a5a00', color: '#8a5a00', background: '#f6ecc8' },
			claimStateDropped: { borderColor: '#a33', color: '#a33', background: '#f6e2d8' },
			claimText: { fontSize: 12, color: SV.muted, marginTop: 4, lineHeight: 1.55, wordBreak: 'break-word' },
			claimActions: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 },
			btnSmall: { fontSize: 12, padding: '3px 10px' },
			btnDanger: { borderColor: '#a33', color: '#a33' },
			// 档案查看：注入模型的原话 / 完整 Markdown 用等宽块原样摊开。
			renderedBlock: { fontSize: 12, color: SV.ink, background: SV.cream, border: '2px solid ' + SV.wood, padding: '10px 12px', marginTop: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: PIXEL_FONT, lineHeight: 1.6, maxHeight: 320, overflow: 'auto' },
		}
		function DeskpetTheme() {
			const h = react.createElement
			// Sprout Lands UI Pack 是 non-commercial + no-redistribution，已停止打包；
			// 这里只注入内联平铺样式（纯 CSS 几何），不加载任何第三方图片素材。
			return h(react.Fragment, null,
				h('style', null, WORKSHOP_CSS))
		}

		const WORKSHOP_CSS = `
			.deskpet-workshop.deskpet-workbench-board {width:auto; max-width:760px; min-width:0; margin:18px auto;}
			.deskpet-workshop.deskpet-workbench-board::before {inset:-15px; border-width:7px; border-style:double; border-color:#a77b52}
			.deskpet-workbench-header {display:flex; justify-content:space-between; flex-wrap:wrap; align-items:center;
				gap:10px; padding:12px; background:#f6e8cc; border-bottom:2px solid #a77b52}
			.deskpet-workbench-header h2 {margin:0; font-size:18px; overflow-wrap:anywhere}
			.deskpet-workbench-header-actions {display:flex; align-items:center; gap:8px; margin-inline-start:auto}
			.deskpet-workbench-header-actions [data-art="star"] {background:#92713d;
				clip-path:polygon(50% 0,63% 36%,100% 50%,63% 64%,50% 100%,37% 64%,0 50%,37% 36%)}
			.deskpet-workshop-nav {display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:6px; padding:10px 12px}
			.deskpet-workshop-nav .deskpet-workshop-button {min-height:36px; min-width:0; justify-content:center; text-align:center; border-width:2px}
			.deskpet-workshop-page, .deskpet-workbench-notice {min-width:0; padding:0 12px 12px; overflow-wrap:anywhere}
			.deskpet-workshop-page[hidden] {display:none!important}
			.deskpet-workbench-card {min-width:0; background:#fff8e8; border:2px solid #c69e73!important;
				padding:12px!important; margin:0 0 10px!important; box-shadow:inset 0 0 0 2px #f3e4c9}
			.deskpet-workbench-card h3, .deskpet-workbench-card p {margin:0}
			.deskpet-workbench-card h3 {font-size:15px}
			.deskpet-workbench-card p {margin-top:4px}
			.deskpet-workbench-pet {display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:12px}
			.deskpet-workbench-pet .deskpet-workshop-avatar {display:grid; place-items:center; width:68px; border-width:6px}
			.deskpet-workbench-help {font-size:12px; color:#765633}
			.deskpet-workbench-actions {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,100px),1fr)); gap:8px; margin-top:8px}
			.deskpet-workbench-actions > button {min-width:0; min-height:36px; justify-content:center; text-align:center; overflow-wrap:anywhere}
			.deskpet-workbench-board .deskpet-panel-actions > button {min-width:0; min-height:36px; flex:1 1 104px; overflow-wrap:anywhere}
			.deskpet-workbench-card input:not([type=checkbox]):not([type=radio]), .deskpet-workbench-card select {max-width:100%; min-width:0!important; box-sizing:border-box}
			.deskpet-memory-layout {display:grid; grid-template-columns:minmax(0,1fr); align-items:start; gap:10px; margin-top:10px}
			.deskpet-memory-list {display:grid; gap:6px; min-width:0; max-height:300px; overflow-y:auto; padding:3px}
			.deskpet-memory-list .deskpet-memory-entry {display:grid; min-width:0; border-width:2px; padding:6px 8px; overflow-wrap:anywhere}
			.deskpet-memory-entry small {font-weight:400; color:#765633}
			.deskpet-memory-detail {min-width:0; padding:10px; border:2px solid #c69e73; background:#fffdf4}
			@media(min-width:515px) {
				.deskpet-memory-layout:has(.deskpet-memory-detail) {grid-template-columns:minmax(0,2fr) minmax(0,3fr)}
			}
			.deskpet-workbench-board .deskpet-workshop-page .deskpet-workshop {margin:0 0 10px; border-width:3px}
			.deskpet-workbench-board .deskpet-workshop-page .deskpet-workshop::before {display:none}
			.deskpet-workbench-header-actions .deskpet-workshop-button, .deskpet-workbench-actions .deskpet-workshop-button {border-width:2px}
			.deskpet-workbench-board :focus-visible {outline:2px solid #365321; outline-offset:2px}
			@media(max-width:360px) {
				.deskpet-workshop-nav, .deskpet-workshop-page {padding-inline:8px}
				.deskpet-workshop-nav .deskpet-workshop-button {padding-inline:1px}
				.deskpet-workbench-pet {grid-template-columns:minmax(0,1fr)}
				.deskpet-workbench-field {flex-wrap:wrap}
			}
			.deskpet-workshop {
				box-sizing:border-box; position:relative; isolation:isolate; margin:22px 10px 28px;
				border:12px solid #ddbf92; border-image:var(--dp-frame,none) 14 stretch;
				background:#faf0d7; color:#49361f; font:14px/1.5 ${BODY_FONT};
			}
			.deskpet-workshop::before {
				content:''; position:absolute; z-index:2; inset:-24px; pointer-events:none;
				border:13px solid #aa8056; border-image:var(--dp-wood,none) 8 stretch;
				image-rendering:pixelated;
			}
			.deskpet-workshop-header {
				position:relative; min-height:56px; padding:8px 12px 12px;
				display:flex; flex-wrap:wrap; gap:6px 12px; justify-content:space-between; align-items:center;
				background:#f6e8cc; color:#463821;
			}
			.deskpet-workshop-header::after, .deskpet-workshop-updated::before {
				content:''; position:absolute; left:0; right:0; height:4px;
				background:var(--dp-rule,linear-gradient(#ac906b,#ac906b)) center/100% 100% no-repeat;
				image-rendering:pixelated;
			}
			.deskpet-workshop-header::after {bottom:0}
			.deskpet-workshop-header h3 {
				display:flex; align-items:center; gap:8px; margin:0; min-width:0;
				font:700 17px/1.3 ${PIXEL_FONT}; overflow-wrap:anywhere;
			}
			.deskpet-workshop-header h3::before {
				content:''; width:24px; height:24px; flex:none;
				background:var(--dp-wood,none) center/contain no-repeat; image-rendering:pixelated;
			}
			.deskpet-workshop-edges {display:flex; align-items:center; gap:5px; flex-wrap:wrap}
			.deskpet-workshop-body {padding:10px 12px 12px}
			.deskpet-decor {display:inline-block; flex:none; width:14px; height:14px; background:center/contain no-repeat; image-rendering:pixelated}
			.deskpet-decor[data-art="star"] {background-image:var(--dp-star,none)}
			.deskpet-decor[data-art="heart"] {background-image:var(--dp-heart,none)}
			.deskpet-decor[data-art="check"] {background-image:var(--dp-check,none)}
			.deskpet-decor[data-art="close"] {background-image:var(--dp-close,none)}
			.deskpet-decor[data-art="sun"] {background-image:var(--dp-sun,none)}
			.deskpet-workshop-edges .deskpet-decor[data-art="cat"], .deskpet-workshop-edges .deskpet-decor[data-art="mint"] {width:38px; height:38px}
			.deskpet-decor[data-art="cat"] {background-image:var(--dp-cat,none)}
			.deskpet-decor[data-art="mint"] {background-image:var(--dp-mint,none)}
			.deskpet-workshop-button, .deskpet-workshop-select {
				box-sizing:border-box; min-height:34px; border:7px solid #d6b589;
				border-image:var(--dp-button,none) 8 fill stretch; background:#ecd8b5;
				padding:0 5px; color:inherit; font:600 13px/1.35 ${PIXEL_FONT}; image-rendering:pixelated;
			}
			.deskpet-workshop-button {display:inline-flex; align-items:center; gap:4px; cursor:pointer; text-align:left}
			.deskpet-workshop-button[aria-pressed=true], .deskpet-workshop-button.is-primary,
			.deskpet-workshop-button[aria-expanded=false] {
				border-color:#a2b397; border-image-source:var(--dp-sage,none); background-color:#dce5cf; color:#30462c;
			}
			.deskpet-workshop-button:active:not(:disabled) {border-image-source:var(--dp-pressed,none); transform:translateY(1px)}
			.deskpet-workshop-button:disabled, .deskpet-workshop-select:disabled {opacity:.55; cursor:default}
			.deskpet-workshop-button:focus-visible, .deskpet-workshop-select:focus-visible {outline:2px solid #3c6241; outline-offset:2px}
			.deskpet-workshop-fields, .deskpet-workshop-grid {display:grid; gap:10px; margin-top:12px}
			.deskpet-workshop-fields {grid-template-columns:repeat(auto-fit,minmax(min(100%,105px),1fr))}
			.deskpet-workshop-grid {grid-template-columns:repeat(auto-fit,minmax(min(100%,max(178px,calc((100% - 10px) / 2))),1fr))}
			.deskpet-workshop-select {
				appearance:none; min-width:0; width:100%; border-width:5px; padding-right:20px;
				border-image:var(--dp-card,none) 7 fill stretch;
				font:13px/1.35 ${BODY_FONT};
			}
			.deskpet-workshop-fields label {position:relative}
			.deskpet-workshop-fields label::after {
				content:''; position:absolute; bottom:10px; right:9px; width:12px; height:12px;
				background:var(--dp-arrow,conic-gradient(from 45deg at 50% 70%,transparent 0 25%,#6c573a 0 50%,transparent 0)) center/contain no-repeat;
				image-rendering:pixelated; pointer-events:none;
			}
			.deskpet-workshop-tag {
				display:table; position:relative; margin:0 0 3px; padding:0 5px;
				border:5px solid #ceb18c; border-image:var(--dp-tag,none) 3 fill stretch;
				background:#ebd9b8; color:#543c24; font:700 12px/1.3 ${PIXEL_FONT}; image-rendering:pixelated;
			}
			.deskpet-workshop-preview {
				display:grid; place-items:center; min-height:152px; border:7px solid #c6a378;
				border-image:var(--dp-card,none) 8 stretch; padding:4px;
				background:repeating-conic-gradient(#f8eccf 0% 25%, #e9d7ae 0% 50%) 0 0/16px 16px;
			}
			.deskpet-workshop-preview[data-result] {border-image-source:var(--dp-sage,none)}
			.deskpet-workshop-avatar {
				box-sizing:border-box; display:grid; width:min(100%,130px); aspect-ratio:1; border:11px solid #bd9a65;
				border-image:var(--dp-wood,none) 7 fill stretch; background:#f3e5c7; image-rendering:pixelated;
			}
			.deskpet-workshop-preview[data-result] .deskpet-workshop-avatar {border-image-source:var(--dp-avatar,none)}
			.deskpet-workshop-card {
				position:relative; min-width:0; margin-top:5px; padding:12px 9px 9px;
				border:6px solid #d7bd98; border-image:var(--dp-card,none) 8 stretch; background:#fff8e8;
				image-rendering:pixelated;
			}
			.deskpet-workshop-card:nth-child(even) {border-image-source:var(--dp-sage,none)}
			.deskpet-workshop-card .deskpet-workshop-tag {margin:-22px 26px 7px 0}
			.deskpet-workshop-tile {
				display:grid; place-items:center; position:absolute; right:3px; top:4px; width:24px; height:24px;
				border:5px solid #d7bd98; border-image:var(--dp-card,none) 7 fill stretch; background:#eedebf;
			}
			.deskpet-workshop-card:nth-child(even) .deskpet-workshop-tile {border-image-source:var(--dp-sage,none)}
			.deskpet-workshop-card dl {margin:0}
			.deskpet-workshop-metric {
				display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:5px;
				padding:4px 0; border-bottom:1px dashed #cdbb9b; font-size:13px; font-variant-numeric:tabular-nums;
			}
			.deskpet-workshop-metric:first-child {padding-right:30px}
			.deskpet-workshop-metric:last-child {border-bottom:none}
			.deskpet-workshop-metric dd {margin:0; font-weight:650}
			.deskpet-workshop-meter {
				grid-column:1/-1; box-sizing:border-box; height:11px; margin-top:2px;
				border:3px solid #ab977c; border-image:var(--dp-rail,none) 5 stretch; background:#eee2c5;
			}
			.deskpet-workshop-meter span {display:block; height:100%; background:#72905d var(--dp-fill,none) center/100% 100% no-repeat}
			.deskpet-workshop-meter[data-track="fatigue"] span {background-color:#af855f; background-image:var(--dp-calm,none)}
			.deskpet-workshop-updated {position:relative; margin:12px 0 0; padding-top:7px; font-size:12px; color:#6b4423}
			.deskpet-workshop-updated::before {top:0}
			@media(max-width:490px) {
				.deskpet-workshop {border-width:8px; margin-inline:6px}
				.deskpet-workshop::before {border-width:10px; inset:-17px}
				.deskpet-workshop-edges .deskpet-decor[data-art="cat"], .deskpet-workshop-edges .deskpet-decor[data-art="mint"] {width:25px; height:25px}
			}
		`
		const shapeStyles = {
			actions: { display: 'flex', flexWrap: 'wrap', gap: 8, margin: '10px 0' },
			field: { display: 'grid', gap: 5, minWidth: 0, fontFamily: BODY_FONT, fontSize: 14 },
			fileRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
			figure: { minWidth: 0, margin: 0 },
			image: { display: 'block', width: '100%', height: '100%', minHeight: 0, aspectRatio: '1', objectFit: 'contain' },
			note: { fontSize: 13, lineHeight: 1.55, color: SV.outer, fontFamily: BODY_FONT },
		}

		function moodColor(mood) {
			return {
				happy: '#f6c453',
				excited: '#f2913f',
				down: '#7c8aa0',
				tired: '#9aa3b2',
				hurt: '#c9738a',
				neutral: '#8fb3c9',
			}[mood] ?? '#8fb3c9'
		}

		function clamp(n, lo, hi) {
			return Math.max(lo, Math.min(hi, Number(n) || 0))
		}

		function readPos() {
			try {
				const raw = localStorage.getItem(POS_KEY)
				if (raw) return JSON.parse(raw)
			} catch {
				/* 隐私模式下 localStorage 会抛 */
			}
			return { right: 24, bottom: 120 }
		}

		function writePos(pos) {
			try {
				localStorage.setItem(POS_KEY, JSON.stringify(pos))
			} catch {
				/* 忽略 */
			}
		}

		exports.apply = apply
		exports.inject = inject
	exports.internals = Object.freeze({
		PetOverlay, PixelPet, PixelSprite, pickPixelClip, ChatBox, SettingsPanel, ImportPanel, ClaimsPanel, ProfilePanel, InterviewPanel, DiaryPanel, MemoryPanel, BackupPanel, Field, moodColor, clamp, speak, createRecognizer,
		AppearanceEditor, StatusPanel, DeskpetTheme, GrowthPanel, Workbench, WorkbenchPet,
		// A1/A2：两个 renderer 共用的表情叠层 hook 和小音效播放器。
		playSfx, unlockSfx, useExpressionOverlay, expressionUrl,
		// SFX 音量面板：只控制小音效，与 TTS 朗读无关。renderer.js 按这些名字消费。
		getSfxVolume, setSfxVolume, getSfxMuted, setSfxMuted, SfxVolumePanel,
		getPixelAppearance: () => pixelAppearance, refreshPixelAppearance,
	})
		return module.exports
	},
})
