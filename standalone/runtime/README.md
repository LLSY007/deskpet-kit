# 独立运行时 · 配置与首次引导

`standalone/runtime/` 是桌宠内核（`src/core/` 的 22 个模块 + `index.js`）的纯 Node 承载。
它本身不知道"配置文件"是什么——那层是这里加的，因为独立版没有 DSH 宿主帮忙解析凭据。

## 写配置：`saveConfig()`（`config.js`）

```js
import { saveConfig, loadConfig, publicConfig } from './config.js'

saveConfig({ apiKey: 'sk-...' })       // → { path, written, changedKeys, error? }
loadConfig()                            // → { apiKey, baseURL, model, provider, port, host, dataDir, hasApiKey, configPath }
publicConfig()                          // → { hasKey, baseURL, model, provider, configPath }  ← 没有 apiKey
```

- **只写白名单字段**：`apiKey / baseURL / model / provider / port / host / dataDir`，其余键忽略。
- **合并而不是覆盖**：先读现有文件（坏 JSON 当 `{}`），再合并 patch，所以改 model 不会
  把 apiKey 弄丢。`apiKey` 传空串 = **删掉**该字段（用户主动清除凭据）。
- **原子写**：`<file>.tmp-<pid>-<ts>` → `chmod 0600` → `rename`。先改权限再改名，
  不留"已经叫 config.json 但还能被同机别人读"的窗口；失败清掉 tmp 并返回 `error`
  而不是抛（调用方是 HTTP handler，不该因为磁盘满了就 500 一个 stack）。
- **`loadConfig()` 的行为一个字没动**。首次运行仍然不会自动创建文件。

## 读配置的 HTTP 面：`config-route.js`

`registerConfigRoutes(webServer, { configPath, logger, onSaved })`，挂在
`/deskpet/config` 上——比 `index.js` 的 `/deskpet` 前缀更长，而适配器是**最长前缀优先**，
所以这条路由先命中，`index.js` 不用改。

| 方法 | 行为 |
|------|------|
| GET  | `{ hasKey, baseURL, model }`（逐字段挑，不 spread） |
| POST | body `{ apiKey?, baseURL?, model? }` → `saveConfig()` → `{ ok:true, hasKey, baseURL, model, changed }` |

四道闸：

1. `Host` 必须是 127.0.0.1 / localhost / [::1] / ::1（防 DNS rebinding）；
   带 `Origin` 的浏览器请求也得来自本机，任一不符 → 403。
2. `content-type` 不含 `application/json` → 415。
3. 只回三个字段 —— **永远不回 apiKey**，连"末尾四位"都不回。
4. 写盘原子 + 0600。

`onSaved` 是给 Electron 主进程用的钩子：存完 key 之后立刻换一个 `createLlm()` 实例
塞进 `ctx.provide('llm', …)`，这样用户填完就能用，不用重启窗口。

## 验收

```bash
node standalone/runtime/config-self-test.mjs    # 38 passed
node standalone/runtime/self-test.mjs           # 15 passed（内核那半边，未受影响）
node standalone/electron/renderer-test.mjs      # 首次引导浮层的行为验收
node standalone/electron/test.mjs               # 整套 electron 壳 + 真实 runtime 接线
```

`config-self-test.mjs` 覆盖：写进临时目录、权限 0600、不留 tmp、坏 JSON 能覆盖、
二次写不丢字段、删 key、`loadConfig` 读回、`publicConfig` 不含 key、
GET 不含明文、POST 落盘、非 JSON 415、坏 body 400、伪造 Host 403、外来 Origin 403、
`DELETE` 405、`/deskpet/config/extra` 404。
