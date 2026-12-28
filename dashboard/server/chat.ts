import type { Protocol, ReasoningEffort } from '../shared/model-presets.ts'

// One streaming LLM turn supporting Chat Completions, Responses, and Gemini.
// Only the runtime keeps the assistant message for the next tool round.
export type ChatMessage = Record<string, unknown>
export type ChatRoute = {
  endpoint: string
  model: string
  apiKey: string
  protocol?: Protocol
  temperature?: number
  maxTokens: number
  contextWindow?: number
  reasoningEffort?: ReasoningEffort
}
type Call = { id: string; name: string; arguments: string }
type Reply = {
  message: ChatMessage
  text: string
  calls: Call[]
  usage: Record<string, number>
}

export class ChatError extends Error {}

function check(
  valid: unknown,
  message = '模型返回的流式数据格式不正确。',
): asserts valid {
  if (!valid) throw new ChatError(message)
}

function object(value: unknown): ChatMessage {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as ChatMessage
}

function parse(data: string): ChatMessage {
  try {
    return object(JSON.parse(data))
  } catch {
    throw new ChatError('模型返回的数据不完整，请检查流式协议和工具参数。')
  }
}

// A cancelled or partially executed turn must never be replayed.
function validateHistory(messages: ChatMessage[]) {
  const pending = new Set<string>()
  const error = '工具调用与结果未完整配对，请重新开始对话。'
  for (const message of messages) {
    if (message.role === 'tool') {
      check(
        typeof message.tool_call_id === 'string' &&
          pending.delete(message.tool_call_id),
        error,
      )
      continue
    }
    check(!pending.size, error)
    if (message.tool_calls == null) continue
    check(
      message.role === 'assistant' && Array.isArray(message.tool_calls),
      error,
    )
    for (const item of message.tool_calls) {
      const { id } = object(item)
      check(typeof id === 'string' && id.trim() && !pending.has(id), error)
      pending.add(id)
    }
  }
  check(!pending.size, error)
}

async function* events(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  allowEof = false,
) {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  let bytes = 0
  let pending = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      bytes += value?.byteLength ?? 0
      check(bytes <= 2 * 1024 * 1024, '模型响应过大，请缩小样本范围。')
      const lines = (pending + decoder.decode(value, { stream: !done })).split(
        /\r\n?|\n/,
      )
      pending = done ? '' : lines.pop()!
      for (const line of lines) {
        if (line.startsWith('event:') && /error|failed/i.test(line))
          throw new ChatError('模型服务返回错误，请检查供应商状态。')
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim()
          if (data === '[DONE]') return
          if (data) yield parse(data)
        }
      }
      if (done) {
        if (allowEof) return
        throw new ChatError('模型未完整返回流式响应，请检查线路或重新发送。')
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

function collectUsage(usage: Reply['usage'], raw: ChatMessage) {
  for (const field of [
    'prompt_tokens',
    'completion_tokens',
    'total_tokens',
    'prompt_cache_hit_tokens',
    'prompt_cache_miss_tokens',
  ]) {
    const n = raw[field]
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
      usage[field] = n
  }
  for (const [group, field] of [
    ['prompt_tokens_details', 'cached_tokens'],
    ['completion_tokens_details', 'reasoning_tokens'],
  ]) {
    const n = (raw[group] as ChatMessage | undefined)?.[field]
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
      usage[group + '.' + field] = n
  }
}

function fragment(part: unknown): string {
  if (part == null) return ''
  check(typeof part === 'string')
  return part
}

type CallDelta = Call & { extra_content?: unknown }

function collectCall(parts: Map<number, CallDelta>, item: ChatMessage) {
  const { index, type } = item
  check(
    typeof index === 'number' &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < 64,
  )
  check(type == null || type === 'function')
  const call: CallDelta = parts.get(index) ?? {
    id: '',
    name: '',
    arguments: '',
  }
  const fn = object(item.function ?? {})
  call.id += fragment(item.id)
  call.name += fragment(fn.name)
  call.arguments += fragment(fn.arguments)
  if (item.extra_content != null) call.extra_content = item.extra_content
  check(
    call.id.length <= 512 &&
      call.name.length <= 128 &&
      call.arguments.length <= 131072,
    '模型工具调用过长，请缩小样本范围。',
  )
  parts.set(index, call)
}

function buildSafeUrl(endpoint: string) {
  const url = new URL(endpoint)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  check(
    (url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    '请使用 HTTPS 或本机 HTTP 线路，不要在地址中包含凭据或查询参数。',
  )
  return url
}

async function readTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const message: ChatMessage = { role: 'assistant' }
  const parts = new Map<number, CallDelta>()
  const usage: Reply['usage'] = {}
  let text = ''
  let finish: unknown
  for await (const frame of events(body, signal)) {
    signal.throwIfAborted()
    const code = (frame.base_resp as ChatMessage | undefined)?.status_code
    check(
      frame.error == null &&
        frame.type !== 'error' &&
        (code == null || code === 0 || code === '0'),
      '供应商返回业务错误，请检查模型、凭据与额度。',
    )
    if (frame.usage) collectUsage(usage, object(frame.usage))
    if (frame.choices == null && frame.usage) continue
    check(Array.isArray(frame.choices) && frame.choices.length <= 1)
    if (!frame.choices.length) continue
    const choice = object(frame.choices[0])
    check(
      !finish &&
        choice.error == null &&
        (choice.index == null || choice.index === 0),
    )
    const delta = object(choice.delta ?? {})
    check(
      delta.function_call == null &&
        delta.refusal == null &&
        delta.error == null,
      '模型拒绝了请求或返回了不支持的工具格式。',
    )
    const piece = Array.isArray(delta.content)
      ? delta.content.map((part) => fragment(object(part).text)).join('')
      : fragment(delta.content)
    if (piece) {
      text += piece
      onText(piece)
    }
    for (const key of [
      'reasoning_content',
      'reasoning',
      'encrypted_content',
      'signature',
    ]) {
      if (typeof delta[key] === 'string')
        message[key] = fragment(message[key]) + delta[key]
    }
    if (Array.isArray(delta.reasoning_details)) {
      const details = (message.reasoning_details ??= []) as unknown[]
      for (const detail of delta.reasoning_details) details.push(detail)
    }
    if (delta.extra_content != null) message.extra_content = delta.extra_content
    if (delta.tool_calls != null) {
      check(Array.isArray(delta.tool_calls))
      for (const item of delta.tool_calls) collectCall(parts, object(item))
    }
    finish = choice.finish_reason
    if (finish === 'length' || finish === 'model_context_window_exceeded')
      throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')
    check(
      finish == null || finish === 'stop' || finish === 'tool_calls',
      '模型响应被拦截或异常终止。',
    )
  }
  signal.throwIfAborted()
  check(
    finish === (parts.size ? 'tool_calls' : 'stop'),
    '模型未完整结束文本或工具调用。',
  )
  check(parts.size || text.trim(), '模型没有返回文本或工具调用。')
  message.content = text || null
  const calls: Call[] = []
  if (parts.size) {
    const ids = new Set<string>()
    message.tool_calls = Array.from({ length: parts.size }, (_, index) => {
      const call = parts.get(index)
      check(
        call && call.id.trim() && !ids.has(call.id) && call.name.trim(),
        '模型返回了缺失或重复的工具调用。',
      )
      const { id, name, arguments: args, extra_content } = call
      parse(args)
      ids.add(id)
      calls.push({ id, name, arguments: args })
      return {
        id,
        type: 'function',
        function: { name, arguments: args },
        ...(extra_content != null && { extra_content }),
      }
    })
  }
  return { message, text, calls, usage }
}

// --- OpenAI Responses API conversion & SSE reader ---

function toResponsesInput(messages: ChatMessage[]) {
  const instructions: string[] = []
  const input: ChatMessage[] = []
  for (const msg of messages) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string' && msg.content.trim())
        instructions.push(msg.content)
      continue
    }
    if (msg.role === 'user') {
      if (Array.isArray(msg.content)) {
        const parts: ChatMessage[] = []
        for (const item of msg.content) {
          const part = object(item)
          if (part.type === 'text')
            parts.push({ type: 'input_text', text: fragment(part.text) })
          else if (part.type === 'image_url') {
            const img = object(part.image_url)
            parts.push({
              type: 'input_image',
              image_url: fragment(img.url),
            })
          }
        }
        input.push({ role: 'user', content: parts })
      } else {
        input.push({ role: 'user', content: fragment(msg.content) })
      }
      continue
    }
    if (msg.role === 'assistant') {
      if (typeof msg.content === 'string' && msg.content)
        input.push({ role: 'assistant', content: msg.content })
      if (Array.isArray(msg.tool_calls)) {
        for (const rawCall of msg.tool_calls) {
          const call = object(rawCall)
          const fn = object(call.function ?? {})
          input.push({
            type: 'function_call',
            call_id: fragment(call.id),
            name: fragment(fn.name),
            arguments: fragment(fn.arguments),
          })
        }
      }
      continue
    }
    if (msg.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: fragment(msg.tool_call_id),
        output: fragment(msg.content),
      })
    }
  }
  return {
    input,
    ...(instructions.length && { instructions: instructions.join('\n\n') }),
  }
}

function toResponsesTools(tools: ChatMessage[]) {
  return tools.map((tool) => {
    const fn = object(tool.function ?? {})
    return {
      type: 'function',
      name: fragment(fn.name),
      ...(typeof fn.description === 'string' && {
        description: fn.description,
      }),
      ...(fn.parameters != null && { parameters: fn.parameters }),
    }
  })
}

async function readResponsesTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const usage: Reply['usage'] = {}
  const callsByItem = new Map<string, Call>()
  const callOrder: string[] = []
  let text = ''
  let completed = false

  for await (const frame of events(body, signal, true)) {
    signal.throwIfAborted()
    const type = typeof frame.type === 'string' ? frame.type : ''
    if (type === 'error' || type === 'response.failed' || frame.error != null)
      throw new ChatError('供应商返回业务错误，请检查模型、凭据与额度。')
    if (type === 'response.incomplete')
      throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')

    if (type === 'response.output_text.delta') {
      const piece = fragment(frame.delta)
      if (piece) {
        text += piece
        onText(piece)
      }
      continue
    }

    if (type === 'response.output_item.added') {
      const item = object(frame.item ?? {})
      if (item.type === 'function_call') {
        const key = fragment(item.id) || fragment(item.call_id)
        if (key && !callsByItem.has(key)) {
          callOrder.push(key)
          callsByItem.set(key, {
            id: fragment(item.call_id) || key,
            name: fragment(item.name),
            arguments: fragment(item.arguments),
          })
        }
      }
      continue
    }

    if (type === 'response.function_call_arguments.delta') {
      const key = fragment(frame.item_id)
      const call = callsByItem.get(key)
      if (call) {
        call.arguments += fragment(frame.delta)
        check(
          call.arguments.length <= 131072,
          '模型工具调用过长，请缩小样本范围。',
        )
      }
      continue
    }

    if (type === 'response.function_call_arguments.done') {
      const key = fragment(frame.item_id)
      const call = callsByItem.get(key)
      if (call && typeof frame.arguments === 'string') {
        call.arguments = frame.arguments
        if (typeof frame.name === 'string' && frame.name.trim())
          call.name = frame.name
      }
      continue
    }

    if (type === 'response.output_item.done') {
      const item = object(frame.item ?? {})
      if (item.type === 'function_call') {
        const key = fragment(item.id) || fragment(item.call_id)
        const existing = callsByItem.get(key)
        const next: Call = {
          id: fragment(item.call_id) || existing?.id || key,
          name: fragment(item.name) || existing?.name || '',
          arguments: fragment(item.arguments) || existing?.arguments || '',
        }
        if (!existing) callOrder.push(key)
        callsByItem.set(key, next)
      }
      continue
    }

    if (type === 'response.completed') {
      completed = true
      const resp = (frame.response as ChatMessage | undefined) ?? {}
      const rawUsage = resp.usage as ChatMessage | undefined
      if (rawUsage && typeof rawUsage === 'object') {
        const inputTokens = rawUsage.input_tokens
        const outputTokens = rawUsage.output_tokens
        const totalTokens = rawUsage.total_tokens
        if (
          typeof inputTokens === 'number' &&
          Number.isSafeInteger(inputTokens) &&
          inputTokens > 0
        )
          usage.prompt_tokens = inputTokens
        if (
          typeof outputTokens === 'number' &&
          Number.isSafeInteger(outputTokens) &&
          outputTokens > 0
        )
          usage.completion_tokens = outputTokens
        if (
          typeof totalTokens === 'number' &&
          Number.isSafeInteger(totalTokens) &&
          totalTokens > 0
        )
          usage.total_tokens = totalTokens
      }
      if (!text && Array.isArray(resp.output)) {
        for (const rawItem of resp.output) {
          const item = object(rawItem)
          if (item.type === 'message' && Array.isArray(item.content)) {
            for (const rawPart of item.content) {
              const part = object(rawPart)
              if (
                part.type === 'output_text' &&
                typeof part.text === 'string' &&
                part.text
              ) {
                text += part.text
                onText(part.text)
              }
            }
          } else if (item.type === 'function_call') {
            const key = fragment(item.id) || fragment(item.call_id)
            if (key && !callsByItem.has(key)) {
              callOrder.push(key)
              callsByItem.set(key, {
                id: fragment(item.call_id) || key,
                name: fragment(item.name),
                arguments: fragment(item.arguments),
              })
            }
          }
        }
      }
    }
  }

  signal.throwIfAborted()
  check(completed, '模型未完整结束文本或工具调用。')
  const calls: Call[] = []
  const ids = new Set<string>()
  for (const key of callOrder) {
    const call = callsByItem.get(key)
    check(
      call && call.id.trim() && !ids.has(call.id) && call.name.trim(),
      '模型返回了缺失或重复的工具调用。',
    )
    parse(call.arguments)
    ids.add(call.id)
    calls.push(call)
  }
  check(calls.length || text.trim(), '模型没有返回文本或工具调用。')
  const message: ChatMessage = {
    role: 'assistant',
    content: text || null,
    ...(calls.length && {
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    }),
  }
  return { message, text, calls, usage }
}

// --- Google Gemini conversion & SSE reader ---

function stripAdditionalProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripAdditionalProperties)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'additionalProperties') continue
    out[key] = stripAdditionalProperties(value)
  }
  return out
}

function toGeminiPayload(messages: ChatMessage[], tools: ChatMessage[]) {
  const systemParts: string[] = []
  const contents: ChatMessage[] = []
  const callNames = new Map<string, string>()

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string' && msg.content.trim())
        systemParts.push(msg.content)
      continue
    }
    if (msg.role === 'user') {
      const parts: ChatMessage[] = []
      if (Array.isArray(msg.content)) {
        for (const item of msg.content) {
          const part = object(item)
          if (part.type === 'text') {
            parts.push({ text: fragment(part.text) })
          } else if (part.type === 'image_url') {
            const url = fragment(object(part.image_url).url)
            const match = /^data:([^;,]+);base64,(.+)$/s.exec(url)
            check(match, 'Gemini 协议仅支持 Base64 内联图片。')
            parts.push({
              inlineData: { mimeType: match[1], data: match[2] },
            })
          }
        }
      } else {
        parts.push({ text: fragment(msg.content) })
      }
      contents.push({ role: 'user', parts })
      continue
    }
    if (msg.role === 'assistant') {
      const parts: ChatMessage[] = []
      if (typeof msg.content === 'string' && msg.content)
        parts.push({ text: msg.content })
      if (Array.isArray(msg.tool_calls)) {
        for (const rawCall of msg.tool_calls) {
          const call = object(rawCall)
          const fn = object(call.function ?? {})
          const name = fragment(fn.name)
          const id = fragment(call.id)
          if (id && name) callNames.set(id, name)
          const extra = call.extra_content as ChatMessage | undefined
          const thoughtSignature =
            typeof extra?.thoughtSignature === 'string'
              ? extra.thoughtSignature
              : typeof (extra?.google as ChatMessage | undefined)
                    ?.thought_signature === 'string'
                ? (extra!.google as ChatMessage).thought_signature
                : undefined
          parts.push({
            functionCall: {
              name,
              args: parse(fragment(fn.arguments) || '{}'),
            },
            ...(thoughtSignature != null && { thoughtSignature }),
          })
        }
      }
      if (parts.length) contents.push({ role: 'model', parts })
      continue
    }
    if (msg.role === 'tool') {
      const callId = fragment(msg.tool_call_id)
      const name = callNames.get(callId) || callId
      let response: ChatMessage
      try {
        response = parse(fragment(msg.content))
      } catch {
        response = { result: fragment(msg.content) }
      }
      const part: ChatMessage = {
        functionResponse: { name, response },
      }
      const prev = contents.at(-1)
      if (
        prev?.role === 'user' &&
        Array.isArray(prev.parts) &&
        prev.parts.every(
          (p) => p && typeof p === 'object' && 'functionResponse' in p,
        )
      ) {
        ;(prev.parts as ChatMessage[]).push(part)
      } else {
        contents.push({ role: 'user', parts: [part] })
      }
    }
  }

  const functionDeclarations = tools.map((tool) => {
    const fn = object(tool.function ?? {})
    return {
      name: fragment(fn.name),
      ...(typeof fn.description === 'string' && {
        description: fn.description,
      }),
      ...(fn.parameters != null && {
        parameters: stripAdditionalProperties(fn.parameters),
      }),
    }
  })

  return {
    contents,
    ...(systemParts.length && {
      systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] },
    }),
    ...(functionDeclarations.length && {
      tools: [{ functionDeclarations }],
    }),
  }
}

function geminiThinkingConfig(effort?: ReasoningEffort) {
  if (!effort) return undefined
  if (effort === 'none') return { thinkingBudget: 0 }
  if (effort === 'low') return { thinkingLevel: 'LOW' }
  if (effort === 'medium') return { thinkingLevel: 'MEDIUM' }
  return { thinkingLevel: 'HIGH' }
}

async function readGeminiTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const usage: Reply['usage'] = {}
  const calls: Call[] = []
  const toolCalls: ChatMessage[] = []
  let text = ''
  let finish: string | undefined

  for await (const frame of events(body, signal, true)) {
    signal.throwIfAborted()
    check(frame.error == null, '供应商返回业务错误，请检查模型、凭据与额度。')
    const meta = frame.usageMetadata as ChatMessage | undefined
    if (meta && typeof meta === 'object') {
      const prompt = meta.promptTokenCount
      const candidates = meta.candidatesTokenCount
      const total = meta.totalTokenCount
      if (
        typeof prompt === 'number' &&
        Number.isSafeInteger(prompt) &&
        prompt > 0
      )
        usage.prompt_tokens = prompt
      if (
        typeof candidates === 'number' &&
        Number.isSafeInteger(candidates) &&
        candidates > 0
      )
        usage.completion_tokens = candidates
      if (
        typeof total === 'number' &&
        Number.isSafeInteger(total) &&
        total > 0
      )
        usage.total_tokens = total
    }
    if (!Array.isArray(frame.candidates) || !frame.candidates.length) continue
    const candidate = object(frame.candidates[0])
    const content = candidate.content as ChatMessage | undefined
    const parts = Array.isArray(content?.parts) ? content.parts : []
    for (const rawPart of parts) {
      const part = object(rawPart)
      if (part.thought === true) continue
      if (typeof part.text === 'string' && part.text) {
        text += part.text
        onText(part.text)
      }
      if (part.functionCall != null) {
        const fc = object(part.functionCall)
        const name = fragment(fc.name)
        check(name.trim(), '模型返回了缺失名称的工具调用。')
        const id =
          fragment(fc.id) || `gemini_call_${calls.length + 1}_${name}`
        const args = JSON.stringify(fc.args ?? {})
        calls.push({ id, name, arguments: args })
        const extra_content =
          typeof part.thoughtSignature === 'string'
            ? { thoughtSignature: part.thoughtSignature }
            : undefined
        toolCalls.push({
          id,
          type: 'function',
          function: { name, arguments: args },
          ...(extra_content && { extra_content }),
        })
      }
    }
    if (typeof candidate.finishReason === 'string') {
      finish = candidate.finishReason
      if (finish === 'MAX_TOKENS')
        throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')
      if (
        finish === 'SAFETY' ||
        finish === 'RECITATION' ||
        finish === 'BLOCKLIST' ||
        finish === 'PROHIBITED_CONTENT'
      )
        throw new ChatError('模型响应被拦截或异常终止。')
    }
  }

  signal.throwIfAborted()
  check(calls.length || text.trim(), '模型没有返回文本或工具调用。')
  check(
    !finish || finish === 'STOP' || finish === 'FINISH_REASON_UNSPECIFIED' || calls.length > 0,
    '模型未完整结束文本或工具调用。',
  )
  const message: ChatMessage = {
    role: 'assistant',
    content: text || null,
    ...(toolCalls.length && { tool_calls: toolCalls }),
  }
  return { message, text, calls, usage }
}

export async function chat(
  route: ChatRoute,
  messages: ChatMessage[],
  tools: ChatMessage[],
  signal: AbortSignal,
  onText: (text: string) => void,
): Promise<Reply> {
  try {
    signal.throwIfAborted()
    validateHistory(messages)
    const url = buildSafeUrl(route.endpoint)
    const protocol: Protocol = route.protocol ?? 'chat-completions'

    let headers: Record<string, string>
    let body: Record<string, unknown>

    if (protocol === 'responses') {
      headers = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(route.apiKey && { Authorization: 'Bearer ' + route.apiKey }),
      }
      const { input, instructions } = toResponsesInput(messages)
      body = {
        model: route.model,
        input,
        ...(instructions && { instructions }),
        ...(tools.length && { tools: toResponsesTools(tools) }),
        stream: true,
        max_output_tokens: route.maxTokens,
        ...(route.temperature !== undefined && {
          temperature: route.temperature,
        }),
        ...(route.reasoningEffort && {
          reasoning: { effort: route.reasoningEffort },
        }),
      }
    } else if (protocol === 'gemini') {
      url.searchParams.set('alt', 'sse')
      headers = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(route.apiKey && { 'x-goog-api-key': route.apiKey }),
      }
      const thinkingConfig = geminiThinkingConfig(route.reasoningEffort)
      body = {
        ...toGeminiPayload(messages, tools),
        generationConfig: {
          maxOutputTokens: route.maxTokens,
          ...(route.temperature !== undefined && {
            temperature: route.temperature,
          }),
          ...(thinkingConfig && { thinkingConfig }),
        },
      }
    } else {
      headers = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(route.apiKey && { Authorization: 'Bearer ' + route.apiKey }),
      }
      body = {
        model: route.model,
        messages,
        ...(tools.length && { tools }),
        stream: true,
        stream_options: { include_usage: true },
        temperature: route.temperature,
        max_tokens: route.maxTokens,
        ...(route.reasoningEffort && {
          reasoning_effort: route.reasoningEffort,
        }),
      }
    }

    const response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers,
      body: JSON.stringify(body),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw new ChatError(
        '模型请求失败（HTTP ' +
          response.status +
          '），请检查线路、凭据与额度。',
      )
    }
    if (protocol === 'responses')
      return await readResponsesTurn(response.body, signal, onText)
    if (protocol === 'gemini')
      return await readGeminiTurn(response.body, signal, onText)
    return await readTurn(response.body, signal, onText)
  } catch (error) {
    if (signal.aborted) throw new ChatError('模型请求已取消或超时。')
    if (error instanceof ChatError) throw error
    throw new ChatError('模型服务连接中断，请检查网络和线路设置。')
  }
}
