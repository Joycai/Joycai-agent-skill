// One streaming Chat Completions turn. Only the runtime keeps the assistant
// message for the next tool round on this same route. Never send it to the UI.
export type ChatMessage = Record<string, unknown>
export type ChatRoute = {
  endpoint: string
  model: string
  apiKey: string
  temperature?: number
  maxTokens: number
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

async function* events(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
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
      if (done)
        throw new ChatError('模型未完整返回流式响应，请检查线路或重新发送。')
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

function collectUsage(usage: Reply['usage'], raw: ChatMessage) {
  // Streaming counts are snapshots. Ignore unknown keys and zero-only reports.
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
    // Preserve signatures and reasoning wire fields, separately from visible text.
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
    const url = new URL(route.endpoint)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    check(
      (url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash,
      '请使用 HTTPS 或本机 HTTP 线路，不要在地址中包含凭据或查询参数。',
    )
    const response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(route.apiKey && { Authorization: 'Bearer ' + route.apiKey }),
      },
      body: JSON.stringify({
        model: route.model,
        messages,
        ...(tools.length && { tools }),
        stream: true,
        stream_options: { include_usage: true },
        temperature: route.temperature,
        max_tokens: route.maxTokens,
      }),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw new ChatError(
        '模型请求失败（HTTP ' +
          response.status +
          '），请检查线路、凭据与额度。',
      )
    }
    return await readTurn(response.body, signal, onText)
  } catch (error) {
    if (signal.aborted) throw new ChatError('模型请求已取消或超时。')
    if (error instanceof ChatError) throw error
    // Fetch errors can contain the full request URL or header values.
    throw new ChatError('模型服务连接中断，请检查网络和线路设置。')
  }
}
