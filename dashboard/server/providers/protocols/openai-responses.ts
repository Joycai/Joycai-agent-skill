import {
  ChatError,
  check,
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

export async function readResponsesTurn(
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
      const key = fragment(frame.item_id) || fragment(frame.call_id)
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
      const key = fragment(frame.item_id) || fragment(frame.call_id)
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
      if (Array.isArray(resp.output)) {
        const needText = !text
        for (const rawItem of resp.output) {
          const item = object(rawItem)
          if (needText && item.type === 'message' && Array.isArray(item.content)) {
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

export async function readResponsesJsonTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const resp = await readJsonBodyStream(body, signal)
  signal.throwIfAborted()
  if (resp.error != null || resp.status === 'failed')
    throw new ChatError('供应商返回业务错误，请检查模型、凭据与额度。')
  if (resp.status === 'incomplete')
    throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')
  const usage: Reply['usage'] = {}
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
  let text = ''
  const calls: Call[] = []
  const ids = new Set<string>()
  if (Array.isArray(resp.output)) {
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
          }
        }
      } else if (item.type === 'function_call') {
        const id = fragment(item.call_id) || fragment(item.id)
        const name = fragment(item.name)
        const args = fragment(item.arguments)
        check(
          id.trim() && !ids.has(id) && name.trim(),
          '模型返回了缺失或重复的工具调用。',
        )
        parse(args)
        ids.add(id)
        calls.push({ id, name, arguments: args })
      }
    }
  }
  if (text) onText(text)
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

export const openaiResponsesAdapter: ProtocolAdapter = {
  id: 'responses',
  buildRequest(route: ChatRoute, url: URL, messages: ChatMessage[], tools: ChatMessage[]) {
    const stream = route.streaming !== false
    const { input, instructions } = toResponsesInput(messages)
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
        ...(route.apiKey && { Authorization: 'Bearer ' + route.apiKey }),
      },
      body: {
        model: route.model,
        input,
        ...(instructions && { instructions }),
        ...(tools.length && { tools: toResponsesTools(tools) }),
        stream,
        max_output_tokens: route.maxTokens,
        ...(route.temperature !== undefined && {
          temperature: route.temperature,
        }),
        ...(route.reasoningEffort && {
          reasoning: { effort: route.reasoningEffort },
        }),
      },
    }
  },
  readTurn: readResponsesTurn,
  readJsonTurn: readResponsesJsonTurn,
}
