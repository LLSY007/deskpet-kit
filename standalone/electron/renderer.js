// renderer.js —— 把 client.js 暴露的 internals 装进透明窗里。
//
// client.js 是纯 DOM/React，独立版在这里复用形象、对话和设置组件：
//   PixelPet（16×16 星露谷像素小人）、ChatBox（对话输入框，内部 POST /deskpet/say）、
//   PetOverlay 里的"点击 vs 拖拽"判定逻辑（这里重写一版，把拖拽接上窗口移动）。
// 气泡则自己画一版星露谷对话框，因为 client.js 的气泡是 PetOverlay 内部样式，
// 没单独导出，但配色（SV）和字体（PIXEL_FONT）完全照它那套来。
//
// 数据通路同 client.js：轮询 GET /deskpet/state。fetch 已在 renderer.html 里被
// 重写到本地服务，失败时退回内置 mock state —— 保证"壳能独立渲染界面"。
//
// 首次启动：runtime 的 GET /deskpet/config 回 hasKey:false 时弹设置浮层，
// 让用户直接填 API key（写进 ~/.deskpet/config.json），不用手改 JSON。

(function () {
  'use strict'

  var React = window.React
  var ReactDOM = window.ReactDOM
  var internals = window.__ModuleLoader__ && window.__ModuleLoader__.deskpet
    && window.__ModuleLoader__.deskpet.internals
  if (!React || !ReactDOM || !internals) {
    document.getElementById('pet-root').textContent = '桌宠组件没加载出来'
    return
  }

  var h = React.createElement
  var PixelPet = internals.PixelPet
  var ChatBox = internals.ChatBox
  var AppearanceEditor = internals.AppearanceEditor
  var StatusPanel = internals.StatusPanel
  var Workbench = internals.Workbench
  var WorkbenchPet = internals.WorkbenchPet
  var moodColor = internals.moodColor
  var clamp = internals.clamp
  var speak = internals.speak
  // A1/A2：复用 client.js 的表情叠层 hook 和小音效播放器（同一个模块实例）。
  // 老版本 client.js 没导出时给个无 hook 的空实现，保证下面的 hook 调用次数稳定。
  var useExpressionOverlay = internals.useExpressionOverlay || function () { return null }
  var playSfx = internals.playSfx || function () {}
  var unlockSfx = internals.unlockSfx || function () {}
  // 🔈 音量：复用 client.js 的 SFX 音量 API 和木框浮层组件（同一个模块实例）。
  // 同 A1/A2 的兜底模式：老版本 client.js 没导出时给空实现；SfxVolumePanel 为 null
  // 就不挂载浮层，保证下面的菜单项点了也不会报错。
  var getSfxVolume = internals.getSfxVolume || function () { return 0.5 }
  var setSfxVolume = internals.setSfxVolume || function () {}
  var getSfxMuted = internals.getSfxMuted || function () { return false }
  var setSfxMuted = internals.setSfxMuted || function () {}
  var SfxVolumePanel = internals.SfxVolumePanel || null
  // 面板组件：Web 版挂在 SettingsPanel 的各分组里，独立版这里逐一分组挂进 Workshop。
  var ProfilePanel = internals.ProfilePanel
  var ClaimsPanel = internals.ClaimsPanel
  var ImportPanel = internals.ImportPanel
  var InterviewPanel = internals.InterviewPanel
  var GrowthPanel = internals.GrowthPanel
  var DiaryPanel = internals.DiaryPanel
  var MemoryPanel = internals.MemoryPanel
  var BackupPanel = internals.BackupPanel

  // ── 星露谷主题（与 client.js 的 SV 完全一致，避免两处漂移） ──
  var SV = {
    cream: '#f5e6c8',
    ink: '#3e2a14',
    wood: '#7a5a2e',
    grass: '#7cb82e',
    paper: '#fffdf4',
    muted: '#8a6a3e',
    outer: '#6b4423',
  }
  // 与 client.js 的 PIXEL_FONT 完全一致（C 档中文正文栈；Zpix 第三位兜底）。
  // 注意：独立版 file:// 下这些 @font-face 字体无法经 CSS 加载（preload 只提供 JS fetch 桥），
  // 会优雅降级回退系统字体——与 A 档表情叠层在独立版的降级同款处理。
  var PIXEL_FONT = "'Fusion Pixel 12px','Z Labs Pixel 12px','Zpix','Cubic 11','Sarasa Mono SC',ui-monospace,'SFMono-Regular',Menlo,monospace"
  var PANEL_BORDER = '2.5px solid ' + SV.ink
  var PANEL_SHADOW = '3px 3px 0 rgba(62,42,20,.22)'

  var POLL_MS = 4000
  var BUBBLE_MS = 6000

  // ── 右键菜单：唯一定义处 ──
  //
  // 以前这份数组在 openContextMenu() 和渲染处各写了一遍，改一处忘一处就会出现
  // "菜单里有的项点了没反应"。现在只有一个来源。
  //
  // 为什么要加「收起」「退出桌宠」：窗口 frame:false 没有关闭按钮，Info.plist
  // 里的 LSUIElement 又让应用没有 Dock 图标 —— 原来唯一的退出入口是菜单栏那个
  // 小像素小人，而 macOS 菜单栏图标太多时它会被折叠进 « 里，用户就再也找不回
  // 退出路径。这两条是补上的、用户自己一定找得到的路。
  var MENU_ITEMS = [
    { label: '聊天' },
    { label: '让它说说最近想起什么' },
    { label: '打开设置' },
    { label: '🔈 音量' },
    { divider: true },
    { label: '收起桌宠' },
    { label: '退出桌宠' },
  ]
  // 菜单底部那行小字：告诉用户"收起之后怎么叫回来"，不然像是把人关在门外。
  var MENU_HINT = '收起后：菜单栏小像素小人 ›「显示桌宠」'

  // 兜底 state：服务没起（或还没连上 A）时，也能画出一个能看的桌宠。
  var MOCK_STATE = {
    name: '桌宠',
    mood: 'happy',
    emotion: null,
    bubble: { text: '我是独立桌宠，填个 API key 就能自己跑～', at: Date.now() },
    visible: true,
    appearanceStyle: 'pixel',
    pixelSkin: '#f2c994',
    pixelHair: '#6b4226',
    pixelCloth: '#7cb82e',
    at: Date.now(),
  }

  // ── 配置接口（standalone/runtime/config-route.js） ──────────────────
  // GET 只回 { hasKey, baseURL, model }，永远不回 apiKey —— 所以整包塞进
  // React state 是安全的，页面上也不会有第二个地方能看到 key。
  var CONFIG_URL = '/deskpet/config'

  function readConfig() {
    return fetch(CONFIG_URL, { credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) throw new Error('config status ' + r.status)
        return r.json()
      })
  }

  function postConfig(patch) {
    return fetch(CONFIG_URL, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }).then(function (r) {
      return r.json().then(function (body) {
        if (!r.ok || !body || body.ok !== true) {
          var why = (body && body.error) || ('status ' + r.status)
          throw new Error(why)
        }
        return body
      }, function () {
        // 非 JSON 响应（比如中间被拦掉）也要当失败，不能当成存好了。
        throw new Error('status ' + r.status)
      })
    })
  }

  // 只读验证端点：真的连一次模型服务，看 key / baseURL / model 能不能用。
  // 不带 body 时用已存配置，带 { apiKey?, baseURL?, model? } 时验证刚填的这组。
  // 返回 { ok, error?, status?, detail? } —— 响应里没有 apiKey，放心透传。
  function verifyConfig(patch) {
    return fetch(CONFIG_URL + '/verify', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch || {}),
    }).then(function (r) {
      return r.json().then(function (body) {
        return body || { ok: false, error: 'bad-response' }
      }, function () {
        return { ok: false, error: 'bad-response' }
      })
    }).catch(function () {
      return { ok: false, error: 'network' }
    })
  }

  var inputStyle = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '5px 6px',
    background: SV.paper,
    color: SV.ink,
    border: '2px solid ' + SV.ink,
    fontFamily: PIXEL_FONT,
    fontSize: '12px',
    outline: 'none',
  }

  function pixelButton(label, onClick, opts) {
    var o = opts || {}
    return h('button', {
      type: 'button',
      disabled: Boolean(o.disabled),
      onClick: onClick,
      'aria-pressed': o.pressed,
      className: o.workshop ? 'deskpet-workshop-button' + (o.primary ? ' is-primary' : '') : undefined,
      style: o.workshop ? undefined : {
        flex: o.grow ? '1 1 0' : '0 0 auto',
        minWidth: 0,
        padding: '5px 10px',
        background: o.disabled ? '#ddd0b4' : (o.primary ? SV.grass : SV.paper),
        color: SV.ink,
        border: '2px solid ' + SV.ink,
        boxShadow: '2px 2px 0 rgba(62,42,20,.22)',
        fontFamily: PIXEL_FONT,
        fontSize: '12px',
        fontWeight: 'bold',
        cursor: o.disabled ? 'default' : 'pointer',
      },
    }, label)
  }

  /**
   * 首次配置浮层。只做一件事：把 key 写进配置文件。
   *
   * baseURL / model 收在"高级"里 —— 第一次用桌宠的人只需要一把钥匙，
   * 一上来摊三个字段会让人以为这是要配服务器。
   */
  function SetupPanel(props) {
    var initial = props.initial || {}
    var [apiKey, setApiKey] = React.useState('')
    var [baseURL, setBaseURL] = React.useState(initial.baseURL || 'https://api.deepseek.com')
    var [model, setModel] = React.useState(initial.model || 'deepseek-chat')
    var [advanced, setAdvanced] = React.useState(false)
    var [busy, setBusy] = React.useState(false)
    var [err, setErr] = React.useState('')
    var keyRef = React.useRef(null)

    React.useEffect(function () { if (keyRef.current) keyRef.current.focus() }, [])

    function submit() {
      var key = apiKey.trim()
      if (!key || busy) return
      setBusy(true)
      setErr('')
      var patch = { apiKey: key }
      // 只有展开高级、且真的改过，才把这两项写进去 —— 免得把用户
      // 没同意的默认值覆盖到已有配置上。
      if (advanced) {
        if (baseURL.trim()) patch.baseURL = baseURL.trim()
        if (model.trim()) patch.model = model.trim()
      }
      postConfig(patch).then(function (saved) {
        setBusy(false)
        setApiKey('') // 存完立刻把明文 key 从 state/DOM 里抹掉
        props.onSaved(saved)
        // 保存成功后额外做一次真连接验证，把结果交给外层驱动「模型连接正常」状态。
        // 刚存的 key 已在 saveConfig 之后落盘，这里不带 body 用已存值验证（等价于
        // 接口地址/模型也取已存值），结果只回 ok/error，绝不把 key 重新带进请求。
        if (typeof props.onVerified === 'function') {
          verifyConfig({}).then(function (r) {
            props.onVerified(r && r.ok === true, r)
          })
        }
      }).catch(function () {
        setBusy(false)
        setErr('没存上，再试一次')
      })
    }

    return h('div', {
      style: {
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '10px',
        background: 'rgba(62,42,20,.18)',
        pointerEvents: 'auto',
        zIndex: 10,
      },
    }, h('div', {
      style: {
        width: '100%',
        maxWidth: '320px',
        maxHeight: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
        background: SV.cream,
        color: SV.ink,
        border: PANEL_BORDER,
        boxShadow: PANEL_SHADOW,
        fontFamily: PIXEL_FONT,
        fontSize: '12px',
        lineHeight: 1.5,
        padding: '10px',
      },
    },
      h('div', { style: { fontSize: '13px', fontWeight: 'bold', marginBottom: '2px' } }, initial.hasKey ? '更换 API Key' : '先给我一把钥匙'),
      h('div', { style: { color: SV.muted, fontSize: '11px', marginBottom: '8px' } }, initial.hasKey ? 'API Key 已配置' : '首次使用可以先跳过，体验本地台词。'),

      h('input', {
        ref: keyRef,
        type: 'password',
        'aria-label': 'DeepSeek API Key',
        value: apiKey,
        placeholder: 'sk-...',
        autoComplete: 'off',
        spellCheck: false,
        style: inputStyle,
        onChange: function (e) { setApiKey(e.target.value) },
        onKeyDown: function (e) { if (e.key === 'Enter') submit() },
      }),

      h('button', {
        type: 'button',
        'aria-expanded': advanced,
        style: { margin: '6px 0 0', color: SV.ink, fontSize: '11px', cursor: 'pointer' },
        onClick: function () { setAdvanced(function (v) { return !v }) },
      }, (advanced ? '▾ ' : '▸ ') + '高级'),

      advanced ? h('div', { style: { marginTop: '4px' } },
        h('div', { style: { fontSize: '11px', color: SV.muted } }, '接口地址'),
        h('input', {
          type: 'text',
          value: baseURL,
          spellCheck: false,
          style: inputStyle,
          onChange: function (e) { setBaseURL(e.target.value) },
        }),
        h('div', { style: { fontSize: '11px', color: SV.muted, marginTop: '4px' } }, '模型'),
        h('input', {
          type: 'text',
          value: model,
          spellCheck: false,
          style: inputStyle,
          onChange: function (e) { setModel(e.target.value) },
        }),
      ) : null,

      err ? h('div', { role: 'alert', style: { color: '#b8452e', fontSize: '11px', marginTop: '6px' } }, err) : null,

      h('div', { style: { display: 'flex', gap: '6px', marginTop: '9px' } },
        pixelButton(busy ? '保存中…' : '保存', submit, { primary: true, grow: true, disabled: busy || !apiKey.trim() }),
        pixelButton(initial.hasKey ? '取消' : '先这样', props.onClose, { grow: true, disabled: busy }),
      ),
      h('div', { style: { color: SV.muted, fontSize: '10px', marginTop: '7px' } },
        '密钥保存在本机，用于请求你配置的模型服务。'),
    ))
  }

  // 把后端的 error 码翻成人话，只用于设置卡片那行次提示。
  function verifyDetailText(code) {
    var m = {
      'no-key': '还没填 API Key',
      'unauthorized': 'API Key 无效，请检查',
      'timeout': '连接超时',
      'network': '连不上模型服务，请检查接口地址',
      'bad-response': '连接验证响应异常',
    }
    return m[code] || (code ? ('验证失败：' + code) : '')
  }

  function Workshop({ onClose, error, pet, isPixel, onPixel, tab, setTab, config, onEditConfig, connectVerified, connectVerifyDetail, connecting, onTestConnection, onQuit, onHide }) {
    const [statusOpen, setStatusOpen] = React.useState(true)

    // 设置卡片的主状态行（六态）。关键：把「读不到配置」和「明确无 key」分开 ——
    // 后端 GET /deskpet/config 在用户首次跳过时会明确回 { hasKey:false }，那是「尚未配置」，
    // 不是「暂时无法读取配置」。只有 config 本身为 null/undefined（服务没回、网络失败）才算读取失败。
    const hasKey = config?.hasKey === true
    const verified = connectVerified === true
    const statusLine = config == null
      ? '暂时无法读取配置'
      : connecting
        ? '正在验证连接…'
        : hasKey
          ? (verified ? 'API Key 已配置 · 模型连接正常' : 'API Key 已配置')
          : '尚未配置 API Key'
    const statusClassName = hasKey ? 'deskpet-config-ready' : undefined
    // 有 key 但没验证通过：给一条次行。「正在验证」由 connecting 态接管，不再走这条。
    const subLine = hasKey && !verified && !connecting
      ? (connectVerifyDetail ? ('连接未验证/验证失败：' + verifyDetailText(connectVerifyDetail)) : '连接未验证')
      : null

    const pages = {
      概览: h('div', null,
        h(WorkbenchPet, { name: pet.name, image: internals.getPixelAppearance?.()?.image, skin: pet.pixelSkin, hair: pet.pixelHair, cloth: pet.pixelCloth, isPixel, onTab: setTab }),
        h(StatusPanel, { open: statusOpen, onToggle: () => setStatusOpen((open) => !open) }),
        h(GrowthPanel)),
      形象: h('div', null,
        h(AppearanceEditor, { isPixel, onPixel })),
      记忆: h('div', null, h(MemoryPanel), h(DiaryPanel)),
      档案: h('div', null,
        h(InterviewPanel),
        h(ImportPanel),
        h(ProfilePanel),
        h(ClaimsPanel)),
      设置: h('div', null,
        h('section', { className: 'deskpet-workbench-card deskpet-config-card' },
          h('h3', null, '模型与语音'),
          h('p', { role: 'status', className: statusClassName }, statusLine),
          subLine ? h('p', { role: 'status', className: 'deskpet-workbench-help' }, subLine) : null,
          h('div', { className: 'deskpet-workbench-actions' },
            pixelButton(hasKey ? '更换 API Key' : (config != null ? '填写 API Key' : '重新读取'), onEditConfig, { workshop: true, disabled: connecting }),
            hasKey ? pixelButton(connecting ? '验证中…' : '测试连接', onTestConnection, { workshop: true, disabled: connecting }) : null)),
        // 上下线：桌宠的窗口没有关闭按钮（frame:false），应用也没有 Dock 图标
        // （LSUIElement），所以"怎么关掉它"必须在这里写清楚 —— 用户不该靠猜。
        h('section', { className: 'deskpet-workbench-card deskpet-config-card' },
          h('h3', null, '上下线'),
          h('p', { className: 'deskpet-workbench-help' },
            '桌宠没有窗口关闭按钮，也没有 Dock 图标。下线有三条路：这里、桌宠身上右键、菜单栏那个小像素小人。'),
          h('div', { className: 'deskpet-workbench-actions' },
            pixelButton('收起桌宠', onHide, { workshop: true }),
            pixelButton('退出桌宠', onQuit, { workshop: true }))),
        h(BackupPanel)),
    }

    return h('main', { className: 'deskpet-shell-workshop' }, h(Workbench, {
      tab, onTab: setTab, pages,
      actions: pixelButton('返回桌宠', onClose, { workshop: true }),
      notice: error ? h('p', { role: 'alert', style: { margin: 0, color: '#a33' } }, error) : null,
    }))
  }

  function Shell() {
    var [, force] = React.useReducer(function (n) { return n + 1 }, 0)
    var [snap, setSnap] = React.useState(null)
    var [chatOpen, setChatOpen] = React.useState(false)
    var [workshopOpen, setWorkshopOpen] = React.useState(false)
    var [workshopTab, setWorkshopTab] = React.useState('概览')
    var [workshopError, setWorkshopError] = React.useState('')
    // setup: null = 还没问到配置 / { open, config }
    var [setup, setSetup] = React.useState(null)
    var [configSaved, setConfigSaved] = React.useState(false)
    // 模型连接验证结果：true = 真连过一次且返回 ok；false = 未验证 / 验证失败。
    // connectVerifyDetail 存最后一次失败的可读错误（error 码，前端再翻译成中文）。
    var [connectVerified, setConnectVerified] = React.useState(false)
    var [connectVerifyDetail, setConnectVerifyDetail] = React.useState('')
    // 验证进行中：save 后自动验证 / 显式点「测试连接」期间为 true，用于渲染「正在验证」态。
    var [connectVerifying, setConnectVerifying] = React.useState(false)
    // 右键菜单：{ x, y } 或 null
    var [menu, setMenu] = React.useState(null)
    // 🔈 音量浮层：true = 显示 SfxVolumePanel（只调 SFX，不碰 TTS）。
    var [volumeOpen, setVolumeOpen] = React.useState(false)
    // 退出确认：true = 正在问"确定要下线吗"。手滑点错菜单不该直接把人赶走。
    var [quitAsk, setQuitAsk] = React.useState(false)
    // UI 按钮淡入：鼠标悬停桌宠/按钮时显示，移出后隐藏。
    // 窗口漫游移动时这两个按钮会跟着晃，平时隐藏可以消掉"整个框框在抖"的观感。
    var [uiHover, setUiHover] = React.useState(false)
    // 像素小人的两个动作信号（与 client.js 的 PetOverlay 语义一致）：
    //   dragging=true → 播走路动作；poke 变化 → 播一次性扑击动作。
    // 必须是 React state：闭包局部变量改了不会触发重渲染，动画永远接不到。
    var [dragging, setDragging] = React.useState(false)
    var [poke, setPoke] = React.useState(0)
    // 动作帧：refreshPixelAppearance() 异步拼帧后存进 state，force() 让画面重渲染。
    // 绝不在这里 import src/core/**（file:// 下 Chromium 拦 ESM）—— 只走 client.js
    // 已经暴露的 internals.getPixelAppearance()/refreshPixelAppearance()。
    var [pixelClips, setPixelClips] = React.useState(null)
    var bubbleUntil = React.useRef(0)
    var prevBubbleAt = React.useRef(null)
    var prevMood = React.useRef(null)
    var pollRef = React.useRef(null)
    // A3：roam IPC 推送的动画名（walk-left/walk-right/idle-front/idle）。
    var roamAnim = React.useRef('')

    function poll() {
      fetch('/deskpet/state', { credentials: 'omit' })
        .then(function (r) { if (!r.ok) throw new Error('bad status'); return r.json() })
        .then(function (next) {
          var prev = prevBubbleAt.current
          prevBubbleAt.current = next && next.bubble && next.bubble.at
          if (next && next.bubble && next.bubble.at && next.bubble.at !== prev) {
            bubbleUntil.current = Date.now() + BUBBLE_MS
            // TTS：新气泡念一次。speak 内部按 at 去重，poll 每 4 秒刷一次不会重复念。
            if (speak) speak(next.bubble.text, next.bubble.at, Boolean(next.enableTTS))
            // A2：新气泡播 blip。
            if (playSfx) playSfx('blip')
          }
          // A2：心情变化时播对应音效（happy/excited → coin，hurt/down → hurt）。
          var before = prevMood.current
          prevMood.current = next && next.mood
          var nowMood = next && next.mood
          if (nowMood && nowMood !== before) {
            if (playSfx && (nowMood === 'happy' || nowMood === 'excited')) playSfx('coin')
            else if (playSfx && (nowMood === 'hurt' || nowMood === 'down')) playSfx('hurt')
          }
          setSnap(next)
        })
        .catch(function () {
          // 服务没起：退回 mock，壳仍然能渲染。
          setSnap(function (s) { return s || MOCK_STATE })
        })
    }
    pollRef.current = poll

    // 轮询 state
    React.useEffect(function () {
      poll()
      if (internals.refreshPixelAppearance) {
        void internals.refreshPixelAppearance().then(function () {
          // 拼帧是异步的：刷新完再从 internals 取 clips 存进 state，
          // 这样 PixelPet 才会从静态图切到 canvas 播放器。
          setPixelClips(internals.getPixelAppearance?.()?.clips ?? null)
          force()
        })
      } else if (internals.getPixelAppearance) {
        setPixelClips(internals.getPixelAppearance()?.clips ?? null)
      }
      var timer = setInterval(function () { pollRef.current() }, POLL_MS)
      var ticker = setInterval(force, 1000) // 气泡到期需要重渲染

      // A3：订阅主进程的 roam 动画推送。payload = { animation, state, facing, position }。
      // animation ∈ walk-left|walk-right|idle-front|idle；state ∈ idle|walking|peeking|resting。
      // 停下（idle/resting 或 animation 以 idle 开头）时清空，回到常规情绪动画。
      var unsubscribeRoam = null
      var bridge = window.__DESKPET__
      if (bridge && bridge.onRoamMove) {
        try {
          unsubscribeRoam = bridge.onRoamMove(function (payload) {
            if (!payload) return
            var anim = payload.animation || ''
            var roamState = payload.state || ''
            if (roamState === 'idle' || roamState === 'resting' || anim.indexOf('idle') === 0) {
              roamAnim.current = ''
            } else {
              roamAnim.current = anim
            }
            force()
          })
        } catch (_) { /* preload 没接上：没有 roam，照常渲染 */ }
      }

      return function () {
        clearInterval(timer)
        clearInterval(ticker)
        if (typeof unsubscribeRoam === 'function') {
          try { unsubscribeRoam() } catch (_) { /* 忽略 */ }
        }
      }
    }, [])

    // 首次配置检测：只在挂载时问一次。服务没起来就什么都不做 ——
    // 弹个存不进去的浮层只会让人以为是坏的。
    React.useEffect(function () {
      var alive = true
      readConfig().then(function (cfg) {
        if (!alive) return
        setSetup({ open: !(cfg && cfg.hasKey), config: cfg || {} })
      }).catch(function () {})
      return function () { alive = false }
    }, [])

    var s = snap || MOCK_STATE
    var showBubble = bubbleUntil.current > Date.now()
    var mood = s.mood || 'neutral'
    var name = s.name || '桌宠'

    // A1：气泡可见时取表情叠层（复用 client.js 的 hook：~120ms 刷新 t + Image 缓存）。
    var overlay = useExpressionOverlay(mood, s.bubble && s.bubble.text, s.bubble && s.bubble.at, showBubble)

    // A3：roam 推送 walk-left/walk-right 时把 action 临时改成 walk，否则用服务端下发值。
    var roaming = roamAnim.current === 'walk-left' || roamAnim.current === 'walk-right'
    var effectiveAction = roaming ? 'walk' : (s.action ?? null)

    // 点击 vs 拖拽：位移超过 4px 算拖拽（移动整个窗口），原地抬起算点击（切输入框）。
    // moved 是本次手势内的局部标志（决定是否移动窗口/切输入框）；dragging/poke
    // 是 React state，驱动像素小人播走路/扑击动作 —— 必须用 state，改闭包变量
    // 不会触发重渲染，播放器看不到变化。
    function onMouseDown(e) {
      e.preventDefault()
      // A2：第一次真实手势解锁 AudioContext。
      if (unlockSfx) unlockSfx()
      var startX = e.screenX
      var startY = e.screenY
      var moved = false
      var moveBy = window.__DESKPET__ && window.__DESKPET__.moveBy
      setDragging(false)

      function move(ev) {
        var dx = ev.screenX - startX
        var dy = ev.screenY - startY
        if (!moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
          moved = true
          setDragging(true)
        }
        if (moved && moveBy) moveBy(dx, dy)
        // 用最新点做基准，避免累积误差
        if (moved) { startX = ev.screenX; startY = ev.screenY }
      }
      function up() {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        setDragging(false)
        if (!moved) {
          // 原地抬起 = 点一下：切输入框，并让像素小人播一次扑击。
          if (playSfx) playSfx('click')
          setPoke(function (n) { return n + 1 })
          setChatOpen(function (o) { return !o })
        }
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    }

    function closeSetup() {
      setSetup(function (st) { return st ? { open: false, config: st.config } : st })
    }

    function openSetup() {
      if (setup?.config) {
        setSetup({ open: true, config: setup.config })
        return
      }
      readConfig().then((config) => {
        setWorkshopError('')
        setSetup({ open: true, config })
      }).catch(() => setWorkshopError('配置暂时读不出来，请重试。'))
    }

    // ── 右键菜单：自绘 fixed 菜单，Esc / 点外面关闭。 ──
    var MENU_W = 190
    var MENU_ITEM_H = 30
    var MENU_DIVIDER_H = 9
    var MENU_HINT_H = 24
    function openContextMenu(e) {
      e.preventDefault()
      e.stopPropagation()
      var mw = MENU_W
      // 高度按真实行数算：分隔线比菜单项矮，底部提示行也有自己的高度。
      var mh = 12 + MENU_HINT_H
      MENU_ITEMS.forEach(function (it) { mh += it.divider ? MENU_DIVIDER_H : MENU_ITEM_H })
      var vw = window.innerWidth || 0
      var vh = window.innerHeight || 0
      var x = Math.max(4, Math.min(e.clientX, vw - mw - 4))
      var y = Math.max(4, Math.min(e.clientY, vh - mh - 4))
      setMenu({ x: x, y: y })
    }
    function closeContextMenu() { setMenu(null) }

    async function reminisce() {
      closeContextMenu()
      try {
        var r = await fetch('/deskpet/reminisce/now', { method: 'POST', credentials: 'omit' })
        var body = await r.json().catch(function () { return {} })
        var text = body && body.text ? String(body.text) : ''
        if (text) {
          // 直接写气泡，不等下一拍 poll。后端把 text 放 snap.bubble 里显示，
          // 这里把新文本塞进当前 snap，并延长气泡到期时间。
          var at = Date.now()
          setSnap(function (s) {
            var base = s || MOCK_STATE
            return Object.assign({}, base, { bubble: { text: text, at: at } })
          })
          bubbleUntil.current = at + BUBBLE_MS
          // TTS：把刚想起的这句念出来（用系统语音合成，不花钱、不联网）。
          // enableTTS 取当前 snap（上次 poll 下发的开关，index.js currentState 里带），
          // 拿不到就按关闭处理（不念），用 Boolean 包一层绝不把 undefined 传给 speak。
          if (speak) speak(text, at, Boolean(snap && snap.enableTTS))
          force()
        }
      } catch { /* 忽略：回忆失败不打扰用户 */ }
    }

    // 「收起」：把窗口藏起来，但进程还活着 —— 菜单栏小像素小人（或再点一次
    // 桌宠图标）能把它叫回来。收起不等于下线，这是两个不同的意图。
    async function hideToTray() {
      try {
        await window.__DESKPET__?.hideToTray?.()
      } catch { /* 窗口已经不在了，没什么要收的 */ }
    }

    // 「退出」：真正下线。走主进程 app.quit()，和托盘「退出」是同一条路，
    // 所以存档、runtime、听写子进程都会被好好收尾，不会留下僵尸进程。
    async function quitApp() {
      try {
        await window.__DESKPET__?.quitApp?.()
      } catch { /* 已经退出了 */ }
    }

    // 从工作台收起：先把窗口缩回桌宠大小，再藏起来 —— 下次叫回来时，
    // 看到的是桌宠本人，而不是一个还开着的设置大窗。
    async function hideFromWorkshop() {
      await changeWorkshop(false)
      await hideToTray()
    }

    function onMenuAction(label) {
      closeContextMenu()
      if (label === '聊天') { setChatOpen(true) }
      else if (label === '让它说说最近想起什么') { void reminisce() }
      else if (label === '打开设置') { void changeWorkshop(true, '设置') }
      else if (label === '🔈 音量') { setVolumeOpen(true) }
      else if (label === '收起桌宠') { void hideToTray() }
      else if (label === '退出桌宠') { setQuitAsk(true) }
    }

    // Esc 关闭菜单
    React.useEffect(function () {
      function onKey(ev) {
        if (ev.key === 'Escape') { closeContextMenu(); setQuitAsk(false) }
      }
      window.addEventListener('keydown', onKey)
      return function () { window.removeEventListener('keydown', onKey) }
    }, [])

    async function changeWorkshop(open, tab) {
      setWorkshopError('')
      const resize = window.__DESKPET__ && window.__DESKPET__.setWorkshopOpen
      try {
        if (resize && !await resize(open)) throw new Error()
        if (open) setWorkshopTab(tab || '概览')
        setWorkshopOpen(open)
        if (!open) { pollRef.current(); force() }
      } catch {
        setWorkshopError('暂时无法切换设置窗口，请重试。')
      }
    }

    // 存档成功：关浮层，并且立刻问一次 state —— 不用等 4 秒那一拍，
    // 否则用户刚填完 key 会看到桌宠还愣在原地。
    function onConfigured(saved) {
      if (saved.hasKey === true) {
        setSetup({ open: false, config: { hasKey: true, baseURL: saved.baseURL, model: saved.model } })
        setConfigSaved(true)
        // 保存后 SetupPanel 会紧接着自动真连验证一次，这里先置「正在验证」并清掉旧结果，
        // 等 handleVerified 回来再落地成「连接正常」或「验证失败」。
        setConnectVerifying(true)
        setConnectVerified(false)
        setConnectVerifyDetail('')
      }
      readConfig().then(function (cfg) {
        setSetup({ open: false, config: cfg || {} })
        setConfigSaved(cfg?.hasKey === true)
      }).catch(function () {
        if (saved.hasKey !== true) setWorkshopError('暂时无法确认保存状态，请重新读取。')
      })
      pollRef.current()
      force()
    }

    // verify 的结果回调：只有真连成功才算「连接正常」；失败 / 之前在 true 都打回 false。
    function handleVerified(ok, r) {
      setConnectVerifying(false)
      setConnectVerified(ok === true)
      setConnectVerifyDetail(ok === true ? '' : (r && r.error) || 'unknown')
    }

    // 显式「测试连接」：不带 body 走 /deskpet/config/verify，用已存配置真连一次。
    function testConnection() {
      setWorkshopError('')
      setConnectVerifying(true)
      setConnectVerified(false)
      setConnectVerifyDetail('')
      verifyConfig({}).then(function (r) {
        handleVerified(r && r.ok === true, r)
      }).catch(function () {
        handleVerified(false, { error: 'network' })
      })
    }

    React.useEffect(() => window.__DESKPET__?.onOpenSettings?.(() => {
      setMenu(null)
      void changeWorkshop(true, '设置')
    }), [])

    const setupPanel = setup?.open ? h(SetupPanel, {
      initial: setup.config,
      onClose: closeSetup,
      onSaved: onConfigured,
      onVerified: handleVerified,
    }) : null

    if (workshopOpen) {
      return h('div', null,
        h(Workshop, { onClose: () => { void changeWorkshop(false) }, error: workshopError, pet: s,
          isPixel: true, onPixel: () => pollRef.current(), tab: workshopTab,
          setTab: setWorkshopTab, config: setup?.config, onEditConfig: openSetup,
          connectVerified, connectVerifyDetail, connecting: connectVerifying, onTestConnection: testConnection,
          onQuit: () => { void quitApp() }, onHide: () => { void hideFromWorkshop() } }),
        setupPanel)
    }

    return h('div', {
      // 容器 pointerEvents:none，但宠物 img 和两个按钮都是 auto；鼠标穿过这些
      // 子元素时会冒泡 mouseenter/mouseleave 到容器，据此切换按钮的淡入状态。
      onMouseEnter: function () { setUiHover(true) },
      onMouseLeave: function () { setUiHover(false) },
      style: {
        position: 'fixed',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-end',
        paddingBottom: '14px',
        pointerEvents: 'none',
        userSelect: 'none',
      },
    },
      // 气泡
      showBubble && s.bubble
        ? h('div', {
            style: {
              pointerEvents: 'none',
              maxWidth: '220px',
              marginBottom: '10px',
              padding: '10px 12px',
              background: SV.cream,
              color: SV.ink,
              border: PANEL_BORDER,
              boxShadow: PANEL_SHADOW,
              fontFamily: PIXEL_FONT,
              fontSize: '13px',
              lineHeight: 1.6,
            },
          }, s.bubble.text)
        : null,
      // 对话输入框
      chatOpen
        ? h(ChatBox, {
            name: name,
            onClose: function () { setChatOpen(false) },
            onSaid: function () { force() },
          })
        : null,
      // 桌宠只有像素小人这一种形态
      h(PixelPet, {
        image: internals.getPixelAppearance?.()?.image,
        // 有动作帧就走 canvas 播放器；没有就回退静态图（旧宿主/旧存档）。
        clips: pixelClips,
        skin: s.pixelSkin || '#f2c994',
        hair: s.pixelHair || '#6b4226',
        cloth: s.pixelCloth || SV.grass,
        size: 96,
        mood: mood,
        dragging: dragging,
        poke: poke,
        // 服务端下发的动作（/deskpet/state 的 action 字段）；roam 行走时临时改成 walk。
        // 缺失传 null，播放器回落到情绪规则。
        action: effectiveAction,
        // A1：气泡表情叠层（HTMLImageElement 或 null），canvas 播放器画在底帧之上。
        overlay: overlay,
        onMouseDown: onMouseDown,
        onContextMenu: openContextMenu,
        title: name,
      }),
      // 设置入口：浮层关掉之后还改得了（换了 key / 换模型都要用）。
      // 只在确实拿到配置（服务活着）时出现，免得点了存不进去。
      setup && setup.config && !setup.open
        ? h('button', {
            type: 'button',
            title: '设置',
            'aria-label': setup.config.hasKey ? '设置，API Key 已配置' : '设置，尚未配置 API Key',
            onClick: openSetup,
            style: {
              position: 'absolute',
              top: '4px',
              right: '4px',
              minHeight: '24px',
              padding: '2px 5px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: SV.cream,
              color: SV.wood,
              border: '2px solid ' + SV.ink,
              fontFamily: PIXEL_FONT,
              fontSize: '10px',
              cursor: 'pointer',
              pointerEvents: 'auto',
              opacity: uiHover ? 1 : 0,
              transition: 'opacity 150ms ease',
            },
          }, configSaved && setup.config.hasKey ? '✓ 已保存' : setup.config.hasKey ? '✓ 设置' : '设置')
        : null,
      AppearanceEditor && StatusPanel && Workbench && !(setup && setup.open)
        ? h('div', { style: { position: 'absolute', top: 4, left: 4, pointerEvents: 'auto', opacity: uiHover ? 1 : 0, transition: 'opacity 150ms ease' } },
            pixelButton('工作台', function () { void changeWorkshop(true) }),
            workshopError ? h('p', { role: 'alert', style: { background: SV.cream, padding: 4 } }, workshopError) : null)
        : null,
      // 首次引导浮层（放最后 = 盖在所有东西上面）
      setupPanel,
      // 右键菜单（放最后 = 盖在最上面）
      menu
        ? h('div', {
            style: {
              position: 'fixed',
              inset: 0,
              pointerEvents: 'auto',
              zIndex: 9999,
            },
            onClick: closeContextMenu,
          },
          h('div', {
            style: {
              position: 'fixed',
              left: menu.x,
              top: menu.y,
              width: MENU_W,
              background: SV.cream,
              color: SV.ink,
              border: PANEL_BORDER,
              boxShadow: PANEL_SHADOW,
              fontFamily: PIXEL_FONT,
              fontSize: '12px',
              zIndex: 10000,
            },
            onClick: function (e) { e.stopPropagation() },
          },
            MENU_ITEMS.map(function (it, i) {
              if (it.divider) {
                return h('div', {
                  key: 'divider-' + i,
                  style: { height: '1px', margin: '3px 8px', background: 'rgba(62,42,20,.18)' },
                })
              }
              return h('div', {
                key: it.label,
                onClick: function (e) { e.stopPropagation(); onMenuAction(it.label) },
                style: {
                  padding: '7px 10px',
                  cursor: 'pointer',
                  borderBottom: '1px solid rgba(62,42,20,.12)',
                },
              }, it.label)
            }),
            // 底部提示：收起之后怎么把它叫回来。不写这一行，用户收起就以为弄丢了。
            h('div', {
              key: 'hint',
              style: {
                padding: '4px 10px',
                fontSize: '10px',
                lineHeight: 1.5,
                color: SV.muted,
              },
            }, MENU_HINT)))
        : null,
      // 🔈 音量浮层：组件自己 fixed 贴桌宠，这里只挂载，不另包一层 fixed div。
      volumeOpen && SfxVolumePanel
        ? h(SfxVolumePanel, { onClose: function () { setVolumeOpen(false) } })
        : null,
      // 退出确认：问一句再退。手滑点错菜单，不该直接把陪了很久的桌宠赶走。
      quitAsk
        ? h('div', {
            style: {
              position: 'fixed',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(62,42,20,.26)',
              pointerEvents: 'auto',
              zIndex: 10001,
            },
            onClick: function () { setQuitAsk(false) },
          },
            h('div', {
              style: {
                background: SV.cream,
                color: SV.ink,
                border: PANEL_BORDER,
                boxShadow: PANEL_SHADOW,
                padding: '14px 16px',
                fontFamily: PIXEL_FONT,
                fontSize: '13px',
                lineHeight: 1.7,
                maxWidth: '210px',
              },
              onClick: function (e) { e.stopPropagation() },
            },
              h('p', { style: { margin: '0 0 6px' } }, '要下线吗？'),
              h('p', { style: { margin: '0 0 12px', fontSize: '11px', color: SV.muted } },
                '存档会保住，下次打开还在。'),
              h('div', { style: { display: 'flex', gap: '8px' } },
                pixelButton('退出桌宠', function () { setQuitAsk(false); void quitApp() }, { primary: true }),
                pixelButton('算了', function () { setQuitAsk(false) }))))
        : null,
    )
  }

  ReactDOM.createRoot(document.getElementById('pet-root')).render(h(Shell))
})()
