# 隔离红线 —— 分发前必读

> 本文档给「要把桌宠做成应用分发给别人」的人看。
> 一句话红线：**桌宠不能改用户的助手。**
>
> 这不是原则宣示，是一条可以自动检查的断言：`node test/isolation-audit.mjs`
> （33 条断言，覆盖静态扫描 + 真实运行时行为）。

---

## 0. 一次真实事故：为什么有这份文档

2026-11-23，本机 DSH profile 里的桌宠插件（`dsh-deskpet`）把用户**所有**助手对话污染成了桌宠语气。

**机制**（运行时实测，非推测）：

1. 插件装在 profile **根层**，`apply()` 里调用 `ctx.systemPrompt.section(...)` 注册了三段人格：
   `deskpet-identity`（"你是 小桌宠，住在用户电脑桌面上的一个存在…"）、`deskpet-feel`、`deskpet-state`。
2. 宿主契约原文：*"Register an ordered prompt section **in the calling context's scope**"*。
   插件跑在根层 → 注册出来的是**全局段** → 这个 profile 下**每个会话、每个 agent、每个子代理**都吃到。
3. 同理，9 个 `deskpet_*` 工具是全局注册的，每个请求都随 tools 数组下发（约 1.5–2.5k tokens/请求）。

**证据**（会话转录 `~/.dsh/sessions/**/session.v4.jsonl.zstd`，事件类型 `system/message` 记录实际 system prompt、`request/header` 记录实际请求体）：

| 时间 | `request/header` 里的 deskpet 工具数 | `system/message` 里的人格段 |
| --- | --- | --- |
| 修复前（≤ 11-23 22:11） | 9 | 有 |
| 修复后（≥ 11-23 22:29:44） | **0** | **无** |

**影响**：助手回答变短、变口语、跳步骤（identity 段与助手人格正面冲突）；每轮被迫多一次工具调用（feel 段）；每请求多 1.5–2.5k tokens（9 份工具 schema）；`deskpet-state` 每轮重渲染还会打穿 prompt cache。

> 教训：污染不是"某个开关没关"，是**注册位置**决定的。全局注册 = 全局生效。
> 所以分发前必须先回答一个问题：**这个东西运行在谁的上下文里？**

---

## 1. 两种形态，隔离强度完全不同

| | **DSH 插件形态** | **独立应用形态**（本次要分发的） |
| --- | --- | --- |
| 宿主 prompt 组装面 | 有（`ctx.systemPrompt.section` 注册全局段） | **没有**（`section()` 只存进 Map，见 §2） |
| 工具下发 | 有（`ctx.tools.register` → 全局可见） | **没有**（`register()` 只存进 Map） |
| 能读你的对话吗 | 能（`ctx.on('session/event')`） | **不能**（无会话面，且启动时关掉用户路径读取） |
| 能写你的会话吗 | 不能（只读事件，不写） | 不能 |
| 出网目的地 | DSH 的模型通道 | **用户自己填的 baseURL**（默认 `https://api.deepseek.com`） |
| 凭据在哪 | DSH 托管 | `~/.deskpet/config.json`（0600） |
| 监听地址 | DSH 的 webServer | **只监听回环**（`127.0.0.1`） |
| 隔离手段 | 三个开关（默认全关） | **结构上就没有那条路** |

分发时给别人的是右列。左列只用于"本机自己用着玩"。

---

## 2. 独立应用形态：为什么**物理上**不可能污染别人

不是"我们记得关掉"，是**根本没有那条路**。四条结构性论证：

### 2.1 没有 prompt 组装面

`standalone/runtime/ctx.js` 复刻了一个最小 DSH ctx，其中：

```js
systemPrompt: {
  section(def) {
    sections.set(def?.name, def)   // 只存进 Map，没有第二个消费者
    return () => sections.delete(def?.name)
  },
},
tools: {
  register(def) {
    toolsMap.set(def?.name, def)   // 同上
    return () => toolsMap.delete(def?.name)
  },
},
```

对照真宿主：`ctx.systemPrompt.section()` 会在请求组装期把段文本拼进 system prompt；
独立版这段代码**没有任何 assemble 环节**，注册进去的东西没有出口。

**动态证据**（审计脚本 C6）：独立版跑完一整轮 `POST /deskpet/say` 对话后，
对三段人格的 `text()` 函数的求值次数 = **0**。人格被登记了，但从未被求值 → 从未进入任何请求。

### 2.2 不写、不读你的助手数据

- 独立版 ctx 的 `sessions` 是空对象 `{}`；共享内核里也**没有任何** `ctx.sessions.*` 写调用（审计 B3）。
- 独立版启动时关掉"用户自定义文件路径"读取：
  `standalone/electron/runtime-host.mjs:219` → `apply(ctx, {}, { allowUserFilePaths: false })`。
  这条让"读 `~/.dsh` 下用户指定的档案/形象文件"这条路在分发形态里根本不存在
  （`index.js:468`、`index.js:1530` 两处读取都被这个闸挡住）。
- 独立版目录里**零**处引用 `.dsh` / `session.v4` / `DSH_HOME`（审计 A4）。

### 2.3 唯一的出网是用户自己填的 baseURL

`standalone/runtime/llm.js` 是全仓唯一发起外部请求的地方：

```js
fetch(`${baseURL}/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
  body: JSON.stringify({ model, messages, stream: true, max_tokens, ... }),
})
```

`baseURL` 来自用户自己的配置。代码里写死的地址只有 `https://api.deepseek.com`（默认值）与回环地址。
独立版目录里**没有**任何第三方统计/追踪域名（审计 A2、A3）。

### 2.4 键只在两个地方

`~/.deskpet/config.json`（0600，`standalone/runtime/config.js`）与
`Authorization: Bearer …` 请求头。不会出现在 URL、请求体、HTTP 响应、日志或静态资源里（审计 C7、C9）。

---

## 3. 三条红线（分发版必须守住）

### 红线一 · 凭据不出本机

**为什么**：这个文件里有 API key，而且 `/deskpet/config` 能读 key 的存在、改 baseURL。
一旦服务监听全网卡，同网段的人就能来打这个端口。

**怎么做**：

- `host` 只允许回环白名单（`127.0.0.1` / `localhost` / `::1`），**不是自由字符串**：
  `standalone/runtime/config.js:51` `LOOPBACK_HOSTS` + `:54` `coerceHost()`。
  读配置（`:95`）和写配置（`:149` `case 'host'`）**两处都守** —— 前者防手改 `config.json`，后者防前端 POST。
- HTTP 层只监听回环；`/deskpet/config` 四道闸（`standalone/runtime/config-route.js`）：
  ① Host 必须是回环（防 DNS rebinding）② Origin 必须是本机 ③ 必须 `application/json` ④ 响应只回 `{hasKey, baseURL, model}`。
- CORS 分档：静态资源 `*`（公开代码），`/deskpet/*` 只回显本机 Origin，响应带 `Vary: Origin`。

**审计**：A5、C4、C7、C8、C8b。

### 红线二 · 不读写用户的助手数据

**为什么**：用户的对话与设置在 `~/.dsh`。桌宠读它就是"偷看别人的对话"，写它就是"改别人的助手"。

**怎么做**：见 §2.2；插件形态另见 §4 的 `watchSessions` 闸。

**审计**：A4、B1、B2、B3、B5。

### 红线三 · 只往用户自己指定的端点发请求

**为什么**：key 只能发给用户自己信任的那个端点。

**怎么做**：`baseURL` 是用户显式配置项（可以指向中转/自建），代码里**不硬编码**任何第三方地址；
独立版目录里外部主机只允许回环与 `api.deepseek.com`；测试用的假域名（`example.test` / `evil.example.com`）
只允许出现在 `*test*` / `mock*` 文件里。

**审计**：A2、A6、C9、C9b、C9c、C9d。

---

## 4. DSH 插件形态：三道闸

插件形态**有**污染面（它在真宿主里跑），所以用三个开关把影响面钉死。三个都在设置页的「隔离」组里，**默认全关**：

| 开关 | 默认 | 管什么 | 打开意味着 |
| --- | --- | --- | --- |
| `injectPersona` | `false` | 人格段 `deskpet-identity` / `deskpet-state`（`index.js:734`、`:751`） | 你的助手会变成桌宠语气；profile 根层插件 = 全局段 = 每个会话、每个子代理都吃到 |
| `exposeTools` | `false` | 9 个 `deskpet_*` 工具的 `when` 闸（`index.js:2264`）+ `deskpet-feel` 段（`:743`） | 每个请求多带 9 份工具 schema（约 1.5–2.5k tokens），且它能在你的对话里调自己的记忆接口 |
| `watchSessions` | `false` | 旁观你的 DSH 会话并记事（`index.js:789`） | 桌宠开始读你普通会话里的消息 |

**关键设计：关掉这些，桌宠一点没变。**

桌宠自己的对话链路是独立的一条：浮层输入框 → `POST /deskpet/say` → `reply()` → `generateReply()`，
**它自己拼 prompt、自己发 `llm.stream`，完全不经过宿主的 `systemPrompt`**。
所以关掉三道闸之后：它照样说话、照样记事、照样写日记、照样主动冒泡 —— 只是不再改你的助手。

**为什么用"返回空串"而不是"不注册"**：`injectPersona` / `exposeTools` 是 `volatile` 字段，
用户在设置页改完不重启插件就要生效。注册表是装配期决定的，而段文本函数是每轮求值的 ——
所以"注册着，但按开关返回空串"才能热切换。
工具那边同理：`ToolRegistrationOptions.when` 是每步求值的开关，而"注册/不注册"做不到热切换。

**怎么验证它真的没污染**（不要只看开关状态）：

1. `node test/isolation-audit.mjs` —— D 段断言默认三段皆空串、9 个工具 `when()` 全为 false。
2. `node test/smoke-isolation.mjs` —— 19 条断言覆盖开关的开关效果与"关污染 ≠ 关桌宠"。
3. **看真实请求**（最有说服力）：解压会话转录看 `request/header` 事件里的 tools 数组，
   以及 `system/message` 事件里的 system prompt。

```bash
# 会话转录是 zstd 压缩的 JSONL，一行一个事件
unzstd -dc ~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd \
  | python3 -c '
import sys, json
for line in sys.stdin:
    e = json.loads(line)
    if e.get("type") == "request/header":
        names = [t["function"]["name"] for t in e.get("body", {}).get("tools", [])]
        print(e.get("time"), "deskpet 工具数 =", sum(1 for n in names if n.startswith("deskpet_")))
'
```

> 注意：`grep "住在用户电脑桌面上的一个存在"` 命中**不等于**污染正在发生 ——
> 那句话也会出现在 assistant 复述、tool/result 源码引用、历史摘要里。要看事件的**类型和时间**。

---

## 5. 分发前自检清单

### 5.1 机器可跑

```bash
cd deskpet-kit
npm run test:all        # 单元 + 8 个冒烟 + UI + 隔离审计（33 条）
npm run test:audit      # 只跑隔离审计
cd standalone/electron && npm test && npm run test:renderer   # 独立版自测
```

### 5.2 人工确认

- [ ] 首次引导只问 API key / baseURL / model，**不**问任何 DSH 相关的东西
- [ ] `~/.deskpet/config.json` 权限是 `0600`
- [ ] 设置界面里没有"注入人格""暴露工具""旁观会话"这类会动到别处的开关
- [ ] 断网/杀进程后重启，应用仍能打开（配置与记忆都还在）
- [ ] 出包清单里**不含**：`index.js`（宿主装配层，独立版不需要）、`cordis.patch.yml`、`test/`、`research/`

### 5.3 改了什么就要重跑什么

| 改动的文件 | 至少重跑 |
| --- | --- |
| `standalone/runtime/config*.js`、`server.js` | `test:audit` + `standalone/runtime/config-self-test.mjs` |
| `standalone/runtime/ctx.js`、`llm.js` | `test:audit` + `standalone/runtime/self-test.mjs` |
| `standalone/electron/*` | `test:audit` + `standalone/electron/npm test` |
| `index.js`（人格/工具/事件相关） | `test:all`（尤其 `test/smoke-isolation.mjs`） |
| `src/core/config.js` | `test:all` |

---

## 6. 将来做「桌宠专属 agent scope」时的边界（Phase 2）

插件形态现在靠开关隔离；更彻底的做法是让桌宠**拥有自己的会话**（宿主支持 scope）：

- 宿主契约：`systemPrompt.section()` 注册在**调用上下文的 scope** 内，**同名 scoped section 会遮蔽全局段**；
  `tools.register()` 同理（scoped tools shadow globals）；`agents.create({ setup })` 里的
  `AgentSetup = (agentCtx, agent) => …` 是拿到 agent 专属 ctx 的入口；`agent.inject()` 用于 per-agent context。
- **必须守住**：注册必须发生在**桌宠 agent 的 scope 内**，不能发生在 profile 根层。
  根层注册 = 全局段 = 今天这场事故的重演，与有没有开关无关。
- 配套：桌宠的 9 个工具要注册在同一个 agent scope 内，否则会出现"段被遮蔽了、工具还全局可见"的半截状态。
- 验收方式不变：看真实请求的 `request/header` 与 `system/message`，不看开关状态。

---

## 7. 一句话记住

**分发版：桌宠只在自己的进程里、只在自己的端口上、只对着用户自己填的 API 端点说话。**
插件版：桌宠的三个开关默认全关，打开它们之前先想清楚"这段人格会进谁的对话"。
