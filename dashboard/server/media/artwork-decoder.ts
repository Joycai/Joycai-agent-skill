import { createHash } from 'node:crypto'
import type { Artwork, LocalRoute } from '../../shared/agent.ts'
import { SyncError } from '../core/errors.ts'
import { staticRaster } from './images.ts'

const MAX_ARTWORK_BYTES = 32 * 1024 * 1024
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')

export async function decodeGeneratedArtwork(
  output: Buffer | undefined,
  engine: LocalRoute['engine'] | 'remote',
  mode: 'generate' | 'edit',
  primarySource: Buffer | undefined,
  signal: AbortSignal,
  meta?: {
    referenceCount?: number
    targetCategory?: string
    targetSubcategory?: string
    modelLabel?: string
  },
) {
  if (!output) throw new SyncError('未收到图片。')
  try {
    const image = await staticRaster(output, signal)
    const { data: png, info } = await image
      .png()
      .timeout({ seconds: 15 })
      .toBuffer({ resolveWithObject: true })
    if (png.length > MAX_ARTWORK_BYTES)
      throw new SyncError('结果图片超过 32 MiB。')
    if (mode === 'edit' && primarySource?.equals(png))
      throw new SyncError('返回的图片与原图相同。')
    const artwork: Artwork = {
      sha256: sha(png),
      width: info.width,
      height: info.height,
      bytes: png.length,
      engine,
      ...(meta?.modelLabel ? { modelLabel: meta.modelLabel } : {}),
      mode,
      ...(meta?.referenceCount !== undefined
        ? { referenceCount: meta.referenceCount }
        : {}),
      ...(meta?.targetCategory ? { targetCategory: meta.targetCategory } : {}),
      ...(meta?.targetSubcategory
        ? { targetSubcategory: meta.targetSubcategory }
        : {}),
    }
    return { artwork, png }
  } catch (e) {
    if (e instanceof SyncError) throw e
    throw new SyncError('返回的图片损坏或超过 4000 万像素。')
  }
}
