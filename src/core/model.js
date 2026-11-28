// 模型来源（零依赖纯逻辑）—— 桌宠"跟着用户当前的模型走"。
//
// 核心问题：桌宠要说话就得调模型，但**用户的凭据、服务商、模型名都不该由插件猜**。
// 猜的后果：①用户改了默认模型，桌宠还在用旧的（或根本没配 key）→ 一句也说不出来；
// ②桌宠在用户不知情时花掉另一个服务商的钱；③把 API Key 抄进插件配置，泄漏面翻倍。
//
// 解法：宿主已经有 `agentDefaultModel.currentSelection()` —— 它就是当前对话在用的那个
// provider/model，凭据也由宿主自己解析（`deepseekAccount.resolveToken(url)`）。
// 桌宠只读这个指针，不碰凭据、不存 key。用户换了模型，桌宠自动跟着换。
//
// 出处：PC2005-cloud/dsh-pet 的 src/host/model-selection.ts（MIT）验证了这个思路，
// 它的注释写明"两个字段都留空时，行为就是跟随当前对话"。
//
// 三种来源，按优先级：
//   'follow'  —— 跟随当前对话（默认，推荐）
//   'custom'  —— 用户明确指定的 provider/model（高级用户想给桌宠单独用小模型省钱）
//   'local'   —— 本地台词池，不调模型（零成本，也是所有失败路径的兜底）

/** 模型来源模式 */
export const MODEL_SOURCE = Object.freeze({
  FOLLOW: 'follow',
  CUSTOM: 'custom',
  LOCAL: 'local',
})

/** 把 {provider, model} 规范化：两个都非空才有效，否则 undefined。
 *  照抄 dsh-pet 的 configuredModel —— 只填一半是最常见的手误，
 *  放过去会在运行时变成一个必然失败的调用，而不是"跟随当前对话"。 */
export function normalizeModelRef(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  if (typeof raw.provider !== 'string' || typeof raw.model !== 'string') return undefined
  const provider = raw.provider.trim()
  const model = raw.model.trim()
  return provider && model ? { provider, model } : undefined
}

/**
 * 合成候选链：先用户指定的，再当前对话的。同一个 ref 只留一次。
 * 返回空数组 = 没有任何可用来源（调用方据此走本地台词池）。
 *
 * @param {object} opts
 * @param {'follow'|'custom'|'local'} opts.source
 * @param {{provider:string,model:string}|undefined} opts.custom  用户配置的 ref
 * @param {() => ({provider:string,model:string}|undefined)} opts.readCurrent  读当前对话模型
 * @returns {{provider:string,model:string}[]}
 */
export function candidates({ source, custom, readCurrent }) {
  if (source === MODEL_SOURCE.LOCAL) return []
  const out = []
  const push = (ref) => {
    const m = normalizeModelRef(ref)
    if (!m) return
    if (out.some((x) => x.provider === m.provider && x.model === m.model)) return
    out.push(m)
  }
  if (source === MODEL_SOURCE.CUSTOM) push(custom)
  // 当前对话永远垫在最后当后备 —— 包括 custom 有效的时候。
  // 理由：custom 的失效（没配 key / 模型下架 / 服务商删了）只有在真正调用时才暴露，
  // 不垫后备的结果是桌宠从此一句不说，而用户完全不知道为什么。
  // 静默失能和"用了后备模型"相比，后者明显是更好的失败方式。
  try { push(readCurrent?.()) } catch { /* 宿主没这个服务，或它抛错 —— 都只是少一个来源 */ }
  return out
}

/** 日志/报错用的标签：provider/model */
export function labelOf(ref) {
  return ref ? `${ref.provider}/${ref.model}` : '(无)'
}

/**
 * 按候选链依次尝试，第一个成功就返回。
 *
 * 为什么要链而不是单点：候选可能已经失效（凭据被删 / 模型下架 / 该服务商没配 key），
 * 而失效只有在真正调用时才会暴露。dsh-pet 的原话是"回落到当前对话的模型重试是生成侧的事"。
 *
 * @param {Array} list  candidates() 的返回值
 * @param {(ref) => Promise<string>} attempt  用某个 ref 跑一次，失败就抛
 * @returns {Promise<{ok:true, text:string, used:object, failures:string[]}
 *                  |{ok:false, failures:string[]}>}
 */
export async function tryEach(list, attempt) {
  const failures = []
  for (const ref of list) {
    try {
      const text = await attempt(ref)
      if (text && text.trim()) return { ok: true, text: text.trim(), used: ref, failures }
      failures.push(`${labelOf(ref)}: 返回空文本`)
    } catch (error) {
      failures.push(`${labelOf(ref)}: ${error?.message ?? error}`)
    }
  }
  return { ok: false, failures }
}

/**
 * 模型能力里能不能关掉思考（reasoning）。
 *
 * 碎碎念只要一句话，开着思考会先烧几百个 reasoning token 再说"今天还行"——
 * 又慢又贵。但有些模型不支持关（`reasoning.efforts` 里没有 'off'），
 * 硬传会被 adapter 当成非法值拒绝整个调用。
 *
 * @param {object} modelInfo  resolveModelInfo() 的结果
 * @returns {'off'|undefined}
 */
export function reasoningOffFor(modelInfo) {
  const efforts = modelInfo?.reasoning?.efforts
  if (!Array.isArray(efforts)) return undefined
  return efforts.some((e) => e?.id === 'off') ? 'off' : undefined
}
