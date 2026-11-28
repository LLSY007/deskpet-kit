# 前端交接任务书 —— 交给 codex

> 本文件是一个**自包含的打包**：codex 读完即可独立开工，不必再读其它源码。
> 目标：实现 ①A2 拼豆前端入口 ②A3 星露谷像素前端入口 ③D3 状态面板。
> 三件事都是**纯前端 + 少量约定的后端接口**；后端接口本文件已给出契约，
> 尚未下发的字段按契约写前端、先用占位数据渲染，后端随后补齐。
>
> **进度更新（2026-11-24）**：`GET /deskpet/status` 与 `GET/POST /deskpet/appearance/pixel`
> 后端已补齐并全绿（见 §4.4/§4.6）。另新增**长文本资料导入入口 `ImportPanel`**（见 §9），
> 已落在 client.js 设置页 persona 组，用于一次性导入微信等聊天记录做角色信息注入。
>
> **进度更新（2026-11-25）**：新增**备份与恢复 `BackupPanel`**（见 §10），
> 后端 `GET /deskpet/backup` + `POST /deskpet/restore` 已落地；ChatBox 里加了
> 浏览器本地语音识别（🎤）。两者都**还没有自动化测试覆盖**，详见 §10 末尾。

---

## 0. 项目一句话

**把真实的人做成住进电脑桌面里的数字分身（桌宠）。**
前端是「桌面浮层」（像素小人 + 对话气泡 + 输入框 + 设置页），
后端是「记忆/情绪/主动性/档案」一堆零依赖内核。

---

## 1. 三个任务的验收标准

### 任务 A2：拼豆入口
**验收**：用户能在设置页上传一张照片 → 前端转 base64 → `POST /deskpet/beads` → 展示拼豆图预览 → 确认后这个拼豆图成为桌宠形象（pixel 形态下显示）。

### 任务 A3：星露谷像素入口
**验收**：用户上传照片 → 提取特征（肤色/发色/脸型）→ `POST /deskpet/portrait` 组装 32×32 像素小人 → 预览 → 确认后成为桌宠形象。

### 任务 D3：状态面板
**验收**：一个面板，展示桌宠此刻的**情绪、记忆、承诺、今日活动**（数值 + 友好化文字），数据从 `GET /deskpet/status` 取。

> 说明：A2/A3 生成的「形象」如何持久化，涉及一个后端小接口（见 §4.4）。
> codex 先按契约写前端 + 预览，`确认后成为形象` 那一步先走 localStorage 兜底、
> 同时预留调用后端接口的代码路径。

---

## 2. 前端技术栈与硬约束（必须先读）

前端只有一个文件：**`client.js`**（2732 行，工作目录根）。

### 2.1 ModuleLoader 单文件形态（不能改）
```js
window.__ModuleLoader__.load({
  id: 'deskpet',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var react = require('react')   // react 从 factory 的 require 注入，不要自己 import
    // ... 组件都写在 factory 里 ...
    exports.apply = apply
    exports.inject = inject
    exports.internals = Object.freeze({ ... })
    return module.exports
  },
})
```
**不要**把代码改成 ESM `import` / `export`；**不要**自己 `import React`。

### 2.2 挂载点（有实测证据，别改）
- 主浮层挂 `conversation.session.header.actions` 槽（id `deskpet`，order 900）。
- 设置页挂 `settings.section` 槽（id `deskpet`，order 60，label thunk 返回 `'桌宠'`）。
- **绝不自挂 `document.body`**（会命中 macOS no-drag 规则、越级盖宿主模态框）。
- 组件自己起 `position: fixed` 宿主层。

### 2.3 星露谷主题（用户定的材质，全文统一）
```js
const SV = {
  cream: '#f5e6c8',   // 奶油米底
  ink: '#3e2a14',     // 深棕描边 / 主文字
  wood: '#7a5a2e',    // 木色内衬 / 次级描边
  grass: '#7cb82e',   // 草绿（发送按钮 / 选中态）
  paper: '#fffdf4',   // 输入框纸面
  muted: '#8a6a3e',   // 次级文字
  outer: '#6b4423',   // 暖木外框（面板）
}
const PIXEL_FONT = `'Fusion Pixel 12px','Fusion Pixel','Zpix','Cubic 11','Sarasa Mono SC',ui-monospace,'SFMono-Regular',Menlo,monospace`
```
风格规则：`borderRadius: 0`（全部直角）、`border: '2px solid ' + SV.ink`、
`boxShadow: '2px 2px 0 rgba(62,42,20,.25)'`（硬阴影，无模糊）。

### 2.4 现有可复用组件（`client.js` 内）
| 组件 | 签名 | 用途 |
|---|---|---|
| `PetOverlay({state,subscribe})` | 主浮层 | 像素小人+气泡+输入框+拖拽 |
| `PixelPet({skin,hair,cloth,size,onMouseDown,title})` | 16×16 像素小人 SVG | 唯一的形象形态 |
| `ChatBox({name,onClose,onSaid})` | 对话输入框（含 🎤 语音输入） | A6 已做；STT 用浏览器 `SpeechRecognition`，结果只填输入框 |
| `BackupPanel()` | 导出/恢复面板 | 已挂 memory 组，见 §10 |
| `SettingsPanel()` | 设置页 | 整页 fetch+保存 |
| `Field({item,value,onChange})` | 单字段控件 | boolean/enum/text/number/color |
| `moodColor(mood)` | 情绪→颜色 | 占位色块 |
| `clamp(n,lo,hi)` | 夹取 | 通用 |

### 2.5 设置页字段结构（由后端下发，前端不硬编码字段名）
`GET /deskpet/settings` 返回 `view` 数组，每项 `{id,label,hint,items:[{key,type,label,hint,options?,min?,max?,step?,visible?}]}`。
现有字段组（`src/core/config.js` 的 GROUPS，共 6 组，顺序即显示顺序）：basic/talk/isolation/persona/memory/shape。
**新增前端控件应沿用 `Field` 的类型收口**，新类型加在 `Field` 的 `if/else` 分支里。

---

## 3. 现有前端结构（改哪、别动哪）

```
client.js
├─ 常量：POLL_MS=4000  BUBBLE_MS=5000  POS_KEY  SV  PIXEL_FONT
├─ apply(ctx)           ← 装配：state/poll/挂载两个槽
├─ PetOverlay           ← 主浮层（改形象渲染在这里）
├─ ChatBox              ← 对话输入框（内嵌 🎤 语音输入，识别结果只填进输入框，不自动发送）
├─ PixelPet             ← 16×16 像素小人（唯一的形象形态）
├─ SettingsPanel        ← 设置页（A2/A3 入口 + 状态面板入口加这里）
│    ├─ persona 组：ImportPanel / ClaimsPanel / ProfilePanel / InterviewPanel / GrowthPanel
│    └─ memory 组：DiaryPanel / BackupPanel（client.js:2041 挂载）
├─ BackupPanel          ← 导出/恢复（GET /deskpet/backup、POST /deskpet/restore）
├─ Field                ← 字段控件
├─ styles               ← 星露谷样式对象
├─ moodColor/clamp/readPos/writePos
└─ exports.internals    ← 加新组件记得这里也导出（供测试）
```

**主浮层形象渲染分支**（`PetOverlay` 内，0.1.9 起只有像素这一条路）：
```js
有用户生成的像素图（dataURL） → <img> 渲染
否则                          → PixelPet（用 snap.pixelSkin/Hair/Cloth）
```
→ **A2/A3 的「自定义形象」接入点就在这里**：pixel 形态下，若存在用户生成的
自定义像素图（dataURL），渲染 `<img>` 替代默认 `PixelPet`；否则画默认小人。

---

## 4. 后端接口契约

Base：同源 `/deskpet/*`，`fetch(url, { credentials: 'same-origin' })`。
所有 POST 要求 `content-type: application/json`，否则 415。

### 4.1 已通：`POST /deskpet/beads`（A2，index.js @2521）
请求（二选一）：
```json
{ "png": "<base64 或 dataURL>" }
{ "width": 400, "height": 400, "rgba": [r,g,b,a,...] }
```
可选参数：`grid`(默认 40)、`mode`(默认 'dominant')、`cell`(默认 12)。
响应：
```json
{ "ok": true, "grid": [["A1","B2",...]], "image": "data:image/png;base64,...",
  "width": 480, "height": 480, "beadCount": 600, "filled": 400, "colorsUsed": 12 }
```
错误：400（缺图）/ 415（非 JSON）/ 422（PNG 解不开，`errors:[msg]`）。

### 4.2 已通：`POST /deskpet/blueprint`（拼豆图纸反解，index.js @2548）
请求同 4.1；可选 `cellSize`(默认 20)。响应：
```json
{ "ok": true, "grid": [...], "cols": 16, "rows": 16 }
```

### 4.3 已通：`POST /deskpet/portrait`（A3，index.js @2565）
请求：
```json
{ "features": { "skin": "skin_light", "hairStyle": "short", "hairColor": "hair_brown", "gender": "male",
    "torso": "shirt", "legs": "pants", "head": null, "accessory": null },
  "opts": { "clothPrimary": "cloth_blue", "clothSecondary": "leather" } }
```
`skin` 6 选 1：`skin_porcelain/light/tan/olive/brown/deep`；
`hairStyle` 12 选 1：`short/spiky/long/ponytail/bob/bun/mohawk/braids/bald/curly/sidepart/pigtails`；
`hairColor` 8 选 1：`hair_black/brown/blonde/red/silver/blue/pink/green`；
`gender`：`male/female`。
响应：
```json
{ "ok": true, "image": "data:image/png;base64,...", "width": 32, "height": 32 }
```
错误：400（缺 skin/hairStyle/hairColor/gender 任一）/ 415 / 422。

**动作帧（2026-11-27 新增）**：请求里加 `"clips": true`，响应里会多带一段 `clips`：
```json
{ "ok": true, "image": "...", "width": 32, "height": 32,
  "clips": { "idle_down": { "fps": 6, "loop": true,
                            "frames": ["<base64 PNG>", "..."],
                            "blink": [[{ "x": 13, "y": 10, "w": 1, "h": 2, "color": [181,118,80] }], []] },
               "walk_down": {...}, "attack_down": {...}, "hurt_down": {...} } }
```
- `frames` 是纯 base64（**不是 dataURL**），前端自己拼 `data:image/png;base64,`。
- `blink[i]` 是第 i 帧「眨眼时该贴的色块」：第一个是拿肤色盖住瞳孔，第二个是补一条墨线当闭着的眼皮。
  数组为空 = 这一帧不眨眼（例如刘海把眼睛盖住了，就不该在头发上糊一块肤色）。
- 另有 `POST /deskpet/portrait/clips`（只要动作帧、不出静态图），入参同上。

### 4.4 已通：`GET/POST /deskpet/appearance/pixel`（形象持久化，index.js @2052/2058）
A2/A3 生成的形象「存为桌宠形象」的接口，已按建议契约实现：
```
POST /deskpet/appearance/pixel
{ "image": "data:image/png;base64,...", "kind": "beads"|"pixel" }
→ { "ok": true, "version": 1 }
GET  /deskpet/appearance/pixel
→ 有形象：{ "ok": true, "hasPixel": true, "image": "data:...", "kind": "beads" }
  无形象：{ "ok": true, "hasPixel": false, "image": null, "kind": null }
```
错误：400（缺 image 或 kind）/ 415（非 JSON）/ 422（PNG 解不开）。
说明：`image` 只收 dataURL 或纯 base64 的 PNG（不接受裸 RGBA——持久化存成品图）。
0.1.9 起 `.iki` 立绘那条形态已整条移除，`appearanceStyle` 只剩 `pixel` 一个值。

**动作帧随形象一起存（2026-11-27 新增）**：
```
POST /deskpet/appearance/pixel
{ "image": "...", "kind": "pixel",
  "clips": { "idle_down": { "fps": 6, "loop": true, "frames": ["<base64>"], "blink": [[...]] } },
  "features": { "skin": "skin_tan", "hairStyle": "short", "hairColor": "hair_brown", "gender": "male" } }
GET  /deskpet/appearance/pixel
→ { "ok": true, "hasPixel": true, "image": "...", "kind": "pixel",
    "clips": {...}, "features": {...} }
```
- `clips`/`features` 都是可选的：旧存档没有这两项，前端就退回静态图，不会报错。
- 存 `features` 是为了「动作帧丢了还能重拼」——照片早就不在了，只剩特征。


### 4.5 已通：`GET /deskpet/state`（浮层轮询源，4 秒一次）
```json
{ "name": "小桌宠", "mood": "happy",
  "emotion": { "version": "emotion-1.0", "values": { "connection": 0.77, "valence": 0.3, ... } },
  "bubble": { "text": "…", "at": 1234567890 },
  "visible": true,
  "appearanceStyle": "pixel", "pixelSkin": "#f2c994", "pixelHair": "#6b4226", "pixelCloth": "#7cb82e",
  "at": 1234567890 }
```
情绪 11 轴（`emotion.values` 的 key）：`connection/pride/valence/arousal/immersion/warmth/trust/longing/hurt/curiosity/fatigue`。

### 4.6 已通：`GET /deskpet/status`（D3 状态面板，index.js @1550）
按此契约实现，前端直接拉，无需 mock：
```json
{
  "emotion": { "values": { "valence": 0.3, "connection": 0.77, "...": 0 },
               "mood": "happy", "describe": "心情不错" },
  "memory":   { "total": 123, "topics": 5 },
  "commitments": { "open": 2, "due": 1, "done": 10 },
  "today":    { "turns": 5, "memories": 8, "userMessages": 3, "toolCalls": 0, "key": "...", "firstAt": 0, "lastAt": 0 },
  "profile":  { "hasProfile": true, "name": "小林", "usable": true },
  "slots":    { "count": 7 },
  "diaries":  { "count": 30 }
}
```
只回必要汇总，不回原始数据（不泄露密钥/不端出整份记忆）。

### 4.7 其它已通路由（可能用得到）
`GET /deskpet/settings`、`PUT /deskpet/settings`、`GET/PUT /deskpet/profile`、
`GET /deskpet/claims`、`GET /deskpet/sources`、`GET /deskpet/status`、
`GET/POST /deskpet/appearance/pixel`、`POST /deskpet/say`、
`GET /deskpet/backup`、`POST /deskpet/restore`（契约见 §10）、
`GET /deskpet/diaries`、`GET /deskpet/diary.md`、`GET /deskpet/growth`、`POST /deskpet/reminisce/now`。
（0.1.9 起 `/deskpet/appearance`、`/deskpet/appearances`、`/deskpet/model.iki`、
`/deskpet/rig`、`/deskpet/vendor/*` 已随 .iki 立绘形态移除。）

---

## 5. 文件位置清单

| 内容 | 路径 |
|---|---|
| 前端唯一文件（改这里） | `client.js`（2732 行） |
| 后端装配 + 全部路由 | `index.js`（路由 @1568 `/state`、@2219/2234 `/settings`、@2290/2298 `/appearance/pixel`、@2363 `/beads`、@2390 `/blueprint`、@2430 `/portrait`、@2459 `/portrait/clips`、@2478 `/say`、@1762 `/backup`、@1800 `/restore`） |
| 拼豆内核 | `src/core/beads.js`（580 行，零依赖） |
| 像素组装内核 | `src/core/portrait.js`（153 行） |
| 人脸特征提取 | `src/core/face.js`（118 行） |
| 多轮上下文（C5，已做） | `src/core/context.js`（零依赖） |
| PNG 编解码 | `src/core/png.js`、`src/core/png-encode.js` |
| 设置字段定义 | `src/core/config.js`（GROUPS/FIELDS） |
| 像素素材 | `assets/pixelpack/`（characters.json + ramps.json + layers/） |
| 工程全貌 | `docs/ENGINEERING.md` |
| 功能清单 | `FEATURES.md` |
| 独立版运行时 | `standalone/runtime/`（config.js/llm.js/storage.js/server.js/ctx.js/static-route.js/config-route.js） |
| 独立版 Electron 壳 | `standalone/electron/`（main.js/preload.js/renderer.html/renderer.js/start.mjs） |
| 测试 | `test/`（run.mjs 单元 348 项 + 12 个 smoke-*.mjs + 10 个 *-ui.test.mjs；`npm run test:all` 合计 964 项） |

---

## 6. 测试要求

- 改前端后，跑 `node test/settings-ui.test.mjs`（用假 react 遍历组件树）确认不崩。
- 新增组件要加进 `exports.internals`（现有测试从那里取组件）。
- 若新增字段类型，同步更新 `src/core/config.js` 的 FIELDS 与 `Field` 分支。
- 不强制写新测试，但**不能破坏现有 964 项断言**（`npm run test:all` 实测：`test/run.mjs` 348 + 12 个 smoke 套件 361 + 10 个 UI 套件 222 + 隔离审计 33）。

---

## 7. 关键注意事项（踩过的坑）

1. **不改 ModuleLoader 结构**（§2.1），不改挂载点（§2.2），不碰 `document.body`。
2. **星露谷风统一**（§2.3）：直角 + 深棕描边 + 硬阴影，禁止圆角。
3. **数据通路走轮询**（`/deskpet/state` 4 秒），不新起 SSE/WebSocket。
4. **失败静默**：形象/状态都是装饰，拿不到数据就画占位，不弹错误。
5. **字段名不硬编码**：设置页字段从 `view` 下发；新后端字段通过 /state 或 /status 下发，前端只读。
6. **`exports.internals` 要同步**：新增导出组件后记得加，否则 UI 测试取不到。

---

## 9. 已完成：长文本资料导入入口 `ImportPanel`（2026-11-24）

**这不是 A2/A3/D3 三任务之一**，是用户 m05909 新加的第四条入口，已由组长亲自落地，**前端不用再做**。

### 为什么单独做这个
用户要的是「复制微信聊天记录，一次性注入角色信息」——这是**大批量资料**，不该塞进日常对话输入框（ChatBox 走 `/say`，一句话一句），也不该让用户自己调 HTTP。
所以三条录入路径分工明确：
- **ChatBox**（对话气泡下）：日常零碎信息，一句话一句 → `POST /deskpet/say`
- **ImportPanel**（设置页 persona 组）：大批量聊天记录，贴文本或拖文件 → `POST /deskpet/import`
- **deskpet_intake 工具**：DSH 里对话式问卷录入

### 现状（代码在 client.js，已测）
- 组件 `ImportPanel()` 已挂进 SettingsPanel 的 persona 组，导出在 `exports.internals.ImportPanel`。
- 大文本框 + target 输入框（"ta 在记录里叫什么"）+ 拖放区（`file.text()` 读进 textarea）+ 导入按钮。
- 提交 `POST /deskpet/import`，body `{text, target, filename}`；422 显示后端 `errors.join('；')`。
- 成功后预览：`共 N 条，其中 ta 说的 X 条、你的 Y 条` / 口头禅标签 / `stats.rhythm.activeHours` 活跃时段 / 前 3 条说话样本。
- 测试数据 `test/import-ui.test.mjs` 现 30 passed，已加进 `npm run test:ui`。

### 后端契约（已存在，index.js:2161）
`POST /deskpet/import` 收 `{text, target, filename}`；`target` 必填（400）；`parseChatLog` 认不出 422；返回
`{ok, format, total, theirs, mine, unclear, stats}`，其中 `stats = {voice, samples:[字符串], catchphrases:[字符串], rhythm:{activeHours, peakHour, hours, known}}`。
注意 **`activeHours` 在 `stats.rhythm` 下，不在 stats 顶层**。

### 注意
导入后除了 `stats`，后端 `/import` 已**自动 apply**：把口头禅/样本走 `resolveClaims`/`applyDecided` 落进 profile，
并在 200 响应里返回 `{applied, skipped}` 明细。前端无需再自行写档案，只需用这份 `applied/skipped` 明细驱动
冲突提示（哪些已写入、哪些因冲突被跳过）。

---

## 10. 已完成：备份与恢复 `BackupPanel`（2026-11-25）

**不是 A2/A3/D3 三任务之一**，是数据安全的兜底入口：`~/.deskpet/` 里只有一份数据，误删/换机就没了。

### 挂载位置
- Web 版（插进 DSH）：`client.js` 的 `SettingsPanel` 中 `group.id === 'memory'`（「它记什么」）那一组，排在 `DiaryPanel` 之后——`client.js:2041`。
- 独立版：`standalone/electron/renderer.js` 的 `Workshop`，标题「备份」一节，接在「日记」之后——`renderer.js:276-278`。
- 两处共用同一个组件，由 `exports.internals.BackupPanel` 导出。

### 交互为什么这么设计
恢复是**整份覆盖**，所以把风险前置到前端，而不是让用户点一下就走：
- 选文件后先在浏览器里 `JSON.parse` + 形状校验（`version === 1`、`data` 是对象、四张表都在），**不合格一个请求都不发**；缺表时点名缺哪张。
- 必须勾「我明白这会覆盖现在的数据」，否则恢复按钮置灰（不是弹确认框）。
- 成功后 800ms 自动 `location.reload()`，让所有面板按恢复后的数据重建。

### 前端契约（与 index.js 现状一致）

`GET /deskpet/backup` —— 导出（只读）
- 200 → `{version: 1, exportedAt: ISO, scope: scopeKey, data: {memory, emotion, meta, profile}}`
- `data.meta.preRestoreBackup` 会被剥掉（内部账本，不在备份里套娃）
- 503 `{ok:false, error:'no-storage'}`；500 `{ok:false, error:'export-failed', message}`
- 导出前先等 `persistQueue` / `restoreQueue` 收尾，所以 2 秒合并窗口里刚说的话也在文件里
- 前端把**整个响应** `JSON.stringify(body, null, 2)` 存成 `deskpet-backup-YYYY-MM-DD.json`（blob + `link.download`）

`POST /deskpet/restore` —— 恢复（危险）
- body：`{version: 1, data: {memory, emotion, meta, profile}, confirm: true}`
- 415 `need-json`；422 `need-confirm` / `bad-version` / `bad-data` / `missing-table`（带 `table` 字段点名缺哪张）；503 `no-storage`；500 `restore-failed`
- 200 → `{ok: true, restored: {memory: 记录条数, emotion: bool, meta: true, profile: bool}, safetyBackup: {at}}`
- 写入顺序：`flushPersist()` → `profileWrite` 收尾 → 取 `before` 快照 → 四张表 `put` → `hydrate()` 重建内存 →（值为 `null` 的表显式清内存）→ `loadProfile()` → `persistNow()`；中途炸了会把 `before` 四张表逐张写回（各自 try/catch）并回滚 `preRestoreBackup`
- 恢复前自动把当前四张表存成 `meta.preRestoreBackup = {at, data}`

### 注意（都是坑）
1. 表值可以是 `null`（= 清空这张表），所以「没带这张表」和「这张表要清空」必须能区分：缺表 422，`null` 照写。
2. `hydrate()` 只在表里有值时才覆盖内存，恢复成 `null` 的表要显式清内存，否则「恢复成空」在内存里没生效。
3. `applyMetaState(null)` 会把内存里的安全副本一起抹成 `null`，恢复后必须放回去，否则「退回去」那条路当场消失。
4. 备份里**绝不放 apiKey / 模型地址**：那是机器配置，不是人格数据。

### 独立版怎么走通
`renderer.html` 把相对路径 `fetch('/deskpet/*')` 重写到 preload 桥（`main.js` 的 `deskpet:fetch`，支持 `method`/`headers`/`body`，只放行回环地址），所以这两条路由在独立版同样可用。导出的 blob 下载沿用 Electron 的默认下载行为——本项目**没有**写 `will-download` 处理，也就没有自定义保存位置。

### 测试现状（如实说）
`test/` 里**没有** backup/restore 的任何断言（`grep -rn "backup" test/` 为空），这条链路目前只有手写验证。改 storageDomain 相关代码时，务必手动走一遍「导出 → 改数据 → 恢复」。
