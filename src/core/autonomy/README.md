# `src/core/autonomy/` —— 自主行为内核

> 没人理它的时候，桌宠自己也会动。
>
> 移植自 [`lizhuangCoding/dsh-chicken-pet`](https://github.com/lizhuangCoding/dsh-chicken-pet)
> 的 `src/client/brain.ts`（MIT，Copyright (c) 2026 dsh-chicken-pet contributors）。
> 版权声明保留在 `brain.js` 的文件头里。

## 一、职责边界（先读这一节）

**这个引擎只决定「演哪个动作、演多久、什么时候换」。**

它**不**做这些事：

| 不做 | 谁做 |
|---|---|
| 画画（像素帧、眨眼色块） | 前端渲染器（`client.js` 的 `PixelPet` / `PixelSprite`，像素小人一种形态） |
| 说话（气泡文案） | 本项目的主动性内核 `src/core/proactive.js`（四道闸门：免打扰 / 冷却 / 习惯化 / 困意） |
| 记忆 | `src/core/memory.js` / `reminisce.js` |
| 情绪数值与漂移 | 服务端 `src/core/emotion.js` |
| 屏幕坐标、拖动窗口、走路位移 | 前端 |
| 决定"该不该开口" | `src/core/proactive.js` |

引擎只做一件事，并且把这件事做得**可测**：

```
触发器  ──▶  [ AutonomyBrain ]  ──▶  快照（演什么、演多久、朝哪边）
```

它不碰 DOM、不碰网络、不读全局状态。**时间**通过注入的 `Clock`，
**随机**通过注入的 `random: () => number`，所以整个引擎可以在 Node 里
用假时钟跑完，不需要浏览器、不需要服务端。

## 二、行为池与权重

权重是「**主动但不烦人**」的量化表达。完整的理由写在 `brain.js` 的
`IDLE_POOL` 注释里，这里只给表：

| action | weight | loops | 初始 available | 含义 |
|---|---:|---:|---|---|
| `idle` | 30 | 1 | ✅ | 站着不动（`idle_down` 帧） |
| `look` | 12 | 1 | ✅ | 环顾四周（`idle` 变体） |
| `wave` | 8 | 1 | ❌ | 挥手（姿势库待落地） |
| `walk` | 8 | 2 | ✅ | 走两步（`walk_down` 帧） |
| `point` | 5 | 1 | ❌ | 指向某处（姿势库待落地） |
| `sleep` | 4 | 2 | ❌ | 睡着（姿势库待落地） |
| `cheer` | 3 | 1 | ❌ | 欢呼（姿势库待落地） |
| `tired` | 3 | 1 | ❌ | 犯困（姿势库待落地） |
| `sit` | 2 | 2 | ❌ | 坐下（姿势库待落地） |
| `hurt` | 1 | 1 | ✅ | 委屈（`hurt_down` 帧） |

`attack`（`attack_down` 帧）**不在空闲池里** —— 它是被点时的反应动作，
桌宠不会自己打自己。

### `liveliness` 是权重的缩放因子，不是另一次抛硬币

```
idle 权重  = weight + (1 - liveliness) * 200      // 保底：liveliness=0 → 独占
其它权重    = weight * 2 * liveliness              // liveliness=0 → 全部归零
```

上游写的是 `0.15 + liveliness * 1.85`。那个 `0.15` 常数在 0 处不归零，
于是上游在 `liveliness=0` 时**仍然可能掷出动作**，和它自己注释里
"liveliness 为 0 时纯站立"说的不是一回事 —— 这是上游的 bug，本地化修掉了。

### `available: false` = 跳过并重掷

暂时演不了的行为不参与掷骰。在分布上，"跳过并重掷"与"在可用子池里掷
一次"完全等价；选后者是因为它**只消耗一次随机数** —— 随机数的消耗量不随
池子可用性变化，测试里的确定性序列才不会因为"这次多了几个姿势没落地"
而整体错位。

姿势库落地之后，接线方调 `brain.setAvailable('wave', true)` 即可放出来，
不用改引擎、不用改池子。

## 三、接入说明（给客户端接线方）

### 3.1 构造

```js
import { AutonomyBrain } from './src/core/autonomy/index.js'

const brain = new AutonomyBrain(
  {
    idleMinMs: 12000,      // 两次掷骰的最短间隔
    idleMaxMs: 45000,      // 两次掷骰的最长间隔（总间隔恒落在这个窗口里）
    liveliness: 0.55,      // 0 = 纯站立；1 = 动作占比最大
    celebrateMs: 2200,     // 「回答完成」庆祝持续多久
    reactMs: 1600,         // 一次性反应（被点 / 情绪变化）持续多久
    moodDebounceMs: 30000, // 情绪反应的最小间隔（防抖）
    answerDebounceMs: 6000,// 两次「回答完成」之间的最小间隔
  },
  // clock 可省略（默认系统时钟）；测试里传假时钟
  undefined,
  // random 可省略（默认 Math.random）；测试里传固定序列
  undefined,
)
```

### 3.2 订阅快照

```js
const off = brain.subscribe((snap) => {
  // snap = {
  //   mode:       'idle' | 'reacting' | 'celebrating' | 'busy' | 'waiting',
  //   action:     'idle' | 'walk' | 'look' | 'wave' | 'point' | 'cheer'
  //               | 'sleep' | 'tired' | 'hurt' | 'attack' | 'sit',
  //   text:       string,        // 气泡文案；引擎自己永远是空串
  //   revision:   number,        // 每次动作变化 +1（用它判断要不要重画）
  //   mood:       string,        // 最近一次收到的情绪
  //   behaviour:  string | null, // 最近一次掷骰命中的行为
  //   loops:      number,        // 这个动作要演几遍
  //   durationMs: number,        // 这个动作预计持续多久（可用来排下一步）
  //   facing:     'left' | 'right', // 走动的朝向（每次抽到 walk 翻一次）
  // }
  applyToPet(snap)
})
```

### 3.3 喂触发器

```js
// 1) 被点一下
brain.dispatch({ kind: 'poked' })

// 2) 情绪变了（来自 GET /deskpet/status 的 emotion.mood）
//    mood ∈ neutral | happy | excited | down | tired | hurt
brain.dispatch({ kind: 'mood-changed', mood: status.emotion.mood })

// 3) agent 回答完一步
brain.dispatch({ kind: 'answer-finished' })

// 4) agent 的实时状态（本轮只留接口；接线需要 watchSessions）
brain.dispatch({ kind: 'agent-state', running: true, toolsInFlight: 2, waiting: false })

// 5) 手动掷骰（一般不用；引擎自己会掷）
brain.dispatch({ kind: 'idle-roll' })
```

触发器可以带一个可选的 `text`，是**已经想好的**气泡文案。引擎不会自己
编台词 —— 台词归主动性内核管。

### 3.4 动作 → 渲染

现在只有像素小人一种形态：渲染层（`client.js` 的 `PixelSprite`）先试
`<action>_down` 帧组，再试 `<action>` 本身；没有对应帧就安静回落到
`idle_down`（见 `pickPixelClip`），不会画成空气。

| action | 像素小人（帧组） |
|---|---|
| `idle` | `idle_down`（默认兜底） |
| `walk` | `walk_down` |
| `look` | `idle_down` 变体（无变体就播 `idle_down`） |
| `wave` | 暂无帧 → 回落 `idle_down` |
| `point` | 暂无帧 → 回落 `idle_down` |
| `cheer` | 暂无帧 → 回落 `idle_down` |
| `sleep` | 暂无帧 → 回落 `idle_down` |
| `tired` | 暂无帧 → 回落 `idle_down` |
| `hurt` | `hurt_down` |
| `attack` | `attack_down` |
| `sit` | 暂无帧 → 回落 `idle_down` |

`look` 用 idle 变体实现：客户端如果不支持变体，直接播 `idle_down` 即可
（引擎不关心，它只给一个动作名）。

**渲染层一律读 `snapshot.action`，不要从 `snapshot.mode` 反推动作。**
`mode` 说的是"桌宠现在处于什么处境"，`action` 才是"这一帧该演什么"。

### 3.5 演不了的动作会退化成 `idle`

反应类动作（被点 → `attack`、情绪 → `wave`/`cheer`/`sit`/`tired`、
回答完成 → `cheer`）如果当前 `available: false`，引擎**退化成 `idle`**：
它不会演一个渲染层接不住的姿势，`mode` 仍然会切到 `reacting` /
`celebrating`，所以接线方能看出"这里发生过一次反应"。

这也是为什么姿势库落地之后只要调 `setAvailable()`，庆祝与情绪反应会
自动亮起来，而不需要改引擎。

### 3.6 生命周期

```js
brain.pause()      // 桌宠被隐藏时：挂起调度，不丢状态
brain.resume()     // 回到桌面
brain.dispose()     // 卸载：清掉全部定时器与订阅者
```

`dispose()` 之后不会有任何回调残留（测试里断言假时钟 pending 数为 0）。

## 四、测试

```bash
node test/autonomy.test.mjs
```

假时钟 + 固定随机序列，覆盖：掷骰间隔落在配置窗口内、`pickWeighted`
的边界分布、空池 / 全 0 权重、`liveliness=0` 纯站立、`liveliness=1` 时
idle 占比明显下降、不可用行为被跳过、被点后自动回到 idle、`dispose()`
后无残留定时器、同序列同时钟 → 完全相同的行为序列。

```bash
node test/capabilities.test.mjs
```

## 五、能力对齐层（`capabilities.js`）

### 5.1 为什么要有这一层

四个模块并行开发，各自会产出"动作名"，而且**两边对不上是常态**：

| 模块 | 产出 |
|---|---|
| `brain.js`（本目录） | 决定"现在想做什么" → `idle/look/wave/walk/point/cheer/sleep/tired/sit/hurt/attack` |
| `src/core/motion/` | 姿势库（姿势名，含 `run`） |
| `src/core/expression/` | 表情与口型 |
| 像素帧表 | `idle_down` / `walk_down` / `attack_down` / `hurt_down` |

brain 抽到的动作名，渲染层未必有帧可播。以前这件事靠人手维护一张清单
（`brain.setAvailable('wave', true)`），清单会过期 —— 姿势库落地了没人改、
帧被删了没人改 —— 于是桌宠要么抽到没帧可播的动作（画成空气），要么明明
有帧却一直不敢动。

`capabilities.js` 把这件事变成**运行时自动对齐**：接线方把"渲染层实际
有什么"读出来传进来，这一层负责算出"哪个动作能演、哪个演不了、演不了
的降级成什么"，并把结论写进 brain。

### 5.2 定位与边界

* **纯逻辑、零依赖**：不 import `motion/` / `expression/` / `roam/`（那些
  接口还没定），只 import 同目录的 `brain.js`（拿 `ACTIONS` 和
  `MOOD_ACTION` 这两个常量）。没有随机、没有时间依赖，同样的输入必然给出
  同样的输出。
* **不画、不说**：和 `brain.js` 一样，它只回答"能不能演 / 降级成什么"。
* **降级目标只有一个：`idle`。** 不做"wave → look → idle"这种链式降级 ——
  链式降级要求每一级语义相近，猜错就是演一个语义不对的姿势，比站着更糟。
  `idle` 永远有帧（`idle_down`），站着永远安全。
* **名字归一化**：像素帧表的 `idle_down`、`walk_down_left` 这类
  "动作_朝向"名字会被剥成 `idle`、`walk`；`run` 视为能顶替 `walk`
  （动作名不变，用哪套姿势由渲染层决定）。

### 5.3 API

```js
import {
  sync,               // (brain, capabilities) → 同步结论到引擎
  resolveAction,      // (action, capabilities) → { action, requested, supported, reason, detail }
  resolveAll,         // (capabilities)        → 每个 brain action 的结论
  availableActions,   // (capabilities)        → 能演的动作名
  unavailableActions, // (capabilities)        → 该被关掉的动作名
  resolveMoodAction,  // (mood, capabilities)  → { mood, action, ... }
  moodActionMap,      // (capabilities)        → { neutral: 'idle', ... }
  capabilityReport,   // (capabilities)        → 人类能读的缺失报告
  normalizeName,      // (name)                → 'idle_down' → 'idle'
  normalizeCapabilities, // (capabilities)     → 归一化后的清单
  resolveCapability,  // (kind, name, caps)    → 表情 / 口型
  resolveExpression,  // (name, capabilities)
  resolveViseme,      // (name, capabilities)
  DEFAULT_ACTION,     // 'idle'
  ACTION_ALIASES,     // { run: 'walk', jog: 'walk' }
} from './src/core/autonomy/capabilities.js'
```

能力清单的形状：

```js
const capabilities = {
  actions: ['idle', 'walk', 'attack', 'hurt'],   // 渲染层能播的动作
  expressions: ['neutral', 'happy'],             // 可用的表情
  visemes: ['closed', 'open'],                   // 可用的口型
}
```

`sync()` 的返回值：

```js
{
  actions:     { idle: { action, requested, supported, reason, detail }, ... },
  moodActions: { neutral: 'idle', happy: 'idle', ... },  // 修正后的 mood → 动作
  enabled:     ['idle', 'walk'],   // 能演的
  disabled:    ['look', 'wave', ...],  // 该关掉的
  changed:     ['wave'],           // 这次真的改动了可用性的（幂等时为空）
  brainActions:['idle', 'walk'],   // 同步之后 brain 自己报的可用集合
}
```

### 5.4 接线方应该在什么时候调用 `sync()`

| 时机 | 为什么 |
|---|---|
| **客户端启动、渲染层准备好之后**（拿到帧表 / 姿势库之后） | 这是最重要的一次：把"实际有什么"第一次对齐给引擎 |
| **姿势库 / 帧表热更新时** | 新的帧上线、旧的帧下线，可用集合变了 |
| **用户换一套像素小人素材 / 配色时** | 换一套素材 = 换一套能力（形态只有像素小人一种） |

```js
import { sync } from './src/core/autonomy/capabilities.js'

// 启动时
const capabilities = {
  actions: readRenderableActions(),     // 从渲染层实际导出读出来
  expressions: readExpressions(),
  visemes: readVisemes(),
}
const report = sync(brain, capabilities)
console.log('可用动作：', report.enabled, '缺失：', report.disabled)
```

**不调用也不会坏**：`brain` 内部本来就会把演不了的动作退化成 `idle`，
桌宠不会卡死。但那样一来引擎仍然会**抽到**那些动作（抽中就退化成 idle），
浪费一次动作切换、观感上像是"卡了一下"。`sync()` 之后引擎直接不抽它们。

`sync()` 是**幂等**的：同一份清单连着调两次，第二次 `changed` 为空，
不会打断正在播的动画。

### 5.5 与 brain 的衔接

```
能力清单 ──▶ capabilities.js ──sync()──▶ brain.setAvailable(action, bool)
                    │
                    └──▶ resolveAction / moodActionMap ──▶ 接线方自己判断
```

* brain 侧的开关是 `setAvailable(action, available)`；`idle` 永远可演，
  设置会被忽略。
* **不在空闲池里的动作（`attack`）默认是"能演"的**（它是被点时的反应），
  所以 `sync()` 会显式把清单里没有的动作全部关掉 —— 漏掉这一步就会去演
  一帧不存在的攻击。
* brain 内部也会做同样的降级（`resolveAction()` 找不到帧就回落到 `idle`），
  所以 `moodActionMap()` 和引擎不会打架；它是给接线方**提前**问一句用的
  （比如想知道这次情绪变化到底演了什么）。

## 六、能力清单的来源（`manifest.js`）

`capabilities.js` 负责"演不了怎么办"，但**清单本身由谁定义**是另一件事：
以前靠手写 `actions` 数组，加一组像素帧或补一个姿势就过期。`manifest.js`
是这份清单的**权威来源** —— 它把渲染层真实存在的东西读出来，而不是猜。

### 6.1 如实收集，不凭空加

清单 = 像素帧表能播的动作 ∪ motion 姿势库里的姿势名（两者经
`normalizeName` 剥掉 `_down` / `_up` / `_left` / `_right` 等方向后缀后去重、
排序）。渲染层没有的东西，清单里就不该有；帧表里"有键但 `frames` 为空"
的条目不算能演，会被剔除。

### 6.2 别名交给运行时，不混进清单

`run` 是姿势库里的真名，清单里就写 `run`，不会因为 `ACTION_ALIASES` 里有
`run → walk` 就替它改成 `walk`。别名是**运行时**的事，由
`capabilities.resolveAction` 负责降级（"想演 walk、渲染层只有 run？那就演
run；都没有就回落 idle"）。清单保持渲染层的真名，排查问题时看到的才是真相。

### 6.3 API

```js
import {
  buildCapabilities,          // ({ clips, motionActions, expressions, visemes }) → 清单
  capabilitiesFromPixelClips, // (clips) → 只有像素帧表时的快捷版
  readRenderableActions,      // (input) → 当前渲染层能演的动作名（归一化/去重/排序）
  describeCapabilities,       // (caps) → 一行人类可读摘要，给日志/文档用
} from './src/core/autonomy/index.js'
```

`buildCapabilities()` 返回 `{ actions, expressions, visemes }`，三个数组恒非
`null`。把结果交给 `capabilities.sync(brain, caps)` 即可对齐到引擎（见第五节）。
零 DOM、零随机、零时间、零依赖：同一份输入永远得到同一份输出。

