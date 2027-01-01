import type { DatabaseSync } from 'node:sqlite'
import { SyncError } from './core/errors.ts'
import { remoteImageBackend } from './media/backends/remote-image-backend.ts'
import { markVerified, providerAction, resolveImageModel } from './providers.ts'

export async function probeImage(
  db: DatabaseSync,
  request: { modelId: string; endpoint: string; model: string },
  client: AbortSignal,
) {
  const signal = AbortSignal.any([client, AbortSignal.timeout(60000)])
  const { modelId, endpoint, model } = request
  const { route, stamp } = await resolveImageModel(db, modelId, 'generate', true)
  if (route.endpoint !== endpoint || route.model !== model) {
    throw new SyncError('待检测生图线路已变化，请重新打开设置。', 409)
  }
  try {
    signal.throwIfAborted()
    const result = await remoteImageBackend.generate({
      db,
      projectId: '__probe__',
      route,
      samples: [],
      prompt: 'A simple solid blue square on a plain white background.',
      signal,
    })
    if (!result.png.length) {
      throw new SyncError('生图接口未返回有效图片。')
    }
    signal.throwIfAborted()
    markVerified(db, modelId, stamp)
    return await providerAction(db, { op: 'list' })
  } catch (error) {
    if (signal.aborted) throw new SyncError('生图检测已取消或超时。')
    if (error instanceof SyncError) throw error
    throw new SyncError('生图检测失败，请检查地址、凭据与模型 ID。')
  }
}
