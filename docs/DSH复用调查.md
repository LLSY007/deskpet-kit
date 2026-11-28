# DSH 平台复用调查（桌宠 dsh-deskpet）

> 侦察员：dsh-reuse ｜ 目标：找出 DeepSeek Harness（插件 / skill / Cordis API / 主题 token / UI 组件 / 市场插件）中桌宠可复用之物，落到前端改造建议。
> 调查方式：`dsh-doc` skill 必读文档 + `cordis_inspect_*` 实地查询 + 只读浏览 asar 内 DSH 包源码 + 阅读桌宠 `client.js` / `package.json`。
> **只做只读勘察**：未安装 / 启用 / 修改任何插件与 preset，本文档是本次唯一写入的文件。

---

## 0. 调查边界与工具实测限制（重要，先读）

| 调查手段 | 结果 | 对结论的影响 |
| --- | --- | --- |
| `cordis_inspect_list` | ✅ 列出 host 4 类（Service / Event / Config / Tool）+ client 5 类（Service / Event / Builtin / Slots / Theme）Provider | Provider 清单可信 |
| `cordis_inspect_query` host（无 `input`） | ✅ 拿到 host Service / Event 目录、Config.listConfigs（268 项） | host 能力目录可信 |
| `cordis_inspect_query` 带 `input` 参数 | ❌ 全部被拒：`Host Cordis inspect ... rejected input: "input" must be an object`（工具封装问题，非内容问题） | 无法取单个 Service/Config 的精确契约，只能靠源码旁证；下表契约均标注来源 |
| `cordis_inspect_query` client（任何方法） | ❌ 超时：`Client inspect query ... timed out after 10000ms. Open or reconnect the Harness page` | client Slot/Theme/Service 的**实时树**未取到；改用 asar 包源码取证 |
| `ego_*` 浏览器 CDP | ❌ `CDP WebSocket did not open within 10000ms`（`ego_doctor` 显示 browser.json port=51230 pid 存活） | 无法从渲染进程实读 Slot 树 |
| `plugin_manager list_plugins/list_bundles` | ❌ 被拒：`the user rejected escalating this plugin management operation to "danger-full-access"`（本会话关闭审批，不能提权） | **已装插件清单无法从 Host 读取**，采用 profile 目录 + 包目录旁证（见 §4） |
| `plugin_market list_indexes` | ✅ `{"indexes":[]}` | 本机未配置市场索引，市场候选只能从 DSH 内置包清单推断（见 §5） |

> 结论分级：**[实测]** = 工具直接返回；**[源码]** = asar 内 DSH 包 `src/` 与 README；**[文档]** = dsh-doc skill 必读文档。实时 Slot/Theme 树因 client 查询超时未能实读，本文的 token/slot 清单来自官方源码，落地前建议在有活跃会话的页面用 `cordis_inspect_query` 复核。

---

## 1. DSH 可复用能力清单

| 能力 | 来源 | 怎么用 | 注意事项 |
| --- | --- | --- | --- |
| 主题 token `--dsw-alias-*` | [源码] `dsh-client-ui-theme/src/styles/design-platform.css`、`base.css`；[文档] practices.md / ui-plugin.md | UI 里用 `var(--dsw-alias-label-primary)`、`var(--dsw-alias-bg-layer-1)` 等代替硬编码颜色，自动继承 light/dark/system 与用户字号 | 只允许字面量颜色用于**美术本身**（像素立绘 / 边框描边）；功能性文本、按钮、卡片底色一律走 token；不要自己管理主题状态，只读 `ctx.theme` 快照 |
| 主题服务 `ctx.theme` | [源码] `dsh-client-ui-theme/src/client/index.ts` | 插件消费 `ctx.theme`（只读发布快照），不触碰 DOM；`ui-layout` 负责把快照应用到 `document` | 第三方主题可注册 alias-token 覆盖与图标替换（`ThemeDefinition.icons`，仅可信 SVG `<symbol>`，拒绝 `<style>/<script>`）；注册拒绝未知 token id / 畸形 SVG |
| 多语言 `ctx.locale` | [源码] `dsh-client-locale/README.md`、`src/client/index.ts`；[文档] ui-plugin.md | `inject: ['locale']`；`ctx.locale.register(ns, { zh, en, ... })` 注册带类型字典；用 `ctx.locale.bind(ns)` 或注入的 `t`；插件标题/描述用 `ctx.locale.resolveText()`；监听 `locale/change` 事件 | 内置 en/zh/ja/es/fr/de/ru/pt；槽位文案随语言切换**免重载**；桌宠已有 `locale/en.json`、`zh.json` 但当前 client.js **完全没接 `ctx.locale`**（见 §6） |
| 槽位 `ctx.slots` | [实测 host catalog] + [源码] `dsh-client-ui-renderer/client`；[文档] ui-plugin.md | `ctx.slots.inject(ownerKey, () => ctx.slots.register({ name, id, order, label }, () => react.createElement(...)))` | `id` 必须自取新值——复用已发布 id 会**顶掉对方整格**；factory 保持无副作用；注册放进 `ctx.effect` / `ctx.on` 并清理 |
| 定时器服务 `ctx.timer`（host） | [实测] `Service.listService`：`timer`：`timeout/interval/throttle/debounce` 均返回 disposer | Host 侧 5 分钟 tick / 30s 私语超时 / 60s 日记超时可用 `ctx.timer.interval(...)` 替代裸 `setInterval` | 会启动工作的定时器要调 `agent.followup()`；在所属 effect 里清理（[文档] practices.md） |
| 设置服务 `ctx.settings`（host） | [源码] `dsh-settings/src/index.ts`：SettingsForms / `SettingsConflictError` (code `SETTINGS_CONFLICT`)；`dsh-api-settings-controller/src/index.ts` | 配置表单按 schema 生成，写带 `revision` 乐观锁（冲突报 `SETTINGS_CONFLICT`）；常量放 Config，用户 patch 升级后保留 | 桌宠 host 已用 schema 配置 + `ctx.storageDomain`；0.1.7 曾破坏 `settings.register`，现有代码用 `safe()` 兜底，改造时保留兼容 |
| 存储 `ctx.storageDomain` / `ctx.storage` | [实测] Config.listConfigs 有 `storage` 域；[源码] `dsh-storage-domain/src/index.ts`：`DomainFacility`（`inject: ['storage']`，单域单开，backend 路由） | 桌宠 host **已在用** `ctx.storageDomain` 持久化，不要另起自己的文件存储 | 位置持久化目前 client 用 `localStorage`（`deskpet:position`）；若要跨端/备份可评估迁到域存储，但非必须 |
| Web 服务 `ctx.web` / `ctx.webServer` | [实测] `registerSearchProvider/registerFetchProvider/search/fetch`、`webServer.register route / registerUpgrade / tapIndex / renderIndex / collectIndexInjections` | 桌宠 host 已用 `webServer` 路由（`/deskpet/state` 等，带 `connection.requestRejection` 守卫） | 客户端刻意用轮询而非 SSE/WS（见 client.js:17-19），**不要**为了“用平台能力”去加 `registerUpgrade` |
| Agent 生命周期事件 | [实测] host Event：`agent/created`、`agent/status`、`agent/assistant-stream`、`agent/pre-step`（waterfall）、`session/event`、`tools/result`、`plugin-manager/changed`、`settings/document-updated`、`hm/change/hmr/reload`、`user-questions/request`、`approval/request` | 主动性四道闸门、会话事件驱动可挂 `session/event` / `agent/status`，替代部分轮询 | waterfall 监听器**必须 `return next()`**；优先 `agent.inject()` 而非 `followup()`（[文档] practices.md）；派生视图用 `ctx.sessionProjections` 而非裸订阅 |
| HMR / 配置热重载 | [实测] host Event：`hm/change`、`hmr/reload`、`app-boot/config-reload`；Config 有 `dsh-hmr`（schema） | 开发期插件改动可热重载，改配置走 reload 事件 | 生产端用户 patch 不会被覆盖；不要在 factory 顶层做不可撤销副作用 |
| 远程会话 File/Session 工具 | [实测] host Service：`fileUploads`、`workspaceFiles`、`sessions`、`agents`、`attachments`、`credentials`、`translator`、`subagents`、`commands`、`actionCards`、`schedule`、`goal`、`workflowEngine` | 桌宠的“文件/记忆/备份”面板若将来要接宿主能力，优先这些 Service，而非自造协议 | 只做只读复用评估；本次未激活任何会话级 MCP 工具 |
| UI 基础组件（primitives） | [文档] practices.md：存在 `@deepseek-ai/dsh-client-ui-primitives`，但**明确不建议 `require`** | 需要按钮/输入样式时**拷贝 markup/CSS 并重命名 class**，保留 aria/focus 行为 | 直接 require 会因 bundle 纯度门禁失败；这是官方明确的反模式 |

---

## 2. 主题 token 对照：现有 SV 常量 vs DSH theme token

`client.js:229-237` 的星露谷调色板是**美术风格色**，不是平台 UI 色。二者应分层，不要一刀切替换：

| 桌宠常量（client.js 行号） | 现值 | 语义 | 建议 |
| --- | --- | --- | --- |
| `SV.cream` (230) | `#f5e6c8` | 奶油米底 | **保留字面量**——这是像素美术主题的一部分，用于立绘/面板底纹 |
| `SV.ink` (231) | `#3e2a14` | 深棕描边 / 主文字 | 拆两用：描边保留；**主文字色**改 `var(--dsw-alias-label-primary)` |
| `SV.wood` (232) | `#7a5a2e` | 木色内衬 | **保留字面量**（美术） |
| `SV.grass` (233) | `#7cb82e` | 草绿（发送按钮 / 选中态） | **交互态**改 `var(--dsw-alias-button-primary-fill)` / `var(--dsw-alias-border-selected)`；纯装饰可留 |
| `SV.paper` (234) | `#fffdf4` | 输入框纸面 | 输入控件背景改 `var(--dsw-alias-bg-layer-1)` 或 `var(--dsw-alias-field-fill)`（若存在）；美术纸面可留 |
| `SV.muted` (235) | `#8a6a3e` | 次级文字 | 改 `var(--dsw-alias-label-secondary)` / `var(--dsw-alias-label-tertiary)` |
| `SV.outer` (236) | `#6b4423` | 暖木外框 | **保留字面量**（美术） |
| `moodColor()` (3064-3072) | `#f6c453` 等 6 色 | 情绪指示 | 属于数据可视化语义色，可映射到 `--dsw-alias-chart-*` / `--dsw-alias-status-*`；情绪是桌宠私有语义，保留字面量也可接受（标注为 artwork） |
| 硬编码 `#a33` / `#8a5a00` / `#f6e2d8`（737、1147、2862-2864 等） | 错误/警告/成功提示 | **功能性状态色** | 优先改 `--dsw-alias-danger-*` / `--dsw-alias-warning-*` / `--dsw-alias-success-*`（若主题提供）；至少包一层“主题优先，fallback 字面量”，避免深色模式下刺眼 |
| 字号 / 字体栈 `PIXEL_FONT`、`BODY_FONT` (238-239) | Fusion Pixel / system-ui | 字体 | 正文遵循 `ctx.theme` 的 `fontSize` / `textFontFamily` 设置；像素字体仅用于美术化标题与立绘 |

**推荐做法**：把 `SV` 拆成两层——`ART`（美术字面量，永不变）与 `UI`（`var(--dsw-alias-*)` 主题变量 + 字面量 fallback）。这样既不破坏星露谷视觉，又让宿主 UI 控件跟随系统明暗。token 全量清单见 `design-platform.css`（约 100 个 `--dsw-alias-*`，含 bg-layer / border / label / interactive / scrollbar / markdown / chart / hovercard / json-tree）与 `base.css`（`--dsw-alias-settings-card-fill` / `--dsw-alias-settings-card-stroke`）。

---

## 3. 已装插件可借鉴点

**工具限制**：`plugin_manager list_plugins / list_bundles` 在本会话被权限策略拒绝（§0），无法读取 Host 的权威已装清单。以下为**旁证**：`DSH_PROFILE_DIR=/Users/a1-6/.dsh/profiles/desktop`，asar 内置插件包目录 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/`（即桌宠运行所依赖的同一套宿主）。可借鉴的内置件：

- **`dsh-client-ui-theme`**：主题快照 + 设置行注册 + token 覆盖的完整范式。桌宠可参考它“消费 `ctx.theme` 而不管理主题状态”的做法，以及它把 Appearance 行注入 `settings.section` 的注册方式（桌宠已在用同槽，注意 `id` 不冲突）。
- **`dsh-client-locale`**：`ctx.locale.register/bind/resolveText` + `locale/change` 事件。桌宠已有 `locale/*.json`，是**最低成本的翻身点**（§6）。
- **`dsh-client-ui-settings` / `dsh-client-ui-settings-*`**：`settings.section` 系列槽的实现参考，验证桌宠 `label thunk` 与多语言接入路径。
- **`dsh-client-ui-plugin-manager` / `dsh-client-ui-plugin-market`**：插件列表 / 市场 UI 的槽与卡片样式参考（若要给桌宠加“皮肤市场”入口）。
- **`dsh-client-ui-conversation` / `dsh-client-ui-session` / `dsh-client-ui-layout`**：桌宠当前挂载点 `conversation.session.header.actions` 的宿主实现，可用于核对 `order: 900` 是否与内置占用者冲突（实时树未取到，需在活跃页面复核）。
- **`dsh-experimental-client-ui-voice-input` / `dsh-client-file-upload` / `dsh-client-resources`**：桌宠 TTS/STT、形象资源加载可参考其资源与权限处理方式。
- **`cordis-plugin-timer`**：`ctx.timer` 的 disposer 范式（host 实测可用），桌宠 host 的三类定时器可评估替换。

> 说明：以上是**同机 DSH 安装包内的内置件**，不是通过 `plugin_manager` 读出的“用户已装插件清单”。真正的 profile 级已装清单需在有权限的环境用 `plugin_manager list_plugins` 复核。

---

## 4. 市场可复用候选

- `plugin_market list_indexes` 实测返回 `{"indexes":[]}`——**本机没有配置任何市场索引**，无法通过市场工具列出候选。
- 因此市场候选只能从 DSH 内置包清单缩小范围：与桌宠相关的内置 UI/插件包（上一节列举）是最可靠的“可复用候选池”。若后续要找美化 / 桌宠 / 像素风格 / 主题类第三方 bundle，需要用户先在系统设置里添加市场索引源（`plugin_market` 只允许列，添加索引是用户侧操作）。
- 复用姿态：**借鉴而非依赖**。把内置件的 markup/CSS 拷贝到桌宠自己的 ModuleLoader 单文件模块、`class` 重命名、保留 aria/focus，避免引入运行时 bundle 依赖（[文档] practices.md 明确反对 require primitives）。

---

## 5. 桌宠现状确认（client.js / package.json）

**已在用的 DSH 能力**：
- `package.json` dsh 段：`dsh.bundle.patch=./cordis.patch.yml`（单行 `insert id=deskpet, name='dsh-deskpet'`）；`dsh.client={ platform: web, immediately: true, inject: ['dsh-client-runtime','dsh-cordis-client-runner','dsh-client-ui-layout'] }` —— 典型 ModuleLoader 懒加载 + client 半边 runner。
- `client.js`：ModuleLoader 单文件模块（`window.__ModuleLoader__.load({ id:'deskpet', factory })`，`react = require('react')`）；`inject = ['slots']`（仅此一个）；槽位 `conversation.session.header.actions`（`order:900`）与 `settings.section`（`order:60`, `label:()=>'桌宠'`）；数据走同源 `fetch('/deskpet/state')` 轮询（POLL_MS=4000）；`ctx.on?.('dispose')` 清轮询定时器；localStorage 存位置；模块级 `uiBus` 信号总线。
- **没用**：`ctx.locale`（label 硬编码 thunk，虽有 `locale/*.json`）、`ctx.theme` / `--dsw-alias-*`（全用 SV 硬编码）、`ctx.timer`、`ctx.settings`（client 侧）、任何 host Event。

**挂载点决策有实测依据，勿动**（client.js:7-19）：`shell.overlay` 方案实测未渲染已弃用；`document.body` 直接子级命中 macOS no-drag 且会盖住宿主模态；当前 fixed 宿主层挂在 `conversation.session.header.actions` 是验证过的路径。

---

## 6. 对桌宠前端的改造建议（安全、不破坏 ModuleLoader、不改挂载点）

按收益/风险排序，**每步都可独立回滚**：

1. **接 `ctx.locale`（最高优先，零视觉风险）**
   - `inject` 从 `['slots']` 扩为 `['slots','locale']`；`ctx.locale.register('deskpet', { zh, en })`（复用现有 `locale/*.json`，或内联字典保持单文件）；把 `label: () => '桌宠'` 改成 `label: () => t('deskpet')`；可见文案走 `t()`。
   - 不改挂载点、不改 ModuleLoader 结构，只多一个 inject 依赖（该依赖 `@deepseek-ai/dsh-client-locale` 需在 `dsh.client.inject` 列表补齐，或由宿主自带——上线前确认）。
   - 风险：低。注意 slot 的 `label` thunk 在 `locale/change` 后会被宿主重投影，无需重新注册。

2. **主题 token 分层（中优先，需视觉回归）**
   - 把 `SV` 拆为 `ART`（保留字面量的美术色）与 `UI`（`var(--dsw-alias-*)` + fallback）；优先替换功能性文字、状态色、控件边框。
   - 只在美术元素（立绘、像素边框、心情色）保留硬编码，并在注释标明 `artwork`。
   - 风险：中。深色模式下需回归截图；fallback 保证无 token 时不崩。

3. **定时器与事件接入 host Service（锦上添花）**
   - host 侧 `ctx.timer` 替换裸 `setInterval`；坐席事件可评估 `session/event` / `agent/status` 驱动主动性，但**保留轮询作为回退**（client.js 已论证轮询足够且省状态机）。
   - 所有新注册放进 `ctx.effect` / `ctx.on` 并返回 disposer；waterfall 监听 `return next()`。
   - 风险：中。先小范围试点，不要一次替换全部轮询。

4. **不要做的事**
   - ❌ 不 append `document.body`、不替换 app root（会命中 no-drag 与遮挡模态）。
   - ❌ 不 `shell.overlay`（实测未渲染）。
   - ❌ 不改 `conversation.session.header.actions` / `settings.section` 挂载点与 `id`（顶掉别人或自失联）。
   - ❌ 不 require `@deepseek-ai/dsh-client-ui-primitives`（bundle 纯度门禁）。
   - ❌ 不在 factory 顶层做副作用；注册/定时器/监听全放进 `apply` 的 effect 里。
   - ❌ 不因“用平台能力”给 client 加 SSE/WS 握手（现有轮询是深思熟虑的选择）。

---

## 7. 给组长的三个最有用复用点 + 风险

**最有用的 3 个复用点：**
1. **`ctx.locale` + 现成的 `locale/*.json`**：桌宠已带双语文件却没接，接上即可让槽位 `label` 与所有 UI 文案随宿主语言切换免重载——成本最低、风险最低。
2. **`--dsw-alias-*` 主题 token**（约 100 个，来自 `dsh-client-ui-theme`）：把功能性文字/控件/状态色从 `SV` 硬编码迁到 token，白送 light/dark/system 与用户字号；美术色（SV 大部分）保留字面量即可，二者分层不冲突。
3. **`ctx.timer` 的 disposer 定时器 + host 事件目录**（`session/event` / `agent/status` / `settings/document-updated`）：host 三处定时器可拿到规范清理语义，主动性可事件驱动；轮询作为回退保留。

**主要风险：**
- **client 实时 inspect 全程超时**（CDP WebSocket 连不上）→ 本文 slot/token 清单来自源码而非实时树；上线前必须在有活跃 Harness 会话的页面用 `cordis_inspect_query` 复核 `conversation.session.header.actions` / `settings.section` 的占用者与 `order` 冲突。
- **`plugin_manager` 需 danger-full-access 被拒** → 已装插件清单与市场索引无法实读（市场实测为空）；§3/§4 是内置包旁证，不是权威清单。
- **`inject` 扩展需核对**：新增 `locale` 依赖要确保宿主 client 已挂载该服务 / 已在 `dsh.client.inject` 补齐，否则模块加载失败。
- **主题迁移的视觉回归**：深色模式下 token 化后的控件与像素美术可能不协调，需要截图回归并用 fallback 兜底。

---

*附：本次调查所有结论均可由上述工具调用复现；未对插件、preset、宿主配置做任何修改。*
