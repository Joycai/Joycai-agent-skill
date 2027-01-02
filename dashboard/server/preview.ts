import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import sharp from 'sharp'
import { SyncError } from './core/errors.ts'
import { getRuntimeStore, type PreviewImage } from './core/runtime-store.ts'

// Gallery previews are local only. Bound both memory use and simultaneous
// decodes, even when a user jumps thousands of rows via the scrollbar.
type Image = PreviewImage
const previewState = () => getRuntimeStore().preview

function version(path: string, s: BigIntStats) {
  return JSON.stringify([
    path,
    [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'),
  ])
}
const MAX_PREVIEW_SOURCE_BYTES = 128 * 1024 * 1024

async function readPreview(path: string, key: string) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const current = await file.stat({ bigint: true })
    if (
      !current.isFile() ||
      version(path, current) !== key ||
      (await realpath(path)) !== path
    )
      throw new SyncError('图片已变化', 409)
    if (current.size > BigInt(MAX_PREVIEW_SOURCE_BYTES)) {
      throw new SyncError('图片文件超过 128 MiB 预览上限', 413)
    }
    return await file.readFile()
  } finally {
    await file.close()
  }
}

async function resize(path: string, type: string, key: string): Promise<Image> {
  const st = previewState()
  if (st.active >= 3) await new Promise<void>((resolve) => st.queue.push(resolve))
  else st.active++
  try {
    const data = await readPreview(path, key)
    const isRaster =
      data.subarray(0, 3).toString('hex') === 'ffd8ff' ||
      data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ||
      /^GIF8[79]a$/.test(data.toString('latin1', 0, 6)) ||
      (data.toString('latin1', 0, 4) === 'RIFF' &&
        data.toString('latin1', 8, 12) === 'WEBP')
    if (!isRaster) return { data, type }
    let result: Image
    try {
      const image = sharp(data, { limitInputPixels: 64000000 })
      const meta = await image.metadata()
      if ((meta.pages ?? 1) > 1) return { data, type }
      result = {
        type: 'image/webp',
        data: await image
          .autoOrient()
          .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 82 })
          .timeout({ seconds: 8 })
          .toBuffer(),
      }
    } catch {
      return { data, type }
    }
    st.cache.set(key, result)
    st.bytes += result.data.length
    while (st.bytes > 32 * 1024 * 1024 || st.cache.size > 1000) {
      const first = st.cache.keys().next().value!
      st.bytes -= st.cache.get(first)!.data.length
      st.cache.delete(first)
    }
    return result
  } finally {
    const next = st.queue.shift()
    if (next) next()
    else st.active--
  }
}

// Call only after checking the root, project identity, live sample and real
// path. Never service a vision upload or an original request from this cache.
export function preview(
  path: string,
  type: string,
  s: BigIntStats,
): Promise<Image> {
  const st = previewState()
  const key = version(path, s)
  const hit = st.cache.get(key)
  if (hit) {
    st.cache.delete(key)
    st.cache.set(key, hit)
    return Promise.resolve(hit)
  }
  const prior = st.pending.get(key)
  if (prior) return prior
  const work = resize(path, type, key).finally(() => st.pending.delete(key))
  st.pending.set(key, work)
  return work
}
