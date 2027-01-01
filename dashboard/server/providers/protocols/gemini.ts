import { randomUUID } from 'node:crypto'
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

export function geminiThinkingConfig(effort?: ReasoningEffort) {
  if (!effort) return undefined
  if (effort === 'none') return { thinkingBudget: 0 }
  if (effort === 'minimal') return { thinkingLevel: 'MINIMAL' }
  if (effort === 'low') return { thinkingLevel: 'LOW' }
  if (effort === 'medium') return { thinkingLevel: 'MEDIUM' }
  if (effort === 'high') return { thinkingLevel: 'HIGH' }
  return { thinkingLevel: 'XHIGH' }
}

export async function readGeminiTurn(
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
          fragment(fc.id) ||
          `gemini_call_${randomUUID().slice(0, 8)}_${name}`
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
    finish === 'STOP' || finish === 'FINISH_REASON_UNSPECIFIED',
    '模型未完整结束文本或工具调用。',
  )
  const message: ChatMessage = {
    role: 'assistant',
    content: text || null,
    ...(toolCalls.length && { tool_calls: toolCalls }),
  }
  return { message, text, calls, usage }
}

export async function readGeminiJsonTurn(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: (delta: string) => void,
): Promise<Reply> {
  const frame = await readJsonBodyStream(body, signal)
  signal.throwIfAborted()
  check(frame.error == null, '供应商返回业务错误，请检查模型、凭据与额度。')
  const usage: Reply['usage'] = {}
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
    if (typeof total === 'number' && Number.isSafeInteger(total) && total > 0)
      usage.total_tokens = total
  }
  const calls: Call[] = []
  const toolCalls: ChatMessage[] = []
  let text = ''
  let finish: string | undefined
  if (Array.isArray(frame.candidates) && frame.candidates.length) {
    const candidate = object(frame.candidates[0])
    const content = candidate.content as ChatMessage | undefined
    const parts = Array.isArray(content?.parts) ? content.parts : []
    for (const rawPart of parts) {
      const part = object(rawPart)
      if (part.thought === true) continue
      if (typeof part.text === 'string' && part.text) {
        text += part.text
      }
      if (part.functionCall != null) {
        const fc = object(part.functionCall)
        const name = fragment(fc.name)
        check(name.trim(), '模型返回了缺失名称的工具调用。')
        const id =
          fragment(fc.id) || `gemini_call_${randomUUID().slice(0, 8)}_${name}`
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
  if (text) onText(text)
  check(calls.length || text.trim(), '模型没有返回文本或工具调用。')
  check(
    !finish || finish === 'STOP' || finish === 'FINISH_REASON_UNSPECIFIED',
    '模型未完整结束文本或工具调用。',
  )
  const message: ChatMessage = {
    role: 'assistant',
    content: text || null,
    ...(toolCalls.length && { tool_calls: toolCalls }),
  }
  return { message, text, calls, usage }
}

export const geminiAdapter: ProtocolAdapter = {
  id: 'gemini',
  buildRequest(route: ChatRoute, url: URL, messages: ChatMessage[], tools: ChatMessage[]) {
    const stream = route.streaming !== false
    if (stream) {
      if (url.pathname.endsWith(':generateContent')) {
        url.pathname =
          url.pathname.slice(0, -':generateContent'.length) +
          ':streamGenerateContent'
      }
      url.searchParams.set('alt', 'sse')
    } else {
      if (url.pathname.endsWith(':streamGenerateContent')) {
        url.pathname =
          url.pathname.slice(0, -':streamGenerateContent'.length) +
          ':generateContent'
      }
      url.searchParams.delete('alt')
    }
    const thinkingConfig = geminiThinkingConfig(route.reasoningEffort)
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
        ...(route.apiKey && { 'x-goog-api-key': route.apiKey }),
      },
      body: {
        ...toGeminiPayload(messages, tools),
        generationConfig: {
          maxOutputTokens: route.maxTokens,
          ...(route.temperature !== undefined && {
            temperature: route.temperature,
          }),
          ...(thinkingConfig && { thinkingConfig }),
        },
      },
    }
  },
  readTurn: readGeminiTurn,
  readJsonTurn: readGeminiJsonTurn,
}
