> **【集成后补记 · 2026-11-28 09:58】** 本文 §0/§3/§5/§6/§9 写于 C 档前端接入 agent 完成之前（09:55–09:57），其中两条"blocking/未注册"结论已被随后落地的改动解决，请以本补记为准：
> 1. **C4 `@font-face` 注入现已存在**：`client.js:362-394` 定义 `FONT_FACES`（6 条 `@font-face`，键名与 `index.js FONT_FILES` 一致），`client.js:636` `h('style', null, FONT_FACES)` 作为 PetOverlay 根 div 首子节点常驻注入；`client.js:396` PIXEL_FONT 栈更新（第二位 `'Z Labs Pixel 12px'`），`standalone/electron/renderer.js:62` 同步；新增 `test/fonts-frontend.test.mjs`（33 passed）。Web 版字体加载环闭合；独立版 `file://` 仍按 §4.3 优雅降级（正常）。
> 2. **6 个新测试已全部注册进 `package.json` `test:ui`**（`:64`），且 `files` 列表补入 `assets/audio/curated/**/*` 与 `assets/fonts/*`（`:24-25`，否则发布包缺资源导致端点 404）。`npm run test:all` 现场实跑 **exit 0、全部文件 0 failed**（test 331 / smoke 13 项 / test:ui 32 文件 / isolation-audit 33）。
> 3. 因此 §0"字体未接上"、§5 Blocking 1、§6 差异 1、§9 前两条勾选框均已过时；本文其余 file:line 证据表（A/B 档、行号漂移、独立版 fetch shim 结论）经核对仍然准确。

# A/B/C 档 · 源码级接线验收

> 目的：供用户逐项核对三档改造是否真的接上。方法：**只读源码现场取证**（`read` / `grep`），不改任何代码、测试或既有文档。
> 复核时间：2026-11-28 09:55–09:57（Asia/Shanghai）。仓库：`/Users/a1-6/Desktop/DSH/work/deskpet-kit`，HEAD `f671c84d3bf54ef793d9ddc78e3ea3d14fc786c5`（已核对），工作区有大量未提交改动（见 §5）。
> 标记约定：**✅ 现场复核过** = 本次用 `read` 逐行读过或 `grep` 全仓确认存在/不存在；**⚠️ 依据交接信息、未独立验证** = 只从 `package.json` 脚本或既有文档推断，未实跑、未逐行读。
> 说明：文中所有 `file:line` 以**本次现场行号**为准；与交接行号不一致处已显式列出（见 §6）。

---

## 0. 一句话结论

**A 档（表情叠层 / 音效 / 漫游动作 / brain 快照）与 B 档（呼吸 / Zzz / 耸肩，无视线跟随）均已接好且有源码证据；C 档只接好一半——6 款字体资源与服务端 `/deskpet/font/<key>` 白名单端点齐备，但 `client.js` 里不存在 `@font-face` 注入（全仓 grep 零命中），因此字体栈在任何环境都回退系统字体，"字体落地"这一环实际未接上。全量测试状态本次未实跑（按任务要求），只能静态说明覆盖面：`test:all` = `test` + `test:smoke` + `test:ui` + `test:audit`；且 5 个本轮新增测试文件（含 `b-animations` / `fonts-server` / `frontend-wire` / `wire-contract` / `wire-server-expression`）**未注册进 `package.json` 脚本**，不在 `test:all` 覆盖内。**

---

## 1. A 档逐项证据表

> 所有行号均为现场复核所得；"降级行为"一列描述失败时画面/声音如何兜底。

| # | 接线点 | 源码位置（现场） | 作用 | 降级行为 |
|---|---|---|---|---|
| A0 | 内核 import | `index.js:87-92`（✅ 现场读：`import { composeOverlay, textToVisemes, mixVisemes }` :87；`import { visemesAt }` :89；`readFile` :90；`fileURLToPath` :91；`path` :92） | 把纯函数表情内核与文件读取接进服务端 | 模块加载期失败=插件不激活（无运行期兜底）；注释 :85-86 明示"零 DOM" |
| A0b | 常量白名单 | `index.js:120` `EXPRESSION_MOODS`；`:122-125` `EXPRESSION_AXES`（11 轴）；`:128-137` `SFX_FILES`（8 键）；`:141-148` `FONT_FILES`（6 键）；`:151-153` `MODULE_DIR/SFX_DIR/FONT_DIR` | 用户输入只用来查表，路径从模块位置解析 | 未知值一律拒绝或回落，详见 §2 |
| A1a | 表情端点 | `index.js:1718-1766`（✅ 现场读） | `GET /deskpet/expression`：mood 白名单 :1726、text 截 200 字 :1727、t 钳 0..600 :1729、axes JSON ≤2048 且逐轴钳 -2..2 :1732-1741、`textToVisemes`→`visemesAt`→`mixVisemes` :1749-1756、`composeOverlay`→PNG dataURL :1759-1761 | `try/catch` 整体包住，失败返回 `{image:null}`（**200**）:1762-1764，前端继续画底帧 |
| A1b | 前端 URL 与 hook | `client.js:127-131` `expressionUrl`；`:139-188` `useExpressionOverlay`（✅ 现场读） | 120ms tick、t 取 0.1 秒精度、URL→Promise 缓存（上限 64 条）、`fetch().json()` 再喂 `Image` | 404 / 坏图 / 服务没接上 → `resolve(null)`，`:162` `.catch(()=>null)`，`:146` 气泡消失即清空 |
| A1c | 浮层调用与透传 | `client.js:482` `useExpressionOverlay(...)` → `:647` `overlay` 传给 `PixelPet` → `:975` `PixelSprite` 接 `overlay` → `:982-983` 放入 `live` ref → `:1091-1099` `drawImage(ov,0,0,32,32)`（✅ 现场读） | 表情叠层画在底帧与眨眼之上，透明区不遮身体 | `:1093` 检查 `complete && naturalWidth`，`:1097` `try/catch` 跳过坏图；非 32×32 缩放绘制 |
| A1d | 独立版复用 | `standalone/electron/renderer.js:39` `useExpressionOverlay = internals.useExpressionOverlay || (()=>null)`；`:527` 调 hook；`:809` 传 `overlay`（✅ 现场读） | 与 Web 版共用同一 hook 实例 | 老 client.js 没导出时退化为"无叠层"，不阻断渲染 |
| A2a | 音效端点 | `index.js:1770-1790`（✅ 现场读） | `GET /deskpet/sfx/<key>`：键查 `SFX_FILES`（`:1772` hasOwnProperty），路径 `path.join(SFX_DIR, filename)` :1781 | 未知键/读文件失败 → JSON 404 `:1773-1776` / `:1782-1785`；成功 `max-age=86400` |
| A2b | 前端播放器 | `client.js:76-120`（✅ 现场读）：`getSfxContext` :78、`unlockSfx` :86、`playSfx` :94 | 单个惰性 AudioContext、手势解锁、`gain=0.18`、解码即播 | `:82` 无 AudioContext→null；`:97` 无手势不发声；`:91/99` resume 失败静默；`:116-118` 全链路失败静默 |
| A2c | 触发点 | `client.js:494` 首次 mousedown `unlockSfx()`；`:409` 新气泡 `playSfx('blip')`；`:413-414` 心情变化 `coin`/`hurt`；`:517` 点击 `click`（✅ 现场读） | 把音效绑到真实用户手势和状态变化 | 未解锁或 404 全部静默 |
| A2d | 独立版 | `renderer.js:40-41` 解构 `playSfx/unlockSfx`；`:445`、`:452-453` 播音效；`:540` 手势解锁；`:564` 点击 `click`（✅ 现场读） | 独立版同样接上 | 空实现兜底 |
| A3a | 漫游订阅 | `renderer.js:485-497`（✅ 现场读）：`bridge.onRoamMove(...)`；`:491-495` idle/resting/以 idle 开头→清空，否则记下 anim | 接主进程 roam IPC 的动画建议 | `:498` 桥没接上就照常渲染；`:504-506` 卸载时取消订阅 |
| A3b | 动画→动作 | `renderer.js:529-531`（✅ 现场读）：`walk-left|walk-right` → `action='walk'`，否则用 `s.action ?? null`；`:807` 传给 `PixelPet` | 漫游行走帧驱动像素动作 | 无 roam 时完全用服务端 action；注释 :805-806 明示缺失传 null |
| A4a | brain 快照下发 | `index.js:1662-1676`（✅ 现场读）：`currentState()` :1662、`runtime.brain?.snapshot?.()` :1663、`action` :1674、`actionLoops` :1675、`actionDurationMs` :1676 | 后端把 brain 决策塞进 `/deskpet/state` | brain 未就绪 → `action:'idle'` / loops 1 / duration 0 |
| A4b | 前端消费 | `client.js:645` `action: snap?.action ?? null`（PetOverlay→PixelPet）；`:1235-1247` `pickPixelClip`：`:1237` 读 `live.action`，`:1239-1241` 先试 `<action>_down` 再试原名（✅ 现场读） | action 优先于情绪规则 | 找不到帧组就回落情绪规则，再回落 `idle_down`/第一帧（`:1242-1246`），绝不空画 |
| A4c | 独立版消费 | `renderer.js:531` `effectiveAction`；`:807` `action: effectiveAction`（✅ 现场读） | 同上（叠加 roam override） | 服务端缺失传 null |
| A4d | internals 导出 | `client.js:3367-3373`，其中 `:3371` `playSfx, unlockSfx, useExpressionOverlay, expressionUrl`（✅ 现场读） | 供两个 renderer 共用 | 老版本未导出时 renderer 侧有空实现兜底 |

**A 档结论：A1/A2/A3/A4 全部有源码证据，接好。** 唯一需更正的是"C-09 在 `docs/GAP-AUDIT.md`"的说法——见 §6 差异 2。

---

## 2. B 档逐项证据表

> 用户明确排除视线跟随：本次复核确认 B 档 helper **不读鼠标坐标、不移动瞳孔**——三个 helper 只读 `l.action/l.dragging/l.poke/l.mood`、`now`、`clip`，全仓 B 档代码无 `clientX/clientY` 参与绘制（✅ 现场读 `client.js:1135-1212`）。

| # | 接线点 | 源码位置（现场） | 作用 | 降级行为 |
|---|---|---|---|---|
| B1 | 动画状态字段 | `client.js:984-992` `st = react.useRef({...})`，`:991` 新增 `lastIdleStartedAt/stretchAt/stretchUntil/nextStretchAt/breathingY`（✅ 现场读） | 承载呼吸/耸肩的计时与冷却 | 初始 0，首次进入 idle 时自举 |
| B2 | 呼吸 | `client.js:1135-1151` `pixelIdleOffset`：仅 `clip==='idle_down'` 且无 action、未 dragging、无 oneShot 时，`sin(3.2s)` 量化为 0 或 1 整数像素（✅ 现场读） | 整只精灵缓慢起伏 | 非 idle 归零；`:1146` try/catch 归零 |
| B3 | 耸肩 | `client.js:1156-1183` `pixelStretchOffset`：发呆 ≥45s 触发上移 1px 约 600ms，冷却 ≥60s；交互/动作变化重置计时（✅ 现场读） | 拟人小动作，不用新帧 | 非 idle 立即清零；`:1179` catch 返回 0 |
| B4 | Zzz | `client.js:1187-1212` `drawPixelZzz`：`tired` 情绪或 `sleep/tired` 动作才画，右上角 3×3 像素 Z，2.5s 周期依次显隐（✅ 现场读） | 困倦提示，不盖脸 | 其他 mood 一点不画；`:1209` catch 静默 |
| B5 | 绘制合成 | `client.js:1060-1068` `dy = pixelIdleOffset + pixelStretchOffset`，`ctx.drawImage(img, 0, dy, 32, 32)`；`:1070-1083` 眨眼贴块 `p.y + dy` 跟随身体；`:1087` `drawPixelZzz(ctx, l, now)`（✅ 现场读） | 位移只作用于底帧与眨眼，Zzz 独立坐标 | `:1065-1067` 位移计算失败→dy=0；Zzz 不跟呼吸位移 |
| B6 | 无视线跟随 | `client.js:1117-1131` 注释明示"程序化、不读鼠标位置"；三个 helper 全文无 `clientX/clientY`（✅ 现场读） | 符合用户排除项 | 不适用 |

**B 档结论：接好，且严格保持整数像素、无视线跟随。**

---

## 3. C 档逐项证据表

| # | 接线点 | 源码位置（现场） | 作用 | 降级行为 |
|---|---|---|---|---|
| C1 | 字体资源 | `assets/fonts/`（✅ 现场 `ls`）：6 个字体文件 `fusion-pixel-12px-sc.woff2`、`zlabs-pixel-12px-cn.woff2`、`zpix-12px.woff2`、`silkscreen-regular.ttf`、`press-start-2p-regular.ttf`、`vt323-regular.ttf` + 各自许可 + `MANIFEST.md` | 自托管字体字节 | Zpix 为自定义授权（个人/教育免费、商用收费，`index.js:144` 注明） |
| C2 | 字体端点 | `index.js:1794-1814`（✅ 现场读）：键查 `FONT_FILES` :1796，`path.join(FONT_DIR, filename)` :1805，类型由扩展名决定 :1802 | `GET /deskpet/font/<key>` 供 `@font-face` 拉字节 | 未知键/文件缺失 → JSON 404 `:1797-1800` / `:1806-1809`；成功 `max-age=604800` |
| C3 | 字体栈 | `client.js:357` `PIXEL_FONT`（✅ 现场读，交接行号准确）；`standalone/electron/renderer.js:62` 同款栈（✅ 现场读） | CSS `fontFamily` 统一指向像素字体名 | 字体未加载时按栈回退 `ui-monospace/Menlo/monospace` |
| C4 | **@font-face 注入** | **❌ 不存在**（✅ 全仓 grep `@font-face|FONT_FACES|FontFace|deskpet/font` 在 `client.js`/`renderer.js` 零命中；仅 `index.js:139,1791-1795` 注释、THIRD-PARTY-NOTICES.md:60、`assets/fonts/MANIFEST.md:32-68` 有提及） | 交接声称"FONT_FACES @font-face 注入 PetOverlay" | 事实：浏览器侧从没注册这 6 个字体；C3 的字体名永远解析不到 C1 的字体文件 |
| C5 | 独立版字体 | `renderer.js:62` 仅同步字体栈；无 font 加载（✅ 现场读） | — | `file://` 下 CSS `@font-face` 无法用相对 `/deskpet/*` 加载（即便 C4 存在也会降级） |

**C 档结论：后端与资源就绪，前端字体加载缺失 → C 档整体未接好。** 这是本次复核最重要的发现之一。

---

## 4. 降级与安全规则清单（✅ 现场复核过）

1. **HTTP 失败兜底**
   - `/deskpet/expression`：任何异常返回 200 + `{image:null}`（`index.js:1762-1764`）；前端 `.catch(()=>null)` 继续画底帧（`client.js:162`）。
   - `/deskpet/sfx/<key>`、`/deskpet/font/<key>`：未知键/缺文件返回 JSON 404（`index.js:1773-1776,1782-1785,1797-1800,1806-1809`）；前端音效全链路静默（`client.js:116-118`）。
   - `/deskpet/state` 不可达：Web 端 `poll()` 静默重试（`client.js:417-419`）；独立版退回 `MOCK_STATE`（`renderer.js:457-460`）。
2. **AudioContext 手势解锁**：惰性创建（`client.js:78-85`）；`unlockSfx` 仅在首次 mousedown 调用（`:494` / renderer `:540`）；未解锁前 `playSfx` 直接 return（`:97`），杜绝加载期自动发声。
3. **@font-face 独立版降级**：`file://` 页面不能靠 CSS 相对 URL 加载 `/deskpet/font/*`；应退回系统字体（本仓库实际状态是连 `@font-face` 都没有，**在任何环境都回退**）。注意独立版 `renderer.html:292-337` 有 JS `fetch` shim 把相对 `/deskpet/*` 重写到 `baseUrl`（`http://127.0.0.1:7340`，✅ grep 定位，未逐行读），所以**走 JS fetch 的 expression/sfx 能转发**，但 CSS `@font-face` 不走这个 shim。
4. **B 档纯整数像素、无视线跟随**：位移只有 0/1/-1（`client.js:1143-1144,1170-1177`），Zzz 用 `fillRect` 1px 网格（`:1205-1207`），不读鼠标、不动瞳孔（`:1117-1131`）。
5. **白名单路径防穿越**：expression 的 mood/axes 是白名单集合（`:120,122`）；sfx/font 的 key 用 `hasOwnProperty` 查表，路径只由 `MODULE_DIR` + 写死文件名拼出（`:152-153,1772,1781,1796,1805`），用户输入不参与路径拼接；另有 `ctx.connection.requestRejection(req)` 挡 DNS rebinding/跨站（`:1702-1707`）。字体覆盖测试 `test/fonts-server.test.mjs:115` 存在（⚠️ 未实跑）。

---

## 5. 已知剩余缺口与建议

**Blocking（阻断验收项）**

1. **C4：前端 `@font-face` 注入缺失。** `assets/fonts/MANIFEST.md:34` 写着"客户端由另一个 agent 在 `client.js` 加入"，但代码里没有。后果：6 款字体只在服务器硬盘上，`PIXEL_FONT` 栈解析不到它们。**建议**：在 `client.js`（PetOverlay 或模块初始化处）注入 6 条 `@font-face`，`src` 指向 `/deskpet/font/<key>`、`font-display:swap`；独立版需额外处理 `file://`（用 `<base>`/绝对 URL 或接受降级）。此项须用户决定是否属于本轮范围——按"三档接好"的验收口径，它算 C 档未闭合。

**Non-blocking（已知但不阻断主战场）**

2. 渲染层未调 `capabilities.sync`/`resolveAction`（✅ 现场复核：服务端 `index.js:101` import、`:795` sync、`:3188` 导出 API；`client.js`/`renderer.js` 零命中——交接的行号 `:452/:208` 不对，见 §6 差异 5）。目前靠 `pickPixelClip` 的 idle 兜底（`client.js:1242-1246`），`action` 写错也能画。**建议**：后续在前端按 `availableActions` 做能力降级，避免无效 action 反复试错。
3. 5 个新增测试未注册进 `package.json`（✅ 现场复核）：`test/b-animations.test.mjs`、`test/fonts-server.test.mjs`、`test/frontend-wire.test.mjs`、`test/wire-contract.test.mjs`、`test/wire-server-expression.test.mjs`。`test:all` 不含它们，`package.json` 本轮只加了 `ui-hover`/`roam-region`（`:62` 的 diff）。**建议**：补进 `test:ui` 再宣称全量覆盖。
4. `docs/整合验收报告.md:47,96,329,386,417,448` 与 `tools/integration-proof.mjs:284,477`、`test/integration.test.mjs:689` 仍留 C-09 旧说法（✅ 现场复核）。代码侧 C-09 已修（`client.js:1237` 读 `live.action`）；`integration.test.mjs:689` 只是条件性 `console.warn`，当前代码下不会触发，属残留提示。**建议**：更新表述，避免误导。
5. `test/integration.test.mjs:689` 的正则只匹配 `hasPixelClip(all,'..._down')` 字面量，B 档新增的动态帧名不在这个断言里（⚠️ 依据静态阅读，未实跑）。
6. Zpix 字体为自定义授权（商用收费，`index.js:144`）；THIRD-PARTY-NOTICES.md 已改（见 §6），分发前需用户确认授权口径（⚠️ 依据交接信息与文件内容，未做法律核验）。

---

## 6. 与背景事实不符之处（重要）

> 以下均为本次现场复核发现，**不掩盖**。请用户据此校正交接信息。

1. **C 档 `@font-face` 注入不存在（最严重）。** 背景称"client.js … `FONT_FACES @font-face` 注入 PetOverlay，renderer.js:62 同步栈"。现场：字体栈两处都在（`client.js:357`、`renderer.js:62` ✅），但全仓 `grep @font-face|FONT_FACES|FontFace|deskpet/font` 在 `client.js`/`renderer.js` **零命中**；`assets/fonts/MANIFEST.md:34` 明说"客户端由另一个 agent 加入"，实际未落盘。C 档前端加载环缺失。
2. **C-09 不在 `docs/GAP-AUDIT.md`。** 背景称"`docs/GAP-AUDIT.md` 的 C-09 说法已过期"。现场：`GAP-AUDIT.md` 全文无 C-09、无"brain 快照"字样；C-09 实际在 `docs/整合验收报告.md:47,96,329,386,417,448`、`tools/integration-proof.mjs:284,477`、`test/integration.test.mjs:689`，且 `docs/A档-接线实现说明.md:13` 也误指了 GAP-AUDIT。"C-09 已过期"这个**结论正确**（`client.js:1237` 确实读了 `live.action`），但**位置指错**。
3. **`test:all` 未覆盖 5 个本轮新测试。** 背景未提及。现场：`package.json:62` 本轮只新增 `ui-hover`/`roam-region`；`b-animations`/`fonts-server`/`frontend-wire`/`wire-contract`/`wire-server-expression` 五个文件存在但未注册。因此"全量测试"若指这五个，则未被 `test:all` 执行（本次按要求也未实跑）。
4. **多处行号漂移（以现场为准）**：
   - `index.js` `currentState()` 实际 `:1662`（背景 `:1617`）；`brain.snapshot()` `:1663`（背景 `:1618`）；`action` 字段 `:1674`（背景 `:1629`）。
   - `index.js` 表情端点起始 `:1718`（背景 `:1702-1753` 区间的开头）；sfx `:1770`（背景 `:1755-1778` 开头）；font `:1794`（背景 `:1791-1814`）。
   - `client.js` `action: snap?.action ?? null` 实际 `:645`（背景 `:508` —— `:508` 只是拖拽里的 `force()`，不是 action 接线点）。
   - `client.js` `pickPixelClip` 实际 `:1235`（背景 `:967` —— `:967` 是 `PixelSprite` 上方的注释；`:969-978` 的 "读 live.action" 描述对应现场 `:982-983`（live ref）与 `:1237`（读 action））。
   - `client.js` overlay 的 `drawImage` 实际 `:1095`（背景 `:1074-1077` —— 那段现场是眨眼贴块 `fillRect`，`:1081`）。
   - `standalone/electron/renderer.js` `action: effectiveAction` 实际 `:807`（背景 `:744`）；`onRoamMove` 实际 `:485-497`（背景 `:482-492`）；walk override `:529-531`（背景 `:527-528`）。
   - 背景给出的 `:452`/`:208`（渲染层 capabilities 缺口对应行）在现场无对应调用；实际服务端调用在 `index.js:795`，导出在 `:3188`。
   - 准确的部分：`index.js` import `:87-92`、常量区 `:120-153`、`client.js` `getSfxContext/unlockSfx/playSfx` `:78-120`、`expressionUrl` `:127`、`useExpressionOverlay` `:139`、`:482` overlay 调用、`:647` 传 PixelPet、`PixelSprite` `:975`、`internals` `:3371`、B 档 helper `:1135-1212`、renderer `:39-41`、`:62` 均与背景一致或在同一小段内。
5. **独立版 `file://` 的 `/deskpet/*` 并非完全"降级"**：背景说 expression overlay/字体走 `/deskpet/*` 在独立版优雅降级。现场：`renderer.html:292-337` 有 JS `fetch` shim 把相对 `/deskpet/*` 经 preload 桥转发到 `baseUrl`（`main.js:196` 用 `loadFile` 加载页面，`preload.js:17,41` 提供 `baseUrl`/`fetch`）。所以走 JS fetch 的 expression/sfx 在独立版**能工作**（需本地服务在 7340）；只有 CSS `@font-face` 不走该 shim。且由于 C4 缺失，字体在 Web 版同样没生效。

---

## 7. 文件所有权图（从 `git status` + 内容推断）

> 基线：HEAD `f671c84`；下表为当前工作区相对 HEAD 的改动（✅ `git status --short` + `git diff --stat` 现场复核）。

| 文件 | 状态 | 推断归属档 / 用途 | 现场依据 |
|---|---|---|---|
| `index.js` | M（+146 行） | **A 档服务端**（A1/A2 端点常量与路由）+ **C 档服务端**（C2 字体端点）；A4 的 `currentState` 也在此 | 内容：`:87-92`、`:120-153`、`:1662-1676`、`:1718-1814`、`:3188` |
| `client.js` | M（+284 行） | **A 档前端**（A1/A2/A4 消费）+ **B 档全部**（B1-B6）+ **C 档字体栈**（C3，但 C4 未落地） | 内容：`:76-188`、`:357`、`:482-647`、`:975-1212`、`:1235-1247`、`:3371` |
| `standalone/electron/renderer.js` | M（+77 行） | **A 档独立版**（A1d/A2d/A3/A4c）+ C3 字体栈同步 | 内容：`:39-41`、`:62`、`:485-497`、`:527-531`、`:807-809` |
| `standalone/electron/main.js` | M（+23 行） | A3 配套（roam IPC / baseUrl / fetch 桥） | 内容：`:225` roam 推送、`:294-296` baseUrl/fetch |
| `standalone/electron/roam-window.js` | M（+69 行） | A3 配套（漫游窗口控制） | 文件存在且被改 |
| `assets/audio/` | ?? 新目录 | A2 音效资源（`SFX_FILES` 指向 `assets/audio/curated/`） | `index.js:152` `SFX_DIR` |
| `assets/fonts/` | ?? 新目录 | C1 字体资源 + `MANIFEST.md` | `index.js:153` `FONT_DIR` |
| `package.json` | M（+2 行，净改 1 行） | 测试接线：只加了 `ui-hover`/`roam-region`（属 A3/漫游批次），**未加本轮 A/B/C 新测试** | `git diff package.json` |
| `THIRD-PARTY-NOTICES.md` | M | C1 字体合规记录（`:60` 提到字体端点与 `@font-face`） | 内容 `:60` |
| `docs/自主漫游-实现说明.md` | M（2 行） | A3 文档微调 | diff stat |
| `docs/A档-接线实现说明.md` | ?? 新文件 | A 档交接文档（含已过期的 GAP-AUDIT 指向，见 §6 差异 2） | 内容 `:13` |
| `test/ui-hover.test.mjs`、`test/roam-region.test.mjs` | ?? 新文件 | 已注册进 `test:ui`（`package.json:62`） | grep 脚本 |
| `test/b-animations.test.mjs`、`test/fonts-server.test.mjs`、`test/frontend-wire.test.mjs`、`test/wire-contract.test.mjs`、`test/wire-server-expression.test.mjs` | ?? 新文件 | 本轮 A/B/C 验证，但未注册进脚本 | grep 脚本无命中 |
| `docs/ABC档-接线验收.md` | 本文件（唯一被本任务新建） | 验收文档 | — |

---

## 8. 复核口径声明

- ✅ **现场复核过**：`index.js` 的 import/常量/`currentState`/三个 HTTP 端点；`client.js` 的 A1/A2/A4/B/字体栈/internals；`standalone/electron/renderer.js` 的 internals 复用/roam 订阅/action 透传/字体栈；`package.json` 脚本与 diff；`git status`；`assets/fonts/` 内容；`@font-face` 全仓缺失；`GAP-AUDIT.md` 无 C-09；C-09 的真实位置；行号漂移清单；`renderer.html` 的 fetch shim 与 `preload.js` 的桥（grep 定位）。
- ⚠️ **依据交接信息或静态脚本阅读、未独立验证**：是否所有测试实际通过（本次按要求**未运行任何测试**，只静态读了 `test:all` 覆盖面）；`THIRD-PARTY-NOTICES.md` 的字体授权法律效力；`test/integration.test.mjs:689` 等测试的实际断言结果；背景中"渲染层 capabilities 缺口 `:452/:208`"的具体出处（现场无对应代码）；独立版运行时 expression/sfx 经 fetch shim 的端到端可用性（只读了 shim 定义与桥，未启动 Electron 验证）。

---

## 9. 给用户的最短核对清单

- [ ] A1/A2/A4：Web 与独立版都能播叠层/音效/动作（源码已接，行为需实机确认）。
- [ ] B：idle 呼吸、发呆耸肩、困倦 Zzz 出现且无视线跟随（源码已接）。
- [ ] **C：决定是否在 `client.js` 补 `@font-face`；否则 6 款字体只躺在硬盘上。**
- [ ] 是否把 5 个新测试注册进 `test:ui` 并实跑一次 `test:all`。
- [ ] 是否更新 `docs/整合验收报告.md` 中过期的 C-09 表述。
