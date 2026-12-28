import { randomInt } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { chat, ChatError } from './providers/protocols/registry.ts'
import { providerAction, recordVisionProbe, resolveModel } from './providers.ts'
import { SyncError } from './core/errors.ts'

// The expected code appears only in the pixel data. A gateway that silently
// drops image_url should not pass by echoing a constant in the user prompt.
async function challenge() {
  const colors = { R: '#ff0000', G: '#00ff00', B: '#0000ff', Y: '#ffff00' }
  const keys = Object.keys(colors) as (keyof typeof colors)[]
  const tiles = Array.from({ length: 6 }, () => keys[randomInt(keys.length)])
  const image = await sharp({
    create: { width: 576, height: 384, channels: 3, background: 'white' },
  })
    .composite(
      tiles.map((key, i) => ({
        input: {
          create: {
            width: 172,
            height: 172,
            channels: 3 as const,
            background: colors[key],
          },
        },
        left: (i % 3) * 192 + 10,
        top: Math.floor(i / 3) * 192 + 10,
      })),
    )
    .jpeg()
    .toBuffer()
  return {
    code: tiles.join(''),
    url: 'data:image/jpeg;base64,' + image.toString('base64'),
  }
}

export async function probeVision(
  db: DatabaseSync,
  request: { modelId: string; endpoint: string; model: string },
  client: AbortSignal,
) {
  const signal = AbortSignal.any([client, AbortSignal.timeout(45000)])
  const { modelId } = request
  try {
    signal.throwIfAborted()
    const { code, url } = await challenge()
    signal.throwIfAborted()
    // resolveModel requires a previously verified tool route.
    const { route, stamp } = await resolveModel(db, modelId)
    if (route.endpoint !== request.endpoint || route.model !== request.model)
      throw new SyncError('待检测线路已变化，请重新打开设置。', 409)
    const result = await chat(
      route,
      [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Identify the six colored squares in the image. Read left to right across the top row, then left to right across the bottom row. Use R for red, G for green, B for blue, Y for yellow. Colors may repeat. Reply with only the six letters, no other text.',
            },
            { type: 'image_url', image_url: { url } },
          ],
        },
      ],
      [],
      signal,
      () => {},
    )
    signal.throwIfAborted()
    const passed =
      !result.calls.length &&
      result.text.replace(/\s/g, '').toUpperCase() === code
    recordVisionProbe(db, modelId, stamp, passed)
    if (!passed)
      throw new SyncError(
        '模型未正确识别测试图片，视觉分析已关闭。请核对线路是否支持图片输入。',
      )
    return await providerAction(db, { op: 'list' })
  } catch (error) {
    if (signal.aborted) throw new SyncError('视觉检测已取消或超时。')
    if (error instanceof ChatError) throw new SyncError(error.message)
    throw error
  }
}
