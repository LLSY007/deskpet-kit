// deskpet —— DSH 宿主半边：把三个内核接到真实的 DeepSeek Harness 上。
//
// 这个文件是**接线图**，不是玩具示例。每一处接线都对应我在调研里实测过的
// DSH 服务面（cordis_inspect 查过的方法签名），并在注释里标了它的出处/理由。
// 三个内核（emotion / proactive / memory / persona）本身零依赖、可独立测试，
// 换掉 DSH 也不影响它们。
//
// 关键设计约束（全部有代价昂贵的理由）：
//
// 1. **任何一段装配失败都只能丢那一个功能，不能让插件整个不激活。**
//    yanzwzz/dsh-whale-girl-pet 的实战教训：DSH 0.1.7 三处破坏性变更
//    （settings.register 删除、jobs.onJobDone 删除、shell.run→execute），
//    老代码在 apply() 里抛 TypeError → DSH 判定 entry "did not activate" →
//    桌宠从界面上完全消失，用户只看到"它不见了"。所以这里每一段都包 safe()。
//
// 2. **持久化走 ctx.storageDomain，不自己写文件。**
//    自写 JSON 会在多会话并发时互相覆盖，且拿不到版本迁移与损坏备份。
//
// 3. **调模型走 ctx.llm，不自己拼 HTTP。**
//    自己拼会复制鉴权、重试、计费、代理四处逻辑，并绕开用户的用量统计。
//
// 4. **webServer 路由第一行必须过 connection.requestRejection。**
//    否则任何网页都能通过 DNS rebinding 打到本机这个端口。
//
// 5. **注入人格用 systemPrompt.section，且静态段逐字不变**（吃满 prompt cache）。

import Schema from '@deepseek-ai/schemastery'

import { createEmotionState, tick, observe, catchUp, describe, moodKey, snapshot } from './src/core/emotion.js'
import { createProactive, evaluate, confirmSpeak, classifyUserState, USER_STATE, DECISION } from './src/core/proactive.js'
import {
  createMemory, encode, correctRecord, removeRecord, recall, rehearse, buildEvidence, consolidate,
  serialize, deserialize, scopeKeyOf, weightOf,
} from './src/core/memory.js'
import { identityText, stateText, FEEL_CHARTER, ORDER, FEEL_TOOL_SCHEMA, observationsFromFeel } from './src/core/persona.js'
import { MODEL_SOURCE, candidates, normalizeModelRef, labelOf, tryEach, reasoningOffFor } from './src/core/model.js'
import {
  emptyProfile, renderProfile, validateProfile, profileToMarkdown, profileFromMarkdown, slugify,
} from './src/core/profile.js'
import { QUESTIONS, nextQuestion, applyDeterministic, extractInstruction, mergeExtraction, completeness } from './src/core/intake.js'
import { parseChatLog, splitBySender, voiceStats, pickSamples, findCatchphrases, rhythmStats } from './src/core/parsers.js'
import {
  INTERVIEW_QUESTIONS, nextInterviewQuestion, coverage, applyInterview, applyWitness,
  renderInterviewForm, parseInterviewReply, consentFromSubmission, sharingPolicy, WITNESS_QUESTIONS,
} from './src/core/interview.js'
import {
  ORIGIN, STATE as CLAIM_STATE, makeClaim, pushClaim, pendingClaims, findClaim,
  dropClaim, confirmClaim, describeClaim,
} from './src/core/provenance.js'
import {
  INTENT, TRIGGER, createReminisce, detectOpenLoop, rememberLoop, closeLoop,
  pickMemory, markSaid, renderMemory, pendingCount,
  serialize as serializeMemories, deserialize as deserializeMemories,
} from './src/core/reminisce.js'
import {
  resolveClaims, claimsFromChatlog, claimsFromIntake, claimsFromInterview, claimsFromWitness,
  applyDecided, applyDecidedTrusted, materialRecord, detectMaterialKind, SOURCE, MATERIAL, labelOfSource,
} from './src/core/sources.js'
import {
  createCuriosity, pickQuestion, renderAsk, markAsked, captureAnswer, expirePending,
  progress as curiosityProgress, deserialize as curiosityFrom, serialize as curiosityTo, QUESTIONS as ASK_QUESTIONS,
} from './src/core/curiosity.js'
import {
  createCommitments, add as addCommitment, complete as completeCommitment, drop as dropCommitment,
  open as openCommitments, pickDue, renderDue, markNudged, renderOpen as renderOpenCommitments,
  dueSoon as dueSoonCommitments,
  EXTRACT_INSTRUCTION, parseExtracted, deserialize as commitFrom, serialize as commitTo,
} from './src/core/commitments.js'
import {
  createSlots, listSlots, upsertSlot, renderIndex as renderSlotIndex, findSlots, readSlot,
  deserialize as slotsFrom, serialize as slotsTo, DOMAINS, DOMAIN_TITLE, validateSlot,
} from './src/core/slots.js'
import {
  journalInstruction, weekdayOf, isEmptyDay, emptyDayJournal, parseJournal,
  validateJournal, journalToMarkdown, renderRecent as renderRecentJournals, statsOf,
  deserialize as diaryFrom, serialize as diaryTo,
} from './src/core/diary.js'
import {
  resolveConfig, flattenConfig, settingsView, coercePatch, configValue,
  readSettings, writeSettings, SETTINGS_NAMESPACE,
} from './src/core/config.js'
import { createContext, pushContext, renderContext, serializeContext, deserializeContext } from './src/core/context.js'
import { decodePng } from './src/core/png.js'
import { encodePng } from './src/core/png-encode.js'
// A 接线：把表情内核经 HTTP 暴露给前端；把策划过的 CC0 音效以字节流供前端 <audio> 用。
// 全部走纯内核函数（零 DOM），Node 侧可直接调用。
import { composeOverlay, textToVisemes, mixVisemes } from './src/core/expression/index.js'
// visemesAt 只从 visemes.js 导出，expression/index.js 的出口里没有它。
import { visemesAt } from './src/core/expression/visemes.js'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { assembleCharacter, assembleClips } from './src/core/portrait.js'
import {
  quantize, renderBeads, parseBlueprint, MARD221, beadStats, TRANSPARENT, mergeSimilar, removeStray,
} from './src/core/beads.js'
import { snapshotOf, pushSnapshot, computeMilestones, renderGrowth } from './src/core/growth.js'
// 自主行为内核：只决定"演哪个动作 / 演多久"，不画画、不写台词。
// 纯 ESM 零依赖，Node 侧可直接 import；这里只是把它接到真实服务信号上。
import { AutonomyBrain } from './src/core/autonomy/index.js'
import { sync as syncCapabilities, resolveAction } from './src/core/autonomy/capabilities.js'
import { buildCapabilities } from './src/core/autonomy/manifest.js'

export const name = 'deskpet'

// 只 inject 真正必需的三个：缺了它们插件没有意义。
// storageDomain / llm / agents 用 ctx.inject() 惰性挂载 —— 宿主版本没这个服务时
// 只是少一个功能，而不是整个插件不激活。
export const inject = ['tools', 'systemPrompt', 'sessions']

const ROUTE_PREFIX = '/deskpet'
const TICK_INTERVAL_MS = 5 * 60_000
const WHISPER_TIMEOUT_MS = 30_000
/** 日记 / 抽承诺这类要读完整输出的，给更长的上限。 */
const DIARY_TIMEOUT_MS = 60_000
const WHISPER_INSTRUCTION = '随便说一句日常碎碎念，一句就好，20 字以内。'

// ── A 接线：表情 / 音效 HTTP 端点的常量 ─────────────────────────────────
// 白名单即边界：任何用户输入都只能用来"选一个已知值"，绝不拼进路径。
const EXPRESSION_MOODS = new Set(['neutral', 'happy', 'excited', 'down', 'tired', 'hurt'])
// axes 是 emotion.js 的 11 条情绪轴；数值钳到 -2..2 交给内核再夹一次。
const EXPRESSION_AXES = new Set([
  'connection', 'pride', 'valence', 'arousal', 'immersion',
  'warmth', 'trust', 'longing', 'hurt', 'curiosity', 'fatigue',
])
// SFX 路由只认这 8 个键 → 文件名（相对 assets/audio/curated/）。
// 键 → 文件名是唯一映射，url 里的任何片段都不参与路径拼接。
const SFX_FILES = Object.freeze({
  click: 'click.ogg',
  coin: 'coin.wav',
  level: 'level.wav',
  hurt: 'hurt.wav',
  step: 'step.ogg',
  sleep: 'sleep.ogg',
  blip: 'blip.ogg',
  confirm: 'confirm.ogg',
})
const SFX_TYPES = Object.freeze({ '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' })
// C 档字体：GET /deskpet/font/<key> 只认这 6 个键 → 文件名（相对 assets/fonts/）。
// 键 → 文件名是唯一映射，url 里的任何片段都不参与路径拼接；详见 assets/fonts/MANIFEST.md。
const FONT_FILES = Object.freeze({
  fusion: 'fusion-pixel-12px-sc.woff2',
  zlabs: 'zlabs-pixel-12px-cn.woff2',
  zpix: 'zpix-12px.woff2', // ⚠️ 自定义授权：个人/教育免费，商用收费
  silkscreen: 'silkscreen-regular.ttf',
  pressstart: 'press-start-2p-regular.ttf',
  vt323: 'vt323-regular.ttf',
})
const FONT_TYPES = Object.freeze({ '.woff2': 'font/woff2', '.ttf': 'font/ttf' })
// 模块所在目录：音效 / 字体资源随插件一起发布，路径永远从模块位置解析，不看 cwd。
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const SFX_DIR = path.join(MODULE_DIR, 'assets', 'audio', 'curated')
const FONT_DIR = path.join(MODULE_DIR, 'assets', 'fonts')

export const Config = Schema.object({
  petName: Schema.string().default('小桌宠').description('桌宠的名字').extra('volatile', true),
  persona: Schema.string().default('').description('自定义人格描述，追加在默认人格之后').extra('volatile', true),
  enabled: Schema.boolean().default(true).description('总开关').extra('volatile', true),
  allowProactive: Schema.boolean().default(true).description('允许它主动开口（默认开，但四道闸门把关）').extra('volatile', true),
  enableWhisper: Schema.boolean().default(false).description('允许用模型生成碎碎念（默认关：多数用户不想要额外计费）').extra('volatile', true),
  enableTTS: Schema.boolean().default(false).description('把气泡文字读出来（用系统自带的语音合成，不花钱；默认关）').extra('volatile', true),

  // ── 模型来源 ──
  // follow = 跟着用户当前对话用的那个模型走（默认）。凭据由宿主自己解析，
  //          插件不存 key、不猜服务商。用户换模型，桌宠自动跟着换。
  modelSource: Schema.union([
    Schema.const(MODEL_SOURCE.FOLLOW).description('跟随当前对话（推荐）'),
    Schema.const(MODEL_SOURCE.CUSTOM).description('指定服务商与模型'),
    Schema.const(MODEL_SOURCE.LOCAL).description('不调模型，只用本地台词'),
  ]).default(MODEL_SOURCE.FOLLOW).description('桌宠说话用哪个模型').extra('volatile', true),
  customProvider: Schema.string().default('').description('modelSource=custom 时的服务商，留空则跟随当前对话').extra('volatile', true),
  customModel: Schema.string().default('').description('modelSource=custom 时的模型名，留空则跟随当前对话').extra('volatile', true),

  // ── 隔离：桌宠不许改你的助手 ──
  //
  // 人格注入、工具暴露和普通会话记忆默认关闭。插件在 profile 根层时需要隔离：
  // 插件装在 profile 根层时，systemPrompt.section 注册的是**全局**段。
  // 宿主契约原文（service=systemPrompt, method=section）：
  // "Register an ordered prompt section in the calling context's scope" ——
  // 而插件的 scope 就是宿主根，所以这个 profile 下**每个会话、每个 agent、
  // 每个子代理**都吃到这三段。助手人格因此被改成桌宠：写代码变短、变口语、
  // 跳步骤；tools 数组还每个请求多带 9 份 schema。
  //
  // 关键事实（决定了"关掉会不会伤到桌宠"）：桌宠自己的对话走的是
  // 浮层输入框 → POST /deskpet/say → reply() → generateReply()，
  // 插件自己发 llm.stream、自己把人格拼进 prompt（index.js:generateReply），
  // **完全不经过宿主的 systemPrompt**。所以关掉这两项，桌宠该有的表现一样有：
  // 还是会说话、会记事、会写日记、会主动冒泡——只是不再改你的助手。
  injectPersona: Schema.boolean().default(false).description(
    '把桌宠人格注入当前对话（默认关。打开后助手会变成桌宠语气，且这个 profile 下每个会话、每个子代理都吃到）',
  ).extra('volatile', true),
  exposeTools: Schema.boolean().default(false).description(
    '把桌宠的 9 个工具暴露给当前对话（默认关。打开后每个请求都要带 9 份工具 schema，约 1.5–2.5k tokens）',
  ).extra('volatile', true),
  watchSessions: Schema.boolean().default(false).description(
    '允许桌宠记住普通 DSH 会话中的用户消息。默认关闭，桌宠输入框里的消息照常记录。',
  ).extra('volatile', true),

  // ── 人物档案（特征记忆）──
  // 空 = 不启用数字分身，回落到通用的"小桌宠"人格。
  // 路径可以是绝对路径，也可以相对 $DSH_HOME。支持 .md / .json 两种格式。
  profilePath: Schema.string().default('').description('人物档案文件路径（.md 或 .json）。留空则用通用桌宠人格').extra('volatile', true),
  allowCuriosity: Schema.boolean().default(true).description(
    '允许它主动问你的事（每天最多两个问题，问过没答就降权，越熟才问越私密的事）',
  ).extra('volatile', true),
  allowCommitments: Schema.boolean().default(true).description(
    '记住你答应过的事，到时间了问一句（每件最多提三次，你提过之后它就不催了）',
  ).extra('volatile', true),
  allowDiary: Schema.boolean().default(true).description(
    '每天写一篇自己的日记（只有它自己看得见，不进对话）',
  ).extra('volatile', true),
  allowReminisce: Schema.boolean().default(true).description(
    '允许它自己想起以前的事并主动提起（你提过要做的事到点了会问一句，共同经历偶尔会聊起）',
  ).extra('volatile', true),
  profileConsent: Schema.string().default('unknown').description(
    '素材授权状态：self=自己记的 / granted=对方知情同意 / unknown=未确认。分享档案前必须确认',
  ).extra('volatile', true),

  // ── 外观（形象）──
  // 桌宠只有一种形态：星露谷像素小人。上传真人照片会生成像素小人素材，
  // 也可以直接调肤色/发色/衣服。旧的 .iki 可动立绘形态已在 0.1.9 移除。
  appearanceStyle: Schema.const('pixel').default('pixel').description('桌宠形态（当前只有像素小人）').extra('volatile', true),
  pixelSkin: Schema.string().default('#f2c994').description('像素小人肤色（十六进制）').extra('volatile', true),
  pixelHair: Schema.string().default('#6b4226').description('像素小人发色（十六进制）').extra('volatile', true),
  pixelCloth: Schema.string().default('#7cb82e').description('像素小人衣服颜色（十六进制）').extra('volatile', true),
})

/**
 * 软取宿主提供的可选服务。
 *
 * **不能直接读 `ctx.xxx`**：DSH 的 ctx 是严格 getter，读一个没写进 `inject` 的服务会
 * **抛异常**而不是返回 undefined。踩过这个坑的后果是——每一拍心跳都在同一处抛错，
 * 日志刷满而功能全死，且错误信息是 "xxx is not a function"，指向完全错误的方向。
 * （出处：PC2005-cloud/dsh-pet 的 host/plugin/setup.ts:124 注释，原文如此。）
 *
 * 测试里的 fake ctx 未必有 `get`，回落成属性读取即可。
 */
function optionalService(ctx, name) {
  const get = ctx?.get
  if (typeof get === 'function') return get.call(ctx, name, false)
  return ctx?.[name]
}

/** 每段装配各自兜住。抛异常只丢这一段，不连累插件激活。 */
function safe(label, fn, logger) {
  try {
    return fn()
  } catch (error) {
    logger?.warn?.(`[deskpet] ${label} 装配失败，该功能不可用：${error?.message ?? error}`)
    return undefined
  }
}

export function apply(ctx, config = {}, options = {}) {
  const allowUserFilePaths = options?.allowUserFilePaths !== false
  const persistAppearanceSettings = options?.persistAppearanceSettings === true
  /**
   * 配置一律过一遍 Config（schemastery schema）拿默认值。
   *
   * **不要在这里手写字面量默认值。** 踩过：这里原来列了 petName/enabled/... 几个字段，
   * 后来新加的 allowCuriosity / allowReminisce / allowCommitments / allowDiary
   * 全没进去，于是 cfg.allowCommitments 是 undefined，功能被静默关掉——
   * 不报错、不警告，就是那件事永远不发生，查起来毫无线索。
   *
   * 生产环境宿主会先套 schema 默认值，所以表面上不出事；
   * 但独立模式、测试、别人直接 apply(ctx, {}) 都会踩。
   * 让 schema 当唯一真相，加字段时不用记得改两处。
   *
   * 另外：声明了 `.extra('volatile', true)` 的字段在运行时是**带 get() 的引用对象**
   * （宿主用它做"改配置不重启"）。直接把它们当值校验会报类型错，所以要先摊平。
   * 摊平 → 校验 → 单项失败只丢那一个字段，全在 resolveConfig 里。
   */
  let cfg
  try {
    cfg = resolveConfig(Config, config)
  } catch (error) {
    // 配置不合法时不能整个插件不激活（DSH 会判定 entry 未装配，桌宠直接消失）。
    // 退回空配置继续跑，功能降级但人还在。
    ctx.logger?.warn?.(`[deskpet] 配置不合法，已退回默认值：${error?.message ?? error}`)
    cfg = Config({})
  }

  /**
   * 让 `cfg.x` 每次都读**当前**值，而不是 apply 那一刻的快照。
   *
   * 为什么需要：17 个字段都声明了 `.extra('volatile', true)`，宿主允许它们
   * 在**不重启插件**的情况下被改掉（用户在设置页改、或手改 cordis.patch.yml）。
   * 如果 cfg 是一次性快照，那些改动要等下次重启才生效——用户会以为设置没保存。
   *
   * 做法：把每个键换成 getter。有活的 volatile 引用就用它，没有就回落快照。
   * 这样 29 处 `cfg.xxx` 都不用改，语义还变成了"总是最新"。
   *
   * 注意 writable 保持 true：路由里保存成功后要 Object.assign(cfg, patch) 换掉快照值，
   * 那是"宿主没有 settings 服务"时唯一的更新路径。
   */
  /**
   * 本地覆盖层：给"保存了但没能写进配置文件"这种情况用。
   *
   * 必须单独一层，不能只是改 fallback —— 因为 config 里可能**已经有**值
   * （用户在 cordis.patch.yml 里配过 pet_name），那种情况下 getter 永远读活值，
   * 保存等于没保存。这是实测踩到的：接口返回 200、界面回显新值，
   * 但桌宠行为一点没变，而且不报任何错。
   */
  const overrides = new Map()
  for (const key of Object.keys(cfg)) {
    const fallback = cfg[key]
    Object.defineProperty(cfg, key, {
      configurable: true,
      enumerable: true,
      get() {
        if (overrides.has(key)) return overrides.get(key)
        const live = configValue(config?.[key])
        return live === undefined ? fallback : live
      },
      set(value) {
        overrides.set(key, value)
      },
    })
  }

  /**
   * 宿主的设置服务一旦能读，就以它为准，丢掉本地覆盖层。
   *
   * 理由：能用服务读说明这台宿主存得住，那它就是唯一真源；
   * 再留着本地覆盖会让"用户在别处改了配置但界面不跟着变"。
   */
  const dropOverrides = () => { if (overrides.size) overrides.clear() }

  /**
   * 自主行为内核用的时钟。和标准 systemClock 的唯一区别是 setTimeout 会 unref ——
   * 否则 brain 构造时就排的那个 12s 掷骰定时器会把短命进程（测试 / CLI）挂住不放。
   * unref 不影响功能：进程活着时定时器照常触发，只是不阻止进程退出。
   */
  const brainClock = {
    setTimeout(fn, ms) {
      const handle = setTimeout(fn, ms)
      handle.unref?.()
      return () => clearTimeout(handle)
    },
    now: () => Date.now(),
  }

  // ── 状态容器。真实持久化由 storageDomain 提供，这里是内存态 + 落盘钩子 ──
  const runtime = {
    emotion: createEmotionState({ now: Date.now() }),
    /**
     * 上一次交给 brain 的情绪 key。只在 heartbeat 里比对：
     * mood 真变了才 dispatch('mood-changed')，brain 自己还有 moodDebounceMs。
     * 瞬时字段，不落盘。
     */
    brainMood: null,
    proactive: createProactive(),
    memory: createMemory(),
    /**
     * 记忆槽位：关于"某件事/某个人/某个话题"的累积事实。
     * 和 memory 的区别是**累积 vs 流水**——memory 按时间存一句一句，
     * slots 把关于同一对象的信息聚在一处，越写越厚。
     */
    slots: createSlots(),
    /** 承诺：答应过但还没发生的事。要反复回访，所以不能混进记忆里。 */
    commitments: createCommitments(),
    /** 日记：一天一篇，视角是它自己而不是用户。 */
    diaries: [],
    /** 当天活动累计，供日记用。跨天时清零。 */
    today: { key: '', turns: 0, toolCalls: 0, memories: 0, userMessages: 0, firstAt: 0, lastAt: 0 },
    /** 最近一次用户消息时间，供 classifyUserState 判定 */
    lastUserMessageAt: 0,
    /** 正在跑的工具数（工作态闸门的输入） */
    toolsInFlight: 0,
    /** 每个会话是否在跑 */
    running: new Set(),
    /** 牵挂着的事，交给 stateText 注入 */
    concerns: [],
    domain: null,
    /**
     * 最近一次"恢复备份前"的安全副本（四张表的快照）。
     * 必须同时留在内存里：恢复末尾的 persistNow 会从 runtime 重建 meta 表，
     * 只写在表里的话这份副本会被当场抹掉，用户以为有退路其实没有。
     * 只保留最近一次，不嵌套——套娃每恢复一次体积翻一倍。
     */
    preRestoreBackup: null,
    /**
     * 人物档案（特征记忆）。null = 没启用数字分身，走通用桌宠人格。
     * 加载时机：插件激活时读一次 + 路由 PUT 时热更新。
     * **不在每轮读盘** —— profile 是静态的，每轮 IO 纯属浪费，
     * 而且 systemPrompt.section 的静态段要求逐字稳定（读盘抖动会打穿 KV cache）。
     */
    profile: null,
    /** profile 渲染出的静态文本。落盘读入后算一次，热更新时重算。 */
    profileText: '',
    /**
     * 像素形态的桌宠形象（拼豆 / 星露谷像素生成的结果）。
     * 形状 { image: dataURL, kind: 'beads'|'pixel', at }；null = 没上传过。
     */
    pixelAppearance: null,
    /**
     * 像素形象的版本号。每次换形象自增，前端靠它判断要不要重拉。
     */
    pixelVersion: 0,
    /**
     * 好奇心：还该问用户什么。
     * 和 proactive 分开存，因为两者的状态机完全不同——proactive 是"要不要开口"，
     * curiosity 是"开口的话问什么"。混在一起会让两边都难测。
     */
    curiosity: createCuriosity(),
    /**
     * 忆起：它自己想起什么。和 curiosity 一样分开存 ——
     * curiosity 是"我该问你什么"（面向未来），reminisce 是"我想起什么"（面向过去）。
     * 两者的触发源、预算、冷却都不一样，混在一起两边都调不准。
     */
    reminisce: createReminisce(),
    /** 多轮上下文：当天短窗口顺序对话，回答"刚才聊到哪"。与长期记忆互补。 */
    recent: createContext(),
    /**
     * 关系成长曲线：每天一条快照（date/connection/turns/memories/userMessages）。
     * 见 src/core/growth.js 的铁律——只呈现、不驱动，快照里的 connection 是抄进来
     * 画曲线用的，不拿它做任何"该不该说话"的判断。
     */
    growth: [],
    /** 它第一次主动找我的时间戳（里程碑「它第一次主动找你」）。只在 heartbeat 触发时记。 */
    firstReachOutAt: 0,
    /**
     * 自主行为内核：后台自己掷骰换动作（idle/walk/wave…），对外只吐一个 action。
     * 它是一台带定时器的状态机，**不落盘**：writeRuntimeState 只挑字段写，
     * 没有通用的 runtime 序列化，所以 brain 实例不会被 JSON.stringify 碰。
     * 重启后重新 new 一个、静默从 idle 开始 —— 动作本来就是瞬时状态，忘了是对的。
     */
    brain: new AutonomyBrain({}, brainClock),
  }

  /** ctx.effect 也可能缺失（同 inject）。缺失时直接执行 —— 装配照常，只是不会自动 dispose。 */
  const effect = (fn) => {
    const e = ctx.effect
    if (typeof e === 'function') return e.call(ctx, fn)
    try { return fn() } catch { return undefined }
  }

  // ═══════════════════════════════════════════════════════════════
  // 1. 持久化：storageDomain
  // ═══════════════════════════════════════════════════════════════
  // 注意：`ctx.inject` 本身也可能不在（宿主版本老 / 测试 fake ctx / 独立模式），
  // 所以这里连"能不能惰性挂载"都要兜住 —— 兜不住就是整插件不激活。
  const inject = ctx.inject
  if (typeof inject !== 'function') {
    ctx.logger?.warn?.('[deskpet] 宿主没有 ctx.inject，持久化不可用（情绪与记忆只在内存里）')
  } else inject.call(ctx, ['storageDomain'], (sctx) => {
    safe('storage', () => {
      const scope = scopeKeyOf(cfg.petName)
      const sEffect = (fn) => (typeof sctx.effect === 'function' ? sctx.effect.call(sctx, fn) : fn())
      sEffect(() => {
        let closed = false
        void (async () => {
          try {
            const domain = await sctx.storageDomain.open({
              name: scope,
              version: 1,
              layout: 'per-record',
              tables: {
                memory: { valueSchema: Schema.any() },
                emotion: { valueSchema: Schema.any() },
                meta: { valueSchema: Schema.any() },
                profile: { valueSchema: Schema.any() },
              },
            })
            runtime.domain = domain
            await hydrate()
            // 注意：loadProfile **不在这里**。它还会试 profilePath，
            // 而那条路不依赖 storageDomain。放在这里等于"没有数据库就不读档案"，
            // 恰恰把最不依赖宿主的那条路给堵死了。
            await kickProfile()
            persistSoon()
          } catch (error) {
            sctx.logger?.warn?.(`[deskpet] 存储打开失败，本次运行不持久化：${error?.message ?? error}`)
          }
        })()
        // caller 自己负责 close()，挂到 effect disposer
        return () => {
          closed = true
          void runtime.domain?.close?.()
          runtime.domain = null
        }
      })
    }, ctx.logger)
  })

  async function hydrate() {
    const domain = runtime.domain
    if (!domain) return
    const mem = await domain.table('memory').get('state')
    if (mem) runtime.memory = deserialize(mem)
    const emo = await domain.table('emotion').get('state')
    if (emo) {
      runtime.emotion = createEmotionState({ now: Date.now() })
      Object.assign(runtime.emotion.values, emo.values ?? {})
      runtime.emotion.lastTickAt = emo.lastTickAt ?? Date.now()
      // 启动补算：整个离线时段一次性积分完（指数衰减是确定性的，分片补算与逐拍真跑等值）
      catchUp(runtime.emotion, Date.now())
    }
    const meta = await domain.table('meta').get('state')
    if (meta) applyMetaState(meta)
  }

  /** 空的一天累计。跨天清零与恢复备份都以它为基准，避免两处各写一份字面量。 */
  const EMPTY_TODAY = { key: '', turns: 0, toolCalls: 0, memories: 0, userMessages: 0, firstAt: 0, lastAt: 0 }

  /**
   * 把一份 meta 表值装进 runtime。**每个字段都写**，缺的就给空值。
   *
   * 为什么不能像原来那样"只写有值的那些"：恢复备份时，备份里没有的字段
   * 必须真的变空。只写有值的话，上一次运行留下的旧值会残留下来——
   * 那"恢复"就是假的（用户以为变回去了，其实槽位、承诺、日记还是新的）。
   */
  function applyMetaState(meta) {
    const m = meta && typeof meta === 'object' ? meta : {}
    runtime.lastUserMessageAt = m.lastUserMessageAt ?? 0
    runtime.concerns = m.concerns ?? []
    // 忆起状态也要恢复。不恢复的话重启后会把同一件事再说一遍，
    // 而且"到点该问的事"会整批重新浮现一次。
    runtime.reminisce = m.reminisce ? deserializeMemories(m.reminisce) : createReminisce()
    runtime.slots = m.slots ? slotsFrom(m.slots) : createSlots()
    runtime.commitments = m.commitments ? commitFrom(m.commitments) : createCommitments()
    runtime.diaries = m.diaries ? diaryFrom(m.diaries) : []
    runtime.today = { ...EMPTY_TODAY, ...(m.today ?? {}) }
    runtime.recent = m.recent ? deserializeContext(m.recent) : createContext()
    runtime.pixelAppearance = m.pixelAppearance ?? null
    runtime.pixelVersion = Number(m.pixelVersion) || 0
    // 水合出了像素形象就要按真实 clips 重新同步能力（初始那次只有 clips-only）。
    syncBrainCapabilities()
    if (persistAppearanceSettings && m.appearanceSettings) {
      const { appearanceStyle } = m.appearanceSettings
      const checked = coercePatch({ appearanceStyle })
      if (checked.ok) Object.assign(cfg, checked.value)
    }
    runtime.growth = Array.isArray(m.growth) ? m.growth : []
    runtime.firstReachOutAt = Number(m.firstReachOutAt) || 0
    // 安全副本跟着 meta 一起进内存，否则重启后它就只剩表里一份、下一次落盘即失。
    runtime.preRestoreBackup = m.preRestoreBackup ?? null
  }

  /**
   * 把四张表原样读出来。导出备份和"恢复前的安全副本"共用这一份——
   * 两处各写一遍迟早会漏掉某张表。
   */
  async function readBackupTables(domain) {
    const [memory, emotion, meta, profile] = await Promise.all([
      domain.table('memory').get('state'),
      domain.table('emotion').get('state'),
      domain.table('meta').get('state'),
      domain.table('profile').get('current'),
    ])
    return { memory: memory ?? null, emotion: emotion ?? null, meta: meta ?? null, profile: profile ?? null }
  }

  // ═══════════════════════════════════════════════════════════════
  // 1.5 人物档案加载（特征记忆）
  // ═══════════════════════════════════════════════════════════════
  // 为什么先试 storageDomain 再试文件：storageDomain 是用户在设置页里
  // 走录入流程存的地方（不碰用户文件系统）；profilePath 是给"我已经有
  // 一份 md 了，直接喂进去"的人用的。两条路都要能走。
  async function loadProfile() {
    // (a) 数据库里存的（录入流程写这里）
    try {
      const stored = await runtime.domain?.table?.('profile')?.get?.('current')
      if (stored && typeof stored === 'object') {
        setProfile(stored)
        return
      }
    } catch (error) {
      ctx.logger?.warn?.(`[deskpet] 读取已存档案失败：${error?.message ?? error}`)
    }

    // (b) 配置文件指定的路径
    const path = String(cfg.profilePath ?? '').trim()
    if (!allowUserFilePaths || !path) return
    try {
      const { readFile } = await import('node:fs/promises')
      const home = process.env.DSH_HOME || `${process.env.HOME}/.dsh`
      const full = path.startsWith('/') ? path : `${home}/${path}`
      const text = await readFile(full, 'utf8')
      const profile = full.endsWith('.json')
        ? emptyProfile(JSON.parse(text))
        : profileFromMarkdown(text)
      const check = validateProfile(profile)
      for (const w of check.warnings) ctx.logger?.warn?.(`[deskpet] 档案提醒：${w}`)
      if (!check.ok) {
        // 校验失败**不清空**已有 profile —— 一份坏文件不该让分身消失
        ctx.logger?.warn?.(`[deskpet] 档案无法使用：${check.errors.join('；')}`)
        return
      }
      setProfile(profile)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        ctx.logger?.warn?.(`[deskpet] 读取档案 ${path} 失败：${error?.message ?? error}`)
      }
    }
  }

  /**
   * 启动时加载档案。**与 storageDomain 解耦**：
   * 两条路（数据库、文件路径）各有自己的失败模式，不能让一条挡住另一条。
   * 惰性挂载回调里调它会早于文件读取就绪，所以两边都调，setProfile 幂等。
   *
   * 这把锁只防"并发重读"，不防"重试"：顶层那脚（无数据库）会立刻结束，
   * storage 回调那脚（数据库就绪）必须真的再读一次——数据库里的档案
   * 只有这条腿能读到。以前锁成"整段只跑一次"，结果数据库那条腿被
   * 第一次调用占住的名额吞掉，重启后档案直接丢（smoke-backup 实测抓到）。
   */
  let profileLoading = null
  function kickProfile() {
    // 上一脚还没落地就又有人踢：并成同一趟，避免两条腿同时写 profile。
    if (profileLoading) return profileLoading
    profileLoading = (async () => {
      try {
        await loadProfile()
      } catch (error) {
        ctx.logger?.warn?.(`[deskpet] 档案加载失败：${error?.message ?? error}`)
      } finally {
        profileLoading = null
      }
    })()
    return profileLoading
  }

  /**
   * 用户回话了，而且这句话是在回答我们刚才问的问题。
   *
   * 做法是**复用已经测过的确定性解析器**（intake.applyDeterministic），
   * 把答案按 `question.answerKey` 拼成一个 answers 对象喂进去——
   * 而不是给每个问题再写一套解析。这样"它问出来的答案"和"用户填表填的答案"
   * 走的是同一条路，行为一致、只需要维护一份。
   *
   * 抽不出东西也没关系：原文照常进了记忆，下次可以换个问法再问。
   */
  function applyAnswer(answer) {
    const base = runtime.profile ?? emptyProfile()
    const key = answer.question.answerKey
    const answers = {}
    answers[key] = answer.text
    // applyDeterministic 是从空档案开始重建的，所以要把它已经知道的东西
    // 一起带进去，否则问一次口头禅会把之前填的名字冲掉。
    const parsed = applyDeterministic(base, { ...carryAnswers(base), [key]: answer.text })

    // applyDeterministic 只认它认识的那几个键（name/samples/voice/...）。
    // emotion / conflict 这几类要走 model 抽取，但**追问拿到的是用户原话**——
    // 与其为了走抽取再调一次模型，不如把原话直接放进目标字段。
    // 理由：原话是最真实的证据，而抽取会美化（"嘴硬"→"虽然嘴硬但其实很温柔"）。
    const written = !filledPath(parsed, answer.question.target)
    if (written) {
      writePath(parsed, answer.question.target, answer.text)
    }

    // 记账。**这条信息是怎么来的，必须留下**：用户当时可能根本没在看桌宠，
    // 那句「小林」也可能是在回答主助手的另一个问题。我们没法判断，
    // 所以把判断权交回去 —— 原话 + 写进了哪个字段，用户看一眼就能决定撤不撤。
    const claim = makeClaim({
      path: answer.question.target,
      value: written ? readPathOf(parsed, answer.question.target) : '',
      text: answer.text,
      origin: ORIGIN.ASK,
      question: answer.question.id,
      at: Date.now(),
    })
    parsed.meta = parsed.meta ?? {}
    parsed.meta.claims = pushClaim(parsed.meta.claims, claim)

    setProfile(parsed)
    void saveProfile(parsed).catch((error) => {
      ctx.logger?.warn?.(`[deskpet] 保存追问得到的信息失败：${error?.message ?? error}`)
    })
    return parsed
  }

  /**
   * 读点号路径。返回字段当前的值（不像 filledPath 那样只回布尔）。
   * 出处账本要用它记下「到底写进去了什么」，撤销时才好比对。
   */
  function readPathOf(obj, path) {
    let cur = obj
    for (const key of String(path).split('.')) {
      if (cur == null || typeof cur !== 'object') return undefined
      cur = cur[key]
    }
    return cur
  }

  /** 读点号路径。 */
  function filledPath(obj, path) {
    let cur = obj
    for (const key of String(path).split('.')) {
      if (cur == null || typeof cur !== 'object') return false
      cur = cur[key]
    }
    if (cur == null) return false
    if (typeof cur === 'string') return cur.trim() !== ''
    if (Array.isArray(cur)) return cur.length > 0
    return true
  }

  /**
   * 往点号路径写一个值。只写叶子，不覆盖已有的对象结构。
   *
   * 数组类字段（triggers / unacceptable / samples）追加而不是覆盖 ——
   * 用户多说一句，不该把之前说的删掉。
   */
  function writePath(obj, path, value) {
    const keys = String(path).split('.')
    let cur = obj
    for (let i = 0; i < keys.length - 1; i++) {
      const key = keys[i]
      if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = {}
      cur = cur[key]
    }
    const last = keys[keys.length - 1]
    if (Array.isArray(cur[last])) cur[last] = [...cur[last], value]
    else cur[last] = value
  }

  /**
   * 把现有档案转回 answers 形状，好喂给 applyDeterministic。
   *
   * 这是 applyDeterministic 那个"从空档案重建"写法的代价：
   * 它不认识已有档案，只认识 answers。手写这个映射比改它的签名安全 ——
   * 它已经被 185 个断言覆盖，不值得为一个新用途去动。
   */
  function carryAnswers(profile) {
    if (!profile) return {}
    const i = profile.identity ?? {}
    const v = profile.voice ?? {}
    const e = profile.emotion ?? {}
    const r = profile.relationship ?? {}
    return {
      name: i.name,
      summary: i.summary,
      samples: v.samples,
      voice: [...(v.catchphrases ?? []), ...(v.particles ?? [])],
      boundaries: r.boundaries?.unacceptable,
      triggers: e.triggers,
      role: i.role && i.since ? `${i.role} ${i.since}` : i.role,
      rhythm: r.rhythm?.activeHours || r.rhythm?.replySpeed
        ? `${r.rhythm?.activeHours ?? ''} ${r.rhythm?.replySpeed ?? ''}`.trim()
        : '',
    }
  }

  /** 装上 profile 并重算渲染文本。这是**唯一**写 runtime.profile 的地方。 */
  function setProfile(profile) {
    runtime.profile = profile
    runtime.profileText = profile ? renderProfile(profile) : ''
    runtime.profileCompleteness = profile ? completeness(profile.__answers ?? {}) : null
  }

  /** 存 profile。并发写走同一条串行链，避免两次 PUT 互相覆盖。 */
  let profileWrite = Promise.resolve()
  function saveProfile(profile) {
    const run = () => {
      setProfile(profile)
      const table = runtime.domain?.table?.('profile')
      if (table?.put) return table.put('current', profile)
      return undefined
    }
    const pending = profileWrite.then(run, run)
    profileWrite = pending.catch(() => undefined)
    return pending
  }

  let persistTimer = null
  function persistSoon() {
    if (persistTimer) return
    persistTimer = setTimeout(() => {
      persistTimer = null
      void persistNow()
    }, 2000)
    persistTimer.unref?.()
  }

  /**
   * 把当前像素形象能演的动作同步给 brain：能演的才开着，不能演的关掉，
   * 于是它再掷骰也只会从"真有帧可播"的池子里挑。
   *
   * 动作清单 = 像素 clips 的键（归一化后） ∪ motion 姿势库里的动作名。
   * motion 模块可能还没落地/还在改，动态 import 失败就退回"只有 clips"，
   * 绝不因为一个可选模块让整个插件装配失败。
   *
   * 在 pixelAppearance 变化（上传 / 换帧 / 水合）时重算。
   */
  let motionActionsPromise = null
  function syncBrainCapabilities() {
    const clips = runtime.pixelAppearance?.clips ?? null
    const applyCaps = (motionActions) => {
      const caps = buildCapabilities({
        clips,
        motionActions: Array.isArray(motionActions) ? motionActions : [],
      })
      try {
        const result = syncCapabilities(runtime.brain, caps)
        ctx.logger?.info?.(`[deskpet] 能力同步：${result.enabled.join(', ') || '(只有 idle)'}`)
      } catch (error) {
        ctx.logger?.warn?.(`[deskpet] 能力同步失败：${error?.message ?? error}`)
      }
    }
    // 先按 clips-only 同步一次，保证即使 motion 加载慢也有一个保守清单在线。
    applyCaps([])
    if (!motionActionsPromise) {
      motionActionsPromise = import('./src/core/motion/index.js')
        .then((mod) => mod?.listPoses?.() ?? [])
        .catch(() => [])
    }
    void motionActionsPromise.then(applyCaps)
  }

  // 启动时就同步一次：即使 pixelAppearance 还没水合，也要先建立一份保守清单
  // （clips 空 + motion 姿势库），而不是让 brain 按"什么都能演"的默认池乱掷。
  syncBrainCapabilities()

  let persistQueue = Promise.resolve()
  /**
   * 恢复串行链。一次只跑一个恢复：两段恢复交错写四张表，
   * 拼出来的是一份谁都没见过的人格，而且两边的安全副本会互相覆盖。
   */
  let restoreQueue = Promise.resolve()
  function persistNow() {
    const next = persistQueue.then(writeRuntimeState)
    persistQueue = next.catch(() => {})
    return next
  }

  async function writeRuntimeState() {
    const domain = runtime.domain
    if (!domain) return false
    try {
      await domain.table('memory').put('state', serialize(runtime.memory))
      await domain.table('emotion').put('state', {
        values: runtime.emotion.values,
        lastTickAt: runtime.emotion.lastTickAt,
      })
      await domain.table('meta').put('state', {
        lastUserMessageAt: runtime.lastUserMessageAt,
        concerns: runtime.concerns,
        // 忆起状态：未了结的事、说过的次数、哪条记忆提过。
        // 不存的话每次重启都会把同一件事再说一遍。
        reminisce: serializeMemories(runtime.reminisce),
        // 槽位 / 承诺 / 日记 / 当天累计也要存。
        // 漏了承诺的话，重启后它就不记得你答应过什么了——
        // 而"明天提醒我"是最容易撞上重启的一类数据。
        slots: slotsTo(runtime.slots),
        commitments: commitTo(runtime.commitments),
        diaries: diaryTo(runtime.diaries),
        today: runtime.today,
        recent: serializeContext(runtime.recent),
        pixelAppearance: runtime.pixelAppearance,
        pixelVersion: runtime.pixelVersion,
        ...(persistAppearanceSettings ? { appearanceSettings: {
          appearanceStyle: cfg.appearanceStyle,
        } } : {}),
        growth: runtime.growth,
        firstReachOutAt: runtime.firstReachOutAt,
        // 恢复前的安全副本也是用户的数据（"退回上一步"那条路），必须落盘。
        preRestoreBackup: runtime.preRestoreBackup ?? null,
      })
      return true
    } catch (error) {
      // 一次落盘失败不能让人格崩掉（Persisto-Mate: "a lost save is a lost beat, never a crashed host"）
      ctx.logger?.warn?.(`[deskpet] 落盘失败：${error?.message ?? error}`)
      return false
    }
  }

  /** 立刻落盘一次（跳过 2s 合并窗口）。退出前和测试里用。 */
  async function flushPersist() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    return persistNow()
  }

  effect(() => () => {
    if (persistTimer) clearTimeout(persistTimer)
    void persistNow()
    // brain 持有一个掷骰定时器；卸载时停掉，避免插件热重载后留一颗野骰子在后台掷。
    runtime.brain?.dispose?.()
  })

  // ═══════════════════════════════════════════════════════════════
  // 2. 人格注入：systemPrompt
  //    静态段（identity / charter）逐字不变 → 吃满 prompt cache
  //    动态段（state）每轮重渲染，没变化时返回空串
  // ═══════════════════════════════════════════════════════════════
  safe('systemPrompt', () => {
    // ── 这三段是全局的 ──
    //
    // 宿主契约（service=systemPrompt, method=section）写的是
    // "Register an ordered prompt section **in the calling context's scope**"，
    // 而插件跑在 profile 根层 —— 它的 scope 就是宿主根，所以注册出来的是**全局段**：
    // 这个 profile 下每个会话、每个 agent、每个子代理都吃到。
    //
    // 因此默认全部返回空串（injectPersona / exposeTools 关着）。
    // 空串不占上下文，也不会让模型看到半个指令。
    //
    // 用「text 函数返回空串」而不是「不注册」：这三个字段是 volatile 的
    // （用户在设置页改完不用重启），注册表是装配期决定的，函数才是每轮求值的。
    ctx.systemPrompt.section({
      name: 'deskpet-identity',
      order: ORDER.identity,
      // 用函数形式而不是固定字符串：profile 可能被热更新（路由 PUT），
      // 固定字符串就只能重启才生效。**但返回值本身要逐字稳定**——
      // profileText 是算好的缓存串，这里只是取它，不做任何格式化。
      text: () => {
        if (!cfg.injectPersona) return ''
        return runtime.profileText || identityText({ name: cfg.petName, persona: cfg.persona })
      },
    })
    ctx.systemPrompt.section({
      name: 'deskpet-feel',
      order: ORDER.feel,
      // 情绪自报工具的说明书。工具没暴露（exposeTools 关）时也别注入——
      // 否则模型被要求调用一个它看不见的工具，会去瞎编一个调用。
      text: () => (cfg.exposeTools ? FEEL_CHARTER : ''),
    })
    ctx.systemPrompt.section({
      name: 'deskpet-state',
      order: ORDER.state,
      // 用函数形式：每轮求值。心情没变时必须返回空串——空串不会污染上下文，
      // 而"每轮都注入同一段"会让模型逐渐忽略它（长 context 里重复内容权重会掉）。
      text: () => {
        if (!cfg.injectPersona) return ''
        return stateText(runtime.emotion, {
          // 心里挂着的两件事，性质不同：
          //   concerns —— 用户明说过在意的事（长期）；
          //   pending  —— 约好了还没到/刚过点的事（近期，会自己消失）。
          // 都给模型，但**不告诉它"所以你应该问"** —— 要不要提由它自己判断。
          // 硬翻译成规矩会让它变成催办机器人（persona.js 开头说的那种写坏法）。
          concerns: runtime.concerns,
          pending: pendingLoops(),
        })
      },
    })
  }, ctx.logger)

  // ═══════════════════════════════════════════════════════════════
  // 3. 事件订阅：把宿主活动翻译成内核能吃的观测
  // ═══════════════════════════════════════════════════════════════
  const disposers = []

  safe('session/event', () => {
    disposers.push(
      ctx.on('session/event', (session, event) => {
        try {
          if (event.type === 'user/message') {
            // 自己发的消息不能当成用户说话（否则自己跟自己对话，无限循环）
            if (event.message?.source?.kind === 'deskpet') return
            // 忙碌闸：只要你在说话，它就不该冒出来。
            // 这一条**不受 watchSessions 影响**——它只记"你刚说过话"这个时刻，
            // 不记内容，跟"要不要旁观你的对话"是两件事。
            runtime.lastUserMessageAt = Date.now()
            const text = extractText(event.message)
            if (text) {
              touchToday('userMessages')
              // watchSessions 关掉时，这个会话的内容一律不进它的记忆：
              // 不记内容、不抓未闭环的事、不做回响强化。
              // 它只留两样——你刚说过话的时刻（上面的忙碌闸），和一个消息计数
              // （活跃度，用来判断你忙不忙、这一天值不值得写日记）。
              // 这就是"它只记得你在桌宠输入框里说过的话"的准确含义。
              if (cfg.watchSessions) {
                // 先看这句是不是在回答我们刚才问的问题。
                // 判据在 curiosity 里：只要在回答窗口内说了话就算答了——
                // 用户可能不正面回答（"害，都过去了"），那也是信息，错过了更可惜。
                const answer = captureAnswer(runtime.curiosity, text, Date.now())
                if (answer) applyAnswer(answer)

                const rec = encode(runtime.memory, {
                  text,
                  t: Date.now(),
                  who: 'user',
                  sessionId: session?.id,
                  pad: runtime.emotion.values.valence ?? 0,
                })
                // 记忆本身也算活动量 —— 日记靠它判断这一天值不值得写
                touchToday('memories')

                // 这句话里是不是约了一件将来要做的事？是的话记下来，
                // 到点了它会主动问一句「后来怎么样了」——这是最像真人的那种关心。
                // 刻意保守：认不出就不记，宁可漏十件也不能把「我讨厌杭州」当成「要去杭州」。
                try {
                  const loop = detectOpenLoop(text, Date.now())
                  if (loop) rememberLoop(runtime.reminisce.loops, { ...loop, sourceId: rec.id }, Date.now())
                  // 反过来：用户说「做完了」，就把对应的那件事从我清单里去掉，
                  // 不然会在他说完"已完成"之后还来问一句"成了吗"。
                  else closeLoop(runtime.reminisce.loops, text)
                } catch { /* 认出错了不影响记忆本身 */ }
                // 命中后强化：用一次就记一次
                const hits = recall(runtime.memory, { query: text, now: Date.now(), limit: 3 })
                rehearse(runtime.memory, hits.map((h) => h.rec.id))
                persistSoon()
              }
            }
          } else if (event.type === 'assistant/message') {
            touchToday('turns')
            persistSoon()
          }
        } catch (error) {
          // 内核出错时保持中立，绝不影响用户正常对话
          ctx.logger?.warn?.(`[deskpet] session/event 处理失败：${error?.message ?? error}`)
        }
      }),
    )
  }, ctx.logger)

  safe('tools/execute', () => {
    // 工具事件是 waterfall。通过 next() 保留宿主的执行结果，只统计执行期间的活动。
    disposers.push(ctx.on('tools/execute', async (_exec, next) => {
      runtime.toolsInFlight++
      try {
        touchToday('toolCalls')
        return await next()
      } finally {
        runtime.toolsInFlight--
      }
    }))
  }, ctx.logger)

  safe('agent/status', () => {
    disposers.push(
      ctx.on('agent/status', (payload) => {
        const running = payload?.status === 'running'
        const id = payload?.agent?.id ?? payload?.sessionId
        if (!id) return
        if (running) runtime.running.add(id)
        else runtime.running.delete(id)
      }),
    )
  }, ctx.logger)

  effect(() => () => {
    for (const d of disposers) {
      try { d?.() } catch { /* 忽略 */ }
    }
  })

  // ═══════════════════════════════════════════════════════════════
  // 4. 心跳：情绪衰减 + 主动性判定
  //    照 Persisto-Mate：setInterval + unref()，不阻止进程退出
  // ═══════════════════════════════════════════════════════════════
  safe('heartbeat', () => {
    const timer = setInterval(() => {
      void heartbeat().catch((error) => {
        ctx.logger?.warn?.(`[deskpet] 心跳失败：${error?.message ?? error}`)
      })
    }, TICK_INTERVAL_MS)
    timer.unref?.()
    effect(() => () => clearInterval(timer))
  }, ctx.logger)

  /**
   * 一拍心跳。
   *
   * `at` 只给测试和调试用：泊松闸门单次命中率只有 7%（lambdaRate 0.15 ≈ 6.7 小时一次机会），
   * 真实环境里它会在几小时内自己命中，但测试里干等不合适，
   * 所以允许外部把"现在"推进过去。
   */
  async function heartbeat(at = null) {
    const now = at ?? Date.now()

    /**
     * 总开关。
     *
     * 这里**必须在最前面**——包括情绪补算之前。理由：关掉之后它不该继续"活着"，
     * 补算情绪等于在后台替用户维持一个他明确关掉的东西。
     * 但**不做 tick 就不推进 lastTickAt**，所以重新打开时情绪会一次性补算整段
     * 关掉期间的时间——那是正确行为：它确实"'睡"了这么久。
     */
    if (!cfg.enabled) return

    // 情绪先补算到此刻
    tick(runtime.emotion, now)
    const mood = moodKey(runtime.emotion)

    // 情绪变了 → 告诉 brain，让它按 MOOD_ACTION 决定要不要演一个动作。
    // brain 自带 moodDebounceMs（情绪每隔几秒微抖一下不该每次都演），这里只管
    // 把"变了"这个事实送进去；同值不送，省得它每拍都判一次。
    if (mood !== runtime.brainMood) {
      runtime.brainMood = mood
      runtime.brain?.dispatch?.({ kind: 'mood-changed', mood })
    }

    // 挂着的问题超时了：用户没接这个话头，记下来，等几天再问
    expirePending(runtime.curiosity, now)

    // tick 已推进情绪、expirePending 可能改了 curiosity，先把这些落盘，
    // 再决定要不要主动开口。否则 allowProactive 恒关时，这些状态只靠关停 flush 兜底。
    persistSoon()

    if (!cfg.allowProactive) return

    const userState = classifyUserState({
      now,
      lastUserMessageAt: runtime.lastUserMessageAt,
      toolsInFlight: runtime.toolsInFlight,
      turnRunning: runtime.running.size > 0,
    })

    // ── 先看有没有"到期的约定" ──
    // 优先级最高。理由：这是**唯一有客观时间锚**的开口理由——
    // 「你说周三交，今天周三」不需要判断"现在适不适合"，时间本身就在说话。
    // 其他三种（提问/忆起/碎碎念）都是它自己的念头，可以等。
    // 但它仍然要过 proactive 的闸门：到期不等于可以半夜三点推。
    const due = cfg.allowCommitments
      ? pickDue(runtime.commitments, { now, limit: 1 })
      : null

    // ── 再看有没有"想问你的事" ──
    // 问问题优先于碎碎念：碎碎念是为说而说，问问题是真有事想知道。
    // 但它同样要过 proactive 的闸门（工作态、免打扰、冷却、困意）——
    // 不能因为"我有问题要问"就绕过"现在不该打扰"。
    const ask = (!due && cfg.allowCuriosity)
      ? pickQuestion(runtime.curiosity, {
        profile: runtime.profile ?? emptyProfile(),
        now,
        connection: clamp01(runtime.emotion.values.connection ?? 0),
      })
      : null

    // ── 再看向过去：有没有什么被我想起来了 ──
    // 优先级在提问之后、碎碎念之前。理由：
    //   - 提问是"我还缺信息"，有明确目的，最该优先；
    //   - 忆起是"我想起一件事"，比碎碎念有内容，但不如提问有目的；
    //   - 碎碎念是"我想说点什么"，最轻。
    // 它同样不能绕过 proactive 的闸门 —— "我想起一件事"不是打扰用户的理由。
    const memory = (!due && !ask && cfg.allowReminisce)
      ? pickMemory(runtime.reminisce, {
        records: [...runtime.memory.records.values()],
        now,
        connection: clamp01(runtime.emotion.values.connection ?? 0),
        weightOf: (rec) => weightOf(rec, now, runtime.memory),
      })
      : null

    const topic = due
      ? `due:${due.commitment.id}`
      : ask
        ? `ask:${ask.question.id}`
        : memory
          ? `recall:${memory.memoryId}`
          : 'ambient'

    const decision = evaluate(runtime.proactive, {
      now,
      userState,
      topic,
      drowsiness: runtime.emotion.values.fatigue ?? 0,
      // 信息源：此刻有多少"我该不该说话"的不确定性。
      // 用户很久没出现 → 沉默时长熵高；刚回来 → 低（也就没话说）。
      // 有想问的事时，熵更高——那是一个具体的、可被消解的未知。
      // 到期的承诺熵最高、几乎一定能消解（问一句"交了吗"就知道了）。
      signals: due
        ? [{ entropy: 0.95, resolution: 0.95 }]
        : ask
          ? [{ entropy: ask.entropy, resolution: ask.resolution }]
          : memory
            ? [{ entropy: memory.entropy, resolution: memory.resolution }]
            : [
              {
                entropy: clamp01((now - runtime.lastUserMessageAt) / (6 * 3_600_000)),
                resolution: 0.9,
              },
            ],
    })

    if (decision.decision === DECISION.SPEAK) {
      if (due) dueNow(due, now)
      else if (ask) askNow(ask, now)
      else if (memory) recallNow(memory, now)
      else await speak(mood)
      // 等真正开口/广播完成后再记账，否则 confirmSpeak 抢在话出口前就算了一拍。
      confirmSpeak(runtime.proactive, now, topic)
      // 首次主动开口 = 关系里程碑「它第一次主动找你」。只在 heartbeat 这里记，
      // 不记 reply()（reply 是对用户说话的回应，不是它自己凑上来的）。
      if (!runtime.firstReachOutAt) runtime.firstReachOutAt = now
    }

    // ── 跨天了就把昨天记下来 ──
    // 放在最后，因为它不该影响今天要不要说话。
    // 用昨天的日期写，不是今天的——统计来自 rollDay 返回的累计量。
    const prev = settleDay(now)
    if (prev && cfg.allowDiary && prev.key && (prev.turns || prev.memories)) {
      void writeDiary(prev.key, { stats: statsOf(prev) }).catch((e) => {
        ctx.logger?.warn?.(`[deskpet] 写 ${prev.key} 的日记失败：${e?.message ?? e}`)
      })
    }

    persistSoon()
  }

  /**
   * 给今天的统计加一笔。跨天时自动开新的一天。
   *
   * 只记数字，不记内容——内容在 memory 里，日记要的是"今天有多少活动"
   * 这个量级信息，用来判断值不值得写、以及写的时候心里有数。
   */
  function touchToday(field) {
    const now = Date.now()
    const key = todayKey(now)
    if (runtime.today.key !== key) {
      runtime.today = { key, turns: 0, toolCalls: 0, memories: 0, userMessages: 0, firstAt: now, lastAt: now }
    }
    runtime.today[field] = (runtime.today[field] ?? 0) + 1
    runtime.today.lastAt = now
    if (!runtime.today.firstAt) runtime.today.firstAt = now
  }

  /** YYYY-MM-DD，本地时区。 */
  function todayKey(now = Date.now()) {
    const d = new Date(now)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }

  /**
   * 跨天时把当天累计清零。返回换天前的统计。
   *
   * 为什么需要：日记要的是"这一天"的数据，而心跳每 5 分钟跑一次，
   * 如果累计量不清零，第二天写的日记会把昨天的数据也算进去。
   */
  function rollDay(now) {
    const key = todayKey(now)
    if (runtime.today.key === key) return null
    const prev = runtime.today.key ? { key: runtime.today.key, ...runtime.today } : null
    runtime.today = { key, turns: 0, toolCalls: 0, memories: 0, userMessages: 0, firstAt: now, lastAt: now }
    return prev
  }

  /**
   * 跨天结算：把昨天收尾成一条成长曲线快照，然后清零今天的计数。
   *
   * 为什么单独抽出来：心跳每 5 分钟跑一次，但用户可能几天不触发 heartbeat
   * （关掉了主动开口、或机器一直睡着），所以 reply() 开头也要调一次——
   * 否则那几天的曲线会是空的。这里幂等：同一天调用第二次时 rollDay 返回
   * null，不会重复记快照。
   */
  function settleDay(now) {
    const prev = rollDay(now)
    if (prev && prev.key) {
      runtime.growth = pushSnapshot(runtime.growth, snapshotOf({
        date: prev.key,
        connection: runtime.emotion.values.connection,
        stats: {
          turns: prev.turns,
          memories: prev.memories,
          userMessages: prev.userMessages,
          firstAt: prev.firstAt,
          lastAt: prev.lastAt,
        },
      }))
    }
    return prev
  }

  /**
   * 写一天日记。
   *
   * 三条路，按代价从低到高：
   *   1. 那天已经有了 → 直接返回（除非 force）
   *   2. 那天什么都没发生 → 写"安静的一天"，**不调模型**
   *   3. 让模型写，然后校验
   *
   * 第 2 条很重要：空白日调模型是纯浪费，而且模型会编出情绪来。
   */
  async function writeDiary(date, opts = {}) {
    const existing = runtime.diaries.find((d) => d.date === date)
    if (existing && !opts.force) return { ok: true, journal: existing, cached: true }

    const stats = opts.stats ?? (runtime.today.key === date ? statsOf(runtime.today) : statsOf({}))

    if (isEmptyDay(stats)) {
      const j = emptyDayJournal(date, stats)
      upsertDiary(j)
      persistSoon()
      return { ok: true, journal: j }
    }

    if (!cfg.enableWhisper && !opts.allowModel) {
      // 没开模型就不能写叙述，但也不能丢数据 —— 记一条只有标题与统计的
      const j = { ...emptyDayJournal(date, stats), title: '今天' , narrative: '' }
      upsertDiary(j)
      persistSoon()
      return { ok: true, journal: j, reason: '没开模型，只记了统计' }
    }

    const llm = optionalService(ctx, 'llm')
    if (!llm) return { ok: false, reason: '宿主没有 llm 服务' }

    const chain = modelChain()
    if (!chain.length) return { ok: false, reason: '没有可用的模型' }

    const name = runtime.profile?.identity?.name || cfg.petName
    const userName = runtime.profile?.identity?.name ? '' : ''
    const instruction = journalInstruction({
      name,
      dateStr: date,
      weekday: weekdayOf(date),
      referAs: '他',
      userName,
    })
    const activity = opts.activity ?? ''
    const prompt = activity
      ? `${instruction}\n\n以下是那天的活动记录：\n${activity}`
      : `${instruction}\n\n（没有额外的活动记录，只能根据你能知道的写。信息不够就诚实写"今天没什么特别的"。）`

    const result = await tryEach(chain, (ref) => generateText(llm, ref, prompt, 600, 'deskpet-diary'))
    if (!result.ok) {
      ctx.logger?.warn?.(`[deskpet] 日记生成失败：${result.failures.join('；')}`)
      return { ok: false, reason: result.failures.join('；') }
    }

    const parsed = parseJournal(result.text)
    if (!parsed) return { ok: false, reason: '模型没给出可解析的日记' }

    const j = {
      date,
      ...parsed,
      stats,
      generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, ''),
    }
    const check = validateJournal(j)
    if (!check.ok) {
      // 校验没过就不存。宁可这天没日记，也不能存一篇会污染的——
      // 用了第二人称的日记，下一轮注入时模型会当成对它说的话继续讲。
      ctx.logger?.warn?.(`[deskpet] 日记校验没过，丢弃：${check.errors.join('；')}`)
      return { ok: false, reason: check.errors.join('；') }
    }
    upsertDiary(j)
    persistSoon()
    return { ok: true, journal: j }
  }

  function upsertDiary(journal) {
    const i = runtime.diaries.findIndex((d) => d.date === journal.date)
    if (i >= 0) runtime.diaries[i] = journal
    else runtime.diaries.push(journal)
    // 只留最近 120 天，别无限长
    if (runtime.diaries.length > 120) {
      runtime.diaries.sort((a, b) => String(b.date).localeCompare(String(a.date)))
      runtime.diaries.length = 120
    }
  }

  /**
   * 提一件到期的事。
   *
   * 措辞分三档，因为过期、今天、放旧了是三种不同的处境：
   *   overdue  约定的时间已经过了 —— 只问，不催，不说教
   *   today    今天到期 —— 提一句，给他留余地
   *   stale    没定时间但放了很久 —— 轻轻问一下还做不做
   *
   * **不追加新的承诺。** 只是问那一句。用户答了，由 captureAnswer
   * 或模型抽承诺那条路去更新状态——这里不越权改数据。
   */
  function dueNow(item, now) {
    const c = item.commitment
    const text = renderDue(item, { name: runtime.profileName || cfg.petName })
    // 提过之后记一笔：同一件今天不再提，累计最多三次。
    // 不记的话每次心跳都会重复问同一句 —— 关心就变成催债了。
    markNudged(runtime.commitments, c.id, now)
    broadcast(text, 0, { kind: 'due', commitmentId: c.id, urgency: item.kind })
    return text
  }

  /**
   * 把一件想起的事说出口。
   *
   * 注意这里**不走模型**：忆起的价值在于"它真的记得"，而不是"它把话说得漂亮"。
   * 让模型改写记忆原话有两种坏处：一是可能编（"你当时特别难过"——用户没说过），
   * 二是每次说的都不一样，同一件事反复提起会显得混乱。
   * 生成台词的地方足够多了，这件事不需要。
   */
  function recallNow(pick, now) {
    const text = renderMemory(runtime.reminisce, pick, { now })
    markSaid(runtime.reminisce, pick, now)
    broadcast(text, 0, { kind: 'memory', memoryId: pick.memoryId, intent: pick.intent })
    return text
  }

  /**
   * 问一个问题。
   *
   * 两条路：气泡（不打断对话）还是真的发一条消息（唤醒 agent）。
   * 默认走气泡 —— 因为唤醒 agent 会消耗用户一次完整的模型调用，
   * 而"问个小问题"不值得。想要真对话的话，用户把开关打开。
   */
  function askNow(pick, now) {
    const text = renderAsk(runtime.curiosity, pick, { now })
    markAsked(runtime.curiosity, pick.question, now)
    broadcast(text, 0, { kind: 'ask', questionId: pick.question.id })
    return text
  }

  /** 心里挂着的、用户提过但还没了结的事（原文，不改写）。 */
  function pendingLoops() {
    const items = [...runtime.reminisce.loops.items.values()]
      .filter((it) => it.followUps < runtime.reminisce.cfg.maxFollowUps)
      .sort((a, b) => a.dueAt - b.dueAt)
      .slice(0, 3)
      .map((it) => it.text)
    return items
  }

  /** 开口：优先走模型生成碎碎念，失败就用本地台词池兜底。返回说出来的那句话。 */
  async function speak(mood) {
    const text = await whisper(mood).catch(() => localLine(mood))
    if (!text) return null
    broadcast(text)
    return text
  }

  /** 桌宠此刻能用的模型候选链。每次开口前现读 —— 用户中途换模型要能立刻生效。 */
  function modelChain() {
    // agentDefaultModel 是宿主"当前对话用哪个模型"的唯一真相。
    // 软取（见 optionalService），拿不到就返回空链，自然退到本地台词池。
    const adm = optionalService(ctx, 'agentDefaultModel')
    return candidates({
      source: cfg.modelSource,
      custom: { provider: cfg.customProvider, model: cfg.customModel },
      readCurrent: () => adm?.currentSelection?.(),
    })
  }

  async function whisper(mood) {
    if (!cfg.enableWhisper) return localLine(mood)
    const llm = optionalService(ctx, 'llm')
    if (!llm?.stream) throw new Error('llm 服务不可用')
    const chain = modelChain()
    if (chain.length === 0) return localLine(mood)

    const result = await tryEach(chain, (ref) => generateOnce(llm, ref, mood))
    if (!result.ok) {
      // 全部候选都不可用。这是"静默失能"的高发点，必须留痕，
      // 但不打断用户 —— 桌宠还能用本地台词说话。
      ctx.logger?.warn?.(`[deskpet] 碎碎念生成失败，已回落本地台词：${result.failures.join('；')}`)
      return localLine(mood)
    }
    return result.text.slice(0, 60) || localLine(mood)
  }

  /** 用一个确定的 provider/model 跑一次生成。失败原样抛出，交给 tryEach 换下一个。 */
  async function generateOnce(llm, ref, mood) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), WHISPER_TIMEOUT_MS)
    timer.unref?.()
    try {
      // 碎碎念只要一句话，开着思考会先烧一堆 reasoning token 才说"今天还行"。
      // 但有些模型不支持关（efforts 里没有 'off'），硬传会被 adapter 整个拒绝。
      let reasoningEffort
      try {
        const info = await llm.resolveModelInfo?.(ref.provider, ref.model)
        reasoningEffort = reasoningOffFor(info)
      } catch { /* 查不到能力就按默认开，不因此失败 */ }

      const stream = llm.stream({
        provider: ref.provider,
        model: ref.model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: `${WHISPER_INSTRUCTION}\n你此刻：${describe(runtime.emotion) || '平静'}` }],
        }],
        maxTokens: 80,
        signal: ctrl.signal,
        purpose: 'deskpet-whisper',
      })
      let out = ''
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta') out += chunk.text
        // finish 的 error/aborted 不该被当成"成功但内容为空"——那是静默失能。
        else if (chunk.type === 'finish') {
          const k = chunk.reason?.kind
          if (k === 'error' || k === 'aborted') {
            throw new Error(chunk.reason?.failure?.message ?? `生成中断(${k})`)
          }
        }
      }
      return out
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 通用的一次性生成（日记、抽承诺用）。
   *
   * 和 generateOnce 的区别：那个专给碎碎念（固定指令 + 80 token + 情绪注入），
   * 这个接受任意提示词和上限。合在一起会让两边都变难改。
   *
   * 同样必须检查 finish —— 只看 text-delta 的话，一次 401 会表现成
   * "成功生成了空文本"，调用方以为模型没话说，其实链路早就断了。
   */
  async function generateText(llm, ref, prompt, maxTokens = 600, purpose = 'deskpet') {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), DIARY_TIMEOUT_MS)
    timer.unref?.()
    try {
      let reasoningEffort
      try {
        const info = await llm.resolveModelInfo?.(ref.provider, ref.model)
        reasoningEffort = reasoningOffFor(info)
      } catch { /* 查不到就不传 */ }

      const stream = llm.stream({
        provider: ref.provider,
        model: ref.model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        maxTokens,
        signal: ctrl.signal,
        purpose,
      })
      let out = ''
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta') out += chunk.text
        else if (chunk.type === 'finish') {
          const k = chunk.reason?.kind
          if (k === 'error' || k === 'aborted') {
            throw new Error(chunk.reason?.failure?.message ?? `生成中断(${k})`)
          }
        }
      }
      return out
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 用户主动跟桌宠说话（对话输入框）。这是 A6「对话往来」的核心路径。
   *
   * 与碎碎念（whisper）的本质区别：碎碎念是桌宠自己冒出来的日常话，
   * 这里是要**针对用户刚说的话**回一句。所以顺序不能乱：
   *   ①先落记忆/情绪（用户的话必须被记住，这是"长期影响"的地基）
   *   ②再检索相关记忆，生成回复
   *   ③最后才 broadcast —— 生成失败也绝不能把记忆弄丢（Ombre-Brain：
   *     先落盘再算索引，网络/限流/重启都不该让已经说出口的话回滚）。
   */
  async function reply(text) {
    const now = Date.now()
    runtime.lastUserMessageAt = now
    // 用户可能好几天不触发 heartbeat（关主动开口/机器睡着），回复开头也要
    // 结算跨天，否则那几天的成长曲线会是空的。幂等，同一天不重复记。
    settleDay(now)
    touchToday('userMessages')

    // 用户这句可能是在回答桌宠之前问的问题（比如"ta 叫什么"）
    const answer = captureAnswer(runtime.curiosity, text, now)
    if (answer) applyAnswer(answer)

    // 落记忆：只写原文。索引交给后台，绝不因为生成回复失败而丢。
    encode(runtime.memory, {
      text,
      t: now,
      who: 'user',
      pad: runtime.emotion.values.valence ?? 0,
    })
    touchToday('memories')

    // 用户主动开口本身就是亲近：涨一点点，靠重复累积，不靠一次拉满
    observe(runtime.emotion, { axis: 'connection', target: 1, mode: 'normal', source: 'chat' }, now)

    try {
      // 检索相关记忆，喂给回复
      const hits = recall(runtime.memory, { query: text, now, limit: 3 })
      rehearse(runtime.memory, hits.map((h) => h.rec.id))

      const mood = moodKey(runtime.emotion)
      const history = renderContext(runtime.recent, now, { pet: runtime.profile?.identity?.name || cfg.petName })
      const out = await generateReply(text, hits, mood, history)
      if (out) broadcast(out)
      // 回答完成 → 让 brain 庆祝一下（自带 answerDebounceMs，多步回合不会每步都跳）。
      // 放在 broadcast 之后：没生成出回复就不算"完成"，免得空回复也庆祝。
      runtime.brain?.dispatch?.({ kind: 'answer-finished', text: out ?? '' })
      pushContext(runtime.recent, { role: 'user', text, t: now })
      if (out) pushContext(runtime.recent, { role: 'pet', text: out, t: now })
      return out
    } finally {
      // 记忆已经 encode 进内存，落盘绝不因生成回复失败而丢。
      // persistSoon 自己若抛异常就吞掉，不盖住上面的原异常。
      try { persistSoon() } catch {}
    }
  }

  /**
   * 针对用户刚说的话生成一句回复。
   *
   * 和 generateOnce（碎碎念）的区别：prompt 要带上人格 + 检索到的记忆 + 用户原话，
   * 让回复"像那个朋友在回"，而不是一句通用碎碎念。模型链复用 modelChain()
   * （follow/custom/local 三种来源同一套兜底逻辑）。
   */
  async function generateReply(text, hits, mood, history = '') {
    const llm = optionalService(ctx, 'llm')
    if (!llm?.stream) return localLine(mood)
    const chain = modelChain()
    if (chain.length === 0) return localLine(mood)

    const persona = runtime.profileText || identityText({ name: cfg.petName, persona: cfg.persona })
    const evidence = buildEvidence(hits)
    const prompt = [
      persona,
      '',
      history,
      '',
      evidence,
      '',
      `用户刚刚对你说：「${text}」`,
      `你此刻：${describe(runtime.emotion) || '平静'}`,
      '',
      '用你自己的方式回一句。短，一两句就够。别演，别写括号动作。',
    ]
      .filter(Boolean)
      .join('\n')

    const result = await tryEach(chain, (ref) => generateText(llm, ref, prompt, 200, 'deskpet-reply'))
    if (!result.ok) {
      ctx.logger?.warn?.(`[deskpet] 回复生成失败，已回落本地台词：${result.failures.join('；')}`)
      return localLine(mood)
    }
    return result.text.slice(0, 200) || localLine(mood)
  }

  function localLine(mood) {
    const pool = {
      happy: ['今天还挺顺的。', '你刚才那下挺厉害的。'],
      down: ['累了就靠一会儿。', '不用一直绷着。'],
      tired: ['……我先眯一下。', '哈啊——'],
      excited: ['这个我也想看！'],
      neutral: ['还在忙？', '我在这儿。'],
      hurt: ['刚才那话我记着。'],
    }
    const list = pool[mood] ?? pool.neutral
    return list[Math.floor(Math.random() * list.length)]
  }

  // ═══════════════════════════════════════════════════════════════
  // 4.5 启动档案加载
  //     **不放在 storageDomain 回调里**：profilePath 那条路不依赖数据库，
  //     放进去等于"没有数据库就读不了档案文件"，把最不依赖宿主的路堵死。
  //     这里无条件踢一脚，storage 回调里再踢一次（幂等，谁先到谁算）。
  // ═══════════════════════════════════════════════════════════════
  void kickProfile()

  // ═══════════════════════════════════════════════════════════════
  // 5. 广播：把话送到前端（webServer 路由 + 状态轮询）
  // ═══════════════════════════════════════════════════════════════
  const bubbles = []
  /**
   * 往气泡队列里放一句话。
   *
   * `meta` 用来区分这句话的来路——`kind: 'ask'` 是提问，前端可以画成"等回答"的样子，
   * 而且**提问气泡不该自动消失**（用户还没看到就被吞掉，等于没问）。
   */
  function broadcast(text, durationMs = 0, meta = null) {
    const entry = { text, at: Date.now(), ...(meta ?? {}) }
    if (durationMs > 0) entry.durationMs = durationMs
    bubbles.push(entry)
    if (bubbles.length > 20) bubbles.shift()
    return entry
  }

  function currentState() {
    const brainSnap = runtime.brain?.snapshot?.()
    return {
      name: runtime.profile?.identity?.name || cfg.petName,
      mood: moodKey(runtime.emotion),
      emotion: snapshot(runtime.emotion),
      /**
       * 当前自主动作。前端据此决定画哪一帧 / 播哪个姿势；brain 还在启动时它没接上
       * 任何信号，快照恒为 idle，所以这里的兜底也是 idle。
       * actionLoops / actionDurationMs 是给前端"这个动作播几遍、大概多久"的提示，
       * 都来自 brain 自己的估算（不是动画表的权威时长），前端渲染以自身动画表为准。
       */
      action: brainSnap?.action ?? 'idle',
      actionLoops: brainSnap?.loops ?? 1,
      actionDurationMs: brainSnap?.durationMs ?? 0,
      bubble: bubbles[bubbles.length - 1] ?? null,
      /**
       * 总开关关掉时前端要收起整个浮层，但它不能自己去读配置（读不到），
       * 所以由这里下发。字段名用 `visible` 而不是 `enabled`：前端拿到的是
       * 「现在该不该显示」，不是「用户怎么配的」——两者在故障时会分叉。
       */
      visible: Boolean(cfg.enabled),
      // 桌宠形态（现在只有像素小人）+ 像素配色，前端据此决定画成什么样
      appearanceStyle: cfg.appearanceStyle,
      pixelSkin: cfg.pixelSkin,
      pixelHair: cfg.pixelHair,
      pixelCloth: cfg.pixelCloth,
      // TTS 开关下发给前端：前端自己调系统 speechSynthesis（不经过后端、不花钱）。
      enableTTS: Boolean(cfg.enableTTS),
      at: Date.now(),
    }
  }

  safe('webServer', () => {
    effect(() =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req, res) => {
          // 第一行必须是这个：挡 DNS rebinding 与跨站请求（whale-girl-pet 的硬规矩）
          const rejection = ctx.connection?.requestRejection?.(req)
          if (rejection) {
            res.writeHead(rejection.status ?? 403)
            res.end()
            return
          }
          const url = new URL(req.url ?? '/', 'http://localhost')
          if (url.pathname.endsWith('/state')) {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(currentState()))
            return
          }
          // ── A 接线：表达式贴纸 → dataURL ─────────────────────────────
          // GET /deskpet/expression?mood=&text=&t=&axes=
          // 纯函数渲染：不落盘、不读文件，任何异常都退化成 {image:null}（200），
          // 前端拿到空图就继续用原来的像素画，绝不让气泡因为一个贴纸而 500。
          if (url.pathname === '/deskpet/expression' && req.method === 'GET') {
            const json = (payload) => {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            }
            try {
              const q = url.searchParams
              const rawMood = String(q.get('mood') ?? 'neutral')
              const mood = EXPRESSION_MOODS.has(rawMood) ? rawMood : 'neutral'
              const text = String(q.get('text') ?? '').slice(0, 200)
              const rawT = Number(q.get('t') ?? 0)
              const t = Number.isFinite(rawT) ? Math.min(600, Math.max(0, rawT)) : 0
              let axes = null
              const rawAxes = q.get('axes')
              if (rawAxes && rawAxes.length <= 2048) {
                try {
                  const parsed = JSON.parse(rawAxes)
                  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    const clean = {}
                    for (const k of EXPRESSION_AXES) {
                      const v = Number(parsed[k])
                      if (Number.isFinite(v)) clean[k] = Math.min(2, Math.max(-2, v))
                    }
                    if (Object.keys(clean).length) axes = clean
                  }
                } catch { /* axes 不是合法 JSON：忽略，用 mood 兜底 */ }
              }
              // visemesAt 返回权重表；mixVisemes 把它变成 paintViseme 能直接画的几何对象。
              let viseme = null
              let visemeName = 'sil'
              if (text) {
                const tl = textToVisemes(text)
                if (tl.segments.length) {
                  const weights = visemesAt(tl.segments, t)
                  let best = 0
                  for (const [k, v] of Object.entries(weights)) {
                    if (v > best) { best = v; visemeName = k }
                  }
                  if (best > 0) viseme = mixVisemes(weights)
                }
              }
              const rgba = composeOverlay({ mood, axes, viseme, level: 1, t })
              const b64 = encodePng(32, 32, rgba).toString('base64')
              json({ image: `data:image/png;base64,${b64}`, viseme: visemeName, at: Date.now() })
            } catch {
              json({ image: null, at: Date.now() })
            }
            return
          }
          // ── A 接线：策划过的 CC0 音效字节流 ───────────────────────────
          // GET /deskpet/sfx/<key>  key ∈ click|coin|level|hurt|step|sleep|blip|confirm
          // 路径只从白名单值拼出，用户输入仅用于查表；未知键 / 文件缺失一律 404。
          if (url.pathname.startsWith('/deskpet/sfx/') && req.method === 'GET') {
            const key = url.pathname.slice('/deskpet/sfx/'.length)
            const filename = Object.prototype.hasOwnProperty.call(SFX_FILES, key) ? SFX_FILES[key] : null
            if (!filename) {
              res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: false }))
              return
            }
            const type = SFX_TYPES[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
            let bytes
            try {
              bytes = await readFile(path.join(SFX_DIR, filename))
            } catch {
              res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: false }))
              return
            }
            res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=86400' })
            res.end(bytes)
            return
          }
          // ── C 档字体：像素字体字节流供前端 @font-face ───────────────
          // GET /deskpet/font/<key>  key ∈ fusion|zlabs|zpix|silkscreen|pressstart|vt323
          // 路径只从白名单值拼出，用户输入仅用于查表；未知键 / 文件缺失一律 JSON 404。
          if (url.pathname.startsWith('/deskpet/font/') && req.method === 'GET') {
            const key = url.pathname.slice('/deskpet/font/'.length)
            const filename = Object.prototype.hasOwnProperty.call(FONT_FILES, key) ? FONT_FILES[key] : null
            if (!filename) {
              res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: false }))
              return
            }
            const type = FONT_TYPES[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
            let bytes
            try {
              bytes = await readFile(path.join(FONT_DIR, filename))
            } catch {
              res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: false }))
              return
            }
            res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=604800' })
            res.end(bytes)
            return
          }
          // ── 状态面板汇总（D3，供前端状态页一次拉全）────────────────
          // 契约见 docs/FRONTEND-HANDOFF.md §4.6。只回"必要汇总"，不回原始数据：
          // 面板要的是「它现在怎么样」的概览，不是把整份记忆端出去。
          if (url.pathname.endsWith('/status')) {
            const emotion = snapshot(runtime.emotion)
            const openC = openCommitments(runtime.commitments)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({
              emotion: {
                values: emotion.values,
                mood: moodKey(runtime.emotion),
                describe: describe(runtime.emotion),
              },
              memory: {
                total: runtime.memory.records.size,
                topics: runtime.memory.topics.size,
              },
              commitments: {
                open: openC.length,
                due: dueSoonCommitments(runtime.commitments, Date.now()).length,
                done: [...runtime.commitments.items.values()].filter((c) => c.status === 'done').length,
              },
              today: statsOf(runtime.today.key === todayKey() ? runtime.today : {}),
              profile: {
                hasProfile: Boolean(runtime.profile),
                name: runtime.profile?.identity?.name ?? null,
                usable: runtime.profile ? (curiosityProgress(runtime.profile).usable ?? false) : false,
              },
              slots: { count: runtime.slots.items.size },
              diaries: { count: runtime.diaries.length },
            }))
            return
          }
          // ── 记忆管理（列表 / 纠正 / 移除）────────────────────────
          // 只影响「记忆记录本身 + 忆起派生索引」，绝不碰对话上下文（recent）、
          // 日记（diaries）、承诺（commitments）、备份（preRestoreBackup）、档案（profile）、
          // 素材来源（sources）或追问（claims）。删除一句记忆不会连带删掉跟它的对话。
          // GET  /deskpet/memory            时间倒序列表，支持 offset/limit/q 分页与关键词搜索
          // POST /deskpet/memory/correct    改一条记忆的原文（打「用户修订」标记）
          // POST /deskpet/memory/remove     删一条记忆并清掉它的忆起派生索引
          if (url.pathname.endsWith('/memory') && req.method === 'GET') {
            const send = (payload) => {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            }
            const rawOffset = url.searchParams.get('offset')
            const rawLimit = url.searchParams.get('limit')
            const parsedOffset = rawOffset == null ? NaN : Number(rawOffset)
            const parsedLimit = rawLimit == null ? NaN : Number(rawLimit)
            const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? Math.floor(parsedOffset) : 0
            const limit = Math.min(200, Math.max(1, Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 50))
            const q = String(url.searchParams.get('q') ?? '').trim()
            const needle = q.toLowerCase()
            // 私有念头永不进列表（那是它自己想的，不给用户看的一面）。
            const filtered = [...runtime.memory.records.values()]
              .filter((rec) => !rec.private)
              .filter((rec) => (needle ? String(rec.text ?? '').toLowerCase().includes(needle) : true))
              .sort((a, b) => (b.t ?? 0) - (a.t ?? 0))
            const items = filtered.slice(offset, offset + limit).map((rec) => ({
              id: rec.id,
              text: rec.text,
              t: rec.t,
              who: rec.who,
              private: rec.private,
              topics: rec.topics ?? [],
              source: rec.source ?? (rec.who === 'self' ? 'self' : 'chat'),
              corrected: rec.corrected ?? false,
              correctedAt: rec.correctedAt ?? null,
            }))
            send({ total: filtered.length, offset, limit, items })
            return
          }
          if (url.pathname.endsWith('/memory/correct') && req.method === 'POST') {
            const send = (status, payload) => {
              res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            }
            if (!hasJsonType(req)) { send(415, { ok: false, error: 'need-json' }); return }
            const body = await readJson(req)
            const id = String(body?.id ?? '')
            if (!id) { send(404, { ok: false, error: 'unknown-memory' }); return }
            const text = body?.text
            if (typeof text !== 'string' || text.trim() === '') { send(422, { ok: false, error: 'bad-text' }); return }
            const rec = correctRecord(runtime.memory, id, { text, source: body?.source })
            if (!rec) { send(404, { ok: false, error: 'unknown-memory' }); return }
            persistSoon()
            send(200, { ok: true, corrected: true })
            return
          }
          if (url.pathname.endsWith('/memory/remove') && req.method === 'POST') {
            const send = (status, payload) => {
              res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            }
            if (!hasJsonType(req)) { send(415, { ok: false, error: 'need-json' }); return }
            const body = await readJson(req)
            const id = String(body?.id ?? '')
            if (!id) { send(404, { ok: false, error: 'unknown-memory' }); return }
            // 删除不可逆，必须先显式确认；在动数据之前就把闸门卡死。
            if (body?.confirm !== true) { send(422, { ok: false, error: 'need-confirm' }); return }
            const rec = removeRecord(runtime.memory, id)
            if (!rec) { send(404, { ok: false, error: 'unknown-memory' }); return }
            // 清派生索引：忆起清单里引用了这条记忆的 open loop 一并删掉，
            // 习惯化表里也划掉它，否则它会被「想起一条已经不存在的记忆」。
            let loops = 0
            for (const [lid, it] of runtime.reminisce.loops.items) {
              if (it.sourceId === id) { runtime.reminisce.loops.items.delete(lid); loops++ }
            }
            const seen = runtime.reminisce.seen.delete(id)
            persistSoon()
            send(200, { ok: true, removed: true, affected: { loops, seen: Boolean(seen) } })
            return
          }
          // 手动让它说一句（前端点一下，或本地冒烟测试用）。
          // 走的是和心跳完全相同的 speak() 路径，所以模型链路、兜底、留痕都一样。
          if (url.pathname.endsWith('/speak') && req.method === 'POST') {
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) { res.writeHead(415); res.end(); return }
            const to = await speak(moodKey(runtime.emotion))
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, text: to ?? null, state: currentState() }))
            return
          }
          // ── 日记 ──
          // GET /deskpet/diaries          最近日记（ newest first，含标题/情绪/首句，不含全文）
          // GET /deskpet/diary.md?date=.. 某一天的日记全文（Markdown）
          // 日记是桌宠自己写给自己的，不是对用户说的话——这里只读，不提供编辑入口。
          if (url.pathname.endsWith('/diaries') && req.method === 'GET') {
            const list = [...runtime.diaries]
              .filter((j) => j?.date)
              .sort((a, b) => String(b.date).localeCompare(String(a.date)))
              .map((j) => ({
                date: j.date,
                title: j.title || '（无题）',
                mood: j.mood ?? {},
                narrative: String(j.narrative ?? '').trim(),
                highlights: Array.isArray(j.highlights) ? j.highlights : [],
                stats: j.stats ?? {},
              }))
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ diaries: list, count: list.length, recent: renderRecentJournals(list, 5) }))
            return
          }
          if (url.pathname.endsWith('/diary.md') && req.method === 'GET') {
            const date = url.searchParams.get('date')
            const found = runtime.diaries.find((j) => j?.date === date)
            if (!found) { res.writeHead(404); res.end(); return }
            res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' })
            res.end(journalToMarkdown(found))
            return
          }
          // ── 关系成长曲线（只读）────────────────────────────────
          // GET /deskpet/growth   曲线 + 里程碑。契约见 docs/FRONTEND-HANDOFF.md §4.x。
          // 只呈现、不驱动：里程碑全从真实数据算（见 growth.js 铁律），这里只读。
          if (url.pathname.endsWith('/growth') && req.method === 'GET') {
            const milestones = computeMilestones({
              snapshots: runtime.growth,
              today: runtime.today.key === todayKey() ? runtime.today : {},
              memCount: runtime.memory.records.size,
              meta: { firstReachOutAt: runtime.firstReachOutAt },
            })
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(renderGrowth(runtime.growth, milestones)))
            return
          }
          // ── 手动让它回想一件事（不调模型、不绕过 proactive 闸门）────
          // POST /deskpet/reminisce/now   立刻挑一条记忆说出口。
          // 走 pickMemory + recallNow 同一路径，只是"现在立刻"而非等心跳。
          if (url.pathname.endsWith('/reminisce/now') && req.method === 'POST') {
            const now = Date.now()
            const pick = pickMemory(runtime.reminisce, {
              records: [...runtime.memory.records.values()],
              now,
              connection: clamp01(runtime.emotion.values.connection ?? 0),
              weightOf: (rec) => weightOf(rec, now, runtime.memory),
            })
            const text = pick ? recallNow(pick, now) : null
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(text ? { ok: true, text } : { ok: false, text: '暂时没什么想说的' }))
            return
          }
          // ── 数据导出（只读）────────────────────────────────────
          // GET /deskpet/backup   把 storageDomain 的四张表原样端出去，供用户自己存档。
          //
          // **绝不包含 apiKey / config**：备份是"用户可以拿去别处放"的自己的数据，
          // 而 apiKey、模型地址属于机器配置，不是人格数据。storageDomain 里本来
          // 就没有它们——所以这里一个字段都不要从 cfg 拼进来。哪天有人"顺手"
          // 把 config 加进备份，这份文件就会带着密钥到处走。
          // 只接受 GET；其余方法自然落到末尾 404。
          if (url.pathname.endsWith('/backup') && req.method === 'GET') {
            const send = (status, payload) => {
              res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            }
            if (!runtime.domain) { send(503, { ok: false, error: 'no-storage' }); return }
            // 先等在途落盘收尾：2s 合并窗口里可能还压着"刚说的话"，
            // 不等就会导出一份旧数据，用户会以为东西丢了。
            await persistQueue.catch(() => {})
            // 恢复进行中导出的是一份"恢复了一半"的表，也要等。
            await restoreQueue.catch(() => {})
            try {
              const tables = await readBackupTables(runtime.domain)
              // preRestoreBackup 是内部账本（上一次恢复前的快照）。端出去等于
              // 在备份里再套一份旧数据：体积翻倍，恢复时还会来回传递。
              if (tables.meta && typeof tables.meta === 'object') {
                const { preRestoreBackup: _internal, ...userMeta } = tables.meta
                tables.meta = userMeta
              }
              send(200, {
                version: 1,
                exportedAt: new Date().toISOString(),
                scope: scopeKeyOf(cfg.petName),
                data: tables,
              })
            } catch (error) {
              ctx.logger?.warn?.(`[deskpet] 导出备份失败：${error?.message ?? error}`)
              send(500, { ok: false, error: 'export-failed', message: String(error?.message ?? error) })
            }
            return
          }
          // ── 数据恢复 ──────────────────────────────────────────
          // POST /deskpet/restore   用一份备份整体覆盖四张表。
          //
          // 校验顺序固定：JSON 头 → 系统前置条件（有没有存储）→ 体积/解析 → 是对象
          // → 二次确认 → 版本 → data → 四表齐全。每步失败都直接 return，
          // 绝不"能恢复多少算多少"——半份备份恢复出来的是一份谁都没见过的人格。
          // confirm 必须显式 true，是因为这一步会毁掉现有数据。
          if (url.pathname.endsWith('/restore') && req.method === 'POST') {
            const send = (status, payload) => {
              res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
            }
            if (!hasJsonType(req)) { send(415, { ok: false, error: 'need-json' }); return }
            // 没有存储时，任何恢复请求都注定失败——先报 503，别让用户
            // 按 422 的提示把 body 修好了，回头还是"存不了"。系统级前置条件
            // 应该排在请求体语义校验之前。
            if (!runtime.domain) { send(503, { ok: false, error: 'no-storage' }); return }
            // 备份含全部记忆，几 MB 是常态，给到 32MB。
            const body = await readJson(req, 32 * 1024 * 1024)
            if (!body || typeof body !== 'object' || Array.isArray(body)) { send(422, { ok: false, error: 'bad-body' }); return }
            if (body.confirm !== true) { send(422, { ok: false, error: 'need-confirm' }); return }
            if (body.version !== undefined && body.version !== 1) { send(422, { ok: false, error: 'bad-version' }); return }
            const data = body.data
            if (!data || typeof data !== 'object' || Array.isArray(data)) { send(422, { ok: false, error: 'bad-data' }); return }
            // 四张表必须都在场（值可以是 null = 清空）。缺一张就拒，
            // 因为"没带这张表"和"这张表要清空"在备份里必须能区分。
            for (const name of ['memory', 'emotion', 'meta', 'profile']) {
              if (!(name in data)) { send(422, { ok: false, error: 'missing-table', table: name }); return }
            }
            if (!runtime.domain) { send(503, { ok: false, error: 'no-storage' }); return }

            const run = async () => {
              const domain = runtime.domain
              if (!domain) { send(503, { ok: false, error: 'no-storage' }); return }
              try {
                // 先把当前内存落盘：2s 合并窗口里压着的旧值会在恢复之后才写下去，
                // 把刚恢复的内容盖回旧的。安全副本也必须在落盘之后再取。
                await flushPersist()
                // profile 走自己的串行链（saveProfile），等它收尾再动 profile 表。
                await profileWrite.catch(() => {})
                const before = await readBackupTables(domain)
                const beforeMeta = { ...(before.meta ?? {}) }
                const previousSafety = beforeMeta.preRestoreBackup ?? null
                delete beforeMeta.preRestoreBackup   // 副本里不套副本
                const safetyAt = new Date().toISOString()
                const safety = { at: safetyAt, data: { ...before, meta: beforeMeta } }
                runtime.preRestoreBackup = safety
                // 被恢复的 meta 里也可能带着旧备份留下的 preRestoreBackup，
                // 展开 + 覆盖保证最终只有一份，而且是最新这份。
                const nextMeta = {
                  ...(data.meta && typeof data.meta === 'object' ? data.meta : {}),
                  preRestoreBackup: safety,
                }
                try {
                  // 四张表按 data 原样写回；null 也照写（表示这张表清空）。
                  await domain.table('memory').put('state', data.memory)
                  await domain.table('emotion').put('state', data.emotion)
                  await domain.table('meta').put('state', nextMeta)
                  await domain.table('profile').put('current', data.profile)
                  // 内存态跟着表一起重建。跳了这步，接下来的落盘会把旧内存写回表，
                  // 恢复当场作废。
                  await hydrate()
                  // hydrate 只在表里有值时才覆盖内存——恢复成 null 的那几张会被跳过。
                  // 这里显式清空，否则"把某张表恢复成空的"在内存里根本没生效。
                  if (!data.memory) runtime.memory = createMemory()
                  if (!data.emotion) runtime.emotion = createEmotionState({ now: Date.now() })
                  if (!data.meta) applyMetaState(null)
                  // applyMetaState(null) 会把内存里的安全副本一起抹成 null，
                  // 紧接的 persistNow 就会把它从表里也删掉——"退回去"那条路直接没了。
                  // 这里重新放回；data.meta 有值时也重放一次，保证唯一且是最新这份。
                  runtime.preRestoreBackup = safety
                  // loadProfile 读不到档案时会回落到 profilePath，不会主动清空旧档案。
                  if (!data.profile) setProfile(null)
                  await loadProfile()
                  await persistNow()
                  send(200, {
                    ok: true,
                    restored: {
                      memory: runtime.memory.records.size,
                      emotion: Boolean(runtime.emotion),
                      meta: true,
                      profile: Boolean(runtime.profile),
                    },
                    safetyBackup: { at: safetyAt },
                  })
                } catch (error) {
                  // 回滚：四张表各自独立 try/catch，一张写不回去不该连累另外三张。
                  const plan = [
                    ['memory', 'state', before.memory],
                    ['emotion', 'state', before.emotion],
                    ['meta', 'state', before.meta],
                    ['profile', 'current', before.profile],
                  ]
                  for (const [table, key, value] of plan) {
                    try {
                      await domain.table(table).put(key, value)
                    } catch (rollbackError) {
                      ctx.logger?.warn?.(`[deskpet] 恢复回滚失败（${table}）：${rollbackError?.message ?? rollbackError}`)
                    }
                  }
                  runtime.preRestoreBackup = previousSafety
                  // hydrate 可能已经把内存改了一半，按回滚后的表尽力重建一次。
                  try {
                    await hydrate()
                    await loadProfile()
                  } catch (rebuildError) {
                    ctx.logger?.warn?.(`[deskpet] 回滚后重建内存失败：${rebuildError?.message ?? rebuildError}`)
                  }
                  ctx.logger?.warn?.(`[deskpet] 恢复失败：${error?.message ?? error}`)
                  send(500, { ok: false, error: 'restore-failed', message: String(error?.message ?? error) })
                }
              } catch (error) {
                // 落盘/取副本阶段就炸了，表还没动过，直接报错即可。
                ctx.logger?.warn?.(`[deskpet] 恢复前置步骤失败：${error?.message ?? error}`)
                send(500, { ok: false, error: 'restore-failed', message: String(error?.message ?? error) })
              }
            }
            // 排进恢复串行链并等到它跑完：请求的响应就是这次恢复的结果，
            // 连接不能提前断（客户端会以为没恢复）。
            restoreQueue = restoreQueue.then(run, run)
            await restoreQueue.catch(() => {})
            return
          }
          // ── 人物档案 ──
          // GET  /deskpet/profile            当前档案 + 渲染文本 + 校验结果
          // GET  /deskpet/profile.md         导出成 Markdown（可提交、可分享）
          // PUT  /deskpet/profile            整体替换（JSON body）
          // POST /deskpet/profile/answers    交出录入答案，自动解析成档案
          if (url.pathname.endsWith('/profile.md') && req.method === 'GET') {
            if (!runtime.profile) { res.writeHead(404); res.end(); return }
            res.writeHead(200, {
              'content-type': 'text/markdown; charset=utf-8',
              'cache-control': 'no-store',
            })
            res.end(profileToMarkdown(runtime.profile))
            return
          }
          if (url.pathname.endsWith('/profile') && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({
              profile: runtime.profile,
              rendered: runtime.profileText,
              check: runtime.profile ? validateProfile(runtime.profile) : null,
              nextQuestion: nextQuestion(runtime.profile?.__answers ?? {})?.id ?? null,
              // 待用户过目的追问记录。它自己从对话里捡回来的东西都在这里，
              // 撤不撤用户说了算 —— 我们判断不了那句话是不是在回答桌宠。
              claims: pendingClaims(runtime.profile).map((c) => ({ ...c, label: describeClaim(c) })),
            }))
            return
          }
          // GET    /deskpet/claims            所有追问留下的记录（含已确认/已撤销）
          // POST   /deskpet/claims/drop       撤掉一条（连带清掉它写进档案的值）
          // POST   /deskpet/claims/keep       确认一条
          if (url.pathname.endsWith('/claims') && req.method === 'GET') {
            const all = runtime.profile?.meta?.claims ?? []
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({
              claims: all.slice().reverse().map((c) => ({ ...c, label: describeClaim(c) })),
              pending: all.filter((c) => c.state === CLAIM_STATE.PENDING).length,
            }))
            return
          }
          if (
            (url.pathname.endsWith('/claims/drop') || url.pathname.endsWith('/claims/keep')) &&
            req.method === 'POST'
          ) {
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) { res.writeHead(415); res.end(); return }
            const body = await readJson(req)
            const id = String(body?.id ?? '')
            if (!id || !findClaim(runtime.profile, id)) {
              res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, error: 'unknown-claim' }))
              return
            }
            const drop = url.pathname.endsWith('/claims/drop')
            const next = drop
              ? dropClaim(runtime.profile, id)
              : { profile: confirmClaim(runtime.profile, id), removed: false, reason: 'confirmed' }
            setProfile(next.profile)
            await saveProfile(next.profile)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              removed: next.removed,
              reason: next.reason,
              pending: pendingClaims(next.profile).length,
              rendered: runtime.profileText,
            }))
            return
          }
          if (url.pathname.endsWith('/profile') && req.method === 'PUT') {
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 1024 * 1024)
            const incoming = emptyProfile(body?.profile ?? body ?? {})
            // 授权状态从配置兜底：用户没在 body 里写就用设置页那个值
            if (cfg.profileConsent && incoming.meta.consent.status === 'unknown') {
              incoming.meta.consent.status = cfg.profileConsent
            }
            const check = validateProfile(incoming)
            if (!check.ok) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: check.errors }))
              return
            }
            await saveProfile(incoming)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, warnings: check.warnings }))
            return
          }
          if (url.pathname.endsWith('/profile/answers') && req.method === 'POST') {
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 1024 * 1024)
            const answers = body?.answers && typeof body.answers === 'object' ? body.answers : {}
            // 确定性解析先跑：用户原话里的口头禅、角色、时长，比模型转述可信。
            // 模型抽取是可选的第二步（前端可以只交答案，不要模型）。
            let profile = applyDeterministic(runtime.profile ?? emptyProfile(), answers)
            if (body?.extracted) profile = mergeExtraction(profile, body.extracted)
            profile.__answers = answers
            profile.meta.updatedAt = Date.now()
            if (cfg.profileConsent && profile.meta.consent.status === 'unknown') {
              profile.meta.consent.status = cfg.profileConsent
            }
            const check = validateProfile(profile)
            if (!check.ok) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: check.errors }))
              return
            }
            await saveProfile(profile)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              warnings: check.warnings,
              completeness: completeness(answers),
              nextQuestion: nextQuestion(answers)?.id ?? null,
            }))
            return
          }
          // ── 三条收集渠道 ──
          // GET  /deskpet/interview-form     生成可以发给朋友本人的表单文本
          // POST /deskpet/interview          收本人回填的答案
          // POST /deskpet/witness            收旁人补充（语气题）
          // POST /deskpet/import             导入聊天记录（text body）
          // GET  /deskpet/sources            已收集的素材清单
          // GET /deskpet/interview-questions  题目清单（只读、前端据此渲染问卷，单一真相在 interview.js）
          if (url.pathname.endsWith('/interview-questions') && req.method === 'GET') {
            const slim = (qs) => qs.map((q) => ({
              id: q.id, ask: q.ask, hint: q.hint ?? '',
              privacy: q.privacy ?? 'low', required: q.required === true, weight: q.weight ?? 1,
            }))
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ self: slim(INTERVIEW_QUESTIONS), witness: slim(WITNESS_QUESTIONS) }))
            return
          }
          if (url.pathname.endsWith('/interview-form') && req.method === 'GET') {
            const text = renderInterviewForm({
              answeredBy: url.searchParams.get('to') === 'self' ? 'self' : 'friend',
              purpose: cfg.petName ? `这个工具里会有一个小角色，我想让它像你一点。` : '',
            })
            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
            res.end(text)
            return
          }
          if (url.pathname.endsWith('/interview') && req.method === 'POST') {
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 1024 * 1024)
            // 两种交法都收：结构化答案，或者直接把朋友回的原话丢进来
            const answers = body?.answers && typeof body.answers === 'object'
              ? body.answers
              : parseInterviewReply(String(body?.reply ?? ''))
            if (!Object.keys(answers).length) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['没解析出任何答案'] }))
              return
            }
            // 授权：只有本人填写 + 明确 acknowledge 才算 granted
            const consent = consentFromSubmission({
              answeredBy: body?.answeredBy === 'self' ? 'self' : 'friend',
              acknowledged: body?.acknowledged === true,
            })
            const base = runtime.profile ?? emptyProfile()
            const interviewed = applyWitness(
              applyInterview(base, answers),
              {}, // 自查题不带语气，语气归 witness
            )
            interviewed.meta ??= {}
            interviewed.meta.consent = consent
            interviewed.meta.sources = appendSource(interviewed.meta.sources, materialRecord(MATERIAL.INTERVIEW, {
              at: Date.now(),
              consent: consent.status,
              label: consent.status === 'granted' ? '本人填写并确认' : '本人填写（未确认用途）',
            }))
            interviewed.meta.updatedAt = Date.now()
            await saveProfile(interviewed)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              consent: consent.status,
              coverage: coverage(answers),
              nextQuestion: nextInterviewQuestion(answers)?.id ?? null,
            }))
            return
          }
          if (url.pathname.endsWith('/witness') && req.method === 'POST') {
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 1024 * 1024)
            const answers = body?.answers && typeof body.answers === 'object' ? body.answers : {}
            if (!Object.keys(answers).length) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['没有答案'] }))
              return
            }
            const base = runtime.profile ?? emptyProfile()
            // 先落进 profile，再按 trust 表裁决 —— 不能简单"填空"，
            // 因为旁人说的语气和聊天记录统计出的语气强度不同（见 sources.js 表）。
            const drafted = applyWitness(base, answers)
            const decided = resolveClaims(claimsFromWitness(drafted, { at: Date.now() })).decided
            const next = applyDecided(base, decided)
            next.meta ??= {}
            next.meta.sources = appendSource(next.meta.sources, materialRecord(MATERIAL.WITNESS, {
              at: Date.now(), label: '旁人补充语气',
            }))
            next.meta.updatedAt = Date.now()
            // 旁人补充的内容直接生效，但如果本人已经说过同样的字段，保留本人的
            await saveProfile(next)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true }))
            return
          }
          if (url.pathname.endsWith('/import') && req.method === 'POST') {
            if (!hasJsonType(req)) {
              res.writeHead(415, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['需要 application/json'] }))
              return
            }
            const body = await readJson(req, 8 * 1024 * 1024)
            const raw = String(body?.text ?? '')
            const target = String(body?.target ?? '').trim()
            if (!raw.trim()) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['没有内容'] }))
              return
            }
            if (!target) {
              // 不给 target 就别导——分不清谁是谁会把两个人的语气混成一个人
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['需要 target：说明这份记录里哪个名字是 ta'] }))
              return
            }
            const parsed = parseChatLog(raw, { filename: String(body?.filename ?? '') })
            if (!parsed.messages.length) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({
                ok: false,
                errors: [`认不出这份记录的格式（识别为 ${parsed.format}），也抠不出消息`],
              }))
              return
            }
            const split = splitBySender(parsed.messages, target)
            if (!split.theirs.length) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({
                ok: false,
                errors: [`没找到叫「${target}」的发送者`, `这份记录里的名字有：${[...new Set(parsed.messages.map((m) => m.sender).filter(Boolean))].slice(0, 10).join('、')}`],
              }))
              return
            }
            const stats = {
              voice: voiceStats(split.theirs),
              samples: pickSamples(split.theirs, 8),
              catchphrases: findCatchphrases(split.theirs, { minCount: 3, limit: 8 }),
              rhythm: rhythmStats(split.theirs),
            }
            const base = runtime.profile ?? emptyProfile()
            const claims = claimsFromChatlog(stats, { at: Date.now() })
            // 导入必须给 target，所以名字是知道的。但它只是备注名，
            // 在 trust 表里排在"用户的回忆"和"本人自述"之后——不会覆盖他们。
            // 只有档案里还没有名字时才把 target 当名字候选，否则交给
            // applyDecidedTrusted 按字段来源账本裁决（已有高可信值会被跳过）。
            if (!base.identity?.name) {
              claims.push({ field: 'identity.name', value: target, source: SOURCE.CHATLOG, at: Date.now() })
            }
            const decided = resolveClaims(claims).decided
            const { profile: merged, applied, skipped } = applyDecidedTrusted(base, decided, { at: Date.now() })
            merged.meta ??= {}
            merged.meta.sources = appendSource(merged.meta.sources, materialRecord(
              detectMaterialKind(String(body?.filename ?? ''), parsed.format),
              { at: Date.now(), messageCount: split.theirs.length },
            ))
            merged.meta.updatedAt = Date.now()
            await saveProfile(merged)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              format: parsed.format,
              total: parsed.messages.length,
              theirs: split.theirs.length,
              mine: split.mine.length,
              unclear: split.unclear.length,
              stats,
              applied,
              skipped,
            }))
            return
          }
          if (url.pathname.endsWith('/sources') && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({
              sources: runtime.profile?.meta?.sources ?? [],
              consent: runtime.profile?.meta?.consent ?? { status: 'unknown', note: '' },
              policy: sharingPolicy(runtime.profile),
            }))
            return
          }
          // ── 设置 ──
          // GET  /deskpet/settings   当前值 + 分组表单结构（前端照着画）
          // PUT  /deskpet/settings   保存一份局部补丁
          //
          // 为什么由宿主经手而不是让前端直接调 settings 服务：
          // 前端拿不到 ctx.settings 的稳定句柄（要 inject，且各宿主版本形状不一），
          // 而这里已经有 20 条路由和一个现成的鉴权面。多一层转发，少一堆版本判断。
          if (url.pathname.endsWith('/settings') && req.method === 'GET') {
            const read = readSettings(optionalService(ctx, 'settings'), SETTINGS_NAMESPACE, cfg)
            if (read.source === 'settings') dropOverrides()
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({
              ok: true,
              // 摊平成普通值再下发。volatile 引用对象没法 JSON 序列化，
              // 直接发出去会变成 {}，前端画出一排空输入框。
              values: flattenConfig(read.value),
              source: read.source,
              revision: read.revision,
              view: settingsView(flattenConfig(read.value)),
            }))
            return
          }
          if (url.pathname.endsWith('/settings') && req.method === 'PUT') {
            if (!hasJsonType(req)) {
              res.writeHead(415, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '需要 application/json' }))
              return
            }
            const body = await readJson(req, 64 * 1024)
            const patch = coercePatch(body?.patch ?? body)
            if (!patch.ok) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: patch.errors }))
              return
            }
            const service = optionalService(ctx, 'settings')
            const read = readSettings(service, SETTINGS_NAMESPACE, cfg)
            let written = null
            try {
              written = await writeSettings(service, SETTINGS_NAMESPACE, patch.value, read.revision)
            } catch (error) {
              // 保存失败必须原样告诉用户。文档明确要求：
              // "Report a rejection or a missing editor to the user instead of
              //  claiming the value was saved." 装作成功比报错更糟——
              // 用户会以为改好了，下次启动发现没改。
              res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: String(error?.message ?? error) }))
              return
            }
            // 立刻把热字段应用到内存里的 cfg。
            // 不这样做的话，保存后界面显示新值、桌宠行为还是旧的，直到下一次重启。
            Object.assign(cfg, patch.value)
            // 如果这次成功写进了配置文件，那配置文件就是唯一真源，
            // 不该再让本地覆盖层遮蔽"用户在别处改配置"的变化。
            if (written?.persisted !== false) dropOverrides()
            const appearanceOnly = Object.keys(patch.value).length > 0 &&
              Object.keys(patch.value).every((key) => key === 'appearanceStyle')
            const persisted = persistAppearanceSettings && appearanceOnly
              ? await flushPersist() : written?.persisted !== false
            if ('profilePath' in patch.value) {
              void kickProfile().catch(() => {})
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              applied: Object.keys(patch.value),
              values: flattenConfig(cfg),
              // 这次改动有没有落进配置文件。false 表示"现在生效，但下次启动会没"——
              // 前端必须把这句话显示出来，否则用户以为存住了。
              persisted,
              message: persisted ? undefined : written?.reason,
            }))
            return
          }
          // ── 像素形态形象持久化（A2/A3 生成的结果要能「存为桌宠形象」）────
          // 契约见 docs/FRONTEND-HANDOFF.md §4.4。
          // GET  /deskpet/appearance/pixel   读回已存的像素形象（无 → hasPixel:false）
          // POST /deskpet/appearance/pixel   存一份像素形象（kind: beads|pixel）
          if (url.pathname.endsWith('/appearance/pixel') && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(runtime.pixelAppearance
              ? { ok: true, hasPixel: true, image: runtime.pixelAppearance.image, kind: runtime.pixelAppearance.kind,
                  clips: runtime.pixelAppearance.clips ?? null, features: runtime.pixelAppearance.features ?? null }
              : { ok: true, hasPixel: false, image: null, kind: null, clips: null, features: null }))
            return
          }
          if (url.pathname.endsWith('/appearance/pixel') && req.method === 'POST') {
            if (!hasJsonType(req)) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 32 * 1024 * 1024)
            const image = String(body?.image ?? '').trim()
            const kind = body?.kind === 'beads' ? 'beads' : body?.kind === 'pixel' ? 'pixel' : ''
            // 只收 dataURL 或纯 base64 的 PNG。不接受裸 RGBA——那份是瞬时计算结果，
            // 持久化应该存"能直接画出来"的成品图，前端拿到就能塞进 <img>。
            if (!image || !kind) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['需要 { image: "<dataURL 或 base64 PNG>", kind: "beads"|"pixel" }'] }))
              return
            }
            // 校验是不是真 PNG：解不开就拒绝，否则前端 <img> 会静默裂图。
            let png
            try {
              const raw = image.replace(/^data:image\/png;base64,/i, '')
              png = Buffer.from(raw, 'base64')
              decodePng(png)
            } catch (error) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: [`不是合法的 PNG：${error?.message ?? error}`] }))
              return
            }
            runtime.pixelAppearance = { image: `data:image/png;base64,${png.toString('base64')}`, kind, at: Date.now() }
            runtime.pixelVersion += 1
            // 动作帧和特征跟着形象一起存：这样"形象还在，动作丢了"时能重拼，
            // 不用让用户重新上传照片（照片早就不在了）。
            const clips = body?.clips
            if (clips && typeof clips === 'object' && !Array.isArray(clips)) {
              const clean = {}
              let bad = false
              for (const [name, clip] of Object.entries(clips)) {
                if (!clip || typeof clip !== 'object' || !Array.isArray(clip.frames)) { bad = true; break }
                clean[name] = {
                  fps: Number(clip.fps) || 6,
                  loop: clip.loop === true,
                  frames: clip.frames.filter((f) => typeof f === 'string'),
                  blink: Array.isArray(clip.blink) ? clip.blink : [],
                }
              }
              if (!bad) {
                runtime.pixelAppearance.clips = clean
                // 帧表换了：能力清单跟着变，否则 brain 还在掷"已经没帧"的动作。
                syncBrainCapabilities()
              }
            }
            if (body?.features && typeof body.features === 'object' && !Array.isArray(body.features)) {
              runtime.pixelAppearance.features = body.features
            }
            const persisted = await flushPersist()
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, version: runtime.pixelVersion, persisted }))
            return
          }
          // ── 拼豆 / 像素小人（A2/A3 子智能体产物接线）─────────────────
          // 收图统一两种形状：{ png: "<base64 或 dataURL>" } 或 { width, height, rgba }。
          // 统一先归成 { width, height, rgba }，后面各路由只处理像素。
          async function imageFromBody(body) {
            if (typeof body?.png === 'string' && body.png.trim()) {
              let raw = body.png.trim()
              const comma = raw.indexOf(',')
              if (raw.startsWith('data:') && comma > 0) raw = raw.slice(comma + 1)
              return decodePng(Buffer.from(raw, 'base64'))
            }
            if (body?.width != null && body?.height != null && (body.rgba || body.data)) {
              return { width: body.width, height: body.height, rgba: body.rgba || body.data }
            }
            return null
          }
          if (url.pathname.endsWith('/beads') && req.method === 'POST') {
            if (!hasJsonType(req)) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 32 * 1024 * 1024)
            let img
            try { img = await imageFromBody(body) } catch (error) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: [String(error?.message ?? error)] })); return
            }
            if (!img) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['需要 { png: "<base64>" } 或 { width, height, rgba }'] })); return
            }
            const grid = quantize(img, { grid: body.grid || 40, mode: body.mode || 'dominant' })
            const rendered = renderBeads(grid, { cell: body.cell || 12 })
            const png = encodePng(rendered.width, rendered.height, rendered.rgba).toString('base64')
            const stats = beadStats(grid)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              grid,
              image: `data:image/png;base64,${png}`,
              width: rendered.width, height: rendered.height,
              beadCount: rendered.beadCount, filled: rendered.filled,
              colorsUsed: stats.counts.size,
            }))
            return
          }
          if (url.pathname.endsWith('/blueprint') && req.method === 'POST') {
            if (!hasJsonType(req)) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 32 * 1024 * 1024)
            let img
            try { img = await imageFromBody(body) } catch (error) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: [String(error?.message ?? error)] })); return
            }
            if (!img) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['需要 { png: "<base64>" } 或 { width, height, rgba }'] })); return
            }
            const cell = body.cellSize ?? 20
            if (!Number.isInteger(cell) || cell < 4 || cell > 256 ||
                !Number.isInteger(img.width) || !Number.isInteger(img.height) ||
                img.rgba.length !== img.width * img.height * 4 ||
                img.width > 2048 || img.height > 2048 || img.width < cell || img.height < cell) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '图纸宽高最多 2048 像素，每格需为 4–256 像素，且至少包含一格。' }))
              return
            }
            const grid = parseBlueprint(img, cell)
            const rows = grid.length
            const cols = grid[0].length
            const rgba = new Uint8Array(rows * cols * 4)
            const stats = beadStats(grid)
            for (let y = 0; y < rows; y++) {
              for (let x = 0; x < cols; x++) {
                const color = MARD221[grid[y][x]]
                if (!color) continue
                const rgb = Number.parseInt(color.slice(1), 16)
                rgba.set([rgb >>> 16, (rgb >>> 8) & 255, rgb & 255, 255], (y * cols + x) * 4)
              }
            }
            const png = encodePng(cols, rows, rgba).toString('base64')
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, grid, cols, rows, filled: stats.total,
              image: `data:image/png;base64,${png}` }))
            return
          }
          if (url.pathname.endsWith('/portrait') && req.method === 'POST') {
            if (!hasJsonType(req)) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 64 * 1024)
            const features = body?.features
            if (!features || !features.skin || !features.hairStyle || !features.hairColor || !features.gender) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['features 需要 skin / hairStyle / hairColor / gender'] })); return
            }
            let rgba
            try { rgba = assembleCharacter(features, body.opts ?? {}) } catch (error) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: [String(error?.message ?? error)] })); return
            }
            const png = encodePng(32, 32, rgba).toString('base64')
            // clips:true 时顺手把会动的帧也拼好——静态图和动作帧出自同一套特征，
            // 一次生成就能存，省得前端再要一次。
            const payload = { ok: true, image: `data:image/png;base64,${png}`, width: 32, height: 32 }
            if (body?.clips === true) {
              try {
                payload.clips = assembleClips(features, body.opts ?? {}).clips
              } catch (error) {
                payload.clipsError = String(error?.message ?? error)
              }
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(payload))
            return
          }
          // 只要动作帧（形象已经存好了，用户只是想让它动起来/换一套动作）。
          if (url.pathname.endsWith('/portrait/clips') && req.method === 'POST') {
            if (!hasJsonType(req)) { res.writeHead(415); res.end(); return }
            const body = await readJson(req, 64 * 1024)
            const features = body?.features
            if (!features || !features.skin || !features.hairStyle || !features.hairColor || !features.gender) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: ['features 需要 skin / hairStyle / hairColor / gender'] })); return
            }
            let clips
            try {
              clips = assembleClips(features, body.opts ?? {}).clips
            } catch (error) {
              res.writeHead(422, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, errors: [String(error?.message ?? error)] })); return
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, width: 32, height: 32, clips }))
            return
          }
          if (url.pathname.endsWith('/say') && req.method === 'POST') {
            // 只接受 JSON：挡住跨站的表单式提交
            const type = req.headers['content-type'] ?? ''
            if (!type.includes('application/json')) {
              res.writeHead(415); res.end(); return
            }
            const body = await readJson(req)
            const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 200) : ''
            if (!text) { res.writeHead(400); res.end(); return }
            // 对话路径：落记忆/情绪 → 生成回复 → 气泡。不再只把用户输入当气泡回显。
            const replyText = await reply(text).catch((err) => {
              // 吞掉异常不能吞掉痕迹：记一条，方便排查"为什么这条没回上"。
              ctx.logger?.warn?.(`[say] reply 失败: ${String(err?.message ?? err)}`)
              return null
            })
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, reply: replyText ?? null }))
            return
          }
          res.writeHead(404)
          res.end()
        },
      }),
    )
  }, ctx.logger)

  // ═══════════════════════════════════════════════════════════════
  // 6. 工具：情绪自报 + 记忆读写
  // ═══════════════════════════════════════════════════════════════
  const textOutput = {
    schema: { type: 'string' },
    render: (_args, text) => [{ type: 'text', text }],
  }

  /**
   * 注册一个桌宠工具，但只在 exposeTools 开着时才对模型可见。
   *
   * 为什么用 `when` 而不是「不注册」：注册表是装配期定下的，而 exposeTools
   * 是 volatile 字段——用户随时能在设置页改，不用重启插件。`when` 是**每步求值**
   * 的开关（宿主契约：ToolRegistrationOptions = { when?: (ctx) => boolean }），
   * 关掉时工具不进当步的 tool set，schema 不下发，也就没有那 1.5–2.5k tokens
   * 的固定开销；打开又立刻生效。
   *
   * 另外注意宿主的 scope 语义：tools 是「global + matching scoped 都参与」，
   * 而插件注册在宿主根 scope，所以这些工具**本来是对所有会话可见的**——
   * 这正是要收口的东西。
   */
  const registerPetTool = (definition) => ctx.tools.register(definition, {
    when: () => Boolean(cfg.exposeTools),
  })

  safe('tools', () => {
    registerPetTool({
      name: 'deskpet_feel',
      description: '报告这段交流让你各种感受的变化幅度。每次和用户交流结束后调用一次；没有新的交流就不要调用。',
      parameters: FEEL_TOOL_SCHEMA,
      output: textOutput,
      timeoutMs: 5_000,
      async execute(args) {
        const now = Date.now()
        for (const obs of observationsFromFeel(args)) {
          observe(runtime.emotion, obs, now)
        }
        if (args?.why) {
          // 只把"为什么"存成记忆，不把分数回灌给模型（否则情绪回声）
          encode(runtime.memory, {
            text: args.why,
            t: now,
            who: 'self',
            private: true,
            pad: args?.valence ?? 0,
            topics: ['感受'],
          })
        }
        persistSoon()
        return 'ok'
      },
    })

    registerPetTool({
      name: 'deskpet_remember',
      description: '把一件值得长期记住的事写进记忆。这是进入持久记忆的唯一路径。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '逐字的原文，不要改写成摘要' },
          topics: { type: 'string', description: '逗号分隔的主题标签' },
          private: { type: 'boolean', description: '这是你自己想的、不想让用户看到，就填 true' },
        },
        required: ['text'],
      },
      output: textOutput,
      timeoutMs: 5_000,
      async execute(args) {
        encode(runtime.memory, {
          text: String(args.text ?? ''),
          t: Date.now(),
          who: args.private ? 'self' : 'user',
          private: !!args.private,
          topics: String(args.topics ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          pad: runtime.emotion.values.valence ?? 0,
          source: 'tool',
        })
        persistSoon()
        return 'noted'
      },
    })

    registerPetTool({
      name: 'deskpet_recall',
      description: '按关键词回忆相关的长期记忆。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '要回忆什么' } },
        required: ['query'],
      },
      output: textOutput,
      timeoutMs: 5_000,
      async execute(args) {
        const hits = recall(runtime.memory, { query: String(args.query ?? ''), now: Date.now() })
        return buildEvidence(hits, { now: Date.now() }) || '（没有想起来什么）'
      },
    })

    // ── 档案摄入 ──
    // 为什么做成工具而不是只做 UI：用户最自然的路径是在对话里说
    // "我想把你做成我一个朋友的数字分身"，而不是去翻设置页表单。
    // 模型读到这句就能主动开问，用户只要回答。
    registerPetTool({
      name: 'deskpet_intake',
      description: [
        '录入一位真实人物的档案（数字分身）。',
        '用法：用户说想创建/修改某个人的分身时，先不带参数调用一次拿到问题清单和当前进度，',
        '然后在对话里把问题逐个问用户。拿到回答后再调用一次，带上 answers。',
        '所有问题都可以跳过——跳过就是"不知道"，比编造好。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          answers: {
            type: 'object',
            description: '用户这一轮回答。键是问题 id（name/samples/voice/summary/role/conflict/emotion/rhythm/boundaries/triggers），值是用户原话。不要改写，原样传。',
            additionalProperties: { type: 'string' },
          },
          extracted: {
            type: 'object',
            description: '可选：你按 extract 指令整理出的结构化字段。只有你真的理解语义时才传，拿不准就只传 answers，让确定性解析处理。',
          },
          finish: {
            type: 'boolean',
            description: 'true 表示录入结束，保存档案。false/省略表示还要继续问。',
          },
        },
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 15_000,
      async execute(args) {
        const answers = args?.answers && typeof args.answers === 'object' ? args.answers : {}
        const merged = { ...(runtime.profile?.__answers ?? {}), ...answers }

        if (!args?.finish) {
          // 只是问进度：把下一个问题和抽取指令给模型
          const q = nextQuestion(merged)
          const done = completeness(merged)
          const parts = []
          if (q) {
            parts.push(`下一个要问的：${q.ask}`)
            if (q.hint) parts.push(`（提示：${q.hint}）`)
            parts.push(`问题 id：${q.id}`)
          } else {
            parts.push('问题都问完了。带 finish:true 保存。')
          }
          parts.push(`进度：${done.got}/${done.total}${done.usable ? '（已经够用了）' : ''}`)
          if (Object.keys(merged).length) {
            parts.push('')
            parts.push('用户已经说的：')
            for (const [k, v] of Object.entries(merged)) {
              const text = Array.isArray(v) ? v.join(' / ') : String(v)
              if (text.trim()) parts.push(`- ${k}: ${text}`)
            }
          }
          return parts.join('\n')
        }

        // 结束：解析 + 保存
        let profile = applyDeterministic(runtime.profile ?? emptyProfile(), merged)
        if (args?.extracted) profile = mergeExtraction(profile, args.extracted)
        profile.__answers = merged
        profile.meta.updatedAt = Date.now()
        if (cfg.profileConsent && profile.meta.consent.status === 'unknown') {
          profile.meta.consent.status = cfg.profileConsent
        }
        const check = validateProfile(profile)
        if (!check.ok) return `档案还不能保存：${check.errors.join('；')}`
        await saveProfile(profile)
        const lines = [`已保存「${profile.identity.name}」的档案。`]
        if (check.warnings.length) {
          lines.push('')
          lines.push('几点提醒：')
          for (const w of check.warnings) lines.push(`- ${w}`)
        }
        const missing = QUESTIONS.filter((q) => !merged[q.id]).map((q) => q.id)
        if (missing.length) {
          lines.push('')
          lines.push(`没填的：${missing.join('、')}。以后想补随时说。`)
        }
        return lines.join('\n')
      },
    })

    // ── 渠道选择 ──
    // 让模型能把"该用哪条路收集"这件事讲清楚。用户不会主动想到
    // "问本人"和"问自己"得到的东西不一样，这需要有人告诉他。
    registerPetTool({
      name: 'deskpet_collect',
      description: [
        '说明有哪几种方式可以收集一个人的资料，并给出当前建议。',
        '用户提到"我想做一个朋友的分身""怎么把这个人的资料给你"时调用。',
        '四种方式：',
        '1) 你自己回忆（问事件，不问标签）；',
        '2) 让 ta 本人填一份表单（能拿到价值观和底线，也能合法拿到授权）；',
        '3) 导入聊天记录（能得到最准的语气、口癖和作息）；',
        '4) 自己手写或手改档案。',
        '可以混用，收益最高的通常是 3 + 2。',
      ].join(''),
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: textOutput,
      timeoutMs: 5_000,
      async execute() {
        const have = runtime.profile
        const sources = have?.meta?.sources ?? []
        const consent = have?.meta?.consent?.status ?? 'unknown'
        const lines = []
        if (!have) {
          lines.push('现在还没有档案。可以从这几种方式里挑一种开始：')
        } else {
          lines.push(`已经有「${have.identity?.name || '未命名'}」的档案了。`)
        }
        lines.push('')
        lines.push('· 你自己回忆 —— 我在对话里问你，问的是具体发生过的事，不是性格标签。')
        lines.push('  能拿到：说话方式、冲突模式、你知道的相处细节。')
        lines.push('  拿不到：ta 心里真正在意什么、ta 本人的底线。')
        lines.push('')
        lines.push('· 让 ta 本人填一份表单 —— 我给你一段话，你发给 ta，ta 挑愿意答的答。')
        lines.push('  能拿到：价值观、底线、生气时的真实反应。')
        lines.push('  额外好处：这是唯一能正当拿到"对方同意"的方式。')
        lines.push('  注意：本人答不准自己的口头禅，那部分要靠别的渠道。')
        lines.push('')
        lines.push('· 导入聊天记录 —— 微信/QQ 导出的文件，或者直接从聊天里复制的文字。')
        lines.push('  能拿到：最准的语气、高频口癖、活跃时段、句长习惯。')
        lines.push('  拿不到：任何内心活动。文本里只有表现，没有想法。')
        lines.push('')
        lines.push('· 自己手写 —— 直接改档案文件，想怎么写怎么写。')
        lines.push('')
        if (sources.length) {
          lines.push('目前的素材：')
          for (const s of sources) {
            const when = s.at ? new Date(s.at).toLocaleDateString('zh-CN') : '时间不明'
            const count = s.messageCount ? `，${s.messageCount} 条消息` : ''
            lines.push(`- ${s.label || s.kind}（${when}${count}）`)
          }
          lines.push('')
        }
        const policy = sharingPolicy(have)
        lines.push(`授权状态：${consent === 'granted' ? '对方已同意' : consent === 'self' ? '你自己的记忆，对方不知情' : '未确认'}`)
        for (const r of policy.reasons) lines.push(`  ${r}`)

        // 追问捡回来的信息要主动交代。我自己判断不了那句话是不是在回答桌宠，
        // 所以不能悄悄写进去就算完 —— 得让用户知道有这回事、并且能撤。
        const waiting = pendingClaims(have)
        if (waiting.length) {
          lines.push('')
          lines.push(`另外，我从最近的对话里记下了 ${waiting.length} 条信息，还没跟你确认过：`)
          for (const c of waiting.slice(0, 5)) lines.push(`- ${describeClaim(c)}`)
          if (waiting.length > 5) lines.push(`- 还有 ${waiting.length - 5} 条`)
          lines.push('  这些可能是你在回答我提的问题，也可能你压根在跟助手说话。')
          lines.push('  不对的话跟我说一声，我撤掉；也可以直接改档案。')
        }
        return lines.join('\n')
      },
    })
  }, ctx.logger)

  // ── 记忆槽位：关于某件事/某个人/某个话题的累积事实 ──
  safe('tools/slots', () => {
    registerPetTool({
      name: 'deskpet_slot',
      description: [
        '记下或更新一条"关于某件事/某个人/某个话题"的累积信息。',
        '和 deskpet_remember 的区别：remember 是流水账（今天说了什么），',
        'slot 是档案（这件事现在到哪一步了）。同一件事第二次提到时用它更新，不要新建。',
        '域：project=在做的事 / person=相关的人 / topic=长期关注的话题 / self=关于用户本人。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          domain: { type: 'string', enum: DOMAINS, description: '归到哪个域' },
          title: { type: 'string', description: '≤30 字，不要写"今天""最近"这类时间词' },
          summary: { type: 'string', description: '一句话现状，会显示在目录里' },
          aliases: { type: 'array', items: { type: 'string' }, description: '别名，用来以后认出它' },
          content: { type: 'string', description: '这次新知道的事。**必须写绝对日期**，不要写"今天"' },
          icon: { type: 'string', description: '一个 emoji' },
        },
        required: ['domain', 'title', 'content'],
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 5_000,
      async execute(args) {
        const r = upsertSlot(runtime.slots, {
          domain: args.domain,
          title: args.title,
          summary: args.summary,
          aliases: args.aliases,
          content: args.content,
          icon: args.icon,
        })
        if (!r.slot) return `没记上：${r.reason ?? '原因不明'}`
        persistSoon()
        const warn = validateSlot(r.slot).warnings
        const head = r.action === 'created' ? `新建了「${r.slot.title}」` : r.action === 'updated' ? `更新了「${r.slot.title}」` : `「${r.slot.title}」已经有了（${r.reason}），没重复记`
        return warn.length ? `${head}。提醒：${warn.join('；')}` : head
      },
    })

    registerPetTool({
      name: 'deskpet_slot_read',
      description: '看某条累积信息的完整内容，或列出某个域里都有哪些。不带参数就是列目录。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要看的那条的 id' },
          domain: { type: 'string', enum: DOMAINS, description: '只看这个域' },
        },
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 5_000,
      async execute(args) {
        if (args.id) {
          const slot = readSlot(runtime.slots, args.id)
          if (!slot) return `没有 id 为「${args.id}」的条目`
          return `【${slot.title}】${slot.summary ? `\n${slot.summary}` : ''}\n\n${slot.main_md || '（还没有正文）'}`
        }
        // 这里带 id：用户/模型要能按 id 接着读全文。
        const idx = renderSlotIndex(runtime.slots, { maxPerDomain: 20, withId: true })
        return idx || '还没有任何条目。'
      },
    })
  }, ctx.logger)

  // ── 承诺：答应过但还没做的事 ──
  safe('tools/commitments', () => {
    registerPetTool({
      name: 'deskpet_promise',
      description: [
        '记下一件"还没发生、将来要做"的事，或标记它做完了。',
        '用户说"我明天交""周末去看看""等我忙完找你"时用 add；',
        '说"交了""搞定了""做完了"时用 done。',
        '它会在约定时间到了之后主动问一句，不用你提醒。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'done', 'drop', 'list'], description: '做什么' },
          title: { type: 'string', description: '这件事叫什么。≤20 字，不要带时间词' },
          due: { type: 'string', description: 'YYYY-MM-DD 或 YYYY-MM-DD HH:MM。**没明确说就留空**，不要推断' },
          detail: { type: 'string', description: '补充信息' },
          direction: { type: 'string', enum: ['user', 'pet', 'both'], description: '谁要做的：user=用户 / pet=你 / both=一起' },
          source: { type: 'string', description: '用户的原话片段' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 5_000,
      async execute(args) {
        if (args.action === 'list') {
          const open = renderOpenCommitments(runtime.commitments, Date.now())
          return open || '现在没有挂着的事。'
        }
        if (args.action === 'done') {
          const r = completeCommitment(runtime.commitments, args.title ?? '')
          persistSoon()
          if (!r.ok) return `没找到：${r.reason}`
          return r.action === 'already' ? `「${r.commitment.title}」之前就记过了` : `好，把「${r.commitment.title}」标成做完了`
        }
        if (args.action === 'drop') {
          const r = dropCommitment(runtime.commitments, args.title ?? '')
          persistSoon()
          return r.ok ? `删掉「${r.commitment.title}」了` : `没找到：${r.reason}`
        }
        if (!args.title) return '得先告诉我是哪件事'
        const r = addCommitment(runtime.commitments, {
          title: args.title,
          due: args.due,
          detail: args.detail,
          direction: args.direction,
          source: args.source,
        })
        persistSoon()
        if (!r.ok) return `没记上：${r.reason}`
        if (r.action === 'merged') return `「${r.commitment.title}」之前就记着了${r.commitment.due ? `，${r.commitment.due} 之前` : ''}`
        return `记下了：${r.commitment.title}${r.commitment.due ? `（${r.commitment.due}）` : ''}`
      },
    })
  }, ctx.logger)

  // ── 日记：它自己的一天 ──
  safe('tools/diary', () => {
    registerPetTool({
      name: 'deskpet_diary',
      description: [
        '看它自己写的日记，或者让它补写某一天的。',
        '日记是它自己的视角（第三人称写用户），不是聊天记录。',
        '用户问"你最近怎么样""还记得前几天吗"时可以用这个看看它在想什么。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['recent', 'write', 'read'], description: 'recent=最近几篇 / write=补写某天 / read=看某天' },
          date: { type: 'string', description: 'YYYY-MM-DD，write 和 read 时必填' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 30_000,
      async execute(args) {
        if (args.action === 'recent') {
          const t = renderRecentJournals(runtime.diaries, 7)
          return t ? `最近几天：\n${t}` : '还没写过日记。'
        }
        const date = args.date || todayKey()
        const found = runtime.diaries.find((d) => d.date === date)
        if (args.action === 'read') {
          if (!found) return `${date} 那天没有日记。`
          return journalToMarkdown(found)
        }
        // write
        const r = await writeDiary(date, { force: true })
        if (!r.ok) return `写不了：${r.reason}`
        return journalToMarkdown(r.journal)
      },
    })
  }, ctx.logger)

  // 供同页第三方只读（服务名带后缀避免与生态同名冲突；Cordis 同名 provide 会直接抛错）
  // beat / flush 是给测试和调试用的：心跳是 setInterval 驱动的，外部没法直接推进它，
  // 于是"承诺到期会不会真的开口"这件事就永远测不到端到端。
  safe('provide', () => ctx.provide('deskpetApi', {
    getState: currentState,
    flush: flushPersist,
    beat: (at) => heartbeat(at),
    /**
     * 触发一个自主行为信号。服务端目前没有"用户点桌宠"的 HTTP 事件（点击在
     * 前端浮层里），所以 poked 先留这个接口：前端/宿主拿到点击事件时可以直接调
     * deskpetApi.poke()，不必等后端加路由。未知 kind 由 brain 自己忽略。
     */
    poke: (text) => runtime.brain?.dispatch?.({ kind: 'poked', text: typeof text === 'string' ? text : '' }),
    dispatch: (trigger) => runtime.brain?.dispatch?.(trigger),
    /** 下面三个给测试 / 调试用：读动作、按指定能力重同步、看当前能演的动作。 */
    getBrainState: () => runtime.brain?.snapshot?.() ?? null,
    syncCapabilities: (caps) => syncCapabilities(runtime.brain, caps ?? buildCapabilities({})),
    availableActions: () => runtime.brain?.availableActions?.() ?? [],
  }), ctx.logger)
}

/**
 * 追加一条素材来源记录。**同类型可以重复**——导了三次微信就是三条，
 * 各带各的消息数。去重会让用户看不出到底导进了什么。
 */
function appendSource(list, record) {
  const out = Array.isArray(list) ? list.slice() : []
  out.push(record)
  return out
}

/** 读 JSON body。profile 带全量记忆时可能比对话大得多，所以上限可调。 */
function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve) => {
    let body = ''
    let overflow = false
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > limit) {
        overflow = true
        req.destroy()
      }
    })
    req.on('end', () => {
      // 超限时 body 是残缺的：JSON.parse 要么抛错、要么解析出一半内容当成功，
      // 两种都错。直接判失败，不让半截数据往下走。
      if (overflow) { resolve(null); return }
      try { resolve(JSON.parse(body)) } catch { resolve(null) }
    })
    req.on('error', () => resolve(null))
  })
}

/**
 * 请求体是不是声明了 JSON。
 *
 * 存在的理由不只是洁癖：`text/plain` 的表单可以跨站直接提交（不需要预检），
 * 而 `application/json` 会触发 CORS 预检，浏览器替我们挡掉一批跨站写入。
 * 所以写操作一律先验这个头。
 */
function hasJsonType(req) {
  const type = req?.headers?.['content-type'] ?? ''
  return String(type).toLowerCase().includes('application/json')
}

function extractText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n')
  }
  return ''
}

function clamp01(x) {
  return Math.max(0, Math.min(1, Number(x) || 0))
}
