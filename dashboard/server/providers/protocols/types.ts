import type { FetchedModel, Provider } from '../../../shared/providers.ts'
import type { Protocol, ReasoningEffort } from '../../../shared/model-presets.ts'

export type ChatMessage = Record<string, unknown>

export type ChatRoute = {
  endpoint: string
  model: string
  apiKey: string
  protocol?: Protocol | string
  streaming?: boolean
  temperature?: number
  maxTokens: number
  contextWindow?: number
  reasoningEffort?: ReasoningEffort
}

export type Call = { id: string; name: string; arguments: string }

export type Reply = {
  message: ChatMessage
  text: string
  calls: Call[]
  usage: Record<string, number>
}

export type PreparedRequest = {
  url: URL
  headers: Record<string, string>
  body: Record<string, unknown>
}

export type ProtocolAdapter = {
  id: string
  buildRequest: (
    route: ChatRoute,
    url: URL,
    messages: ChatMessage[],
    tools: ChatMessage[],
  ) => PreparedRequest
  readTurn: (
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    onText: (delta: string) => void,
  ) => Promise<Reply>
  readJsonTurn?: (
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    onText: (delta: string) => void,
  ) => Promise<Reply>
  listModels?: (ctx: {
    baseUrl: string
    apiKey?: string
    auth: Provider['auth']
    signal: AbortSignal
  }) => Promise<FetchedModel[]>
}

import { isBlockedPrivateHost, isLoopbackHost } from '../secrets.ts'

export class ChatError extends Error {}

export function check(
  valid: unknown,
  message = '模型返回的流式数据格式不正确。',
): asserts valid {
  if (!valid) throw new ChatError(message)
}

export function object(value: unknown): ChatMessage {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as ChatMessage
}

export function parse(data: string): ChatMessage {
  try {
    return object(JSON.parse(data))
  } catch {
    throw new ChatError('模型返回的数据不完整，请检查流式协议和工具参数。')
  }
}

// A cancelled or partially executed turn must never be replayed.
export function validateHistory(messages: ChatMessage[]) {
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

export async function* events(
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
  let dataLines: string[] = []
  let eventError = false
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      bytes += value?.byteLength ?? 0
      check(bytes <= 2 * 1024 * 1024, '模型响应过大，请缩小样本范围。')
      const combined = pending + decoder.decode(value, { stream: !done })
      const safeEnd =
        !done && combined.endsWith('\r') ? combined.length - 1 : combined.length
      const lines = combined.slice(0, safeEnd).split(/\r\n?|\n/)
      pending = done ? '' : lines.pop()! + combined.slice(safeEnd)
      for (const line of lines) {
        if (line === '') {
          if (eventError)
            throw new ChatError('模型服务返回错误，请检查供应商状态。')
          if (dataLines.length) {
            const payload = dataLines.join('\n').trim()
            dataLines = []
            if (payload === '[DONE]') return
            if (payload) yield parse(payload)
          }
          continue
        }
        if (
          line.startsWith('event:') &&
          /^event:\s*(?:error|response\.failed|message_error)\s*$/i.test(line)
        ) {
          eventError = true
          continue
        }
        if (line.startsWith('data:')) {
          const piece = line.slice(5)
          dataLines.push(piece.startsWith(' ') ? piece.slice(1) : piece)
        }
      }
      if (done) {
        if (eventError)
          throw new ChatError('模型服务返回错误，请检查供应商状态。')
        if (dataLines.length) {
          const payload = dataLines.join('\n').trim()
          dataLines = []
          if (payload === '[DONE]') return
          if (payload) yield parse(payload)
        }
        if (allowEof) return
        throw new ChatError('模型未完整返回流式响应，请检查线路或重新发送。')
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    try {
      await reader.cancel().catch(() => {})
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore releaseLock race on aborted stream
      }
    }
  }
}

export async function readJsonBodyStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<ChatMessage> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  let bytes = 0
  let text = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      bytes += value?.byteLength ?? 0
      check(bytes <= 2 * 1024 * 1024, '模型响应过大，请缩小样本范围。')
      text += decoder.decode(value, { stream: !done })
      if (done) break
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    try {
      await reader.cancel().catch(() => {})
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore releaseLock race on aborted stream
      }
    }
  }
  return parse(text.trim())
}

export function collectUsage(usage: Reply['usage'], raw: ChatMessage) {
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

export function fragment(part: unknown): string {
  if (part == null) return ''
  check(typeof part === 'string')
  return part
}

export function buildSafeUrl(endpoint: string) {
  const url = new URL(endpoint)
  const local = isLoopbackHost(url.hostname)
  check(
    !isBlockedPrivateHost(url.hostname) &&
      (url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    '请使用公网 HTTPS 或本机 HTTP 线路，不要在地址中包含私网 IP、凭据或查询参数。',
  )
  return url
}
