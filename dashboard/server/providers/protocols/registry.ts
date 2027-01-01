import { anthropicMessagesAdapter } from './anthropic-messages.ts'
import { geminiAdapter } from './gemini.ts'
import { openaiChatAdapter } from './openai-chat.ts'
import { openaiResponsesAdapter } from './openai-responses.ts'
import {
  buildSafeUrl,
  ChatError,
  validateHistory,
  type ChatMessage,
  type ChatRoute,
  type ProtocolAdapter,
  type Reply,
} from './types.ts'

export { ChatError }
export type { Call, ChatMessage, ChatRoute, PreparedRequest, ProtocolAdapter, Reply } from './types.ts'

const protocols = new Map<string, ProtocolAdapter>()

export function registerProtocol(adapter: ProtocolAdapter) {
  protocols.set(adapter.id, adapter)
}

export function unregisterProtocol(id: string) {
  protocols.delete(id)
}

export function getProtocolAdapter(id: string): ProtocolAdapter {
  const adapter = protocols.get(id)
  if (!adapter) throw new ChatError(`不支持的模型协议：${id}`)
  return adapter
}

export function listProtocols(): ProtocolAdapter[] {
  return [...protocols.values()]
}

registerProtocol(openaiChatAdapter)
registerProtocol(openaiResponsesAdapter)
registerProtocol(geminiAdapter)
registerProtocol(anthropicMessagesAdapter)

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
    const protocolId = route.protocol ?? 'chat-completions'
    const adapter = getProtocolAdapter(protocolId)
    const prepared = adapter.buildRequest(route, url, messages, tools)

    const response = await fetch(prepared.url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: prepared.headers,
      body: JSON.stringify(prepared.body),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw new ChatError(
        '模型请求失败（HTTP ' +
          response.status +
          '），请检查线路、凭据与额度。',
      )
    }
    if (route.streaming === false && adapter.readJsonTurn) {
      return await adapter.readJsonTurn(response.body, signal, onText)
    }
    return await adapter.readTurn(response.body, signal, onText)
  } catch (error) {
    if (signal.aborted) throw new ChatError('模型请求已取消或超时。')
    if (error instanceof ChatError) throw error
    throw new ChatError('模型服务连接中断，请检查网络和线路设置。')
  }
}
