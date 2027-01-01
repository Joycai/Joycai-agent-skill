import {
  ChatError,
  check,
  collectUsage,
  events,
  fragment,
  object,
  parse,
  readJsonBodyStream,
  type Call,
  type ChatMessage,
  type ChatRoute,
  type ProtocolAdapter,
  type Reply,
} from './types.ts'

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

export async function readChatCompletionsTurn(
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
    const delta = object(choice.delta ?? {})
    // Tolerate trailing usage-only chunks with empty delta after finish_reason.
    if (finish) {
      check(
        choice.finish_reason == null &&
          Object.keys(delta).length === 0 &&
          choice.error == null,
      )
      continue
    }
    check(choice.error == null && (choice.index == null || choice.index === 0))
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

export async function readChatCompletionsJsonTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const frame = await readJsonBodyStream(body, signal)
  signal.throwIfAborted()
  const code = (frame.base_resp as ChatMessage | undefined)?.status_code
  check(
    frame.error == null &&
      frame.type !== 'error' &&
      (code == null || code === 0 || code === '0'),
    '供应商返回业务错误，请检查模型、凭据与额度。',
  )
  const usage: Reply['usage'] = {}
  if (frame.usage) collectUsage(usage, object(frame.usage))
  check(
    Array.isArray(frame.choices) && frame.choices.length === 1,
    '模型返回的 JSON 响应格式不正确。',
  )
  const choice = object(frame.choices[0])
  check(choice.error == null, '供应商返回业务错误，请检查模型、凭据与额度。')
  const finish = choice.finish_reason
  if (finish === 'length' || finish === 'model_context_window_exceeded')
    throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')
  check(
    finish == null || finish === 'stop' || finish === 'tool_calls',
    '模型响应被拦截或异常终止。',
  )
  const rawMsg = object(choice.message ?? {})
  check(
    rawMsg.function_call == null &&
      rawMsg.refusal == null &&
      rawMsg.error == null,
    '模型拒绝了请求或返回了不支持的工具格式。',
  )
  const text = Array.isArray(rawMsg.content)
    ? rawMsg.content.map((part) => fragment(object(part).text)).join('')
    : fragment(rawMsg.content)
  if (text) onText(text)
  const message: ChatMessage = { role: 'assistant', content: text || null }
  for (const key of [
    'reasoning_content',
    'reasoning',
    'encrypted_content',
    'signature',
    'reasoning_details',
    'extra_content',
  ]) {
    if (rawMsg[key] != null) message[key] = rawMsg[key]
  }
  const calls: Call[] = []
  if (rawMsg.tool_calls != null) {
    check(Array.isArray(rawMsg.tool_calls))
    const ids = new Set<string>()
    message.tool_calls = rawMsg.tool_calls.map((item) => {
      const obj = object(item)
      const id = fragment(obj.id)
      const fn = object(obj.function ?? {})
      const name = fragment(fn.name)
      const args = fragment(fn.arguments)
      check(
        id.trim() && !ids.has(id) && name.trim(),
        '模型返回了缺失或重复的工具调用。',
      )
      parse(args)
      ids.add(id)
      calls.push({ id, name, arguments: args })
      return {
        id,
        type: 'function',
        function: { name, arguments: args },
        ...(obj.extra_content != null && { extra_content: obj.extra_content }),
      }
    })
  }
  check(calls.length || text.trim(), '模型没有返回文本或工具调用。')
  return { message, text, calls, usage }
}

export const openaiChatAdapter: ProtocolAdapter = {
  id: 'chat-completions',
  buildRequest(route: ChatRoute, url: URL, messages: ChatMessage[], tools: ChatMessage[]) {
    const stream = route.streaming !== false
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
        ...(route.apiKey && { Authorization: 'Bearer ' + route.apiKey }),
      },
      body: {
        model: route.model,
        messages,
        ...(tools.length && { tools }),
        stream,
        ...(stream && { stream_options: { include_usage: true } }),
        ...(route.temperature !== undefined && {
          temperature: route.temperature,
        }),
        max_tokens: route.maxTokens,
        ...(route.reasoningEffort && {
          reasoning_effort: route.reasoningEffort,
        }),
      },
    }
  },
  readTurn: readChatCompletionsTurn,
  readJsonTurn: readChatCompletionsJsonTurn,
}
