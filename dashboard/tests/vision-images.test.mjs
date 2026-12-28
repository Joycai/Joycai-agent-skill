import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  rename,
  symlink,
  truncate,
  writeFile,
  readFile,
  readdir,
} from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { setup } from './fixture.mjs'
import { prepareVisionImages } from '../server/vision-images.ts'

const signal = new AbortController().signal
function picture(width = 16, height = 8, background = 'red') {
  return sharp({ create: { width, height, channels: 4, background } })
}

test('vision sends bounded previews in scope order with orientation applied and metadata removed', async (t) => {
  const { db, id, root, sync } = await setup(t)
  const dir = join(root, 'inputs')
  const jpg = await picture(1600, 800)
    .withMetadata({ orientation: 6 })
    .withExifMerge({ IFD0: { Artist: 'PRIVATE_TEST_ARTIST' } })
    .jpeg()
    .toBuffer()
  const files = {
    'a.png': await picture(16, 8, 'transparent').png().toBuffer(),
    'b.jpg': jpg,
    'c.gif': await picture(32).gif().toBuffer(),
    'd.webp': await picture(24).webp().toBuffer(),
  }
  for (const [name, data] of Object.entries(files))
    await writeFile(join(dir, name), data)
  const { meta } = await sync('initialize')
  const before = await readdir(root, { recursive: true })
  const scope = ['b.jpg', 'a.png', 'd.webp', 'c.gif'].map((name) =>
    meta.samples.find((s) => s.path === 'inputs/' + name),
  )
  const result = await prepareVisionImages(db, id, scope, signal)
  const buffers = result.map((url) => {
    assert.match(url, /^data:image\/jpeg;base64,/)
    const bytes = Buffer.from(url.split(',')[1], 'base64')
    assert.ok(bytes.length <= 384 * 1024)
    return bytes
  })
  const info = await Promise.all(buffers.map((data) => sharp(data).metadata()))
  assert.deepEqual(
    info.map((x) => [x.width, x.height]),
    [
      [384, 768],
      [16, 8],
      [24, 8],
      [32, 8],
    ],
  )
  assert.ok(
    info.every((x) => x.format === 'jpeg' && !x.exif && !x.icc && !x.xmp),
  )
  assert.ok((await sharp(buffers[1]).raw().toBuffer()).every((v) => v > 250))
  assert.deepEqual(await readdir(root, { recursive: true }), before)
  assert.deepEqual(await readFile(join(dir, 'b.jpg')), jpg)
})

test('vision requires fresh sample identity and bytes, does not follow project escapes', async (t) => {
  const { db, id, root, dir, sync } = await setup(t)
  const path = join(root, 'inputs/a.png')
  await picture().png().toFile(path)
  const {
    meta: {
      samples: [sample],
    },
  } = await sync('initialize')
  const prepare = (...items) => prepareVisionImages(db, id, items, signal)
  await assert.rejects(prepare(), /1 至 8/)
  await assert.rejects(prepare(sample, sample), /不同样本/)
  await assert.rejects(
    prepare(
      ...Array.from({ length: 9 }, (_, i) => ({
        ...sample,
        sample_id: String(i),
      })),
    ),
    /1 至 8/,
  )
  await assert.rejects(
    prepareVisionImages(db, id, [sample], AbortSignal.abort()),
    { name: 'AbortError' },
  )
  await assert.rejects(prepare({ ...sample, path: 'inputs/other.png' }), {
    status: 409,
  })
  await assert.rejects(prepare({ ...sample, content_sha256: undefined }), {
    status: 409,
  })
  await assert.rejects(
    prepare(sample, { ...sample, sample_id: 'unknown' }),
    /未发送任何图片。第 2 张样本/,
  )
  const outside = join(dir, 'external.png')
  await rename(path, outside)
  await symlink(outside, path)
  await assert.rejects(prepare(sample), { status: 403 })
  await rename(outside, path)
  await picture(10).png().toFile(path)
  await assert.rejects(prepare(sample), /内容已变化/)
  await truncate(path, 32 * 1024 * 1024 + 1)
  await assert.rejects(prepare(sample), /32 MiB/)
  db.prepare('UPDATE samples SET available=0').run()
  await assert.rejects(prepare(sample), { status: 404 })
})

test('vision rejects corrupt, disguised and animated images without leaking native errors', async (t) => {
  const { db, id, root, sync } = await setup(t)
  await picture().png().toFile(join(root, 'inputs/a.png'))
  const {
    meta: {
      samples: [sample],
    },
  } = await sync('initialize')
  const reject = async (data, pattern) => {
    await writeFile(join(root, sample.path), data)
    const content_sha256 = createHash('sha256').update(data).digest('hex')
    await assert.rejects(
      prepareVisionImages(db, id, [{ ...sample, content_sha256 }], signal),
      (err) => {
        assert.match(err.message, pattern)
        assert.ok(!err.message.includes(root))
        return true
      },
    )
  }
  await reject(Buffer.from('<svg/>'), /仅支持静态/)
  await reject(Buffer.from('ffd8ffff', 'hex'), /无法读取/)
  for (const format of ['gif', 'webp']) {
    const movie = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    })
      [format]({ delay: [100, 100] })
      .toBuffer()
    await reject(movie, /静态图片/)
  }
  const png = await picture().png().toBuffer()
  await reject(
    Buffer.concat([
      png.subarray(0, 33),
      Buffer.from('000000086163544c', 'hex'),
      png.subarray(33),
    ]),
    /静态图片/,
  )
  // A tiny input may claim a disproportionately large decoded canvas.
  png.writeUInt32BE(9000, 16)
  png.writeUInt32BE(5000, 20)
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29)
  await reject(png, /4000 万像素/)
})
