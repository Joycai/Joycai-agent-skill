import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { visionLimit, type AttachmentRef } from '../../shared/agent.ts'
import { SyncError } from '../core/errors.ts'
import { chat, ChatError, type ChatMessage } from '../providers/protocols/registry.ts'
import { markVerified, providerAction, resolveModel } from '../providers.ts'
import { getUpload } from '../uploads.ts'

export function safeFailure(e: unknown) {
  return e instanceof ChatError || e instanceof SyncError
    ? e.message
    : '助手请求失败，请检查线路配置和网络连接。'
}

export async function probe(
  db: DatabaseSync,
  request: { modelId: string; endpoint: string; model: string },
  client: AbortSignal,
) {
  const { modelId, endpoint, model } = request
  const { route, stamp } = await resolveModel(db, modelId, true)
  if (route.endpoint !== endpoint || route.model !== model)
    throw new SyncError('线路已更改，请刷新并重新核对。', 409)
  const signal = AbortSignal.any([client, AbortSignal.timeout(45000)])
  const messages: ChatMessage[] = [
    {
      role: 'user',
      content:
        'Call check_connection exactly once with no arguments. After receiving its result, reply with the returned code only.',
    },
  ]
  const tools = [
    {
      type: 'function',
      function: {
        name: 'check_connection',
        description: 'Check tool round trip',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
    },
  ]
  try {
    const first = await chat(route, messages, tools, signal, () => {})
    const call = first.calls[0]
    if (
      first.calls.length !== 1 ||
      call.name !== 'check_connection' ||
      !/^\s*\{\s*\}\s*$/.test(call.arguments)
    )
      throw new SyncError('线路没有按要求调用测试工具，尚未验证流式工具能力。')
    const code = randomUUID().slice(0, 8)
    messages.push(first.message, {
      role: 'tool',
      tool_call_id: call.id,
      content: JSON.stringify({ code }),
    })
    const result = await chat(route, messages, tools, signal, () => {})
    if (result.calls.length || !result.text.includes(code))
      throw new SyncError('模型未正确读取工具结果，请核对模型或协议。')
    signal.throwIfAborted()
    markVerified(db, modelId, stamp)
    return await providerAction(db, { op: 'list' })
  } catch (e) {
    if (signal.aborted) throw new SyncError('检测已取消或超时。')
    if (e instanceof ChatError) throw new SyncError(e.message)
    throw e
  }
}

export function validateAttachments(
  project: string,
  thread: string,
  raw: AttachmentRef[] | undefined,
): AttachmentRef[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > visionLimit)
    throw new SyncError('附件图片数量不能超过 ' + visionLimit + ' 张。')
  const seen = new Set<string>()
  return raw.map((item) => {
    if (
      !item ||
      typeof item.uploadId !== 'string' ||
      typeof item.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(item.sha256) ||
      seen.has(item.uploadId)
    )
      throw new SyncError('附件图片引用无效，请重新粘贴或拖入。', 400)
    seen.add(item.uploadId)
    const stored = getUpload(project, thread, item.uploadId, item.sha256)
    return {
      uploadId: stored.uploadId,
      sha256: stored.sha256,
      name: stored.name,
      width: stored.width,
      height: stored.height,
      bytes: stored.bytes,
      mime: stored.mime,
    }
  })
}
