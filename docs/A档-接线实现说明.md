# A 档 · 接线实现说明（A1 表情贴层 / A2 音效 / A3 漫游动画 / A4 brain 快照 → 片段）

> 本轮范围：**只做接线 + 文档验证，不动核心算法**。用户已批准「A 接线复活」与前端改动。
> 三个前端子项（A1/A2/A3）由另外两位 agent 并行实现；本文件与 `test/wire-contract.test.mjs`
> 由文档/验证 agent 产出。**写这份文档时 A1/A2/A3 的代码尚未落地**，因此文中对其状态是
> 「契约已定、实现进行中」，A4 则是读当前源码逐行核实过的「已接线」。

---

## 0. 一句话结论

- **A4（`brain.snapshot()` → `pickPixelClip`）在开工前就已经接通**，四个接线点全部有源码证据；
  `docs/整合验收报告.md`（`:47,96,329,386,417,448` 等处）以及 `tools/integration-proof.mjs` / `test/integration.test.mjs` 中「C-09 客户端不读 brain 快照」的说法是**过期的**
  （`docs/GAP-AUDIT.md` 全文并无 C-09 条目；此前误引已更正），
  不能作为本轮待办再修一遍。
- A1/A2/A3 的契约固定如下；实现落地后跑 `node test/wire-contract.test.mjs` 应由红转绿。
- **已知剩余缺口（不是本轮 blocker）**：渲染层（`client.js` / `standalone/electron/renderer.js`）
  没有调用 `capabilities.sync` / `capabilities.resolveAction` 做动作能力降级；
  服务端 `index.js:93,745-750` 已经在用它们。详见 §4。

---

## 1. 四项状态总表

| 项 | 内容 | 本轮状态 | 证据 / 落点 |
| --- | --- | --- | --- |
| **A1** | 表情贴层进 `PixelPet`：`GET /deskpet/expression` 产 PNG dataURL，浏览器只 `drawImage` | 契约已定，前端实现进行中（另一位 agent） | 服务端 contract §2.1；前端需 `client.js` 引用 `deskpet/expression`、`PixelSprite` 在底帧后画 `overlay`、`renderer.js` 传 `overlay` 给 `PixelPet` |
| **A2** | 音效播放器：`GET /deskpet/sfx/<key>`，`playSfx(key)` 暴露到 internals | 契约已定，前端实现进行中（另一位 agent） | 服务端 contract §2.2；前端需 `client.js` 定义 `playSfx` 并经 `exports.internals` 暴露，`renderer.js` 引用 `playSfx` |
| **A3** | 漫游动画订阅：独立版 `renderer.js` 订阅 `window.__DESKPET__.onRoamMove`，把建议动画映射成动作 override | 契约已定，前端实现进行中（另一位 agent） | `standalone/electron/preload.js:55-59` 已桥 `deskpet:roam-anim` → `onRoamMove`；`test/wire-roam.test.mjs:428-452` 断言 payload 为 `{ animation: string, state: string, facing: string, position: {x,y} }`；`client.js`（DSH 插件）**不应**出现 `onRoamMove`（插件无 roam IPC） |
| **A4** | `brain.snapshot()` → `action` 下发 → `pickPixelClip(all, live, s, now)` 读 `live.action` | ✅ **已接线（本轮核实，不是本轮新写）** | 四处 file:line 见 §3 |

---

## 2. 两条 HTTP 契约

### 2.1 `GET /deskpet/expression`

服务端用 `src/core/expression` 把「情绪 + 文本 + 时间 + 形变轴」烘成一张 **32×32 PNG dataURL 贴纸**
（只有脸部像素不透明，其余 alpha=0）；浏览器**不做任何表情计算**，只画一张图。

| 参数 | 类型 | 取值 / 说明 |
| --- | --- | --- |
| `mood` | string | `moodKey()` 的 6 档：`hurt` / `tired` / `excited` / `down` / `happy` / `neutral`（见 `src/core/emotion.js:329-336`）。缺省按服务端默认处理。 |
| `text` | string | 台词文本；经中文拼音 → viseme 时间轴参与口型叠加。缺省视为无台词。 |
| `t` | number | 秒（浮点），动画相位；同一 `mood+text` 在不同 `t` 得到不同帧。 |
| `axes` | JSON string | 11 轴情绪强度的 JSON 对象（URL 编码后再放进 query）；参与 `emotionToAU()` → `auToParams()`，全部 23 个参数钳制在 `PARAM_RANGES` 内。 |

响应：

```json
{ "image": "data:image/png;base64,...", "viseme": "<当前口型>", "at": "<服务端时间戳>" }
```

- `viseme` 取自 `src/core/expression/visemes.js:30` 的 15 个枚举：
  `sil, PP, FF, TH, DD, kk, CH, SS, nn, RR, aa, E, ih, oh, ou`。
  `phonemeToViseme` 只认 ARPAbet 英文音标；中文走 `textToVisemes(text)` → `cjkViseme(ch)`。
- 贴纸透明区不覆盖底图；叠加区域经验值：覆盖像素 < 15%，y 落在眼带附近（见 `docs/表情与口型-实现说明.md` §5）。

### 2.2 `GET /deskpet/sfx/<key>`

key 是**白名单枚举**，不是任意文件名：

`click` · `coin` · `level` · `hurt` · `step` · `sleep` · `blip` · `confirm`

响应：该音效的音频资源（浏览器端 `playSfx(key)` 消费）。**未知 key 必须降级为静默**，不能抛错、
不能打断渲染循环。

> 素材来源说明：本轮开始时，之前记录的约 **232 MB 素材库并不在磁盘上**（`assets/` 实测约 1.1 MB、
> 184 个文件，只有 `assets/pixelpack/`）。因此 A2 **不重下大包**，改用 CC0/自制来源里挑出的
> **< 2 MB 精选项**（`docs/素材库-动效与音效.md` §3 的精选清单，如 Kenney Interface Sounds 834.5 KB、
> Chiptune SFX Pack 12×WAV、jfxr 自制音效等）；实际入库文件与许可要同步登记到
> `THIRD-PARTY-NOTICES.md`（由该 agent 负责，本文档不改那个文件）。

---

## 3. A4 的四处源码证据（本轮逐行核实）

> 读取的是**当前工作树源码**，以 `read` 工具行号为准（不是历史文档里的旧行号）。

1. **服务端下发**：`index.js:1617` `function currentState()`；`index.js:1618`
   `const brainSnap = runtime.brain?.snapshot?.()`；`index.js:1629-1631`
   `action: brainSnap?.action ?? 'idle'`、`actionLoops: brainSnap?.loops ?? 1`、
   `actionDurationMs: brainSnap?.durationMs ?? 0`。注释（`index.js:1623-1628`）明确说明
   前两者是前端「播几遍、多久」的提示，渲染以自身动画表为准。
   - 服务端还做了能力同步：`index.js:93` import `sync as syncCapabilities, resolveAction` 与
     `buildCapabilities`；`index.js:745-750` 用 `buildCapabilities()` + `syncCapabilities(brain, caps)`。
2. **插件前端透传**：`client.js:337` `PetOverlay`；`client.js:496-512` 的 `h(PixelPet, {...})` 里
   `client.js:508` `action: snap?.action ?? null`（注释 `client.js:506-507` 说字段可能不存在，
   缺失按 null 传，播放器回落情绪规则）。
3. **片段选择**：`client.js:967` `function pickPixelClip(all, live, s, now)`；`client.js:969`
   `const act = typeof live?.action === 'string' ? live.action.trim() : ''`；
   `client.js:970-973` 优先 `act + '_down'` → `act`，再走拖拽 / mood 兜底，最后
   `idle_down` → 任意首帧（`client.js:974-978`）。
4. **独立版透传**：`standalone/electron/renderer.js:731-748` 的 `h(PixelPet, {...})` 里
   `standalone/electron/renderer.js:744` `action: s.action ?? null`。

**结论**：`docs/整合验收报告.md:96`（「P0-3 ｜ C-09 ｜ 客户端不读 brain 快照」）及同文
`:47,:329,:386,:417,:448` 与 `tools/integration-proof.mjs:284,477`、`test/integration.test.mjs:689`
的对应表述，都是**基于旧版行号 `client.js:938` 的历史判断**。当前 `pickPixelClip` 在 `:967`，
且已读取 `live.action`。这条链路**不需要再修**，本轮不应把它当作待办重复实现。

---

## 4. 文件归属图（本轮谁改了什么）

| 文件 | 本轮归属 | 说明 |
| --- | --- | --- |
| `index.js` | 其他 agent（服务端） | 新增/维护 §2 两条路由；已有 A4 的 `currentState()` 下发与能力同步。本 agent **只读**。 |
| `client.js` | 其他 agent（插件前端） | A1 `deskpet/expression` URL + `PixelSprite` overlay `drawImage`；A2 `playSfx` 定义 + `exports.internals` 暴露；A4 已有透传/pickPixelClip（**别再改**）。本 agent **只读**。 |
| `standalone/electron/renderer.js` | 其他 agent（独立版前端） | A1 传 `overlay`；A2 引用 `playSfx`；A3 订阅 `window.__DESKPET__.onRoamMove` 并把建议动画映射成 action override；A4 已有透传（**别再改**）。本 agent **只读**。 |
| `standalone/electron/preload.js` | 其他 agent（若需） | `onRoamMove` IPC 桥已在 `:55-59`，A3 通常无需再改。 |
| `package.json` / `assets/` / `THIRD-PARTY-NOTICES.md` | 其他 agent | A2 精选项入库与许可登记。本 agent **只读**。 |
| `docs/A档-接线实现说明.md` | **本 agent（文档验证）** | 本文件：契约、A4 证据、归属图、降级规则、验证命令。 |
| `test/wire-contract.test.mjs` | **本 agent（文档验证）** | 源码级接线不变量检查；只断言骨架，不锁实现。 |

### 已知剩余缺口（记录，非 blocker）

`src/core/autonomy/index.js` 的出口导出 `AutonomyBrain` 与 `buildCapabilities` 等清单能力；
`src/core/autonomy/capabilities.js` 提供 `sync(brain, capabilities)`（:452）与
`resolveAction(action, capabilities)`（:208）。服务端 `index.js` 已使用这两者。
但**渲染层 `client.js` / `standalone/electron/renderer.js` 当前没有 import/call 它们**
（本轮只读核实：两文件对 `capabilities.js` / `resolveAction` / `sync` 的 grep 均为 0）。
后果：brain 发出的某个动作若渲染层无对应片段，前端只靠 `pickPixelClip` 的
`idle_down` / 首帧兜底，而不是走能力清单的显式降级。这是**已知剩余缺口**，可在后续批次修；
不阻塞 A1/A2/A3 接线验收。

---

## 5. 降级规则（degraded gracefully）

接线必须满足的最小健壮性——**任何一路缺失都不能让桌宠画面崩掉或消失**：

1. **缺 overlay**（A1）：`/deskpet/expression` 请求失败、超时、返回非图、`image` 为空时，
   `PixelSprite` 只画底帧，不画贴层；不得 `throw`、不得清掉 canvas、不得停止动画帧调度。
2. **缺 sfx**（A2）：未知 key、资源 404 / 解码失败、浏览器禁用音频时，`playSfx(key)` 静默返回；
   不得中断对话/气泡渲染。
3. **缺 action**（A4）：服务端字段不存在或为 null 时，`snap?.action ?? null` / `s.action ?? null`
   让播放器回落 mood 规则；`pickPixelClip` 的任何分支都**不能返回空片段名**
   （空名 = 一帧都不画 = 桌宠凭空消失），末端兜底 `idle_down` 或首帧。
4. **缺 roam IPC**（A3）：非 Electron 环境（DSH 插件）没有 `onRoamMove`，
   `client.js` 不应出现该订阅；独立版订阅返回的解绑函数要正确清理，避免热更新后重复监听。

---

## 6. 验证命令

```bash
# 本 agent 产出：源码级接线不变量（A4 应全绿；A1/A2/A3 集成完成前预期为红）
node test/wire-contract.test.mjs

# 其他 agent / 既有套件的对应验证
node test/frontend-wire.test.mjs
node test/wire-server-expression.test.mjs

# 全量
npm run test:all
```

`npm run test:all` = `npm run test` + `npm run test:smoke` + `npm run test:ui` + `npm run test:audit`
（见 `package.json:60-64`）。

### 本次实测结果（诚实记录）

在本文件撰写的时刻运行 `node test/wire-contract.test.mjs`：
**17 passed, 6 failed，exit 1**。
- 通过：A4 全部 10 条断言（四个接线点 + autonomy 出口），以及 A1 中已有的
  `PixelSprite` drawImage/overlay 宽松检查、A3 的「client 不含 onRoamMove」。
- 失败（6 条）：A1 的 `deskpet/expression` 路由引用与 renderer `overlay` 透传、
  A2 的 `playSfx` 定义/暴露/renderer 引用、A3 的 `renderer.js` `onRoamMove` 订阅。
- **这是预期状态**：另外两位 agent 仍在并行实现 A1/A2/A3。本 agent 没有改任何源码去让测试变绿；
  集成完成后重跑应转绿。若某条仍红，按 §1 的契约核对对应文件即可。
