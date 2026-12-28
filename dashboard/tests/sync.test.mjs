import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  writeFile,
  readFile,
  rename,
  cp,
  symlink,
  rm,
} from 'node:fs/promises'
import { join } from 'node:path'
import { register, recents, buildStatus, retryBuild, runRebuild } from '../server/project/sync.ts'
import { imageFile } from '../server/project/media.ts'
import { setup, invoke, publish } from './fixture.mjs'
function patch(s, note) {
  return {
    operation_id: randomUUID(),
    base_revision: s.meta.revision,
    fingerprint: s.fingerprint,
    categories: ['场景'],
    changes: [
      {
        path: 'inputs/a.png',
        patch: { category: '场景', decision: 'accepted', note },
      },
    ],
  }
}

test('v1 preview → opt-in upgrade → app write → offline page → Skill write → SQLite', async (t) => {
  const { db, id, root, sync } = await setup(t)
  assert.equal(recents(db)[0].id, id)
  const old = await sync('open')
  assert.equal(old.initialized, false)
  await assert.rejects(readFile(join(root, '.studio/meta.json')), {
    code: 'ENOENT',
  })
  const first = await sync('initialize')
  await publish(db, first)
  const op = patch(first, '海崖')
  const result = await sync('apply', op)
  await publish(db, result)
  assert.equal(result.meta.revision, 1)
  const html = await readFile(join(root, 'dashboard/index.html'), 'utf8')
  assert.ok(html.includes('海崖'))
  assert.equal((await sync('apply', op)).meta.revision, 1)
  assert.equal(
    (await imageFile(db, id, result.meta.samples[0].sample_id)).type,
    'image/png',
  )
  const state = invoke(root, 'inspect')
  assert.equal(state.needs_build, false)
  assert.equal(state.meta.samples[0].decision, 'accepted')
  invoke(root, 'meta-apply', patch(state, '来自 Skill'))
  const refreshed = await sync('poll', undefined, state.fingerprint)
  assert.equal(refreshed.meta.samples[0].note, '来自 Skill')
  assert.equal(
    db.prepare('SELECT note FROM samples WHERE project=?').get(id).note,
    '来自 Skill',
  )
  await publish(db, refreshed)
  assert.equal(invoke(root, 'inspect').needs_build, false)
  await assert.rejects(sync('apply', patch(state, '过期')), { status: 409 })
  assert.equal(invoke(root, 'inspect').meta.samples[0].note, '来自 Skill')
})

test('revision conflicts, copied projects, symlink boundaries and disconnected cache', async (t) => {
  const { db, root, dir, id, sync } = await setup(t)
  const s = await sync('initialize')
  const results = await Promise.allSettled([
    sync('apply', patch(s, 'a')),
    sync('apply', patch(s, 'b')),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409)
  const copy = join(dir, 'copy')
  await cp(root, copy, { recursive: true })
  assert.notEqual(await register(db, copy), id)
  const path = join(root, 'inputs/a.png')
  await rename(path, join(dir, 'other.png'))
  await symlink(join(dir, 'other.png'), path)
  await assert.rejects(imageFile(db, id, s.meta.samples[0].sample_id), {
    status: 403,
  })
  const cached = await sync('open')
  assert.ok(cached.offline)
  assert.equal(cached.inventory[0].url, undefined)
})

test('failed background build keeps durable edit and retries without duplicate write', async (t) => {
  const { root, db, sync, id } = await setup(t)
  const s = await sync('initialize')
  await publish(db, s)
  const index = join(root, 'dashboard/index.html')
  await rename(index, index + '.saved')
  await mkdir(index)
  const saved = await sync('apply', patch(s, '已提交'))
  assert.equal(saved.buildError, undefined)
  assert.equal(saved.needs_build, true)
  await runRebuild(db, id)
  const failed = buildStatus(db, id)
  assert.ok(failed.buildError)
  assert.equal(failed.build.state, 'failed')
  assert.equal(failed.build.attempts, 1)
  assert.ok(failed.build.retryAt)
  assert.equal(db.prepare('SELECT dirty FROM projects').get().dirty, 1)
  assert.equal(invoke(root, 'inspect').meta.samples[0].note, '已提交')
  await rm(index, { recursive: true })
  assert.equal(retryBuild(db, id).build.state, 'queued')
  await runRebuild(db, id)
  assert.equal(buildStatus(db, id).build.state, 'ready')
  const built = await sync('refresh')
  assert.equal(built.needs_build, false)
  assert.equal(built.meta.revision, saved.meta.revision)
  assert.ok((await readFile(index, 'utf8')).includes('已提交'))
})

test('initial upgrade refuses a stale preview', async (t) => {
  const { root, sync } = await setup(t)
  const old = await sync('open')
  await writeFile(join(root, 'inputs/a.png'), 'changed')
  await assert.rejects(sync('initialize', undefined, old.fingerprint), {
    status: 409,
  })
  await assert.rejects(readFile(join(root, '.studio/meta.json')), {
    code: 'ENOENT',
  })
})

test('both readers accept the shipped example and reject malformed protocol fields', async (t) => {
  const { root } = await setup(t)
  const { validateMeta } = await import('../shared/library.ts')
  const file = join(root, '.studio/meta.json')
  const stored = JSON.parse(await readFile('docs/meta.example.json', 'utf8'))
  await writeFile(file, JSON.stringify(stored))
  assert.equal(
    invoke(root, 'inspect').meta.project_id,
    validateMeta(stored).project_id,
  )
  for (const bad of [
    { ...stored, last_operation_id: 3 },
    { ...stored, last_operation_sha256: 'invalid' },
    { ...stored, samples: [{ ...stored.samples[0], review_required: 'yes' }] },
  ]) {
    await writeFile(file, JSON.stringify(bad))
    assert.throws(() => validateMeta(bad))
    assert.throws(() => invoke(root, 'inspect'))
  }
})

test('gallery and review reject a path redirected to another project asset after indexing', async (t) => {
  const { db, id, root, sync } = await setup(t)
  const first = await sync('initialize')
  const sample = first.meta.samples[0]
  const path = join(root, sample.path)
  const moved = join(root, 'inputs/other.png')
  await rename(path, moved)
  await symlink(moved, path)
  for (const compact of [false, true])
    await assert.rejects(
      imageFile(db, id, sample.sample_id, undefined, compact),
      {
        status: 403,
      },
    )
})
