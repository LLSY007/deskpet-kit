// 独立运行时：直连 DeepSeek API（openai 兼容），把 SSE 转成 index.js 要的 chunk 流。
//
// 宿主版调 ctx.llm.stream()，凭据由 DSH 解析。独立版没有宿主，这里直接 fetch
// POST {baseURL}/chat/completions, stream:true，逐块解析 SSE。
//
// 契约（index.js 的 generateOnce / generateText 靠它）：
//   stream(options) → AsyncIterable<chunk>
//     chunk 两种形状：
//       { type: 'text-delta', index, text }
//       { type: 'finish', reason: { kind: 'stop'|'error'|'aborted', failure?: {message} } }
//
// options 形状（来自 index.js 调用）：
//   { provider, model, reasoningEffort?, messages: [{role, content:[{type:'text',text}]}],
//     maxTokens, signal, purpose }
//
// 另外实现 resolveModelInfo(provider, model)，返回 {} 即可（reasoningOffFor 查
// modelInfo?.reasoning?.efforts，拿不到就不关思考，行为安全）。

export function createLlm({ config, logger = null }) {
  const { apiKey, model } = config
  // baseURL 兜底：手工传入的 config 若只给 apiKey 漏了 baseURL（空串），拼出
  // '/chat/completions' 相对 URL，fetch 抛 "Failed to parse URL"。loadConfig 总会
  // 给默认值，这里再兜一层让手工 config 也不至于每说一句都走一次失败链路。
  const baseURL = (typeof config.baseURL === 'string' && config.baseURL.trim())
    ? config.baseURL.trim().replace(/\/+$/, '')
    : 'https://api.deepseek.com'

  /** 把 index.js 的 messages（content 是 part 数组）转成 openai 的字符串 content。 */
  function toOpenAIMessages(messages) {
    return (messages ?? []).map((m) => {
      const content = m.content
      if (typeof content === 'string') return { role: m.role, content }
      if (Array.isArray(content)) {
        const text = content
          .filter((p) => p && p.type === 'text')
          .map((p) => p.text)
          .join('')
        return { role: m.role, content: text }
      }
      return { role: m.role, content: String(content ?? '') }
    })
  }

  /**
   * 把一个 SSE 流（ReadableStream body）解析成 AsyncIterable chunk。
   * 只在没有 key / 网络失败 / 非 2xx 时抛，正常流永远以 finish(stop) 收尾。
   */
  async function* stream(options = {}) {
    if (!apiKey) {
      yield { type: 'finish', reason: { kind: 'error', failure: { message: '没有配置 API key（~/.deskpet/config.json 里填 apiKey）' } } }
      return
    }

    const targetModel = options.model || model
    let resp
    try {
      resp = await fetch(`${baseURL}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: targetModel,
          messages: toOpenAIMessages(options.messages),
          stream: true,
          max_tokens: options.maxTokens,
          ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
        }),
        signal: options.signal,
      })
    } catch (error) {
      // AbortError = 上游超时 / 主动取消。
      if (error?.name === 'AbortError') {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { message: '已中止' } } }
        return
      }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: error?.message ?? String(error) } } }
      return
    }

    if (!resp.ok) {
      let detail = ''
      try { detail = (await resp.text()).slice(0, 200) } catch { /* 忽略 */ }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: `HTTP ${resp.status}${detail ? `: ${detail}` : ''}` } } }
      return
    }
    if (!resp.body) {
      yield { type: 'finish', reason: { kind: 'error', failure: { message: '响应没有 body' } } }
      return
    }

    // 解析 SSE：按 \n\n 分帧，逐行找 `data:`。
    const decoder = new TextDecoder()
    let buf = ''
    let index = 0
    const reader = resp.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })

        // 逐帧消费，保留不完整的尾部。
        let frameEnd
        while ((frameEnd = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, frameEnd)
          buf = buf.slice(frameEnd + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (payload === '[DONE]') continue
            let json
            try { json = JSON.parse(payload) } catch { continue }
            const delta = json?.choices?.[0]?.delta
            const text = delta?.content
            if (typeof text === 'string' && text) {
              yield { type: 'text-delta', index, text }
              index++
            }
            const finishReason = json?.choices?.[0]?.finish_reason
            if (finishReason) {
              // 'length' = max_tokens 截断：半句话被保留但仍按成功收尾（index.js 消费方
              // 只认 error/aborted 抛错，stop 视为成功）。这里如实带上 kind:'length'，
              // 让消费方能区分"正常结束"与"被截断"，语义上别假装是 stop。
              yield { type: 'finish', reason: { kind: finishReason === 'length' ? 'length' : 'stop' } }
              return
            }
          }
        }
      }
      // 流结束但没收到 finish_reason：按 stop 收尾（DeepSeek 正常都会给）。
      yield { type: 'finish', reason: { kind: 'stop' } }
    } catch (error) {
      if (error?.name === 'AbortError') {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { message: '已中止' } } }
      } else {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: error?.message ?? String(error) } } }
      }
    } finally {
      try { reader.releaseLock?.() } catch { /* 忽略 */ }
    }
  }

  return {
    stream,
    async resolveModelInfo() { return {} },
  }
}

export default createLlm
