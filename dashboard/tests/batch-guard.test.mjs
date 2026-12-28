import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { setup } from './fixture.mjs'
import { connect } from '../server/storage/db.ts'
import { inspectScope } from '../server/project/media.ts'
import { prepareBatchImages } from '../server/vision-images.ts'

const signal = new AbortController().signal
const stale = { status: 409 }

async function job(t) {
  const { db, root, id, dir, sync } = await setup(t)
  await sharp({
    create: { width: 14, height: 8, channels: 3, background: 'blue' },
  })
    .png()
    .toFile(join(root, 'inputs/b.png'))
  const {
    fingerprint,
    meta: { revision, samples },
  } = await sync('initialize')
  const pin = (items = samples) =>
    inspectScope(
      db,
      id,
      fingerprint,
      revision,
      items.map((s) => s.sample_id),
    )
  const prepare = (scope = samples, connection = db) =>
    prepareBatchImages(connection, id, fingerprint, revision, scope, signal)
  return { pin, prepare, db, id, fingerprint, revision, samples, root, dir }
}

test('batch guard uses one Skill inspection for repeated scoped batches and requires a fresh inspection on reconnect', async (t) => {
  const {
    pin,
    prepare,
    samples: [a, b],
    db,
    id,
    fingerprint,
    revision,
  } = await job(t)
  await assert.rejects(prepare(), stale)
  await pin([a])
  await assert.rejects(prepare([b]), stale)
  await pin()
  await assert.rejects(
    prepareBatchImages(db, id, fingerprint, revision + 1, [a], signal),
    stale,
  )
  await assert.rejects(
    prepareBatchImages(db, id, 'different', revision, [a], signal),
    stale,
  )
  await assert.rejects(
    prepareBatchImages(db, id, fingerprint, revision, [a], AbortSignal.abort()),
    { name: 'AbortError' },
  )
  await assert.rejects(prepare([]), /1 至 8/)
  await assert.rejects(prepare([a, a]), /不同样本/)
  const other = connect()
  try {
    await assert.rejects(prepare([a], other), stale)
  } finally {
    other.close()
  }
  const old = process.env.FRAMEBASE_PYTHON
  try {
    process.env.FRAMEBASE_PYTHON = 'missing-cli'
    const [red] = await prepare([a])
    const [blue] = await prepare([b])
    assert.notEqual(red, blue)
    assert.match(red, /^data:image\/jpeg;base64,/)
    assert.deepEqual(await prepare([b, a]), [blue, red])
  } finally {
    if (old === undefined) delete process.env.FRAMEBASE_PYTHON
    else process.env.FRAMEBASE_PYTHON = old
  }
})

test('batch guard rejects altered identities, bytes, escaped paths and stale projections', async (t) => {
  const {
    pin,
    prepare,
    samples: [a, b],
    db,
    root,
    dir,
  } = await job(t)
  await pin()
  await assert.rejects(prepare([{ ...a, path: b.path }]), stale)
  await assert.rejects(
    prepare([{ ...a, content_sha256: b.content_sha256 }]),
    stale,
  )
  const file = join(root, b.path)
  const outside = join(dir, 'outside.png')
  await rename(file, outside)
  await symlink(outside, file)
  await assert.rejects(prepare(), { status: 403 })
  await rename(outside, file)
  await writeFile(file, await readFile(join(root, a.path)))
  await assert.rejects(prepare(), /第 2 张样本处理失败。图片内容已变化/)
  db.prepare('UPDATE samples SET available=0').run()
  await assert.rejects(prepare([a]), stale)
  db.prepare('UPDATE samples SET available=1').run()
  db.prepare("UPDATE projects SET fingerprint='new'").run()
  await assert.rejects(prepare([a]), stale)
})

test('batch guard notices control file edits without waiting for polling or a revision bump', async (t) => {
  const { pin, prepare, root } = await job(t)
  await pin()
  const projectFile = join(root, '.studio/project.json')
  const before = await readFile(projectFile)
  await writeFile(
    projectFile,
    JSON.stringify({
      ...JSON.parse(before),
      archives: [{ path: 'inputs/a.png', reason: 'test', archived: true }],
    }),
  )
  await assert.rejects(prepare(), stale)
  await writeFile(projectFile, before)
  await pin()
  const metaFile = join(root, '.studio/meta.json')
  const meta = JSON.parse(await readFile(metaFile))
  meta.samples[0].note = 'edited outside'
  await writeFile(metaFile, JSON.stringify(meta))
  await assert.rejects(prepare(), stale)
  await assert.rejects(pin(), stale)
  await assert.rejects(prepare(), stale)
})

test('historical digests of missing references are never usable for a cache hit', async (t) => {
  const { db, id, root, dir, sync } = await setup(t)
  const projectFile = join(root, '.studio/project.json')
  const project = JSON.parse(await readFile(projectFile))
  project.references.push({
    id: 'ref',
    title: 'a',
    scope: 'sample',
    path: 'inputs/a.png',
    status: 'provisional',
    source: 'local',
  })
  await writeFile(projectFile, JSON.stringify(project))
  const {
    meta: {
      samples: [sample],
    },
  } = await sync('initialize')
  await rename(join(root, sample.path), join(dir, 'missing.png'))
  const { fingerprint, meta } = await sync('refresh')
  const current = await inspectScope(db, id, fingerprint, meta.revision, [
    sample.sample_id,
  ])
  assert.ok(sample.content_sha256)
  assert.equal(current.meta.samples[0].content_sha256, sample.content_sha256)
  assert.equal(current.scope[0].content_sha256, undefined)
  await assert.rejects(
    prepareBatchImages(db, id, fingerprint, meta.revision, [sample], signal),
    stale,
  )
})
