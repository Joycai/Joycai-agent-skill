import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import sharp from 'sharp'

// Gallery previews are local only. Bound both memory use and simultaneous
// decodes, even when a user jumps thousands of rows via the scrollbar.
type Image = { data: Buffer; type: string }
const cache = new Map<string, Image>()
const pending = new Map<string, Promise<Image>>()
let bytes = 0
let active = 0
const queue: (() => void)[] = []

function version(path: string, s: BigIntStats) {
  return JSON.stringify([
    path,
    [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'),
  ])
}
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
      throw Error('图片已变化')
    return await file.readFile()
  } finally {
    await file.close()
  }
}

async function resize(path: string, type: string, key: string): Promise<Image> {
  if (active >= 3) await new Promise<void>((resolve) => queue.push(resolve))
  else active++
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
    cache.set(key, result)
    bytes += result.data.length
    while (bytes > 32 * 1024 * 1024 || cache.size > 1000) {
      const first = cache.keys().next().value!
      bytes -= cache.get(first)!.data.length
      cache.delete(first)
    }
    return result
  } finally {
    const next = queue.shift()
    if (next) next()
    else active--
  }
}

// Call only after checking the root, project identity, live sample and real
// path. Never service a vision upload or an original request from this cache.
export function preview(
  path: string,
  type: string,
  s: BigIntStats,
): Promise<Image> {
  const key = version(path, s)
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return Promise.resolve(hit)
  }
  const prior = pending.get(key)
  if (prior) return prior
  const work = resize(path, type, key).finally(() => pending.delete(key))
  pending.set(key, work)
  return work
}
