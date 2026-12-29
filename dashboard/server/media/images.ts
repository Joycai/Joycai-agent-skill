import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { visionEdge, visionLimit } from '../../shared/agent.ts'
import type { Sample } from '../../shared/library.ts'
import { batchImageReader, imageFile } from '../project/media.ts'
import { SyncError } from '../core/errors.ts'

const maxBytes = 32 * 1024 * 1024
const maxPixels = 40_000_000
const maxJpegBytes = 384 * 1024

// Check signatures before invoking a decoder. Renaming an SVG, PDF, etc. to a
// supported extension must never send it through another libvips loader.
function rasterFormat(data: Buffer) {
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg'
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    // libvips may expose an animated PNG as a single frame. Its animation
    // control chunk must precede the first IDAT chunk.
    for (let i = 8; i + 12 <= data.length; i += 12 + data.readUInt32BE(i)) {
      const name = data.toString('latin1', i + 4, i + 8)
      if (name === 'acTL') throw new SyncError('请改选静态图片。')
      if (name === 'IDAT') break
    }
    return 'png'
  }
  if (/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return 'gif'
  if (
    data.toString('latin1', 0, 4) === 'RIFF' &&
    data.toString('latin1', 8, 12) === 'WEBP'
  )
    return 'webp'
  throw new SyncError('仅支持静态 JPG、PNG、WebP 和 GIF。')
}

export async function staticRaster(data: Buffer, signal: AbortSignal) {
  const format = rasterFormat(data)
  const image = sharp(data, { limitInputPixels: maxPixels, failOn: 'warning' })
  const meta = await image.metadata()
  signal.throwIfAborted()
  if (format !== meta.format || (meta.pages ?? 1) !== 1)
    throw new SyncError('请改选有效的静态图片。')
  return image.autoOrient()
}

const formatMime: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

export async function validateUploadBuffer(data: Buffer, signal: AbortSignal) {
  if (data.length < 1 || data.length > maxBytes)
    throw new SyncError('上传图片大小须在 1 字节至 32 MiB 之间。', 413)
  const format = rasterFormat(data)
  const image = sharp(data, { limitInputPixels: maxPixels, failOn: 'warning' })
  const meta = await image.metadata()
  signal.throwIfAborted()
  if (
    format !== meta.format ||
    (meta.pages ?? 1) !== 1 ||
    !meta.width ||
    !meta.height
  )
    throw new SyncError('请改选有效的静态图片。')
  return {
    format,
    mime: formatMime[format] ?? 'application/octet-stream',
    width: meta.width,
    height: meta.height,
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
}

export async function thumbnailBuffer(data: Buffer, signal: AbortSignal) {
  return thumbnail(data, signal)
}

export async function prepareReferenceImages(
  db: DatabaseSync,
  id: string,
  samples: Sample[],
  signal: AbortSignal,
): Promise<Buffer[]> {
  validateScope(samples, signal)
  const buffers: Buffer[] = []
  for (const sample of samples) {
    buffers.push(await editSource(db, id, sample, signal))
    signal.throwIfAborted()
  }
  return buffers
}

export async function encodeForTargetExtension(
  data: Buffer,
  targetExt: string,
  signal: AbortSignal,
): Promise<{ buffer: Buffer; sha256: string }> {
  const ext = targetExt.toLowerCase()
  const image = await staticRaster(data, signal)
  let buffer: Buffer
  switch (ext) {
    case '.png':
      buffer = await image.png().timeout({ seconds: 15 }).toBuffer()
      break
    case '.jpg':
    case '.jpeg':
      buffer = await image
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 92 })
        .timeout({ seconds: 15 })
        .toBuffer()
      break
    case '.webp':
      buffer = await image
        .webp({ quality: 92 })
        .timeout({ seconds: 15 })
        .toBuffer()
      break
    case '.gif':
      buffer = await image.gif().timeout({ seconds: 15 }).toBuffer()
      break
    default:
      throw new SyncError('不支持的目标图片格式：' + targetExt)
  }
  signal.throwIfAborted()
  if (buffer.length > maxBytes)
    throw new SyncError('转换后的图片超过 32 MiB。', 413)
  return {
    buffer,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  }
}

export async function editSource(
  db: DatabaseSync,
  id: string,
  sample: Sample,
  signal: AbortSignal,
) {
  if (!sample.sample_id || !sample.content_sha256)
    throw new SyncError('请选取可用的原图。')
  const { data } = await imageFile(db, id, sample.sample_id, {
    path: sample.path,
    maxBytes,
    signal,
  })
  if (createHash('sha256').update(data).digest('hex') !== sample.content_sha256)
    throw new SyncError('图片已变化，请核对后重试。', 409)
  const image = await staticRaster(data, signal)
  const source = await image.png().timeout({ seconds: 15 }).toBuffer()
  if (source.length > maxBytes) throw new SyncError('转换后的原图超过 32 MiB。')
  return source
}

async function thumbnail(data: Buffer, signal: AbortSignal) {
  const image = await staticRaster(data, signal)
  // Sharp strips EXIF, XMP, ICC and other source metadata by default.
  const jpeg = await image
    .resize(visionEdge, visionEdge, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80 })
    .timeout({ seconds: 10 })
    .toBuffer()
  if (jpeg.length > maxJpegBytes)
    throw new SyncError('缩略图超过 384 KiB，请改选较小的图片。')
  return 'data:image/jpeg;base64,' + jpeg.toString('base64')
}

function validateScope(scope: Sample[], signal: AbortSignal) {
  signal.throwIfAborted()
  if (
    scope.length < 1 ||
    scope.length > visionLimit ||
    new Set(scope.map((sample) => sample.sample_id)).size !== scope.length
  )
    throw new SyncError('视觉分析需选择 1 至 ' + visionLimit + ' 张不同样本。')
}

export async function prepareVisionImages(
  db: DatabaseSync,
  project: string,
  scope: Sample[],
  signal: AbortSignal,
): Promise<string[]> {
  validateScope(scope, signal)
  return prepareImages(scope, signal, (sample) =>
    imageFile(db, project, sample.sample_id!, {
      path: sample.path,
      maxBytes,
      signal,
    }),
  )
}

// Use the job connection on which inspectScope validated all authorized IDs.
// Discard even successfully encoded previews if the project changed mid-batch.
export async function prepareBatchImages(
  db: DatabaseSync,
  project: string,
  fingerprint: string,
  revision: number,
  scope: Sample[],
  signal: AbortSignal,
): Promise<string[]> {
  validateScope(scope, signal)
  const reader = await batchImageReader(
    db,
    project,
    fingerprint,
    revision,
    scope,
    signal,
  )
  const images = await prepareImages(scope, signal, (s) =>
    reader.read(s, maxBytes),
  )
  await reader.check()
  return images
}

async function prepareImages(
  scope: Sample[],
  signal: AbortSignal,
  read: (sample: Sample) => Promise<{ data: Buffer }>,
): Promise<string[]> {
  // Process sequentially. Keep only bounded previews in memory and return
  // nothing to the transport until every authorized sample has passed.
  const images: string[] = []
  for (const sample of scope) {
    try {
      if (!sample.sample_id || !sample.content_sha256)
        throw new SyncError('缺少图片或内容指纹，请重新同步。', 409)
      const { data } = await read(sample)
      signal.throwIfAborted()
      if (
        createHash('sha256').update(data).digest('hex') !==
        sample.content_sha256
      )
        throw new SyncError('图片内容已变化，请重新同步并核对。', 409)
      images.push(await thumbnail(data, signal))
      signal.throwIfAborted()
    } catch (err) {
      signal.throwIfAborted()
      const reason =
        err instanceof SyncError
          ? err
          : new SyncError(
              '无法读取，请检查文件是否存在、完整且不超过 4000 万像素。',
            )
      throw new SyncError(
        '未发送任何图片。第 ' +
          (images.length + 1) +
          ' 张样本处理失败。' +
          reason.message,
        reason.status,
      )
    }
  }
  return images
}
