# 独立桌宠 · Electron 透明置顶窗

把 `dsh-deskpet` 的桌宠做成**不依赖 DSH**、填个 API key 自己跑的桌面小宠物。
这个壳只负责"装进窗里"：复用 `client.js` 里已经写好的 PixelPet（星露谷像素小人）、
ChatBox（对话输入框）、SettingsPanel（设置页），轮询本地 `/deskpet/state` 画出来。

真正的桌宠内核（情绪/记忆/档案/主动性/好奇/槽位/承诺/日记……）在 `src/core/` 下
22 个零依赖 ES module 里，由 `standalone/runtime/` 的本地 HTTP 服务承载（前缀
`/deskpet`）。**这个壳自己就把 runtime 起起来**——不需要另外开一个终端先跑服务。

## 目录结构

```
standalone/electron/
├── main.js           主进程（CJS）：决定 BASE_URL + 起透明置顶窗 + 退出时收尾
├── runtime-host.mjs  ★ 唯一启动实现：把 index.js 的 apply() 真正跑起来
├── start.mjs         ★ 命令行入口：不开 Electron 直接起 runtime（调试/冒烟）
├── preload.js        contextBridge：暴露 baseUrl + fetch 桥 + moveBy(拖拽移动窗口)
├── renderer.html     壳页面：加载 React UMD + ModuleLoader shim + client.js + 渲染入口
├── renderer.js       渲染入口：复用 internals，画 PixelPet + 气泡 + 输入框，轮询 state
├── mock-server.mjs   假服务：DESKPET_MOCK=1 时的回归用后端，不碰真实内核
├── test.mjs          自测脚本（不连 Electron，含真实 runtime 接线验收）
├── renderer-test.mjs 自测脚本：用迷你 React 真跑 renderer.js，验收首次配置浮层
├── package.json      electron 依赖 + main 入口
└── vendor/           React / ReactDOM UMD（离线可跑，不依赖 npm 网络）
    ├── react.production.min.js
    └── react-dom.production.min.js
```

配套的 `standalone/runtime/` 里，和"首次配置"相关的两个文件：

```
├── config.js            loadConfig() 读配置；saveConfig() 原子写（0600）；publicConfig() 脱敏
├── config-route.js      GET/POST /deskpet/config 的 HTTP 端点（只认本机、只收 JSON、不回 key）
└── config-self-test.mjs 上面两件的验收脚本
```

## 安装 & 跑起来

**macOS 用户推荐直接双击本目录下的 `启动桌宠.command`**——它会把 Electron 复制到
不受 iCloud 同步影响的独立目录再启动，无论项目放在桌面、文稿还是下载目录都能开窗。
第一次使用、或遇到 Gatekeeper 弹窗，先看 [用户安装说明.md](./用户安装说明.md)。

命令行方式：

```bash
cd standalone/electron
npm install          # 装 electron
npm start            # 一条命令：起 runtime + 开透明置顶窗
```

不需要另外开终端起服务——主进程会在开窗之前把 runtime 拉起来，端口被占会自动换，
实际地址通过 preload 交给渲染层（不再硬编码 7340）。

### 或者：直接用浏览器打开（不装 Electron）

不想装 Electron 也能用。runtime 自带静态托管，把壳页面按 `/` 挂出来：

```bash
node start.mjs                      # 起服务；打印实际地址
open http://127.0.0.1:7340/         # 浏览器里就是那只桌宠
```

`/` 是 `renderer.html`，`/renderer.js`、`/client.js`、`/vendor/*` 是同源的静态资源，
`/deskpet/*` 仍是 API。**两者共用同一套内核**，区别只在"壳装在哪"：Electron 装进
无边框透明置顶窗（能贴桌面、能拖），浏览器装进标签页（关掉就没了）。

端口被占时看 `start.mjs` 打印的那行 `runtime 已就绪：http://127.0.0.1:<port>/deskpet`，
用那个端口去开浏览器。

**首次运行不用手写 JSON**：窗口一开，如果还没配 key，会弹一个星露谷风的设置浮层
（密码输入框 + 保存）。填完点保存 → 写进 `~/.deskpet/config.json`（权限 0600）→
运行时**当场热装**模型，不用重启。想换 key / 换模型，点右上角那个小齿轮再打开。
不填也行：桌宠照常出现、能对话，只是回复来自本地台词池。

### 只想看 runtime，不开窗口

```bash
npm run runtime      # 前台起服务，打印 curl 示例，Ctrl-C 退出
npm run check        # 起服务 → 自测一轮 → 退出，退出码即结果（CI 用）
```

### 三种后端，优先级从高到低

| 环境变量 | 行为 |
|----------|------|
| `DESKPET_BASE_URL=...` | 用这个地址，**自己不起服务**（调试 / 指向已有实例） |
| `DESKPET_MOCK=1` | 起 `mock-server.mjs` 假后端（回归测试） |
| （都不设） | **起真实 runtime**（默认） |

```bash
DESKPET_BASE_URL=http://127.0.0.1:7350 npm start   # 指向别处
DESKPET_MOCK=1 npm start                            # 假后端
DESKPET_PORT=7450 npm run serve                     # mock 换端口
```

## 启动顺序（为什么是这个顺序）

`runtime-host.mjs` 里的顺序本身是契约，别调换：

```
loadConfig()          读 ~/.deskpet/config.json（没有就用默认值，不抛）
  ↓
createFileStorage()   本地 JSON 存储（构造时 mkdir）
  ↓
createWebServer()     node:http 适配器（此时还没 listen）
  ↓
createLlm()           有 apiKey 才建 —— 没 key 就不注入
  ↓
createCtx()           services 装配
  ↓
registerConfigRoutes()  挂 /deskpet/config（GET/POST），开门前挂上
  ↓
apply(ctx, {})        index.js 在这里注册 /deskpet 路由、装配 22 个内核
  ↓
await storageDomain.ready    等落盘层就绪（上限 5s）
  ↓
await 30ms                   让 hydrate()/kickProfile() 那一拍跑完
  ↓
await listen()               最后才开门
```

两个容易踩的点：

- **没 key 时不注入 llm**。`index.js` 的 `optionalService(ctx,'llm')` 拿不到就
  `reply()` 走 `localLine(mood)`。要是强行塞一个没 key 的 llm，每句话都走一次
  失败链路并 warn 一行，日志全是噪音。
- **端口被占时复用同一个 server 实例再 listen(0)**。`apply()` 已经把路由注册进
  适配器的闭包里，新建实例等于把 `/deskpet` 全丢了。

第三个点，首次配置相关：

- **`/deskpet/config` 前缀比 `/deskpet` 长**，而适配器是**最长前缀优先**，所以这条
  路由先命中，`index.js` 一个字都不用改（它是 DSH 宿主半边，不该知道"配置文件"
  这种独立版概念）。
- **存完 key 要热装**。`createLlm` 把 key 闭在闭包里，改不动，只能换新实例 +
  `ctx.provide('llm', …)`。不这么做的话用户得重启窗口才生效——而"要重启"这件事
  没人会想到。

## 自测（不连 Electron）

```bash
npm test              # 三份一起跑
npm run test:renderer # 只跑"首次配置浮层"的行为验收
npm run test:config   # 只跑 config.js 的 saveConfig/loadConfig/HTTP 安全边界
```

`npm test` = `test.mjs` + `renderer-test.mjs` + `../runtime/config-self-test.mjs`。

`test.mjs` 做这些事：
1. `node --check` 每个 js 文件（含 `runtime-host.mjs` / `start.mjs`），语法无错；
2. 用最小 DOM shim 把 `client.js` 的 ModuleLoader 走一遍，确认 `exports.internals`
   （PixelPet / ChatBox / SettingsPanel）真的能拿到；
3. 起一个假服务，curl `/deskpet/state`、`/deskpet/say`，证明壳的数据通路通；
4. 起 `mock-server.mjs`，验它的 `/deskpet/config` 也能存能读、且不回 key；
5. **起真实 runtime**（端口 0、临时数据目录与临时配置文件），断言 `/deskpet/state`
   和 `/deskpet/say` 真的能用、无 key 不崩、`GET /deskpet/config` 首启 `hasKey:false`、
   `POST` 存 key 后热装进 `ctx`（`ctx.get('llm')` 非空）、清空 key 后撤销、
   `close()` 后端口真的放出来。

`renderer-test.mjs` 补的是"只能靠眼睛看"的那部分：用一个迷你 React 把
`renderer.js` 原样跑起来、喂假 fetch，然后像用户那样填 key 点保存，断言浮层
真的弹、真的消失、POST 真的只发一次、「先这样」不会偷偷写文件。

## 对接契约

本壳只调用这几个端点，`fetch('/deskpet/...')` 在 `renderer.html` 里被重写到 `baseUrl`：

| 方法 | 路径 | 说明 |
|------|------|------|
| GET  | `/deskpet/state` | `{ name, mood, emotion, bubble, visible, appearanceStyle, pixelSkin, pixelHair, pixelCloth, at }` |
| POST | `/deskpet/say` | body `{ text }`，返回桌宠回复（落记忆 + 生成回复 + 气泡） |
| GET  | `/deskpet/settings` | 设置项；`PUT /deskpet/settings` 保存 |
| GET  | `/deskpet/config` | **只回 `{ hasKey, baseURL, model }`** —— 永远不回 apiKey |
| POST | `/deskpet/config` | body `{ apiKey?, baseURL?, model? }` → 写配置文件 → `{ ok:true, hasKey, … }` |

`bubble` 形状是 `{ text, at }`，`at` 每次变化代表一句新气泡（渲染层靠它判断要不要
重置气泡计时）。

### `/deskpet/config` 的安全边界

这个端点能写文件，所以比别的端点多几道闸（实现在 `standalone/runtime/config-route.js`）：

- **只认本机**：`Host` 必须是 127.0.0.1 / localhost / [::1] / ::1（防 DNS rebinding），
  带 `Origin` 的浏览器请求也要来自本机；两者任一不符 → 403。
- **只收 JSON**：`content-type` 不含 `application/json` → 415；body 解析不了 → 400。
- **只回三个字段**：GET 是逐字段挑出来发的，不是把 config 对象 spread 出去 ——
  将来 `publicConfig()` 里加了别的字段也不会顺手把 key 带出去。
- **写盘原子 + 0600**：`saveConfig()` 是 tmp + rename，且 rename 前 chmod 0600
  （先改权限再改名，不留"已经叫 config.json 但还能被同机别人读"的窗口）。
- **只写白名单字段**：`apiKey/baseURL/model/provider/port/host/dataDir`，
  patch 里其他键直接忽略。

## 透明置顶窗要点

- `transparent: true, frame: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false, resizable: false`
- 尺寸约 260×300（气泡 + 像素小人 + 输入框）
- 拖拽：`preload.js` 暴露 `moveBy(dx,dy)`，渲染层判定"点击 vs 拖拽"（位移>4px 算拖），
  拖拽时请主进程 `setPosition` 累加位移并夹在屏幕工作区内
- 上下文隔离：`contextIsolation: true, nodeIntegration: false`，渲染层拿不到 Node
