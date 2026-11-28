# deskpet-kit —— 桌宠可复用代码与功能地图

给「桌宠系统补充部分」的开发准备。不是链接合集：每个条目都写明**能拿什么、拿了怎么用、有什么坑**。
配套的可运行代码在 `src/core/` 与 `index.js` / `client.js`。

> 调研规模：36 个仓库 README 全文 + 9 个仓库源码解包实测。
> 许可状态：标 ✅ 的已核 MIT；标 ⚠️ 的未核实（GitHub API 限流），商用前请自己确认。

---

## 〇、开发方法第一要素：先去找，别先写

**这条凌驾于本文档所有其他内容。**

写任何一块功能之前，第一步不是设计，是**去 GitHub 上找能复用的现成实现**——代码、素材、算法、色卡、界面组件，什么都算。

找到合适的：**照抄或移植，再做本地化改写**。
找不到，或者找到了但发现不好用：**这时才自己从零写**，并且在注释里写明「找过哪些、为什么不能用」。

这条不是洁癖，是这轮开发里反复被证明的——本文档 `src/core/` 下每一个模块，都是先找到现成实现才动手的：

| 我们写的模块 | 从哪抄的 | 抄的是什么 |
|---|---|---|
| `slots.js` | `kiyotakali/Miru`（Apache-2.0） | 四域槽位架构、只追加不重写、3-gram Jaccard 去重 |
| `commitments.js` | `kiyotakali/Miru` | 承诺行格式、秒级时间戳、完成归档不删除 |
| `diary.js` | `kiyotakali/Miru` | 第三人称铁律、空白日不调模型、原子落盘 |
| `emotion.js` | `ClaraShafiq/jiwen`（MIT）+ `bvsden/emotion-system`（MIT） | 确定性漂移、`exp(-ln2/halflife)` 精确衰减、`kappa` 涨跌不对称 |
| `proactive.js` | `pearthink123/revive-companion`（MIT）+ `m-rui001/Persisto-Mate`（MIT） | 泊松闸门、信息增益公式、`confirm_send` 时序、习惯化恢复 |
| `curiosity.js` | `therealXiaomanChu/ex-skill`（MIT） | 11 题按信息密度排序、访谈而非表单 |
| `profile.js` | `therealXiaomanChu/ex-skill` | 五层 Persona 结构、Layer0 硬规则、标签翻译表 |
| `sources.js` | `therealXiaomanChu/ex-skill` + `T1anhu4/Crush-skill`（MIT） | 来源优先级思想、语言风格卡维度 |
| `parsers.js` | `therealXiaomanChu/ex-skill`（`tools/wechat_parser.py`） | 微信导出格式识别、时间戳切块 |
| `png*.js` | 自研（零依赖 PNG 编解码） | 直通 alpha 的像素图编解码，像素形象上传/拼豆图纸都要过它 |
| 拼豆量化（已落地） | `ya-chang/bead-pattern-generator`（MIT）+ `Jett-Wu/Perler_Beads_Generator`（MIT） | MARD 221 色卡、`structural` 采样、CIEDE2000 |
| 像素素材（已落地） | `JaiGod/rpg-pixel-pack`（素材 CC0 / 代码 MIT） | 180 张分层素材、色板 ramp 体系 |
| 像素动作帧（已落地） | `JaiGod/rpg-pixel-pack` 动作表（素材 CC0） | 精灵表 18 行动画表 → idle/walk/attack/hurt 四组帧 + 程序化眨眼（见 `docs/像素动作-实现说明.md`）|
| 自主行为引擎 `src/core/autonomy/`（已落地） | `lizhuangCoding/dsh-chicken-pet`（MIT） | 加权行为池掷骰、`Clock` 注入、一次性模式期间不掷骰、`liveliness` 当权重缩放因子用（见 `src/core/autonomy/README.md`）|
| 骨架动作 `src/core/motion/`（已落地） | `patch-gg/pixelfx`（MIT，含 Sprite Fusion / hollow-crown 衍生） | 3D 骨架 IK 求解、定长骨骼、12fps 关键帧步进、出招节奏；按 32×32 比例与可注入调色板重写（见 `src/core/motion/README.md`）|
| 表情与口型 `src/core/expression/`（已落地） | `mozillazg/pinyin-data`（MIT）+ `openFACS`（MIT）+ `my-neuro`（MIT） | 汉字→声母/韵母→viseme 表、18 个 FACS AU 强度向量、AU→像素参数管线（见 `src/core/expression/README.md`）|
| 桌面漫游 `src/core/roam/`（已落地） | `chrislitality-svg/PixelPal`（MIT）+ `Sunwood-ai-labs/desktop-pet-mitarashi`（MIT） | 加权漫游目标选择、边界反弹+探头、速度曲线、确定性随机源（见 `docs/自主漫游-实现说明.md`）|
| 能力对齐层（已落地） | 思路借鉴 `pixijs/pixijs` + `statelyai/xstate` + SIP 能力协商（均未复制代码） | 缺失动作降级到 idle、`setAvailable` 自动同步、能力清单如实收集（见 `src/core/autonomy/capabilities.js`）|

**对照着看**：真正从零写的只有 `provenance.js`（记账式撤销——找过，没有现成实现）和 `png.js`/`png-encode.js`（零依赖解码器——现成库都要额外依赖，不如自己写 200 行）。

**配套两条硬要求**：
1. **必须核实许可证**。优先 MIT / Apache-2.0 / CC0；避开 GPL-3.0（污染整个项目）和无许可证项目（法律上等于没授权）。
2. **必须记录出处**。写进文件头注释或 `assets/templates/README.md`，包括仓库地址、版本、许可类型。MIT 要求保留版权声明，这不是可选项。

---

## 一、先看这个：三条会让桌宠"死掉"的坑

这三条比任何功能都优先，因为它们导致的是**整个桌宠消失**，而不是少个功能。

### 1. DSH 会在 `apply()` 抛异常时判定插件未激活

`yanzwzz/dsh-whale-girl-pet` 踩过：DSH 0.1.7 三处破坏性变更——

| 变更 | 旧 | 新 |
|---|---|---|
| `dsh-settings` | `SettingsProvider` 类型，`ctx.settings.register()/get()` | `SettingsForms`，**两个方法都删了** |
| `dsh-jobs` | `ctx.jobs.onJobDone()` | `ctx.jobs.events.subscribe(filter, listener)`，结算走 `settled` 事件 |
| `dsh-shell` | `run(spec)` | `execute(spec)`，返回进程句柄，完整结果要 `await handle.result()` |

后果：老代码在 `apply()` 里抛 `TypeError` → DSH 判 entry "did not activate" → 桌宠从界面上完全消失，用户只看到"它不见了"，没有报错。

**对策（`index.js` 已实现）**：把每段可选装配各自包在 `safe(label, fn)` 里，单个 API 漂移只 warn 一条、丢那一个功能。

```js
function safe(label, fn, logger) {
  try { return fn() }
  catch (error) { logger?.warn?.(`[deskpet] ${label} 装配失败…`); return undefined }
}
```

已实测：把 `systemPrompt.section` 改成必抛，`apply()` 不抛、工具/路由/服务全部照常在位。

### 2. DSH ≥0.2.0 会因 peerDependencies 范围不满足而**拒绝加载整个 bundle**

日志里是 `skipping profile bundle`。`mycyg/kin-mind` 的做法是 peer 全部写 exact 范围（`>=0.2.2-rc.5 <0.3.0`），且**范围必须点名同 patch 的预发布版本**（写 `^0.2.0` 会漏掉 `0.2.2-rc.5`）。

`PC2005-cloud/dsh-pet` 用的是宽范围 `^0.2.0-rc.1`，两种风格都在用，但 exact 更安全。

### 3. 商城预检：`id:` 值不能写行尾注释

`dsh-pet` 的 `cordis.patch.yml` 注释警告：插件行的 `id: 值` **绝不能带行尾注释**，否则预检脚本抓不到 entry ID，整份提交判 `SUBMISSION_ENTRY_MISSING`。另外 `id` 必须全局唯一且与包名一致（裸名 `pet` 会跟生态撞）。

---

## 二、四个内核：直接抄的代码

全部零依赖 ES module，可脱离 DSH 单独跑（`node test/run.mjs`，348 项断言）。

### 2.1 情绪内核 `src/core/emotion.js`

**数学来源**：`bvsden/emotion-system` ✅ MIT 的 `integrateDimension` + `recoverDimension`；`ClaraShafiq/jiwen` ✅ MIT 的五轴正交模型。

可直接抄的三行核心：

```js
// 衰减（精确指数半衰，不是线性插值）
baseline + (current - baseline) * Math.exp(-Math.LN2 / halfLife * hours * speed)

// 变化（涨得比落得快——人对好消息适应快、对坏消息恢复慢）
kappa = strong ? 0.8 : (gap > 0 ? 0.6 : 0.3)
effective = clamp(sensitivity * kappa * gap * mentioned, -cap, +cap)
```

**我改掉的两个 bug（都是静默的，不会报错）**：

1. `state.lastTickAt || now` 在 `lastTickAt = 0` 时退化成 `now`，整段时间被吞掉，情绪看起来"冻住"。改 `??`。
2. 只做 `hours = Math.min(minutes, 60) / 60` 会把长缺席吞掉：睡一夜只衰减 1 小时，"半衰期 6 小时"这个数字在真实使用中**永远不成立**。改成按 60 分钟分片循环推进。因为指数衰减是确定性的，分片补算与逐拍真跑**结果完全相同**（实测 24h：两者都是 0.030984）。

**轴与半衰期（`DEFAULT_AXES`，可调）**：

| 轴 | 基线 | 半衰期 | 为什么是这个数 |
|---|---|---|---|
| connection | 0 | 48h | 亲近感最慢，一句话改不动 |
| trust | 0.78 | 30h | 信任极钝，起点就高 |
| valence | 0 | 6h | 心情翻转最快 |
| arousal | 0 | 3h | 激活状态最快平复 |
| immersion | 0 | 2h | 专注一断就散 |
| hurt | 0 | 24h | 伤留一整天 |
| longing | 0.08 | 16h | — |
| fatigue | 0 | 5h | 睡一觉该恢复 |

> `RANGE` 里 jiwen 系三轴是 -1..1，其余 0..1。**混用会出错**，所以显式声明。

**关键设计**：`describe()` 只输出"我此刻是什么感受"，**绝不**输出"所以你应该怎样"。前半句是人格，后半句是剧本——一翻译成规矩，模型就开始演数值，人格立刻扁平化（这是 `mycyg/kin-mind` 的核心结论，我认同）。

冷启动 `describe()` 必须返回空串。我第一版就把 `connection < 0.12 → "还有点生分"` 写死了，结果每只新桌宠第一轮都注入文本，直接打穿"心情没变就不啰嗦"和 prompt cache。

### 2.2 主动性内核 `src/core/proactive.js`

**四道串联闸门**，顺序不能换：

```
闸门 0  工作态     有工具在跑 / 会话在跑 → 绝不开口（硬规则，不参与掷骰子）
    ↓
时间/状态前置      免打扰 / 深夜 / 对话中 / 不在 → 早退
    ↓
冷却 + 小时预算    15 分钟内不重复；每小时最多 2 次
    ↓
闸门 1  泊松       是否"到点考虑"（λ=0.15/h ≈ 平均 6.7 小时才考虑一次）
    ↓
闸门 2  信息增益   这一句能消解多少不确定？值不值得花注意力
    ↓
闸门 4  习惯化     同一个念头反复出现会被打折（不会永久静音）
    ↓
困意抑制          drowsiness > 0.5 就攒着
```

**最关键的一处时序**（`pearthink123/revive-companion` ✅ MIT 的 `confirm_send`）：

> 泊松命中后**不立刻改状态**。只有所有下游闸门都过了才调 `confirmSpeak()`。

否则一次被信息增益拦下的命中会提前推掉 `lastAttemptAt`，让下一次本该发的机会被白白跳过一个完整周期。这个 bug 极其隐蔽——桌宠只是"莫名其妙不太说话了"。

**我删掉的东西（load-bearing 的取舍）**：revive 有完整的六态贝叶斯用户状态推断（`CHATTING/IDLE_ONLINE/BUSY/SLEEPING/AWAY/NEEDING`），但它需要 `reply_speed`、`reply_length` 这类观测。DSH 桌宠只能稳定拿到"有没有在跑工具 / 轮次边界 / 最后一条用户消息时间"——硬套贝叶斯只会得到拍出来的先验。改成确定性判定：

```js
toolsInFlight > 0 || turnRunning  → working
深夜                              → sleeping
now - lastUserMessageAt < 60s     → chatting
                     > 3min       → away
其余                              → idle
```

**实测（33 天模拟，30 分钟一拍）**：有信息增益时开口 8 次（≈每 4 天一次）；无信息增益时 0 次；免打扰时段 0 次。

### 2.3 记忆内核 `src/core/memory.js`

六条原则，每条都有出处和一个具体的"不这么做会怎样"：

| 原则 | 出处 | 不这么做会怎样 |
|---|---|---|
| **原文是唯一真相**，向量只当索引 | `Shitsuten/paramecium` ✅ MIT | 摘要成唯一载体 → 人格随摘要漂移 |
| **先落盘再算 embedding** | `P0luz/Ombre-Brain` ✅ MIT | 网络抖动让已说出口的记忆回滚 |
| 每条带「谁·对谁·哪段对话·何时」 | `mycyg/kin-mind` ✅ MIT | 裸句子只是话，不是关系 |
| 主题层 + 原子层，各带超时预算 | `PC2005-cloud/dsh-pet` ✅ MIT | 单层检索要么太粗要么太碎 |
| **上菜单不算被想起**，access 只在真 recall 时 +1 | `paramecium` | 权重被"被搜索到"污染 |
| 情绪强度高的衰减更慢 | `Ombre-Brain` 改进版艾宾浩斯 | 快乐和日常琐事等速遗忘 |

**超时预算（直接抄 `dsh-pet/src/host/memory/powercontext.ts`，久经验证）**：

```js
CRUD_TIMEOUT_MS = 1000
SEARCH_TIMEOUT_MS = 5000
REWRITE_BUDGET_MS = 800
RECALL_TIMEOUT_MS = 6000
RECALL_LIMIT = 3
TOPIC_RECALL_LIMIT = 2
```

**幂等键（踩过就删不掉）**：`scopeKeyOf(petId) = 'deskpet:' + petId + ':v1'`。换掉这个 key 会在存储里多出一份删不掉的旧 scope。要改就得写迁移。

**证据块抬头**（`dsh-pet` 原文）：
> `以下是从长期记忆里检索到的相关信息，供你参考；与用户这次说的话冲突时，以用户为准：`

后半句是硬规矩：记忆是旧的，用户是活的。

### 2.4 人格注入 `src/core/persona.js`

**静态/动态必须分开，order 也要分开**：

| order | 段落 | 变不变 | 为什么 |
|---|---|---|---|
| 700 | `deskpet-identity` | **逐字不变** | 吃满 prompt cache |
| 710 | `deskpet-state` | 每轮重渲染 | 心情没变必须返回**空串** |
| 715 | `deskpet-feel` | **逐字不变** | 情绪判定 charter，也要吃 cache |

`PC2005-cloud/dsh-pet` 的 `whisper.ts` 和 `mycyg/kin-mind` 都这么做。`Persisto-Mate` 的 order 是 700/710/715，我直接沿用同一组数字。

**为什么让模型自己报情绪，而不是旁路再调一次小模型**：DSH 插件没有独立可用的 completion 通道（`Persisto-Mate` 作者的实测结论）。硬做只能自己拼 HTTP，把鉴权、重试、计费全复制一遍。让模型自报省一次调用且它确实"在场"。

**代价与对策**：情绪回声（系统把情绪告诉模型 → 模型照着写 → 系统读到更多同样情绪）。对策来自 `bvsden/emotion-system`：**不回灌分数差值**，只在越阈时提醒。`index.js` 里 `deskpet_feel` 只把 `why` 存成私有记忆，不把分数喂回去。

---

## 二·四、人物档案：把「一个真人」做成可分发的东西

这是用户 m00889 定下的路线：**让用户填入他收集到的、关于这个朋友的信息，
按信息加载成特征记忆，然后就能像真朋友一样互动。**

### 为什么分两层：特征记忆 ≠ 情景记忆

这个划分是整套设计的骨架，混在一起会出事：

| | 特征记忆 `profile.js` | 情景记忆 `memory.js` |
|---|---|---|
| 回答什么 | 这个人是**谁**、怎么说话、怎么相处 | 我们之间**发生过什么** |
| 变化频率 | 几乎不变 | 每轮都可能加 |
| 注入方式 | 静态段，逐字不变，吃满 prompt cache | 按需检索，命中了才进上下文 |
| 出错后果 | 人格不像 | 想不起事 |

**混在一起的后果**：性格描述每轮被检索结果冲淡，人会变得没有形状——
聊得越久越像个通用助手。这是 `ex-skill` 和 `dsh-kin` 都刻意分开的原因。

### 三条硬规则（都有代价昂贵的出处）

**1. 写具体行为，不写抽象标签。**

「闷骚」是标签，「嘴上说没事、过两小时自己来找你说话」才是行为。
标签会被模型自由发挥成**任何人**；行为不会。
`LINT_LABELS` 里 22 个词会被 `validateProfile()` 挑出来警告（不阻断，
因为用户可能就是想留个标签）。

**2. 没说的不能变成事实。**

这里我踩过一个真坑，值得单独写出来：

`emptyProfile()` 第一版给 `role: ROLE.FRIEND`、`attachment: ATTACHMENT.SECURE`、
`emoji: 'rare'` 三个默认值。测试打印渲染结果时看到：

```
你们是朋友。
- 依恋类型：安全型——稳定，不太会因为没回消息就慌
- emoji：很少用，偶尔一个
```

**用户从没说过这三件事中的任何一件。** 而这三行会被模型当成设定照着演下去。
这正是 `ex-skill` Layer0 要防的「不突然完美温柔 / 不凭空造」，
我自己先犯了一遍。

修法：所有**人物事实**默认空串，空就不输出。现在只有名字能渲染出内容。

**3. 素材来源与授权状态写进文件本身。**

`meta.consent.status` 三态：`self`（自己记的）/ `granted`（对方知情同意）/
`unknown`（未确认）。`unknown` 会在校验时警告"不要分享出去"。

这条不是形式主义。分发**工具**和分发**某个真人的档案文件**在法律上完全不同，
把边界写进数据结构，比写在用户协议里有效得多。

### 录入为什么是访谈，不是表单

表单问「依恋类型：□安全 □焦虑 □回避」——大多数人不知道在选什么，
会随便勾，得到一份通用人格。

访谈问「上一次你们闹别扭，是因为什么？ta 当时什么反应？」
——用户答的是**具体发生过的事**，这些事本身就是行为证据。

`QUESTIONS` 按**信息密度**排序，不是按字段顺序：

| 顺序 | 问题 | 权重 | 为什么在这个位置 |
|---|---|---|---|
| 1 | 你怎么称呼 ta | 3 | 唯一必填 |
| 2 | ta 具体说过的话 | **5** | 一题决定语气准不准 |
| 3 | 口头禅 / 打字习惯 | 4 | 第二准的信号 |
| 4 | 一句话说说 ta 是谁 | 3 | 骨架 |
| 5 | 什么关系、认识多久 | 2 | 影响称呼和分寸 |
| 6 | 上次闹别扭是怎么回事 | 4 | 冲突模式只能靠事件问出来 |
| … | 情绪模式 / 联系节奏 / 边界 / 触发器 | | |

**每题都能跳。** 跳过就是"不知道"，比编造好。`USABLE_WEIGHT = 8`
= 名字(3) + 示例对话(5)，答完这两题就能跑，其余决定像不像，不决定有没有。

### 两级解析：确定性优先，模型兜底

```
用户原话 ──┬─→ applyDeterministic()  纯函数，抠得出来的字段
           │    名字 / 口头禅 / 语气词 / 关系 / 时长 / 回复速度 / 活跃时段
           │    ↑ 一定有，且一定是用户的原话
           └─→ extractInstruction() → 模型 → mergeExtraction()
                只需要语义理解的：情绪模式 / 冲突细节 / 备注
                ↑ 只填空，绝不覆盖第一级的成果
```

为什么这个顺序不能反：模型会顺手美化（"嘴硬"→"虽然嘴硬但其实很温柔"），
而用户原话里的口头禅是唯一不可再生的东西。让模型覆盖它 = 拿真话换转述。

`mergeExtraction()` 的规则是**只填空字段**，已有值一律不动。

### 中文数字必须处理

用户口述时不会敲 "8 年"，会说"八年""两年多""认识十一年"。
第一版 `detectSince` 只认 `\d+`，实测漏掉绝大多数真实回答。
`cnToNumber()` 处理 0-99 的常见写法（含"十二""二十"）。

### 一条我差点犯的架构错误

`loadProfile()` 第一版写在 `storageDomain` 的惰性挂载回调里。后果：

> **没有 storageDomain 的宿主，通过 `profilePath` 指定的档案永远不会被读。**
> 而那条路恰恰是最不依赖宿主的——它只需要 `node:fs`。

修法：`kickProfile()` 在 `apply()` 里无条件踢一次，storage 回调里再踢一次
（幂等，谁先到谁算）。**两条路各有自己的失败模式，不能让一条挡住另一条。**

### 接口

```
GET  /deskpet/profile            → {profile, rendered, check, nextQuestion}
GET  /deskpet/profile.md         → 导出 Markdown（可提交、可分享）
PUT  /deskpet/profile            → 整体替换
POST /deskpet/profile/answers    → 交出录入答案，自动解析
```

工具 `deskpet_intake`：
- 不带参数 → 返回下一个问题和当前进度（模型可以直接在对话里开问）
- 带 `answers`、不带 `finish` → 继续问下一题
- 带 `finish: true` → 解析并保存

**为什么做成工具而不只做 UI**：用户最自然的路径是在对话里说
"我想把你做成我一个朋友的数字分身"，而不是去翻设置页。模型读到这句就能
主动开问，用户只管回答。

### 分发

档案是 `persona.md`，纯文本，可 diff、可提交 git、可手改：

```markdown
---
profile_version: 1
id: xiaolin
name: 小林
role: friend
consent: self
---

# 小林
- **一句话**：大学同学，做设计的
- **认识多久**：8 年
...
```

`profileFromMarkdown()` 是**宽容解析**：认不出的字段忽略，不抛。
理由是这个文件用户会手改、会用别的工具生成、会从别人那里拿到旧版本——
严格解析的结果是"导入失败"，而用户手上那份数据就再也进不来了。

别人的桌宠换成另一个 `.md`，角色就变了，代码一行不用改。

---

## 二·四·五、四条资料收集渠道：谁说的，就信谁那部分

一个真人被做成资料，不是一坨文本。它是**几个人从不同角度说的话**：
本人知道自己要什么、旁人记得 ta 怎么说、聊天记录留着 ta 实际怎么打字。
这三样东西的可信范围**不重叠**，所以不能混在一起平均。

### 核心设计：`FIELD_TRUST` 表

`sources.js` 里一张表决定"这个字段该信谁"，顺序即优先级：

| 字段 | 信任顺序 | 为什么 |
|---|---|---|
| `voice.catchphrases` | 手写 > 聊天记录 > 旁人 | **不含本人自述**——人听不见自己的口头禅 |
| `voice.punctuation` | 手写 > 聊天记录 > 旁人 | 打不打句号是肌肉记忆，统计比印象准 |
| `voice.samples` | 手写 > 旁人 > 聊天记录 | 旁人挑的例句更有代表性，聊天记录靠频率 |
| `emotion.values` | 手写 > **本人自述** | **不含聊天记录**——文本里没有内心 |
| `emotion.whenAngry/whenSad` | 手写 > 本人自述 > 你的回忆 | 情绪的内部过程只有本人知道 |
| `emotion.attachment` | 手写 > 你的回忆 | 依恋类型是从长期相处里看出来的 |
| `boundaries.sensitiveTopics` | 手写 > 本人自述 | 本人独家，别人替他划不了底线 |
| `rhythm.activeHours/replySpeed` | 手写 > 聊天记录 > 本人自述 | 统计比"我一般挺早睡的"准 |
| `identity.name` | 手写 > 本人自述 > 你的回忆 | 备注名只是备注名，排在最后 |

两条推论，都是**反直觉但必要**的：

1. **本人的话不是万能的。** 问 ta「你有什么口头禅」，答出来的往往是 ta 希望自己有
   的口头禅。所以自述题里刻意**不问**语气，语气题交给旁人答（`WITNESS_QUESTIONS`）。
2. **聊天记录不是万能的。** 从文本硬推性格/依恋/价值观，得到的结果看着像那么回事，
   实际是你替用户编了一个朋友。所以 `claimsFromChatlog` 只产出**统计能证明**的东西，
   而且 `count < 20` 时连统计结论都不下。

`resolveClaims()` 每次裁决都带 `why`，比如：

```
voice.punctuation：聊天记录统计比你的回忆更适合这个字段
```

**没有理由的黑箱合并，用户没法纠正。** 冲突列表会一并返回，界面上可以逐条查看。

### 一张表的三条边界

- **空值不写。** 空值表示"这个来源没说什么"，不是"该字段为空"。
  `applyDecided` 里显式跳过——否则导一次聊天记录会把用户填的价值观清空。
- **同来源新的赢，但不同来源只认优先级。** 后来导入的聊天记录不会覆盖你先写下的
  价值观，哪怕它更新。
- **人写的最优先。** `MANUAL` 永远排第一，是给"用户就是不认同这个推断"留的出口。

### 四条渠道，各自拿得回什么

| 渠道 | 拿到 | 拿不到 |
|---|---|---|
| 你的回忆（`intake.js` 十题） | 关系、时间线、共同经历、吵架模式 | 语气细节（你记得内容，记不住标点） |
| **本人填表**（`interview.js` 九题） | 价值观、底线、生气的样子、想被怎么安慰 | 口头禅、打字习惯（自己看不见） |
| 旁人补语气（`WITNESS_QUESTIONS` 四题） | 口头禅、例句、打字习惯、"嘴上说没事其实有事" | 内心世界、隐私边界 |
| 聊天记录（`parsers.js`） | 句长、句号率、emoji 频率、活跃时段、真实口癖、真实例句 | 性格、依恋、价值观（**文本没有内心**） |

### 表单为什么是纯文本

`renderInterviewForm()` 输出一段可以直接粘进微信的话，不是链接：

```
我在做一个只给自己用的东西，想让它更像你一点。
下面几个问题，挑愿意答的答，不想答的直接跳过。

1. 你想让 ta 怎么称呼你？
2. 如果用一句话介绍你自己，你会怎么说？
...
```

做成链接需要服务器、身份、过期管理，而用户和 ta 朋友本来就在微信上。
纯文本还有一个好处：对方可以随时停下来，不用面对一个"提交"按钮。

`parseInterviewReply()` 宽容解析收回来的答案——对方可能改写问题、
可能夹表情、可能只答一半，按问题前 8 个字定位，答到下一题之前都算答案。

### 授权：三种状态，不是布尔值

`consentFromSubmission({answeredBy, acknowledged})`：

| 情况 | 状态 | 含义 |
|---|---|---|
| 本人答 + 明确确认 | `granted` | 可以分享档案 |
| 本人答但没确认 | `unknown` | 只能自己用 |
| 旁人转述 | `self` | 只能自己用 |

`sharingPolicy()` 返回 `{canShare, canPublish, reasons[], warnings[]}` 而不是一个
布尔值——用户需要知道**为什么**不能分享。即使 `granted`，只要档案里有
`sensitiveTopics`，`canPublish` 仍然是 `false`：本人同意给你用，不等于同意公开。

### 导入接口的两个硬要求

```
POST /deskpet/import   {text, target, filename}
```

- **`target` 必填。** 不给就 400。分不清谁是谁，两个人的语气会被混成一个人。
- **`target` 找不到就 422，并列出记录里所有名字。** 用户常常记错备注名，
  告诉他"这份记录里有：小林、王姐、妈"比让他自己去翻快得多。

认不出格式不抛异常，返回 `format: 'unknown'` + 空消息列表。
纯文本永远兜底——最差的情况是"只能抓到几行话"，不是"导入失败"。

### 口癖识别：三个会踩的坑

`findCatchphrases()` 从 n-gram 统计，但直接做会得到一堆垃圾：

1. **起点不能从 2 开始。** 「害」「嗯」「哦」是微信里最典型的单字口癖，
   起点写 2 一个都找不到。但降到 1 之后，排前面的全变成「算」「了」「我」「不」——
   所以必须有 `SINGLE_CHAR_NOISE` 虚词表。
2. **必须先按内容去重。** 同一条消息被转发 8 次，算 8 次出现是假证据。
   口癖是稳定的用词习惯，不是复读。
3. **排序看句首句尾比例，不是频次。** 句中高频短语通常是话题内容
   （「今天真的」「真的好累」），口癖是挂在句子两端的。实测同样 10 条消息，
   纯按频次排出 `["今天真的","天真的好","真的好累"]`，按位置排出
   `["害","算了","行吧"]`——后者才是那个人的声音。

### 测试

- `test/run.mjs` → 现 **348 passed**（这一节新增的是 parsers / interview / sources 三组）
- `test/smoke-sources.mjs` → **45 passed**，六个场景：
  A 聊天记录导入（含拒绝路径）→ 统计真的进了 profile
  B 本人填表 → 授权状态机 → **自述的价值观没被聊天记录覆盖**
  C 旁人补语气 → trust 表正确裁决
  D 素材清单与授权策略
  E 渠道说明工具讲清各自拿不到什么
  F 坏输入（空、垃圾、非 JSON）全挡且不冲掉旧档案

其中 B 的第二条断言是这套设计的存在理由：如果它失败，说明优先级表没生效，
导一次聊天记录就会把用户亲口说的东西冲掉。

---

## 二·四·六、主动提问：它会反过来问你，以及怎么防止它记错

前面所有渠道都是**用户发起**的：你填表、你导记录、你写档案。但真人不是这样相处的一一你想知道朋友的事，是在聊天里顺口问的，不是等对方交表。

所以桌宠会自己开口问。这一节讲它怎么问，以及一个必须承认的问题：**我们判断不了你回的那句话是不是在回答它。**

### 它会问什么、多久问一次

十一个问题，按「知道了能让它像多少」排序（`src/core/curiosity.js` 的 `QUESTIONS`）：

| 问题 | 写进档案的哪 | 权重 |
| --- | --- | --- |
| ta 叫什么 | identity.name | 9 |
| ta 平时怎么说话（举两句原话）| voice.samples | 8 |
| 有没有常挂嘴边的词 | voice.catchphrases | 7 |
| ta 生气/难过时是什么样 | emotion.whenAngry / whenSad | 7 |
| 一句话介绍 ta | identity.summary | 6 |
| 你们怎么吵架、怎么和好 | relationship.conflict | 6 |
| ta 心里最在意什么 | emotion.values | 6 |
| 你们是什么关系 | identity.role | 5 |
| ta 一般什么时候在线 | relationship.rhythm | 5 |
| 什么事会让 ta 情绪上来 | emotion.triggers | 5 |
| 有什么事不能跟 ta 提 | boundaries.sensitiveTopics | 5 |

三条硬规则，每条都对应一种真实的失败方式：

1. **问得像人，不像表单。** 「relationship.conflict.trigger」这种字段名绝不能出现在话里；字段名到人话的映射是手写的，不靠模型现翻译。它说的是「你们上次闹别扭，ta 当时什么反应？」，不是「请描述冲突触发条件」。
2. **不审问。** 每天最多两个问题、两次之间至少隔三小时、问过你没接就降权（×0.25，三天没有回应才慢慢恢复）。没有这三条，它会变成一个催你填表的表弟。
3. **越私密的问题越要熟。** 问题带隐私分级，能不能问由 `connection` 决定（0 / 0.25 / 0.55 三道门槛）。这是整套系统里唯一「越用越能问」的机制——刚认识就问「有什么事不能跟 ta 提」是不合适的。

能不能问还取决于「还缺什么」：`gapOf()` 对已填的字段给 0，对只填了一两条的数组给 0.45，对太短的字符串给 0.4。已经知道名字和说话方式之后，它不会再问你叫什么。

### 问题来了：它怎么知道你是在回答它

**不知道。** 这话得说清楚，因为绕过去很容易出事故。

气泡问出去以后，你下一句可能是在回答，也可能只是在跟主助手说「帮我改一下这个文件」。两种都发生在同一个输入框里，我们不掌握任何能区分它们的信号：

- `userQuestions.ask()` 看着像正确答案，但它是**前台等待**——需要 live agent 和 callId，而心跳跑在后台，等不到前台交互；
- 就算用上了，你依然可能答非所问；
- 判据怎么调都是在猜：调松了把无关的话写进朋友档案，调紧了真的回答被丢掉。

**猜不准就不该假装猜得准。** 所以这里做了两件事：

**一、把结果做成可撤销的，而不是把判据调准。**

`src/core/provenance.js` 是一个出处账本。每一条从对话里捡回来的信息都留一条记录：

```js
{
  id, path: 'identity.summary',   // 写进了哪个字段
  value: '总爱说没事其实很有事',    // 写进去的值（撤销时比对用）
  text: '他总说没事，其实很有事',    // 用户原话 —— 唯一不可争辩的事实
  origin: 'ask',                  // 来自哪条渠道
  question: 'summary',            // 回答的是哪个问题
  at, state: 'pending',           // 等用户过目
}
```

保留了原话，因为那是唯一确定发生过的事：你确实说过这句话。至于这句话该不该变成档案里的某个字段，交给用户判断。

接口：

- `GET /deskpet/claims` —— 全部记录（含已确认、已撤销）
- `POST /deskpet/claims/drop` —— 撤掉一条，**连带清掉它写进档案的值**
- `POST /deskpet/claims/keep` —— 确认一条
- `GET /deskpet/profile` 的响应里也带 `claims`，界面可以直接拿到待确认项

`deskpet_collect` 工具也会主动交代：「我从最近的对话里记下了 N 条信息，还没跟你确认过」——不能悄悄写进去就算完。

**二、只挡最明显的误判，且宁可漏挡。**

`captureAnswer()` 里加了 `looksLikeCommand()`：带文件路径的、让你跑命令的、「帮我改/写/运行」开头的，不当成回答。它**不追求准**，只求少烦人——宁可漏挡一句闲聊，也不能把「小林」这种回答挡掉。真正的安全来自可撤销，不来自这个正则。

### 撤销时的一个细节

`dropClaim()` **只在字段值还对得上时才清空它**。

理由：你可能已经手动改过那个字段了。这时撤掉一条旧记录，不该把你后来的编辑一起删掉——那是另一种「替用户做主」。值对不上就只把记录标成 `dropped`，返回 `reason: 'field-changed-since'`，字段原样不动。

```js
// 值和记录一致 → 清空，removed: true
// 值已被手动改过 → 不动字段，removed: false, reason: 'field-changed-since'
// id 不存在     → reason: 'not-found'
```

### 测试

`test/run.mjs` 新增 provenance 组 14 项，`test/smoke-profile.mjs` 新增场景 F 13 项（写档案 → 列表可见 → 撤销 → 字段真的清空 → 另一条不受影响 → 陌生 id 404 → 非 JSON 415）。

## 二·四·七、长期记忆的三件套：槽位 / 承诺 / 日记

前面几个内核解决的是"这一次聊得像不像"，这一节解决的是**跨天**。

### 为什么是三件，不是一件

一个真人记得东西的方式不是一条时间线。他至少有三种记法，混在一起就都不成立：

| | 记什么 | 形态 | 怎么用 |
|---|---|---|---|
| **槽位** | 关于某件事/某个人现在到哪一步了 | 累积的档案，越写越厚 | 聊到时想想 |
| **承诺** | 答应过但还没发生的事 | 待办清单，带时间 | **到点主动开口** |
| **日记** | 这一天它自己怎么看 | 一天一篇，第三人称 | 它自己的独白，不进对话 |

我原来只有一条流水记忆（`memory.js`）。流水能回答"上周三他说过什么"，
但回答不了"那个项目现在怎么样了"——因为答案散在十七八条记录里，没人汇总。

这套结构不是我自己想的，是照 `kiyotakali/Miru`（Apache-2.0）抄的架构，见 `research/miru/`。

### 槽位（`src/core/slots.js`，参照 Miru `memory_router.py`）

四个域：`project`（在弄的事）/ `person`（相关的人）/ `topic`（长期关注）/ `self`（用户自己）。

三条硬规则，每条都是别人踩过的坑：

1. **正文只追加不重写。** 每条新信息变成一行 `- [2026-11-22 23:50] 换了新的数据集`，
   挂在 `## 近期记录` 下面。让模型重写正文 → 每次丢一点细节、加一点新编的内容，
   三次之后面目全非。Miru 的注释原话是"只追加 `- [时间] xxx`，不让模型重写正文"。
2. **时间一律绝对日期。** 禁 `今天`/`最近`/`前几天`。相对时间在写下的那一刻是准的，
   两天后再读就错，而且会被反复读错。
3. **跨域不合并。** `eccv` 在 project 域是一篇论文，在 person 域可能是一个人的代号。
   不隔离的话两个东西会被并成一个（实测踩到过）。

去重用的是 **3-gram Jaccard**（抄 Miru 的 `_content_overlap_ratio`），阈值 0.6。
两个细节值得单独说：

- **和"最后一条"比，不是和全文比。** 全文会越写越长，新内容在里面占的比例越来越小，
  比值必然被稀释到阈值以下——同一句话第二次说就挡不住了。
- **时间戳和 markdown 标题必须先剥掉。** `- [2026-11-22 23:50] 在跑消融实验`
  拿去和原文 `在跑消融实验` 比，多出来的 15 个字符能把重叠率压到 0.34。

还有一处：**按标题找已有条目的那一步不能挂在 `spec.id` 存在的前提下。**
模型第二次提起同一件事时常常只给标题不给 id，挂了条件就每次新建——
实测连续三次调用建了三个「ECCV 论文」。

### 承诺（`src/core/commitments.js`，参照 Miru `tools/add_commitment.py`）

这是整套功能的意义所在：记下来不是存档，是**到点它会自己说一句**。

```js
add(store, { title: '交那个报告', due: '2026-11-22' })
pickDue(store, { now })     // → { commitment, kind: 'overdue' | 'today' | 'stale' }
renderDue(pick)             // → 「你之前提过的「交那个报告」，还顺利吗？」
```

三档处境分开写措辞，因为处境不同：

| kind | 判据 | 措辞方向 |
|---|---|---|
| `overdue` | 约定的时间过了 | 只问，不催，不说"你怎么还没" |
| `today` | 今天到期 | 提一句，留余地 |
| `stale` | 没定时间但放了三天以上 | 轻轻问还做不做，**允许他说不做了** |

共同点：**都不评价他。** 这是"我记得你说过"，不是"你怎么又没做到"。

三个防骚扰机制：

- **提过就打标记，同一天不再提同一件。**
- **累计最多提三次。** 提过三次他早就知道了，再提是我拎不清。
- **`pickDue` 返回单条，不是数组。** 返回数组时 `due.commitment.id` 会静默变成 `undefined`，
  `topic` 变成 `due:undefined`，整个优先链错位——实测踩到过，而且不报错。

模糊完成用标题**子串/相似**匹配（抄 Miru 的 `complete_commitment`）：
用户说"论文交了"，能对上"提交 ECCV 论文"。

### 日记（`src/core/diary.js`，参照 Miru `journal.py`）

一天一篇，**只有它自己看得见**，不进对话。

提示词里最关键的一条（Miru 原文"这是底线，违反会让整篇日记毁掉"）：

> **绝对不要用第二人称「你」来指代对方。**
> 写「他今天好像没怎么吃饭」，不是「你今天没怎么吃饭」。

为什么这是硬错误而不是风格问题：**写成"你"的话，下一轮把日记注入上下文时，
模型会当成对它说的话继续讲下去**——日记变成自我强化的对话残留。

`validateJournal()` 就检查这一条，**校验不过就不存**。宁可这天没日记，也不能存一篇会污染的。
（细节：校验前先剥掉引号内的内容，`他说「你别熬夜了」` 是合法引用，不算违规。）

另外三条来自 Miru 的禁止项：禁止数据汇报（"完成了 X 个、活跃 Y 小时"）、
禁止空洞温暖话、禁止"今天的你真棒"式吹捧。

**空白日不调模型。** `isEmptyDay()` 为真就直接写一篇"安静的一天"——
空白日调模型是纯浪费，而且模型会编出情绪来。

### 接进心跳：优先级

心跳每 5 分钟一拍，四种开口理由按这个顺序排：

```
到期承诺  >  想问的事  >  想起的事  >  碎碎念
```

排序理由：到期承诺是**唯一有客观时间锚**的——"你说周三交，今天周三"不需要判断
"现在适不适合"，时间本身就在说话。其余三种都是它自己的念头，可以等。

但四种**都要过 `proactive.js` 的四道闸门**。到期不等于可以半夜三点推。

### 这一节抓到的两个静默 bug

都值得记下来，因为都不报错：

1. **`pickDue` 返回数组被当单条用。** `due.commitment` 是 `undefined`，`topic` 变成
   `due:undefined`，承诺永远轮不到开口——但代码一路不抛异常。
2. **`apply()` 里手写的默认值字面量缺字段。** 新加的 `allowCuriosity`/`allowCommitments`/
   `allowDiary` 全没进去，成了 `undefined`，**功能被静默关掉**。生产环境宿主会先套 schema
   默认值所以表面没事，但独立模式、测试、别人直接 `apply(ctx, {})` 全踩。

   修法：**让 `Config`（schemastery schema）当唯一真相**，`apply` 里 `cfg = Config(config)`，
   加字段时不用记得改两处。

### 测试

`test/run.mjs` 新增三组（slots / commitments / diary），`test/smoke-inner.mjs` 现 50 项端到端：

- A 四个工具注册上了，参数 schema 说得清
- B 槽位记一次→更新→跳过重复→读全文
- C 承诺加/合并/列/模糊完成/重复完成
- D 日记空白日不调模型
- E **重启后数据还在**（同一块假盘重新 `apply` 一个全新 ctx）
- F **到期承诺真的会被说出来**（推着时钟连打心跳，直到它开口）
- G 没有 llm 服务时日记要优雅失败，不是抛

F 那一条有个坑：真实时钟可能落在深夜，会被免打扰闸门整片拦掉，
测试失败反映的是"我半夜跑测试"，不是代码有问题。所以用**固定白天时刻**推进。

---

## 二·五、模型来源：接在用户自己的 DeepSeek 上

这是「像大肥鱼那样接在用户本地 DeepSeek / 用用户 API」的完整答案。

### 关键结论：不要自己存 API Key

桌宠要说话就得调模型。最直觉的做法是加一个设置项让用户填 `apiKey`、`baseURL`、`model`——**这是错的**，会同时坏三件事：

1. 用户换了默认模型，桌宠还在用旧的（或者那个服务商的 key 早就删了）→ 一句也说不出来，而且没人知道为什么
2. 桌宠可能花掉用户没预期要花的那份钱
3. API Key 多存一份，泄漏面就多一份

### 正确做法：只读宿主已有的模型指针

DSH 已经有 `agentDefaultModel` 服务，它就是「用户当前在用的那个模型」：

```js
ctx.get('agentDefaultModel', false).currentSelection()
// → { provider: 'deepseek', model: 'deepseek-v4.1-flash' }
```

凭据由宿主自己解析（`deepseekAccount.resolveToken(url)`），插件一行 key 都不用碰。用户在下拉框里换模型，桌宠下一次开口就跟着换。

`src/core/model.js` 实现了三种来源（`MODEL_SOURCE`）：

| 模式 | 行为 | 用在哪 |
|---|---|---|
| `follow`（默认） | 完全跟随当前对话 | 绝大多数人 |
| `custom` | 用户指定 provider/model，**当前对话垫在最后当后备** | 想给桌宠单独用便宜的小模型 |
| `local` | 不调模型，只用本地台词池 | 零成本；也是所有失败路径的兜底 |

### 一个必须做的设计：候选链，不是单点

```js
const chain = candidates({ source, custom, readCurrent })
// follow  → [当前对话]
// custom  → [指定的, 当前对话]   ← 两个，不是只有一个
// local   → []
```

`custom` 的失效（没配 key / 模型下架 / 服务商被删）**只有在真正调用时才会暴露**。如果只放一个候选，桌宠会从此一句不说，而用户完全不知道为什么。

> 写这个模块时我的测试抓到一个真 bug：第一版 `custom` 有效时**没有**把当前对话垫进去。测试断言「custom 在前、当前对话在后」直接失败。静默失能 vs 用后备模型，后者明显是更好的失败方式。

### 另外三件事

**思考模式要关。** 碎碎念只要一句话，开着 reasoning 会先烧几百个 token 才说「今天还行」。但不能硬传——有些模型 `reasoning.efforts` 里没有 `'off'`，硬传会被 adapter 整个拒绝。所以先查能力再决定：

```js
const info = await llm.resolveModelInfo(provider, model)
const reasoningEffort = info?.reasoning?.efforts?.some(e => e?.id === 'off') ? 'off' : undefined
```

**`finish` 事件要检查。** `stream()` 返回的迭代器正常结束，不等于调用成功。必须看 `chunk.type === 'finish'` 时的 `reason.kind`：

```js
if (k === 'error' || k === 'aborted') throw new Error(chunk.reason?.failure?.message)
```

不检查的话，一次 401 会表现成「成功生成了空文本」，然后悄悄回落到本地台词——用户永远不知道模型链路断了。

**失败必须留痕。** 全链路失败时写一条 `logger.warn`，带上每个候选的失败原因。桌宠继续用本地台词说话，但日志里查得到。

### 实测的四条路径

| 场景 | 结果 |
|---|---|
| custom 指向没配 key 的服务商，当前对话可用 | 调用顺序 `openai/gpt-4o-mini` → `deepseek/deepseek-v4.1-flash`，**换模型成功说出话** |
| 所有服务商都 401 | 回落本地台词「我在这儿。」，warn 记下 `deepseek/x: 401 unauthorized` |
| `local` 模式 | 调用 0 次 |
| 用户完全没配模型 | 调用 0 次，不炸，走本地台词 |

### 配置项

```yaml
modelSource: follow        # follow | custom | local
customProvider: ''         # 仅 custom 时有效
customModel: ''            # 仅 custom 时有效
enableWhisper: false       # 默认关：多数用户不想要额外计费
```

`enableWhisper` 和 `modelSource` 是两个独立的开关：前者决定「要不要花 token 说话」，后者决定「花在哪」。两个都开才会真正调模型。

---

## 二·六、形象：只有像素小人这一种形态

### 二·六·一 先说清楚：DSH 自己不能生图

这条必须写在最前面，因为它决定了整个形象链路的形状。

实测过（`cordis_inspect_query` host/Tool `listTools`，136 个工具）：
图像相关只有 `acp_read_original_image` 和 `read_image`，**都只能读不能生成**。
`llm` 服务也没有生图方法——`imageRequestPricing` / `imageRequestTarget`
是"把用户附的图裁到目标尺寸"的请求侧投影，不是生成。`mcp_connector_catalog`
全量 6 个连接器（企查查×4、北大法宝、Wind）里也没有图像生成。

所以「照片 → 像素小人」这一步**不能靠模型生成**，只能靠本地计算：

| 路线 | 谁做 | 代价 |
|---|---|---|
| 像素小人 | 我们 | 照片只提供肤色/发色/衣服色，身体来自素材库；输出 32×32 精灵图 + 动作帧 |
| 拼豆图纸 | 我们 | 把照片量化到 MARD 221 色卡，输出照着能拼的图纸（`docs/PORTRAIT.md`） |

两条路都是**纯本地计算**：照片不上传、不调生图接口、离线可用。

### 二·六·二 零依赖的 PNG 编解码是这条链路的地基

`src/core/png.js`（解码）与 `src/core/png-encode.js`（编码）是自研的，没引
第三方库——现成的库都要额外依赖，不如自己写 200 行。

解码器用 Pillow 生成的 4 张测试图做过**逐字节 sha256 对拍**（4/4 一致）。
编码输出是 **8 位直通（straight）alpha** 的 RGBA：**不要预乘**。透明像素的
RGB 必须保留真实颜色，否则缩放时会把边缘拉出一圈脏边。

### 二·六·三 立绘（.iki）那条路：走过，0.1.9 整条删掉

> 这一节是**决策记录**，不是现状。0.1.9 起桌宠只有像素小人一种形态：
> 代码里不再有 `.iki` 模型、`vendor/iki/` 引擎、`src/core/rig.js` 与
> `@ikijs/*` 依赖，包里也不再分发任何二次元立绘素材。

曾经评估过一条更"像"的路线：把分层 PNG 自动绑定成 `.iki` 模型（MIT 的
`zeikar/iki`），用 WebGL2 渲染，配 6 套日系立绘模板
（bob/hero/mint/mint-locks/silver-hood/twin-picture），再加一个
`drive()` 把 mood 映射到呼吸/眨眼/口型参数。

**为什么删**：那条路的形态是"日系二次元角色"，与产品真正要的东西
（用户自己的真人照片 → 像素小人）不是一回事；代价却是实打实的——
9MB 立绘素材、164KB 引擎、一整套 WebGL 生命周期（上下文上限、参数驱动、
UV 重映射、静默错图）。收益和成本不成比例。

**留下来的三条教训**（现在都写在像素链路里）：

1. **图集/贴图要按 id 对齐，不能按下标**——按下标排会让所有部件采样到
   同一块区域，不报错，只是画面全错。
2. **透明像素不能预乘 alpha**，否则边缘发脏。
3. **静态资源不要按"以后可能用"留着**：删掉比留着更难解释。

## 二·七、设置页：让用户真的能改，而且改完立刻生效

`client.js` 里一个 input 都没有 = 用户除了手改 `cordis.patch.yml` 之外什么都改不了。这一节讲怎么把这条路接通，以及三个必须想清楚的点。

### 7.1 配置存哪：三条路，只走第一条

| 路线 | 做法 | 结论 |
|---|---|---|
| `configEditor`（官方） | `ctx.get('configEditor').edit(ctx.fiber.entry, current => ({...current, field}))` | **推荐**。它是唯一被文档认可的写法 |
| 自己写文件 | 自己找 `cordis.patch.yml` 改 | **禁止**。文档原文："That file is not your bundle's patch: it belongs to the user and holds other plugins' `insert` rows, comments, and `!!js` expressions." |
| 自己存一份 JSON | 插件自管配置 | 会造成两个真源，用户在设置页改的和 `cordis.patch.yml` 里的会打架 |

DSH 0.2.2-rc.5 上实际可用的是 `settings` 服务（`describe` / `update` / `replace` / `mutate` / `configure` / `prepareDocument`）。`settings.register()` 是 0.1.x 的接口，**这一版没有**——本机 `dsh-mindmap-xmind/index.js:669-697` 里那段 `typeof settings.register === 'function'` 就是给这件事做兼容。

### 7.2 想让改动不重启插件，字段必须声明 volatile

文档原文："Editing an ordinary field restarts the plugin so `apply` rebuilds its state; a field declared `.volatile()` updates in place and is read with `config.field.get()`."

不声明的后果：用户在设置页改一下名字，整个插件重启一遍——runtime 重建、情绪状态机重跑、桌宠画布重挂。桌宠会闪一下，正在说的话消失。

```js
petName: Schema.string().default('小桌宠').description('桌宠的名字').extra('volatile', true),
```

声明的代价：`Config(raw)` 返回的字段**不是值，是 `{ get() }` 包装**。所以必须摊平：

```js
export function configValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}
```

**这里踩过一个会静默写坏数据的坑**：`resolveConfig()` 一开始直接 `return Config(raw)`，于是 `cfg.profileConsent` 是那个包装对象而不是 `'unknown'`。它被塞进 `profile.meta.consent.status`，档案里就存下了一个 `{}`——没有异常、没有警告，只是那条 consent 警告从此永远不出现（因为 `status === 'unknown'` 判断永远为假）。测试抓到的表现是「GET 带校验（有 consent 警告）」这一条失败，而直接测 `validateProfile()` 却是对的。教训：**`Config()` 的返回值不是数据，是运行时句柄。**

### 7.3 `cfg` 必须是 getter，不能是快照

volatile 的含义是"宿主允许它被改而不重启"。如果 `apply` 里 `const cfg = Config(config)` 存成快照，那用户改完要等下次重启才生效——他会以为设置没保存。

做法：逐键换成访问器，有活的引用就用它，没有就回落快照。

```js
for (const key of Object.keys(cfg)) {
  let fallback = cfg[key]
  Object.defineProperty(cfg, key, {
    configurable: true, enumerable: true,
    get() { const live = configValue(config?.[key]); return live === undefined ? fallback : live },
    set(value) { fallback = value },   // 没有 settings 服务时，保存只能走这条
  })
}
```

好处是 29 处 `cfg.xxx` 一行都不用改，语义还变成了"总是最新"。

### 7.4 前端不硬编码字段，字段结构由宿主下发

`src/core/config.js` 里 `FIELDS` 是唯一真相，`GROUPS` 决定分几组。`settingsView(values)` 把它渲染成前端能直接画的形状：

```js
{ id: 'basic', label: '基本', hint: '先决定它叫谁。',
  items: [{ key: 'petName', label: '名字', type: 'string', value: '小桌宠', visible: true, hint: '...' }] }
```

以后加一个配置项，只改宿主侧一处，前端自动多出一行。

三个设计决定：

1. **`visible: false` 只用来灰掉，不过滤提交。** `customProvider` 在 `modelSource` 不是 `custom` 时该灰掉，但它照样要保存——用户可能马上又把 modelSource 切回来，那时服务商名还得在。剔掉等于在他没注意时改配置。
2. **下发前必须 `flattenConfig()`。** volatile 引用对象 `JSON.stringify` 会变 `{}`，前端画出一排空输入框。
3. **`readSettings()` 永远和 fallback 合并。** 描述符里的 `value` 只含"用户显式改过的字段"，schema 默认值不在里面。只拿它当全量下发，用户一保存就把自己没碰过的 17 个字段全清空。

### 7.5 保存失败必须如实说，不许装作成功

文档原文："Report a rejection or a missing editor to the user instead of claiming the value was saved."

`coercePatch()` 三道校验，**部分成功算整体失败**——设置页一次保存要么全成要么全不成，不能出现"保存成功，但其中两项没生效"：

1. 键名白名单（否则用户能把任意字段塞进配置文件）
2. 类型（`boolean` 传成字符串 `'false'` 会被当真值，这是最常见的坑）
3. enum 成员

唯一的例外是"这台宿主根本没有设置服务"：那不是校验失败，是存不了。这时**内存生效 + 明确告诉他下次启动会没**，比直接报错更诚实——报错会让他在这台宿主上一个字都改不了。

### 7.6 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/deskpet/settings` | `{ok, values, source, revision, view}`。`source` 是 `settings` 或 `fallback` |
| PUT | `/deskpet/settings` | `{patch}`；返回 `{ok, applied, values, persisted, message}`。`persisted:false` 表示只在本次运行有效 |

由宿主转发而不是让前端直接调 settings 服务：前端拿不到 `ctx.settings` 的稳定句柄（要 inject，且各宿主版本返回形状不一，`dsh-mindmap-xmind` 的 `settingsNamespacesOf()` 兼容了三种），而这边已有 20 条路由和一个现成鉴权面。多一层转发，少一堆版本判断。

### 7.7 怎么验

`test/smoke-settings.mjs`（37 项）验宿主侧：没 settings 服务能读写、有服务时带 revision 做乐观锁、坏补丁一个字段都不写、存完立刻生效（`enabled=false` 后心跳不再推进情绪）、保存失败 500 带原文、settings 服务整个坏掉时桌宠仍在。

`test/settings-ui.test.mjs`（25 项）验前端：用假 react 让 `h()` 返回普通对象树，然后自己遍历——不引入 jsdom。验的是"只提交改过的字段"（整份提交会改掉用户没碰的配置）、布尔/枚举/数字各类型转得对、数字清空不写成 0、保存失败如实显示、没有设置服务时的警告出现在用户动手之前。

### 7.8 顺手修的一个真缺陷

`enabled` 在 `Config` 里声明了，但代码里**从来没读过它**（`grep -n enabled index.js` 只命中 schema 定义和注释）。用户设成 `false`，桌宠照样活着。现在它在 `heartbeat()` 最前面生效：

```js
if (!cfg.enabled) return   // 在 tick 之前
```

放在 tick 之前是有意的：关掉之后不该继续"活着"，补算情绪等于在后台替用户维持一个他明确关掉的东西。但**不 tick 就不推进 `lastTickAt`**，所以重新打开时会一次性补算整段关闭期间——那是正确行为，它确实"睡"了这么久。

## 三、DSH 宿主接口：实测签名，照着写

全部经 `cordis_inspect_query` 在本机实测确认。

### 3.0 先说一个大坑：`ctx.xxx` 是严格 getter

**读一个没写进 `inject` 的服务会抛异常，不是返回 `undefined`。**

```js
// ✗ 错：宿主没有这个服务时直接抛，而且错误信息指向完全错误的方向
const adm = ctx.agentDefaultModel

// ✓ 对：软取
function optionalService(ctx, name) {
  const get = ctx?.get
  if (typeof get === 'function') return get.call(ctx, name, false)
  return ctx?.[name]   // 测试里的 fake ctx 未必有 get
}
const adm = optionalService(ctx, 'agentDefaultModel')
```

后果有多严重：每一拍心跳都在同一处抛错，日志刷满、功能全死，报错还写着 `xxx is not a function`——你会去查那个方法，而不是查「为什么这个服务不在」。出处是 `PC2005-cloud/dsh-pet` 的 `host/plugin/setup.ts:124`，原文注释就这么写的。

同理，`ctx.inject` 和 `ctx.effect` **本身**也可能不存在（宿主版本老 / 纯 fake ctx / 独立模式），所以它们也要兜：

```js
const inject = ctx.inject
if (typeof inject !== 'function') {
  ctx.logger?.warn?.('[deskpet] 宿主没有 ctx.inject，持久化不可用')
} else inject.call(ctx, ['storageDomain'], (sctx) => { ... })
```

### 3.1 人格注入 —— `systemPrompt`

```js
ctx.systemPrompt.section({ name, order, text: string | (() => string), interpolate?, complete? }): () => void
```

- **scoped section 会遮蔽同名 global section**；同一层内重名与非有限 order 会**抛错**
- 注册/释放都发 `system-prompt/change`

### 3.2 调模型 —— `llm`（别自己拼 HTTP）

```js
ctx.llm.stream({ provider, model, messages, system?, temperature?, maxTokens?, signal?, sessionId?, purpose? })
// → AsyncIterable<StreamChunk>
```

`StreamChunk`：`{type:'text-delta', index, text}` / `{type:'reasoning-delta'}` / `{type:'block-start'|'block-end'}` / `{type:'tool-call-delta', id, name?, argumentsDelta}` / `{type:'usage', usage:TokenUsage}` / `{type:'finish', reason:FinishReason}`

`TokenUsage{ inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, reasoningTokens? }` —— **费用三桶**（缓存命中/未命中/输出），做用量统计时别漏。

### 3.3 持久化 —— `storageDomain`（别自己写 JSON）

```js
const domain = await ctx.storageDomain.open({
  name, version, layout: 'single' | 'per-record',
  tables: { memory: { valueSchema: ZodType } },
})
domain.table('memory').get/put/entries/keys/update/delete
```

失败码：`already-open` / `backend-not-found` / `facet-unsupported` / `version-mismatch` / `malformed-medium` / `invalid-record`。
**caller 自己负责 `close()`**，挂到 `ctx.effect` 的 disposer 上。

### 3.4 HTTP 路由 —— `webServer` + `connection`

```js
ctx.webServer.register({ kind: 'prefix', path: '/deskpet', handler: async (req, res) => {
  const rejection = ctx.connection.requestRejection(req)   // ← 第一行，不能少
  if (rejection) { res.writeHead(rejection.status ?? 403); res.end(); return }
  ...
}})
```

`requestRejection` 挡的是 DNS rebinding 和跨站请求（cookie 鉴权）。不写这一行，任何网页都能打到本机这个端口。

写配置的 POST 再加两道：`content-type` 必须含 `application/json`（否则 415）、body 形态校验（否则 400）。

### 3.5 事件

| 事件 | 用途 |
|---|---|
| `session/event` | 全量事件流（post-commit），拿 `user/message`、`assistant/message` |
| `agent/status` | `idle ⇄ running`（`Agent` 本身没有 status 字段） |
| `tools/pre-execute` / `post-execute` | 数正在跑的工具（工作态闸门输入） |
| `agent/turn-stopping` | 轮次将关（serial） |
| `agent/pre-step` | **waterfall**，可在 step 进入前替换消息 |

`agent/pre-step` 是"把自己的想法塞进用户输入前"的合法入口，比 `agent.followup` 更底层：

```js
'agent/pre-step'(payload, next): Promise<{kind:'reject'} | {kind:'enter', messages, startsRequestSeries?}>
```

### 3.6 工具注册

```js
ctx.tools.register({
  name, description,
  parameters: { /* 手写 JSON Schema，不用 z */ },
  output: { schema: { type: 'string' }, render: (args, v) => String(v) },
  timeoutMs,
  async execute(args, exec) { ... },
})
```

`mindmap-xmind` 的既定做法：参数手写 JSON Schema。

### 3.7 客户端槽位

| 槽位 | 用途 | 备注 |
|---|---|---|
| `conversation.session.header.actions` | **桌宠首选** | 有会话时必在；组件内自建 `position:fixed` 层 |
| `shell.overlay` | 框架级浮动层 | `kind:'list'`、`scope:'root'`、点击穿透。**但 mindmap-xmind 实测未渲染**（见 client.js:8215-8217），慎用 |
| `settings.section` | 设置页左栏 | `{id, order, label, inject}` |

**绝不自挂 `document.body`**（`dsh-pet` 踩过）：body 直接子级会命中宿主 macOS 的 no-drag 规则，并越级盖住宿主模态框。

客户端模块格式必须是 `window.__ModuleLoader__.load({id, factory: (require) => {...}})`，react 从 `require('react')` 拿，不要自己 import。

---

## 四、可借鉴的功能清单（按性价比排序）

### 立刻能做（代码已就绪）

| 功能 | 出处 | 拿什么 |
|---|---|---|
| 情绪半衰 + 稳态回归 | emotion-system | `integrateDimension` / `recoverDimension` 的数学 |
| 该不该开口 | revive-companion | 泊松 + 信息增益 + `confirm_send` 时序 |
| 长期记忆（原文优先） | paramecium / Ombre-Brain | 六条原则 + 超时预算 + 幂等 scope key |
| 人格两段注入 | kin-mind / Persisto-Mate | order 700/710/715 + 空串规则 |
| 工作态绝不打扰 | dsh-whale-musume | 确定性状态判定 |
| 习惯化防重复 | Persisto-Mate | Groves & Thompson 1970 |
| 启动补算离线时段 | Persisto-Mate | `catchUp()` 闭式积分 |

### 需要一点额外工作（有明确实现路径）

| 功能 | 出处 | 路径 |
|---|---|---|
| 素材链：视频 → 透明动画 | `PC2005-cloud/dsh-pet` ✅ MIT | 四步脚本 `watermark_step01.py` → `chroma_step02.py`（或 PR 手工路线 `pr_import_step02.py`）→ `normalize_step03.py`（2160×1215 站立居中）→ `encode_thumbs.py`。依赖 Python3 + ffmpeg + numpy + scipy |
| 三段接力睡眠动画 | 同上 | 入睡→循环→醒来；**循环段首尾两帧必须完全相同**才不跳帧 |
| Safari 透明兼容 | 同上 | webm alpha 在 Safari 下是黑底 → macOS 要 HEVC-with-Alpha `.mov` |
| Live2D | `A8Chann/dsh-pet-live2d` ⚠️ 素材 CC BY-NC-SA | Cubism 5；20 互斥槽位、44 表情；只有剪影吃鼠标事件 |
| 费用/用量展示 | `yanzwzz/dsh-whale-girl-pet` ⚠️ | 三桶拆分 + 按事件时间选价档 + 峰谷规则（中国法定节假日表在 `lib/usage.js`） |
| 子会话费用汇总 | 同上 | 按 `sessionPersistence` 的 `parentSession` 血缘汇总后代会话 |
| 天气/时间感知 | 同上 | `wttr.in` + WWO 三位码本地映射；用 Node `fetch` 不用 shell |
| 小游戏 / 成就 / 签到 | `Sutera-Diffusus/dsh-whale-musume` ⚠️ | 45 成就 + 成长日记 + 每日 3 局上限 |

### 想清楚再做（有真实争议）

| 话题 | 分歧 | 我的建议 |
|---|---|---|
| 贝叶斯用户状态 | revive 有完整实现，但需要桌宠拿不到的观测 | **不做**，用确定性判定 |
| 旁路小模型判情绪 | `fishpet` 走小模型观察；`Persisto-Mate` 说 DSH 插件没有 completion 通道 | 用工具自报，省一次调用 |
| 情绪注入力度 | `emotion-system` 警告情绪回声 | 只注入"感受"，不注入分数差值 |
| 屏幕查看 | `fishpet` 默认关闭 + 需明确同意 + 只看一张截图 | 严格照做；默认关 |

---

## 五、调研过的仓库清单

### 桌宠本体（DSH 生态，按 star）

| 仓库 | ★ | 许可 | 一句话 |
|---|---|---|---|
| `PC2005-cloud/dsh-pet` | 6619 | ✅ MIT | 生态基座。素材链 + HTTP/Cordis 双通道 + 三形态 |
| `MerZlin/dsh-pet-indesktop` | 3343 | ⚠️ | 把 dsh-pet 移植到 Win/Linux/macOS |
| `Sutera-Diffusus/dsh-whale-musume` | 223 | ⚠️ | 养成长得最全：45 成就、3 小游戏、跨端迁移 |
| `Tony-Chen-Stark/dsh-pet-android` | 134 | ⚠️ | 安卓悬浮，无 AI 不联网 |
| `liyupi/dsh-kun-like-pet` | 113 | ⚠️ | 9 动作 |
| `louke6572/dsh-Dfy` | 104 | ⚠️ | 大肥鱼系 |
| `A8Chann/dsh-pet-live2d` | 83 | ⚠️ MIT+CC BY-NC-SA | Live2D、8 会话相位、只剪影吃鼠标 |
| `zhu1090093659/dsh-pet` | 72 | ⚠️ | registry 驱动多宠 |
| `Gin-7/dsh-pet-remielle` | 66 | ⚠️ | — |
| `yanzwzz/dsh-whale-girl-pet` | 53 | ⚠️ | 功能密度最高（费用/天气/睡眠/安全） |
| `ianlike-ui/dsh-pet-standalone` | 49 | ⚠️ | 独立模式 |
| `kirito1207/claudia-pet` | 44 | ⚠️ | — |
| `Yifffan/dsh-plugin-whale-pet` | 37 | ⚠️ | — |
| `cyanfish-x/dsh-live2d-pets` | 33 | ⚠️ | — |
| `MichengAI/dsh-codex-pet` | 10 | ⚠️ | — |

### 记忆 / 情绪内核（跨生态，代码可移植）

| 仓库 | ★ | 许可 | 拿什么 |
|---|---|---|---|
| `Project-N-E-K-O/N.E.K.O` | 3277 | ⚠️ | 仿生长记忆 + 插件市场 |
| `pixiv/three-vrm` | 2304 | ✅ MIT | Three.js 上 VRM |
| `morettt/my-neuro` | 1461 | ⚠️ | — |
| `P0luz/Ombre-Brain` | 1568 | ✅ MIT | 改进版艾宾浩斯、权重池浮现、Obsidian 原生 |
| `guansss/pixi-live2d-display` | 1518 | ✅ MIT | PixiJS 播 Live2D |
| `DasterProkio/awesome-ai-companion` | 1252 | CC BY 4.0 | 项目大全 |
| `zeekk0/OpenAmika` | 683 | ⚠️ | — |
| `jihe520/Agentic-Desktop-Pet` | 343 | ⚠️ | LLM+记忆+情感+RPG |
| `phoiex/AAAAGENT` | 229 | ⚠️ | macOS-first，接 Codex/DSH |
| `kiyotakali/Miru` | 205 | ⚠️ | — |
| `ClaraShafiq/jiwen` | 171 | ✅ MIT | 五轴正交 + 确定性漂移（871 行零依赖） |
| `JulesLiu390/PetGPT` | 110 | ⚠️ | — |
| `Soulmate793/dsh-voice` | 1 | ⚠️ | IndexTTS2 + 8 维情绪向量 |
| `bvsden/emotion-system` | — | ✅ MIT | 16 维情绪 + 概率化 Jev 判定 + 等待思念挂钟 |
| `pearthink123/revive-companion` | 41 | ✅ MIT | 泊松 + 信息增益 + 六态贝叶斯（124 项测试） |
| `Shitsuten/paramecium` | — | ✅ MIT | 原文是唯一真相 |
| `m-rui001/Persisto-Mate` | — | ✅ MIT | 身体时钟学自相处、`mate_remember`/`mate_ponder`、习惯化 |
| `mycyg/kin-mind` | — | ✅ MIT | 最完整的 DSH 伴侣 bundle（TS 插件 + Python 内核） |
| `wmx43-code/whale-neuron-memory` | — | ⚠️ | 稀疏神经元检索（300 题实测 +29.3pp） |

### 大肥鱼系桌宠

`ygc06/fishpet-release`（情绪惯性 + 屏幕查看默认关）、`mdd111/deepseek-dafeiyu-pet`（11 个 DSH 联动动作）、`RYANFFY/deepseek-dafeiyu-pet`、`1190fasheqi/dafeiyu-pet`、`lilulj/dsh-dafeiyu-pet`（104 动作 + msedge-tts）

---

## 六、测试、安装与现状

```bash
cd /Users/a1-6/Desktop/DSH/work/deskpet-kit
# 只需要 schemastery 那一条软链（它不在本项目的 dependencies 里，在 profile 的 node_modules 里）
ls node_modules/@deepseek-ai/schemastery \
  || ln -sfn ~/.dsh/profiles/desktop/node_modules/@deepseek-ai/schemastery node_modules/@deepseek-ai/schemastery
npm run test:all
```

本机 `node_modules/@deepseek-ai/schemastery` 已经指向 profile 里那份，所以上面 `ls` 那条就有输出、不必再建；新克隆的目录没有它，缺了会报 `ERR_MODULE_NOT_FOUND`。

**别照老写法直接 `ln -sfn <profile>/@deepseek-ai node_modules/@deepseek-ai`**：`node_modules/@deepseek-ai` 目录已经存在时，它会解引用进去，建成 `node_modules/@deepseek-ai/@deepseek-ai`，事后那句 `rm -f node_modules/@deepseek-ai` 还会报 `rm: ...: is a directory`（2026-11-25 实测踩到）。

| 套件组 | 命令 | 验什么 |
|---|---|---|
| 纯内核 | `npm test`（`test/run.mjs`） | 情绪/主动性/记忆/档案/来源/成长曲线/形象管线，零依赖单测 |
| 冒烟（13 个） | `npm run test:smoke` | 档案、四渠道、槽位承诺日记、形象、设置、对话、A2/A3、隔离、状态、导入信任、日记、成长、备份恢复 |
| 前端（11 个） | `npm run test:ui` | drive、设置页、导入/撤销/档案/问卷/日记面板、TTS、STT、右键菜单、成长面板 |
| 审计 | `npm run test:audit` | 独立版隔离：人格不污染、key 不泄露、只听回环 |

合计 **1023 项断言，全绿**（0 failed）。

### 两种装法

**A. 独立桌面 App（推荐给不懂 DSH 的朋友）**：`dist/DeskPet-0.1.4.dmg`（约 99 MB），双击拖进 Applications，菜单栏最右边的小图标可「打开设置」「退出」。不用装 DSH，用户自己填 API key 即可。数据全在 `~/.deskpet/`。无 Apple 开发者证书，首次打开需右键「打开」绕过 Gatekeeper。

**B. 装进 DSH 当插件**：

```bash
dsh plugin --profile desktop add /Users/a1-6/Desktop/DSH/work/deskpet-kit
```
或 Plugin Manager > Add plugin 选这个目录。插件形态默认不注入人格、不暴露工具，需用户在设置页自行开启。

### 已完成

- 零依赖内核全部在 `src/core/`（25 个模块，只 import Node 内置）；四条资料收集渠道 + 主动提问 + 长期记忆三件套（档案/记忆/承诺槽位分层，字段级来源信任裁决）
- 对话输入框 + 多轮上下文（最近 6 条 / 24 小时）；TTS 朗读默认关
- 语音输入 STT：ChatBox 里的 🎤 按钮，走浏览器自带的 `SpeechRecognition`/`webkitSpeechRecognition`，识别结果**只追加进输入框、不自动发送**（错字让人先看一眼）。音频不进本插件、也不经过本项目后端；它最终被浏览器送到哪里由那个浏览器自己决定（Chromium 系这套接口要联网，**不是纯离线识别**），本项目没有拦截也没有开关。只有浏览器提供该接口时按钮才可用（Chrome/Edge 一类），否则置灰并在 title 里说明；首次要用户授权麦克风，拒绝授权/识别失败会把浏览器返回的错误码显示在发送按钮下方
- 数据导出/恢复：设置页「它记什么」组里的 BackupPanel，`GET /deskpet/backup` 导出 `{version, exportedAt, scope, data:{memory,emotion,meta,profile}}` 整份 JSON（**不含 apiKey、不含模型地址**），`POST /deskpet/restore` 整份覆盖回去；恢复前自动把当前四张表存进 `meta.preRestoreBackup` 当安全副本；「恢复」按钮要先勾「我明白这会覆盖现在的数据」才可点，提交时还带 `confirm: true`。独立版 renderer 的 Workshop 里也挂了一份（「备份」一节）
- 设置页六个分组、右键快捷菜单（七项）、档案/撤销/问卷/日记/成长各面板；独立版 renderer 已全部挂上
- 形象两条路线均可生成并「设为主形象」：星露谷像素小人（素材 CC0）、拼豆（MARD 221 色卡）；0.1.9 起 `.iki` 可动立绘形态整条移除
- 核心卖点只呈现不驱动：每日亲密度快照折线、里程碑（首次聊天/首次主动/30 天/记忆破百）、右键主动回放；这些数值不进模型 prompt
- 独立版与插件版双形态，均已真机启动验证；dmg 打到 0.1.4

### 还没做

| 缺口 | 影响 | 备注 |
|---|---|---|
| Q 版化 | 像素小人已是 2–3 头身，但拼豆图纸是等比例格子，不做角色化 | 纯美术问题，需外部素材或重画 |
| 多模型 | 只验过 DeepSeek；用户已决定暂不做 | `baseURL`/`model` 可配但未验其它家 |

### 心里没底的地方

`sources.js` 的 `FIELD_TRUST` 表（哪个字段该信哪个来源）**没有实证支撑，权重都是估的**。这套机制合不合理，只有真用一段时间才知道。
