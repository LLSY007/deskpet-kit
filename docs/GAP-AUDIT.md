# 四缺口审计（后端路由 → 插件入口 → 独立版入口 → 实测结果）

> 生成于 2026-11-25。范围：Codex 批次的四处分层核对，本轮**只审计不开发**。
> 核对方式：读盘 grep 路由/组件/挂载 + 隔离 runtime(7398) 实跑验证 + Electron http 窗口截图。

## 汇总一句

四个缺口**后端基本齐（④缺恢复路由），共同断层在「前端/独立版无入口」**。
用户正运行的安装实例是 **0.1.1**（一直没升级到 0.1.2~0.1.5），所以本轮前端成果也尚未进用户手里。

---

## ① ~~`/rig` 分层 PNG → 可动立绘~~（0.1.9 已整条移除）

> 这条缺口随 `.iki` 立绘形态一起没了：后端 `/rig` 路由、`buildIkiModel`、分层素材与 iki 引擎都已删除，前端本来就没有入口。
> 现在桌宠只有像素小人一种形态，本节留作历史记录。

| 层 | 状态 | 证据 |
|---|---|---|
| 后端 | ❌ 已删除 | index.js `/rig` 路由与 `src/core/rig.js` 已在 0.1.9 移除 |
| 插件入口 | ❌ 零入口 | client.js / renderer.js 均 `grep /rig` = 0 |
| 独立版入口 | ❌ 零入口 | 同上，renderer.js 无「上传多张分层 PNG」动作 |
| 实测 | ⛔ 不适用 | 该路线已不存在 |

**断层**：无（路线本身已下线）。

---

## ② `/profile/answers` 批量导入结构化访谈答案

| 层 | 状态 | 证据 |
|---|---|---|
| 后端 | ✅ 完整 | index.js `/profile/answers`：applyDeterministic + mergeExtraction + 校验落盘 |
| 插件入口 | ❌ 零入口 | InterviewPanel 走的是 `/interview` + `/witness` + `/interview-form` 两条更粗的，没走这条 |
| 独立版入口 | ❌ 零入口 | 同上 |
| 实测 | ⛔ 无法走通 | 无前端触发 |

**断层**：前端。缺一个「粘贴/上传结构化答案 → 批量提交」的面板。
**建议顺序**：**第一位**（门槛最低，纯补前端面板，后端现成）。

---

## ③ 独立版回复朗读（TTS）

| 层 | 状态 | 证据 |
|---|---|---|
| 后端 | ✅ | `speak()` 在 client.js，PetOverlay 调了(text 三处) |
| 插件入口（PetOverlay） | ✅ | 走 client.js PetOverlay → `speak()`，有 test/tts.test.mjs |
| 独立版入口 | ✅ 已接线 | renderer.js 已解构 `internals.speak`，`poll()` 新气泡与 `reminisce()` 塞气泡后都调 `speak(text, at, Boolean(enableTTS))` |
| 实测 | ✅ 可用 | Electron 的 `window.speechSynthesis` + `SpeechSynthesisUtterance` 实测存在（TTS 可用），接线已通过 renderer-test.mjs 的 speak 桩断言 |

**已闭合**：独立版 TTS 已在 0.1.6 起接线（renderer.js 解构 speak + 气泡时调用），不再断层。

---

## ④ 备份 → 从安全副本恢复

| 层 | 状态 | 证据 |
|---|---|---|
| 后端 | ⚠️ 半成品 | `preRestoreBackup` 已存（index.js 多处），但只用于「恢复失败时回滚」，无「主动从安全副本恢复」路由 |
| 插件入口 | ❌ | BackupPanel 只一句文案，无入口 |
| 独立版入口 | ❌ | 同上 |
| 实测 | ⛔ 无法主动恢复 | 缺 `/restore-safety` 类路由 + 前端确认按钮 |

**断层**：两处。后端缺「主动从安全副本恢复」路由；前端缺入口。
**建议顺序**：**第三位**（需后端加一个 `/deskpet/restore-safety` + 前端确认，都不大）。

---

## 本轮已交付（图纸 + 记忆 + 导航）

- **A 记忆后端**：`GET /deskpet/memory` 列表(时间倒序/搜索/分页/private 排除) + `POST /memory/correct`(标用户修订) + `POST /memory/remove`(清派生的回想索引)。source 字段新增（chat/tool/self）。
- **B 前端导航**：独立版 Workshop 改「概览/形象/记忆/档案/设置」五 tab。
- **C 拼豆回归**：blueprint-ui 45 断言全绿（裁边/透明格/全空/非法格距/读图失败/导入→预览→应用）。
- 全量测试 **1178 项断言全绿**。
- 界面截图见 [docs/ui-shots/](./ui-shots/)。

## 建议执行顺序

1. ② 批量导入结构化答案（纯补面板）
2. ~~③ 独立版 TTS~~（**已闭合**：renderer.js 解构 speak + 气泡时调用，0.1.6 起接线）
3. ④ 主动安全副本恢复（后端一路由 + 前端确认）
4. ~~① 分层 PNG 立绘~~（**已下线**：0.1.9 起 .iki 立绘形态整条移除）

---

## 0.1.7 返修批次补充记录

- **模型设置六态**已修：renderer.js 把 `config.hasKey === false`（首次跳过、后端明确回 false）从「暂时无法读取配置」纠正为「尚未配置 API Key」，并补「正在验证连接…」「API Key 已配置 · 模型连接正常」态。
- **语音输入独立版不可用**：Electron 31 `webkitSpeechRecognition` 是永远 `not-allowed` 的空桩（缺云端 speech 后端）。已做入口 gate（`createRecognizer()` 在 `window.__DESKPET__` 下返回 null，麦克风按钮置灰 + 提示「当前环境不支持语音输入」）；若需真可用需引入本地（vosk/whisper）或云端 ASR，属未定产品决策。
- **素材合规**：Sprout Lands UI Pack（theme-local/deskpet.css，20 个 base64 sprite）许可为 non-commercial + no-redistribution（免费/Premium 均禁再分发），已整体移除，UI 退化为纯 CSS 几何平铺（`var(--dp-*,none)` fallback），不崩。