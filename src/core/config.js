// 配置层：把 schemastery 的 Config 变成「能读、能校验、能渲染成表单」的东西。
//
// 为什么需要单独一层（而不是直接用 Config）：
//
// 1. **volatile 引用。** 宿主 0.2.2 起，声明了 `.extra('volatile', true)` 的字段
//    在运行时是一个**带 get() 的引用对象**，不是值本身。直接 `Config(config)` 会把
//    这个引用对象当成值来校验，报类型错。所以必须先用 configValue() 摊平成值，
//    再交给 Config 补默认值。
//    （出处：本机 dsh-mindmap-xmind/index.js:133-136 的 configValue，注释原文
//     「0.1.7+ 的 Config 字段可能是随设置变更而更新的 volatile 引用」。）
//
// 2. **UI 元数据。** schemastery 的 .description() 是给开发者看的，不适合直接当
//    表单标题：`modelSource` 需要三个中文选项，`appearanceStyle` 需要形态说明。
//    这些都得手写，不能从 schema 里猜。
//
// 3. **写入校验。** 设置页会收到浏览器发来的任意 JSON。必须先按已知字段白名单和
//    类型校验，非法数据不能进到 settings.update()——那会把用户的配置文件写坏。

/**
 * volatile 字段可能是引用对象，也可能就是普通值。
 * 摊平它。非对象、无 get 的原样返回。
 */
export function configValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
}

/** 设置页的分组。顺序即显示顺序。 */
export const GROUPS = [
  {
    id: 'basic',
    label: '基本',
    hint: '它叫什么、开不开、要不要多一层自己的性格。',
  },
  {
    id: 'talk',
    label: '它怎么说话',
    hint: '什么时候开口、用哪个模型说、要不要额外花钱。',
  },
  {
    id: 'isolation',
    label: '隔离',
    hint: '桌宠不许改你的助手。这几项默认关着，打开才会影响你别的对话；它自己说话不靠它们。',
  },
  {
    id: 'persona',
    label: '你在复刻谁',
    hint: '留空就只是一个通用的桌宠；填了人物档案，它才开始像某一个人。',
  },
  {
    id: 'memory',
    label: '它记什么',
    hint: '这几项关掉都不会丢已有记忆，只是它不再做那件事。',
  },
  {
    id: 'shape',
    label: '它长什么样',
    hint: '只有像素小人（星露谷风）这一种形态：上传真人照片生成，或直接调肤色/发色/衣服。',
  },
]

/**
 * 表单字段表。
 *
 * 为什么手写而不是从 Config 反射：schema 里没有「这个字段该用什么控件」
 * 「什么时候该灰掉」「提示语人话怎么说」这些信息。硬猜出来的表单会难用。
 *
 * 每个字段：
 *   key     —— 与 Config 的键一一对应
 *   group   —— GROUPS 的 id
 *   type    —— 'boolean' | 'string' | 'text' | 'number' | 'enum' | 'color'
 *   label   —— 表单上显示的标题
 *   hint    —— 标题下面那行灰色小字（解释这个开关到底影响什么）
 *   options —— type=enum 时的 [{value,label}]
 *   min/max/step —— type=number 时
 *   showIf  —— (values) => boolean，不满足时该行灰掉（但仍可保存）
 *   placeholder
 */
export const FIELDS = [
  {
    key: 'enabled',
    group: 'basic',
    type: 'boolean',
    label: '启用',
    hint: '关掉后它从桌面上消失，也不再主动开口。已有的记忆和档案都还在，重新打开就接着用。',
  },
  {
    key: 'petName',
    group: 'basic',
    type: 'string',
    label: '名字',
    hint: '没有人物档案时它用这个名字。填了档案的话，档案里的名字优先。',
    placeholder: '小桌宠',
  },
  {
    key: 'persona',
    group: 'basic',
    type: 'text',
    label: '额外性格描述',
    hint: '追加在默认人格之后。只在没有人物档案时起作用——有档案时人格由档案决定，这一项会被忽略。',
    placeholder: '比如：说话简短，不问重复的问题',
  },

  {
    key: 'allowProactive',
    group: 'talk',
    type: 'boolean',
    label: '允许主动开口',
    hint: '默认开。开口前要过四道闸门：你在忙时不说、深夜不说、同一件事不反复说、一天不会超过几次。',
  },
  {
    key: 'enableWhisper',
    group: 'talk',
    type: 'boolean',
    label: '允许用模型生成碎碎念',
    hint: '默认关。开着会用你自己的模型额度说一句 20 字以内的话；关着它只说内置台词，不额外花钱。',
  },
  {
    key: 'enableTTS',
    group: 'talk',
    type: 'boolean',
    label: '把话读出来',
    hint: '默认关。开着会用浏览器/系统自带的语音合成念气泡文字，不花钱、不联网；不支持的机器自动安静。',
  },
  {
    key: 'modelSource',
    group: 'talk',
    type: 'enum',
    label: '说话用哪个模型',
    hint: '推荐「跟随当前对话」——你在 DSH 里换模型，它会自动跟着换，不用回来改。',
    options: [
      { value: 'follow', label: '跟随当前对话（推荐）' },
      { value: 'custom', label: '指定服务商与模型' },
      { value: 'local', label: '不调模型，只用内置台词' },
    ],
  },
  {
    key: 'customProvider',
    group: 'talk',
    type: 'string',
    label: '服务商',
    hint: '只在上一项选了「指定服务商与模型」时用到。留空则跟随当前对话。',
    showIf: (values) => values.modelSource === 'custom',
    placeholder: 'deepseek',
  },
  {
    key: 'customModel',
    group: 'talk',
    type: 'string',
    label: '模型名',
    hint: '同上。指定的模型万一挂了，会自动退回到你当前的对话模型，不会从此一句话都不说。',
    showIf: (values) => values.modelSource === 'custom',
    placeholder: 'deepseek-v4.1-flash',
  },

  {
    key: 'injectPersona',
    group: 'isolation',
    type: 'boolean',
    label: '注入人格到当前对话',
    hint: '默认关。打开后你的助手会变成桌宠语气（短、口语、有点脾气）。插件装在 DSH profile 根层时，这段提示是全局的——每个会话、每个子代理都吃到。桌宠自己的对话不靠它，关掉不影响它开口。',
  },
  {
    key: 'exposeTools',
    group: 'isolation',
    type: 'boolean',
    label: '把桌宠工具暴露给对话',
    hint: '默认关。打开后每个请求都要多带 9 份工具 schema（约 1.5–2.5k tokens），并且它可以在你的对话里调自己的记忆接口。',
  },
  {
    key: 'watchSessions',
    group: 'isolation',
    type: 'boolean',
    label: '旁观你的 DSH 对话并记事',
    hint: '默认关闭。开启后，桌宠可以把普通 DSH 会话里的用户消息写入自己的记忆。桌宠输入框的记忆和避开忙碌时段的功能照常工作。',
  },

  {
    key: 'profilePath',
    group: 'persona',
    type: 'string',
    label: '人物档案路径',
    hint: '.md 或 .json。相对路径以 $DSH_HOME 为基准。留空则回落成通用桌宠人格。',
    placeholder: 'profiles/xiaolin.md',
  },
  {
    key: 'profileConsent',
    group: 'persona',
    type: 'enum',
    label: '素材授权',
    hint: '决定这份档案能不能分享出去。有敏感话题的档案，即使选了「已同意」也不会允许公开发布。',
    options: [
      { value: 'unknown', label: '未确认' },
      { value: 'self', label: '我自己记的' },
      { value: 'granted', label: '对方知情并同意' },
    ],
  },

  {
    key: 'allowCuriosity',
    group: 'memory',
    type: 'boolean',
    label: '允许反过来问你',
    hint: '每天最多两个问题，问过没答就降权；越熟才问越私密的事。',
  },
  {
    key: 'allowCommitments',
    group: 'memory',
    type: 'boolean',
    label: '记住你答应过的事',
    hint: '到时间了问一句。你提过之后它不再催，每件最多三次。',
  },
  {
    key: 'allowReminisce',
    group: 'memory',
    type: 'boolean',
    label: '允许它自己想起来',
    hint: '共同经历偶尔会聊起。和「主动开口」是两道独立开关，两个都开它才会开口。',
  },
  {
    key: 'allowDiary',
    group: 'memory',
    type: 'boolean',
    label: '每天写一篇日记',
    hint: '只有它自己看得见，不进对话。空白的一天不会调模型，不花钱。',
  },

  {
    key: 'appearanceStyle',
    group: 'shape',
    type: 'enum',
    label: '桌宠形态',
    hint: '只有像素小人这一种形态了（星露谷风、能换肤色/发色/衣服）。',
    options: [
      { value: 'pixel', label: '星露谷像素小人' },
    ],
  },
  {
    key: 'pixelSkin',
    group: 'shape',
    type: 'color',
    label: '肤色',
    hint: '十六进制颜色。只在像素小人形态下生效。',
    showIf: (values) => values.appearanceStyle === 'pixel',
    placeholder: '#f2c994',
  },
  {
    key: 'pixelHair',
    group: 'shape',
    type: 'color',
    label: '发色',
    hint: '十六进制颜色。只在像素小人形态下生效。',
    showIf: (values) => values.appearanceStyle === 'pixel',
    placeholder: '#6b4226',
  },
  {
    key: 'pixelCloth',
    group: 'shape',
    type: 'color',
    label: '衣服颜色',
    hint: '十六进制颜色。只在像素小人形态下生效。',
    showIf: (values) => values.appearanceStyle === 'pixel',
    placeholder: '#7cb82e',
  },
]

/** 所有已知键。校验时当白名单用。 */
export const KEYS = Object.freeze(FIELDS.map((field) => field.key))

const FIELD_BY_KEY = new Map(FIELDS.map((field) => [field.key, field]))

/**
 * 把一份（可能含 volatile 引用的）配置摊平成一个普通对象，再交给 schema 补默认值。
 *
 * 单个字段不合法时**只丢那一个字段**，不让整份配置回落到默认值——
 * 否则用户改错一个数字，其余 16 项全被重置，而且界面上看不出来为什么。
 */
export function resolveConfig(Config, source) {
  const raw = {}
  for (const key of KEYS) {
    const value = configValue(source?.[key])
    if (value !== undefined) raw[key] = value
  }
  const build = (input) => {
    // Config(raw) 出来的不是普通对象：声明了 volatile 的字段是 { get() } 包装。
    // 直接返回它，调用方读到的就是包装对象本身而不是值——
    // 表现为 `cfg.profileConsent` 是个对象，往字符串字段里一塞就静默写坏。
    // 所以这里就地摊平，让 resolveConfig 名副其实地返回"解析好的值"。
    const built = Config(input)
    const plain = {}
    for (const key of KEYS) plain[key] = configValue(built[key])
    return plain
  }
  try {
    return build(raw)
  } catch {
    const kept = {}
    for (const key of KEYS) {
      if (raw[key] === undefined) continue
      try {
        Config({ [key]: raw[key] })
        kept[key] = raw[key]
      } catch {
        // 这一项非法，丢掉。Config 会给它补默认值。
      }
    }
    try {
      return build(kept)
    } catch {
      return build({})
    }
  }
}

/**
 * 校验一份来自浏览器的补丁。
 *
 * 三道检查，缺一不可：
 *   1. 键名必须在白名单里（否则用户能把任意字段塞进配置文件）
 *   2. 类型必须对（boolean 传成字符串 'false' 会被当真值，是最常见的坑）
 *   3. enum 必须是已知选项之一
 *
 * 返回 { ok: true, value } 或 { ok: false, errors: [{ key, message }] }。
 * 部分成功、部分失败算失败——设置页一次保存要么全成要么全不成。
 */
export function coercePatch(patch) {
  const errors = []
  const value = {}

  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: [{ key: '', message: '需要一份 JSON 对象' }] }
  }

  for (const [key, incoming] of Object.entries(patch)) {
    const field = FIELD_BY_KEY.get(key)
    if (!field) {
      errors.push({ key, message: '没有这个设置项' })
      continue
    }
    const coerced = coerceOne(field, incoming, errors)
    if (coerced !== undefined) value[key] = coerced
  }

  return errors.length ? { ok: false, errors } : { ok: true, value }
}

function coerceOne(field, incoming, errors) {
  switch (field.type) {
    case 'boolean':
      if (typeof incoming !== 'boolean') {
        errors.push({ key: field.key, message: '需要 true 或 false' })
        return undefined
      }
      return incoming

    case 'number': {
      const n = typeof incoming === 'number' ? incoming : Number(incoming)
      if (!Number.isFinite(n)) {
        errors.push({ key: field.key, message: '需要一个数字' })
        return undefined
      }
      if (field.min !== undefined && n < field.min) {
        errors.push({ key: field.key, message: `不能小于 ${field.min}` })
        return undefined
      }
      if (field.max !== undefined && n > field.max) {
        errors.push({ key: field.key, message: `不能大于 ${field.max}` })
        return undefined
      }
      return n
    }

    case 'enum':
      if (!field.options.some((option) => option.value === incoming)) {
        errors.push({
          key: field.key,
          message: `只能是 ${field.options.map((option) => option.value).join(' / ')} 之一`,
        })
        return undefined
      }
      return incoming

    case 'color':
      if (typeof incoming !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(incoming)) {
        errors.push({ key: field.key, message: '需要 #RRGGBB 形式的十六进制颜色' })
        return undefined
      }
      return incoming.toLowerCase()

    default:
      if (typeof incoming !== 'string') {
        errors.push({ key: field.key, message: '需要一段文字' })
        return undefined
      }
      return incoming
  }
}

/**
 * 渲染用的视图：分组 + 每项的当前值与「是否该显示」。
 *
 * `visible` 是**给界面灰掉用的，不是给保存用的**——灰掉的项照样能保存，
 * 因为它可能在用户切回另一个选项时才有意义。把灰掉的项从提交里剔掉
 * 会在用户没注意的时候悄悄改掉他的配置。
 */
export function settingsView(values) {
  const resolved = values ?? {}
  return GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    hint: group.hint,
    // 键名必须是 items —— 前端读的就是 group.items（client.js:616/623/675），
    // 曾经这里写的是 fields，设置页会直接 TypeError。
    items: FIELDS.filter((field) => field.group === group.id).map((field) => ({
      key: field.key,
      type: field.type,
      label: field.label,
      hint: field.hint,
      value: resolved[field.key],
      visible: field.showIf ? Boolean(field.showIf(resolved)) : true,
      ...(field.options ? { options: field.options } : {}),
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.max !== undefined ? { max: field.max } : {}),
      ...(field.step !== undefined ? { step: field.step } : {}),
      ...(field.placeholder ? { placeholder: field.placeholder } : {}),
    })),
  }))
}

// ─────────────────────────────────────────────────────────────
// 设置服务的读写层
// ─────────────────────────────────────────────────────────────
//
// 宿主 0.2.2 的 settings 服务只有 describe/update/replace/mutate，
// **没有 0.1.x 的 register**。所以写入统一走 update(ns, patch, revision)。
//
// 关键约束（文档原文）："Report a rejection or a missing editor to the user
// instead of claiming the value was saved." —— 服务不在、或宿主拒绝写入时，
// **必须把失败原样告诉用户**，不能装作保存成功、让用户以为改好了。

/** 这是不是 0.2.x 的 settings 服务面。 */
export function isSettingsService(value) {
  try {
    return Boolean(value)
      && typeof value.describe === 'function'
      && typeof value.update === 'function'
  } catch {
    return false
  }
}

/**
 * 从 describe() 的返回里找出我们这个 ns 的那一条。
 *
 * 返回形状有三代差异，都兜住：
 *   - 0.2.x 远端：直接返回描述符数组
 *   - 早期代理：包一层 { ok: true, value: [...] }
 *   - 更早：{ result: { value: [...] } }
 */
export function descriptorOf(described, ns) {
  const list = Array.isArray(described)
    ? described
    : described?.ok === true && Array.isArray(described.value)
      ? described.value
      : Array.isArray(described?.result?.value)
        ? described.result.value
        : Array.isArray(described?.value?.namespaces)
          ? described.value.namespaces
          : []
  return list.find((row) => row?.ns === ns) ?? null
}

/**
 * 读当前设置。
 *
 * `fallback` 是插件启动时的入口配置（可能含 volatile 引用），
 * describe 里拿不到时用它兜底——这样在还没有 settings 服务的宿主上，
 * `GET /deskpet/settings` 照样能返回一份可用值，而不是 500。
 */
export function readSettings(service, ns, fallback) {
  if (!isSettingsService(service)) {
    return { ok: true, value: fallback ?? {}, source: 'fallback', revision: undefined }
  }
  try {
    const descriptor = descriptorOf(service.describe(), ns)
    if (!descriptor) {
      return { ok: true, value: fallback ?? {}, source: 'fallback', revision: undefined }
    }
    // **永远和 fallback 合并**，不能只在 live 不是对象时合并。
    // 描述符里的 value 只含"用户显式改过的字段"，schema 默认值不在里面；
    // 直接拿它当全量下发，前端会得到一排 undefined，画出来是空输入框，
    // 用户一保存就把自己没碰过的字段全清空了。
    const live = descriptor.value
    const merged = { ...flattenConfig(fallback), ...(live && typeof live === 'object' ? flattenConfig(live) : {}) }
    return {
      ok: true,
      value: merged,
      source: 'settings',
      revision: typeof descriptor.revision === 'number' ? descriptor.revision : undefined,
    }
  } catch (error) {
    return { ok: false, message: `读取设置失败：${error?.message ?? error}` }
  }
}

/**
 * 写设置。
 *
 * 两个必须点：
 *   1. **把 revision 传下去。** 宿主用它做乐观锁；不传就等于允许覆盖别人刚改的内容。
 *      拿不到 revision（回落到 fallback）时传 undefined，让宿主自己决定。
 *   2. **失败必须抛出。** 由路由层转成 500 + 原文，前端才敢告诉用户"没保存成功"。
 *
 * 唯一的例外是"根本没有设置服务"：那不是失败，是这台宿主存不了。
 * 这种情况返回 `{persisted:false}` 并让调用方**内存生效**——
 * 用户这一次用得舒服，但我们要如实告诉他下次启动会没。
 * 直接抛错会让他在这种宿主上一个字都改不了，那只是把我们的实现难题丢给用户。
 */
export async function writeSettings(service, ns, patch, revision) {
  if (!isSettingsService(service)) {
    return {
      persisted: false,
      reason: '这个 profile 没有设置服务，改动只在本次运行里有效。要长期生效请直接编辑 cordis.patch.yml 里 deskpet 那一项的 config。',
    }
  }
  await service.update(ns, patch, revision)
  return { persisted: true }
}

/**
 * 设置命名空间 = patch 里那一行的 id。
 *
 * 两者必须一致：宿主按 entry id 找描述符，写错了就是"设置服务在、但查不到你"，
 * 表现出来是设置页永远显示默认值、保存后弹回。这不是假设——mindmap 插件里
 * SETTINGS_NAMESPACE 与 cordis.patch.yml 的 id 就是同一个字符串。
 */
export const SETTINGS_NAMESPACE = 'deskpet'

/**
 * 把配置摊平成纯值，供 JSON 下发。
 *
 * volatile 字段是带 get() 的引用对象，JSON.stringify 会把它序列化成 {}，
 * 前端就画出一排空输入框。所以下发前必须逐个摊平。
 */
export function flattenConfig(source) {
  const out = {}
  for (const key of KEYS) {
    const value = configValue(source?.[key])
    if (value !== undefined) out[key] = value
  }
  return out
}
