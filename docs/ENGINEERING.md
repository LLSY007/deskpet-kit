# 工程描述 —— deskpet-kit（桌宠 · 数字分身）

> 本文档是给接手者 / 评审者 / codex 看的**工程全貌**，不是用户向介绍（那个在 `docs/桌宠-项目介绍.md`）。
> 目标：读完本文档，能理解「这个项目是什么、怎么组织的、怎么跑、怎么扩展」。

---

## 0. 一句话定位

**把一个真实的人，做成一个住进电脑桌面里的数字分身。**

- 不是助手、不是客服。是「陪着你、记得你、有自己的情绪和注意力」的桌宠。
- 核心差异：助手等你开口，它在你不说话时也活着；助手服务你，它陪着你。
- 产品形态可迁移：既能作为 DeepSeek Harness（DSH）插件运行，也能作为独立桌面软件（填一个 API key 自己跑）。

---

## 1. 目录结构全景

```
deskpet-kit/
├── index.js             # 宿主装配层（约 2400 行）：Config、路由、事件、工具、持久化、心跳
├── client.js            # 客户端渲染层（约 800 行）：桌宠浮层、气泡、输入框、设置页、像素小人
├── package.json         # npm 包元数据（name: dsh-deskpet）
├── cordis.patch.yml     # DSH bundle 补丁声明
├── src/core/            # 23 个零依赖纯函数内核（本项目的灵魂，可独立复用）
├── standalone/          # 独立版运行时（脱离 DSH）
│   ├── runtime/         #   最小 DSH ctx 复刻 + DeepSeek 直连 + 本地存储 + HTTP 服务
│   └── electron/        #   Electron 透明置顶窗壳（main/preload/renderer）
├── assets/              # 形象素材（pixelpack/ 像素素材）
├── docs/                # 文档与验证图（BEADS/PORTRAIT/ENGINEERING/项目介绍 + 若干 png）
├── test/                # 测试（run.mjs 单元 + 13 个 smoke-* 端到端 + 各 UI 测试）
├── README.md            # 开发方法 + 内核可抄代码出处 + DSH 宿主接口实测
└── FEATURES.md          # 功能分类与推进清单（A/B/C/D 四块）
```

---

## 2. 四层架构

整个系统按「用户能感知到的能力」切成四块，而非按代码目录切：

```
A 形象（看得见） → B 记忆（记得住） → C 互动（会说话） → D 底座（跑得起来）
```

### A 形象 —— 它长什么样、能不能动

| 子项 | 状态 | 代码 |
|---|---|---|
| A1 动漫立绘（iki） | ❌ 0.1.9 整条移除 | ——（`src/core/rig.js`、`assets/models/`、`assets/templates/bob/`、`vendor/iki/` 已删）|
| A2 拼豆 | 🔶（内核+路由已通，前端入口待补） | `src/core/beads.js` |
| A3 星露谷像素 | ✅（桌宠唯一的形象形态） | `src/core/{portrait,face}.js` + `assets/pixelpack/` + `client.js` 的 PixelPet |
| A6 桌宠外壳 | ✅ | `client.js`（气泡/输入框/拖拽/像素小人） |

形象路线现在只剩两条并行（0.1.9 起立绘那条已删）：
- **星露谷像素**：桌宠唯一的形态。照片 → 肤色/发色/衣服特征 → 素材库拼装 → 32×32 精灵图 + 18 组动作帧，纯本地计算。
- **拼豆**：认得出 + 能拼成实体（打印图纸买豆手工拼），门槛最低。照片 → MARD 221 色量化。

### B 记忆 —— 它记得住什么、记得的是不是真话（最厚、最核心）

两层本质不同的记忆，严格分开：

| 类型 | 回答什么 | 代码 |
|---|---|---|
| 特征记忆（profile） | ta 是谁、怎么说话、关系模式（稳定，静态） | `src/core/profile.js` |
| 情景记忆（memory） | 发生过什么（动态，按需检索） | `src/core/memory.js` |

其余记忆类模块：`slots.js`（四域槽位：项目/人/话题/自己）、`commitments.js`（承诺，到期提醒）、`diary.js`（日记，第三人称铁律）、`sources.js`（四渠道资料收集 + 字段可信度表）、`intake.js`/`interview.js`（访谈式录入）、`parsers.js`（微信/QQ 聊天记录解析）、`provenance.js`（记账式撤销）。

### C 互动 —— 它什么时候开口、说什么、你怎么回

| 模块 | 职责 |
|---|---|
| `proactive.js` | 「该不该开口」四道闸门（工作态→泊松→信息增益→习惯化→困意抑制） |
| `curiosity.js` | 「开口问什么」——它还缺什么信息，越熟问越深 |
| `emotion.js` | 11 轴情绪，指数半衰，确定性漂移（不掷骰子） |
| `persona.js` | 人格注入（identity 静态 / state 动态 / feel charter） |
| `reminisce.js` | 想起往事 |
| `provenance.js` | 每条记忆来自哪、可撤销 |

开口优先级（已实现）：**到期承诺 > 想问的事 > 想起的事 > 碎碎念**。

### D 底座 —— 怎么跑起来、怎么装给别人

| 子项 | 状态 |
|---|---|
| D1 模型来源 | ✅（FOLLOW 跟随用户 / CUSTOM 自定义 / LOCAL 本地） |
| D2 宿主接口 | ✅（DSH 插件形态，index.js 装配） |
| D3 设置与界面 | 🔶（设置页已做，差状态面板） |
| D4 分发 | ⬜（独立版 Electron 壳已搭，真机启动仍在攻坚 macOS 签名） |

---

## 3. 两种运行形态

### 形态一：DSH 插件（`index.js` 为主）

- `index.js` 导出 `apply(ctx, config)`，深度使用 DSH 的 `ctx.llm` / `ctx.webServer` / `ctx.storageDomain` / `ctx.systemPrompt` / `ctx.slots`。
- 通过 `cordis.patch.yml` 声明 bundle，`plugin_manager install_bundle` 安装。
- `client.js` 通过 ModuleLoader 挂到 `conversation.session.header.actions` 槽，自起 fixed 宿主层。

### 形态二：独立版（`standalone/` 为主，用户当前主攻方向）

- `runtime/` 复刻一个最小 DSH ctx（`ctx.js`），提供：
  - `llm.js`：DeepSeek 直连（SSE 流式 → text-delta / finish）
  - `storage.js`：本地 JSON 原子写
  - `server.js`：node:http 服务 + 最长前缀路由
  - `config.js`：读 `~/.deskpet/config.json`（baseURL/model/port/apiKey，apiKey 绝不回显）
  - `config-route.js` / `static-route.js`：填 key 引导 + 静态托管
- `electron/`：透明置顶窗壳，`main.js` 起真实 runtime，`renderer` 复用 `client.js` 的 internals。
- `src/core/` 22 个内核一字不改复用——这是「先找现成、内核零依赖」设计红利的直接体现。

---

## 4. 一次对话的数据流

```
用户在气泡下输入 → POST /deskpet/say
  → reply(text):
      1. lastUserMessageAt 更新
      2. captureAnswer（若命中"它刚才问的问题"，则 applyAnswer 写进档案）
      3. encode 记忆（存用户原话，pad=当前情绪价）
      4. observe 情绪（connection +1）
      5. recall 检索相关记忆（命中 rehearse 强化）
      6. generateReply：persona + 检索证据 + 用户原话 + 情绪 → llm.stream
      7. broadcast 回复气泡
      8. persistSoon 落盘（先落盘再算索引，生成失败也不丢记忆）
```

心跳（5 分钟一拍，`heartbeat()`）：
```
enabled 检查 → tick 补算情绪 → expirePending → classifyUserState
→ 按优先级取 due/ask/memory → proactive 四道闸门评估
→ SPEAK 则 dueNow/askNow/recallNow/speak → confirmSpeak → rollDay 写日记 → persistSoon
```

---

## 5. 关键设计原则（接手者必须遵守）

1. **不编造**：没听用户说过的，默认空，空就不输出。这是从头贯彻到底的硬规则。
2. **先找现成，再自己写**：每个 `src/core/` 模块都记录了从哪个 GitHub 仓库抄的（MIT/Apache-2.0/CC0），出处见 README「〇」节。
3. **可撤销**：记忆带出处（provenance），误记可一键撤，且只在值还对得上时才清字段。
4. **确定性优先**：情绪用指数半衰漂移，不用概率骰子（测试可复现）。
5. **故障隔离**：每段装配各自兜住，单个 API 漂移只丢一个功能（warn 一条），不让桌宠整个消失。
6. **ctx 是严格 getter**：读未 inject 的服务会抛异常而非返回 undefined，必须用 `optionalService` 软取。

---

## 6. 测试与质量

- `test/run.mjs`：单元测试（内核纯函数），历史峰值 329+ passed。
- `test/smoke-*.mjs`：端到端（用 Proxy 严格 getter 假 ctx，直接调路由 handler），8 个套件。
- `test/drive.test.mjs` / `test/settings-ui.test.mjs`：UI 测试（假 react/window 桩）。
- `standalone/runtime/self-test.mjs`、`standalone/electron/test.mjs`：独立版自测。
- 全量历史上约 600+ 断言全绿。

跑法（DSH 插件形态测试需软链）：
```bash
ln -sfn ~/.dsh/profiles/desktop/node_modules/@deepseek-ai node_modules/@deepseek-ai
npm run test:all
rm -f node_modules/@deepseek-ai
```

---

## 7. 当前状态与待办

**已完成**：B 记忆全通、A 形象只剩像素小人一条路（0.1.9 起 .iki 立绘整条移除）、C 互动补上对话、D 底座长出独立版身子（浏览器版已验证跑通）。

**待办**（按优先级）：
1. **独立版真机启动**（Electron 桌面窗，卡在 macOS Gatekeeper/签名，用户正在修）
2. A2/A3 前端入口（拼豆/像素小人的上传与展示 UI）
3. D3 状态面板（显示情绪/记忆/承诺的实时状态）
4. C5 多轮上下文（记得住刚才聊到哪）
5. D4 正式分发（签名+公证，或换更轻的壳）

---

## 8. 依赖与许可

- 运行时零重依赖：`src/core/` 全部零依赖纯 JS。
- 唯一硬依赖：`@deepseek-ai/schemastery`（DSH 插件形态的配置 schema）。
- 可选依赖：无（0.1.9 起 `@ikijs/editor`、`@ikijs/format` 随 .iki 立绘形态一起移除）。
- vendored：`assets/pixelpack/`（素材 CC0 + 代码 MIT）。
