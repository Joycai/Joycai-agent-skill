import type { ReasoningEffort } from '../../../shared/model-presets.ts'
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

function toAnthropicPayload(messages: ChatMessage[], tools: ChatMessage[]) {
  const systemParts: string[] = []
  const out: ChatMessage[] = []

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string' && msg.content.trim()) {
        systemParts.push(msg.content)
      }
      continue
    }
    if (msg.role === 'user') {
      const content: ChatMessage[] = []
      if (Array.isArray(msg.content)) {
        for (const item of msg.content) {
          const part = object(item)
          if (part.type === 'text') {
            content.push({ type: 'text', text: fragment(part.text) })
          } else if (part.type === 'image_url') {
            const url = fragment(object(part.image_url).url)
            const match = /^data:([^;,]+);base64,(.+)$/s.exec(url)
            check(match, 'Claude Messages 协议仅支持 Base64 内联图片。')
            content.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: match[1],
                data: match[2],
              },
            })
          }
        }
      } else {
        content.push({ type: 'text', text: fragment(msg.content) })
      }
      out.push({ role: 'user', content })
      continue
    }
    if (msg.role === 'assistant') {
      const content: ChatMessage[] = []
      if (typeof msg.content === 'string' && msg.content) {
        content.push({ type: 'text', text: msg.content })
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const rawCall of msg.tool_calls) {
          const call = object(rawCall)
          const fn = object(call.function ?? {})
          content.push({
            type: 'tool_use',
            id: fragment(call.id),
            name: fragment(fn.name),
            input: parse(fragment(fn.arguments) || '{}'),
          })
        }
      }
      if (content.length) out.push({ role: 'assistant', content })
      continue
    }
    if (msg.role === 'tool') {
      const block: ChatMessage = {
        type: 'tool_result',
        tool_use_id: fragment(msg.tool_call_id),
        content: fragment(msg.content),
      }
      const prev = out.at(-1)
      if (
        prev?.role === 'user' &&
        Array.isArray(prev.content) &&
        prev.content.every(
          (p) => p && typeof p === 'object' && (p as ChatMessage).type === 'tool_result',
        )
      ) {
        ;(prev.content as ChatMessage[]).push(block)
      } else {
        out.push({ role: 'user', content: [block] })
      }
    }
  }

  const anthropicTools = tools.map((tool) => {
    const fn = object(tool.function ?? {})
    return {
      name: fragment(fn.name),
      ...(typeof fn.description === 'string' && {
        description: fn.description,
      }),
      input_schema:
        fn.parameters != null
          ? fn.parameters
          : { type: 'object', properties: {} },
    }
  })

  return {
    messages: out,
    ...(systemParts.length && { system: systemParts.join('\n\n') }),
    ...(anthropicTools.length && { tools: anthropicTools }),
  }
}

function anthropicOutputConfig(effort?: ReasoningEffort) {
  if (!effort || effort === 'none') return undefined
  if (effort === 'minimal') return { effort: 'low' }
  return { effort }
}

function collectAnthropicUsage(usage: Reply['usage'], raw: ChatMessage | undefined) {
  if (!raw || typeof raw !== 'object') return
  const input = raw.input_tokens
  const output = raw.output_tokens
  if (typeof input === 'number' && Number.isSafeInteger(input) && input > 0) {
    usage.prompt_tokens = input
  }
  if (typeof output === 'number' && Number.isSafeInteger(output) && output > 0) {
    usage.completion_tokens = output
  }
  if (usage.prompt_tokens && usage.completion_tokens) {
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
  }
}

export async function readAnthropicTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const usage: Reply['usage'] = {}
  const blocks = new Map<number, { type: string; id: string; name: string; input: string }>()
  let text = ''
  let stopReason: string | undefined
  let ended = false

  for await (const frame of events(body, signal, true)) {
    signal.throwIfAborted()
    const type = typeof frame.type === 'string' ? frame.type : ''
    if (type === 'error' || frame.error != null) {
      throw new ChatError('供应商返回业务错误，请检查模型、凭据与额度。')
    }
    if (type === 'message_start') {
      const msg = frame.message as ChatMessage | undefined
      collectAnthropicUsage(usage, msg?.usage as ChatMessage | undefined)
      continue
    }
    if (type === 'content_block_start') {
      const index = typeof frame.index === 'number' ? frame.index : -1
      const block = object(frame.content_block ?? {})
      const bType = fragment(block.type)
      if (bType === 'tool_use') {
        blocks.set(index, {
          type: 'tool_use',
          id: fragment(block.id),
          name: fragment(block.name),
          input:
            block.input &&
            typeof block.input === 'object' &&
            Object.keys(block.input as object).length > 0
              ? JSON.stringify(block.input)
              : '',
        })
      }
      continue
    }
    if (type === 'content_block_delta') {
      const index = typeof frame.index === 'number' ? frame.index : -1
      const delta = object(frame.delta ?? {})
      const dType = fragment(delta.type)
      if (dType === 'text_delta') {
        const piece = fragment(delta.text)
        if (piece) {
          text += piece
          onText(piece)
        }
      } else if (dType === 'input_json_delta') {
        const block = blocks.get(index)
        if (block) {
          block.input += fragment(delta.partial_json)
          check(
            block.input.length <= 131072,
            '模型工具调用过长，请缩小样本范围。',
          )
        }
      }
      continue
    }
    if (type === 'message_delta') {
      const delta = (frame.delta as ChatMessage | undefined) ?? {}
      if (typeof delta.stop_reason === 'string') {
        stopReason = delta.stop_reason
        if (stopReason === 'max_tokens') {
          throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')
        }
        if (stopReason === 'refusal') {
          throw new ChatError('模型响应被拦截或异常终止。')
        }
      }
      collectAnthropicUsage(usage, frame.usage as ChatMessage | undefined)
      continue
    }
    if (type === 'message_stop') {
      ended = true
    }
  }

  signal.throwIfAborted()
  check(ended || stopReason != null, '模型未完整结束文本或工具调用。')
  const calls: Call[] = []
  const ids = new Set<string>()
  const sorted = [...blocks.entries()].sort((a, b) => a[0] - b[0])
  for (const [, block] of sorted) {
    if (block.type !== 'tool_use') continue
    const args = block.input.trim() || '{}'
    check(
      block.id.trim() && !ids.has(block.id) && block.name.trim(),
      '模型返回了缺失或重复的工具调用。',
    )
    parse(args)
    ids.add(block.id)
    calls.push({ id: block.id, name: block.name, arguments: args })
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

export async function readAnthropicJsonTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const frame = await readJsonBodyStream(body, signal)
  signal.throwIfAborted()
  if (frame.type === 'error' || frame.error != null) {
    throw new ChatError('供应商返回业务错误，请检查模型、凭据与额度。')
  }
  const stopReason =
    typeof frame.stop_reason === 'string' ? frame.stop_reason : undefined
  if (stopReason === 'max_tokens') {
    throw new ChatError('模型输出被截断，请提高输出上限或缩小范围。')
  }
  if (stopReason === 'refusal') {
    throw new ChatError('模型响应被拦截或异常终止。')
  }
  const usage: Reply['usage'] = {}
  collectAnthropicUsage(usage, frame.usage as ChatMessage | undefined)

  let text = ''
  const calls: Call[] = []
  const ids = new Set<string>()
  const content = Array.isArray(frame.content) ? frame.content : []
  for (const rawBlock of content) {
    const block = object(rawBlock)
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      text += block.text
    } else if (block.type === 'tool_use') {
      const id = fragment(block.id)
      const name = fragment(block.name)
      const args = JSON.stringify(block.input ?? {})
      check(
        id.trim() && !ids.has(id) && name.trim(),
        '模型返回了缺失或重复的工具调用。',
      )
      ids.add(id)
      calls.push({ id, name, arguments: args })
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

export const anthropicMessagesAdapter: ProtocolAdapter = {
  id: 'anthropic-messages',
  buildRequest(route: ChatRoute, url: URL, messages: ChatMessage[], tools: ChatMessage[]) {
    const stream = route.streaming !== false
    const outputConfig = anthropicOutputConfig(route.reasoningEffort)
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
        'anthropic-version': '2023-06-01',
        ...(route.apiKey && { 'x-api-key': route.apiKey }),
      },
      body: {
        model: route.model,
        max_tokens: route.maxTokens,
        stream,
        ...toAnthropicPayload(messages, tools),
        ...(route.temperature !== undefined && {
          temperature: route.temperature,
        }),
        ...(outputConfig && { output_config: outputConfig }),
      },
    }
  },
  readTurn: readAnthropicTurn,
  readJsonTurn: readAnthropicJsonTurn,
}
