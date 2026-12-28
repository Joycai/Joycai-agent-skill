import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  writeFile,
  readFile,
  copyFile,
  cp,
  rename,
  stat,
  utimes,
  mkdir,
} from 'node:fs/promises'
import sharp from 'sharp'
import { connect } from '../server/storage/db.ts'
import { synchronize, lookupPrompt, register } from '../server/project/sync.ts'
import { inspectScope, imageFile } from '../server/project/media.ts'
import { setup, invoke, publish } from './fixture.mjs'

const quick = (reused) => ({
  quick: true,
  hashed: 0,
  reused,
  inserted: 0,
  updated: 0,
  deleted: 0,
})
test('a reopened library reuses a private scan, verifies targets and rehashes only changed bytes', async (t) => {
  const { db, root, id, sync } = await setup(t)
  const a = join(root, 'inputs/a.png')
  const b = join(root, 'inputs/b.png')
  await copyFile(a, b)
  const first = await sync('initialize')
  const other = connect()
  try {
    const open = await synchronize(other, id, 'open')
    assert.deepEqual(open.scan, quick(2))
    assert.equal(open.fingerprint, invoke(root, 'inspect').fingerprint)
    assert(!JSON.stringify(open).includes('checksum'))
    assert.deepEqual((await synchronize(other, id, 'audit')).scan, {
      ...quick(0),
      quick: false,
      hashed: 2,
    })
  } finally {
    other.close()
  }
  const [sa, sb] = first.meta.samples
  const check = (keys) =>
    inspectScope(db, id, first.fingerprint, first.meta.revision, keys)
  const before = await stat(b)
  const bytes = await readFile(b)
  bytes[bytes.length - 1] ^= 1
  await writeFile(b, bytes)
  await utimes(b, before.atime, before.mtime)
  // The Agent checks only its selected images. A later write will check the
  // entire project snapshot under the Python lock.
  assert.equal((await check([sa.sample_id])).scan.quick, true)
  await assert.rejects(check([sb.sample_id]), { status: 409 })
  await assert.rejects(
    sync('apply', {
      operation_id: randomUUID(),
      fingerprint: first.fingerprint,
      base_revision: first.meta.revision,
      changes: [{ path: sa.path, patch: { note: 'stale' } }],
      categories: [],
    }),
    { status: 409 },
  )
  const next = await sync('refresh')
  assert.deepEqual(next.scan, {
    ...quick(1),
    quick: false,
    hashed: 1,
    updated: 1,
  })
  assert.equal(next.inventory[0].url, first.inventory[0].url)
  assert.notEqual(next.inventory[1].url, first.inventory[1].url)
  assert.equal(next.meta.samples[1].review_required, true)
  assert.equal(next.meta.samples[0].note, '')
  assert.equal(next.fingerprint, invoke(root, 'inspect').fingerprint)
  const warm = await sync('open')
  assert.deepEqual(warm.scan, quick(2))
  db.prepare("UPDATE project_scans SET cache='{}'").run()
  assert.equal((await sync('open')).scan.hashed, 2)
  assert.deepEqual((await sync('open')).scan, quick(2))
})
test('nested discovery, orphaned files, metadata changes and static repairs keep the same Skill projection', async (t) => {
  const { db, root, sync } = await setup(t)
  const start = await sync('initialize')
  const folder = join(root, 'inputs/nested')
  await mkdir(folder)
  await copyFile(join(root, 'inputs/a.png'), join(folder, 'c.png'))
  const next = await sync('open')
  assert.deepEqual(next.scan, {
    ...quick(1),
    quick: false,
    hashed: 1,
    inserted: 1,
  })
  assert.equal(next.inventory.length, 2)
  assert.equal(next.fingerprint, invoke(root, 'inspect').fingerprint)
  await rename(join(folder, 'c.png'), join(folder, 'd.png'))
  const moved = await sync('refresh')
  assert.equal(moved.scan.updated, 1)
  assert.equal(moved.scan.inserted, 1)
  assert.equal(
    db
      .prepare("SELECT available FROM samples WHERE path='inputs/nested/c.png'")
      .get().available,
    0,
  )
  const edit = await sync('apply', {
    operation_id: randomUUID(),
    fingerprint: moved.fingerprint,
    base_revision: moved.meta.revision,
    changes: [{ path: 'inputs/a.png', patch: { note: 'new' } }],
    categories: [],
  })
  assert.deepEqual(edit.scan, { ...quick(2), updated: 1 })
  assert.equal(edit.inventory[0].url, start.inventory[0].url)
  await publish(db, edit)
  await writeFile(join(root, 'dashboard/index.html'), 'bad html')
  const repaired = await sync('open')
  assert.equal(repaired.scan.hashed, 0)
  assert.equal((await publish(db, repaired)).mode, 'full')
  assert.equal(invoke(root, 'inspect').needs_build, false)
  assert.deepEqual((await sync('open')).scan, quick(2))
})
test('new task manifests and external prompts invalidate fast reads without persisting prompt text', async (t) => {
  const { db, root, sync } = await setup(t)
  await sync('initialize')
  const task = join(root, 'tasks', 'added')
  await mkdir(task, { recursive: true })
  const doc = join(task, 'prompt.md')
  await writeFile(doc, 'private instructions')
  await writeFile(
    join(task, 'task.json'),
    JSON.stringify({
      id: 'a',
      title: 'new task',
      kind: 'generate',
      status: 'completed',
      steps: [
        {
          id: 'step',
          version: 'v1',
          status: 'completed',
          prompt: { path: 'tasks/added/prompt.md' },
          outputs: [{ id: 'out', path: 'inputs/a.png' }],
        },
      ],
    }),
  )
  const next = await sync('refresh')
  assert.equal(next.inventory[0].prompt, 'private instructions')
  const warm = await sync('open')
  assert.deepEqual(warm.scan, quick(1))
  assert.equal(warm.inventory[0].prompt, 'private instructions')
  for (const table of [
    'projects',
    'project_scans',
    'samples',
    'rebuild_jobs',
  ]) {
    const contents = JSON.stringify(db.prepare('SELECT * FROM ' + table).all())
    assert(!contents.includes('private instructions'))
  }
  const copy = join(root, '..', 'other-project')
  await cp(root, copy, { recursive: true })
  await writeFile(join(copy, 'tasks/added/prompt.md'), 'second project')
  const other = await register(db, copy)
  const opened = await synchronize(db, other, 'open')
  assert.equal(
    lookupPrompt(other, opened.fingerprint, 'inputs/a.png'),
    'second project',
  )
  assert.equal(
    lookupPrompt(warm.id, warm.fingerprint, 'inputs/a.png'),
    'private instructions',
  )
  await writeFile(doc, 'changed prompt')
  const updated = await sync('open')
  assert.equal(updated.inventory[0].prompt, 'changed prompt')
  assert.notEqual(updated.fingerprint, next.fingerprint)
  assert.equal(updated.meta.revision, next.meta.revision)
  assert.equal(updated.scan.hashed, 0)
  assert.equal(updated.fingerprint, invoke(root, 'inspect').fingerprint)
  await publish(db, updated)
  const html = await readFile(join(root, 'dashboard/index.html'), 'utf8')
  assert.ok(html.includes('changed prompt'))
  assert.ok(!html.includes('private instructions'))
})
test('compact previews are bounded and invalidated by file version, original and live project checks stay separate', async (t) => {
  const { db, root, id, sync } = await setup(t)
  const path = join(root, 'inputs/a.png')
  async function write(background) {
    await sharp({
      create: { width: 1200, height: 800, channels: 3, background },
    })
      .png()
      .toFile(path)
  }
  await write('red')
  const state = await sync('initialize')
  const sample = state.meta.samples[0].sample_id
  const preview = () => imageFile(db, id, sample, undefined, true)
  const first = await preview()
  assert.equal(first.type, 'image/webp')
  assert.equal((await sharp(first.data).metadata()).width, 512)
  assert.deepEqual(first, await preview())
  assert.deepEqual((await imageFile(db, id, sample)).data, await readFile(path))
  await write('blue')
  assert.notDeepEqual((await preview()).data, first.data)
  await writeFile(
    join(root, '.studio/meta.json'),
    JSON.stringify({ ...state.meta, project_id: randomUUID() }),
  )
  await assert.rejects(preview(), { status: 409 })
})
