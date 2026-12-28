import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, cp, readFile, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { buildStatus, register, runRebuild, synchronize } from '../server/project/sync.ts'
import { connect } from '../server/storage/db.ts'
import { invoke, publish, setup } from './fixture.mjs'

function edit(state, note) {
  return {
    operation_id: randomUUID(),
    base_revision: state.meta.revision,
    fingerprint: state.fingerprint,
    changes: [{ path: 'inputs/a.png', patch: { note } }],
    categories: [],
  }
}

async function page(root) {
  const html = await readFile(join(root, 'dashboard/index.html'), 'utf8')
  const data = html.match(
    /<script id="project-data" type="application\/json">([\s\S]*?)<\/script>/,
  )
  assert.ok(data)
  return JSON.parse(data[1])
}

test('saves coalesce across connections and only the latest metadata is published', async (t) => {
  const { db, id, sync, root } = await setup(t)
  const initial = await sync('initialize')
  await assert.rejects(readFile(join(root, 'dashboard/index.html')), {
    code: 'ENOENT',
  })
  assert.equal((await publish(db, initial)).mode, 'full')
  const first = await sync('apply', edit(initial, '第一版'))
  const latest = await sync('apply', edit(first, '最终版 </script> & <tag>'))
  assert.equal(latest.meta.revision, initial.meta.revision + 2)
  assert.deepEqual(invoke(root, 'inspect').meta, latest.meta)
  assert.equal(
    db.prepare('SELECT note FROM samples').get().note,
    latest.meta.samples[0].note,
  )
  assert.equal(db.prepare('SELECT count(*) AS n FROM rebuild_jobs').get().n, 1)
  assert.deepEqual((await page(root)).meta, initial.meta)

  // A different connection claims the persisted job without opening the project.
  const other = connect()
  try {
    const status = buildStatus(other, id)
    assert.equal(status.build.state, 'queued')
    assert.equal(status.build.revision, latest.meta.revision)
    assert.equal(status.fingerprint, latest.fingerprint)
    assert.equal((await publish(other, latest)).mode, 'incremental')
  } finally {
    other.close()
  }
  assert.deepEqual((await page(root)).meta, latest.meta)
  assert.equal(invoke(root, 'inspect').needs_build, false)
  assert.equal(db.prepare('SELECT dirty FROM projects').get().dirty, 0)
  const warm = await sync('open')
  assert.equal(warm.scan.quick, true)
  assert.equal(warm.needs_build, false)
  assert.equal(warm.build.state, 'ready')
})

test('registering a known directory stays read-only until opened', async (t) => {
  const { db, root, sync, id } = await setup(t)
  const first = await sync('initialize')
  await publish(db, first)
  const external = invoke(root, 'meta-apply', edit(first, 'CLI'))
  assert.equal(await register(db, root), id)
  await runRebuild(db, id)
  assert.deepEqual((await page(root)).meta, first.meta)
  const opened = await sync('open')
  assert.equal(opened.fingerprint, external.fingerprint)
  await publish(db, opened)
  assert.deepEqual((await page(root)).meta, external.meta)
})

test('an external edit overtakes a queued job, and asset discovery triggers a full build', async (t) => {
  const { db, root, sync, id } = await setup(t)
  const first = await sync('initialize')
  await publish(db, first)
  const pending = await sync('apply', edit(first, '本机修改'))
  const external = invoke(root, 'meta-apply', edit(pending, '来自 Skill'))
  await runRebuild(db, id)
  assert.deepEqual(invoke(root, 'inspect').meta, external.meta)
  assert.deepEqual((await page(root)).meta, first.meta)
  const newer = await sync('open')
  assert.equal(newer.fingerprint, external.fingerprint)
  await publish(db, newer)
  assert.deepEqual((await page(root)).meta, external.meta)

  await copyFile(join(root, 'inputs/a.png'), join(root, 'inputs/b.png'))
  const changed = await sync('refresh')
  assert.equal((await publish(db, changed)).mode, 'full')
  const data = await page(root)
  assert.deepEqual(data.meta, changed.meta)
  assert.ok(data.unregistered.some((entry) => entry.path === 'inputs/b.png'))
})

test(
  'a late worker completion cannot clear a newer edit or replace its index',
  { timeout: 15000 },
  async (t) => {
    const { db, id, root, sync } = await setup(t)
    const initial = await sync('initialize')
    await publish(db, initial)
    const pending = await sync('apply', edit(initial, 'older'))

    // Hold only the response of the real Python process. Its write lock is
    // already released, while the SQLite worker still owns the previous job.
    const { execFile } = childProcess
    const done = Promise.withResolvers()
    const release = Promise.withResolvers()
    const hook = t.mock.method(
      childProcess,
      'execFile',
      (cmd, args, opts, cb) => {
        if (!args.includes('build')) return execFile(cmd, args, opts, cb)
        return execFile(cmd, args, opts, (...result) => {
          done.resolve()
          release.promise.then(() => cb(...result))
        })
      },
    )
    syncBuiltinESMExports()
    const worker = runRebuild(db, id)
    let newer
    try {
      await Promise.race([done.promise, worker])
      assert.equal(buildStatus(db, id).build.state, 'running')
      assert.deepEqual((await page(root)).meta, pending.meta)
      newer = await sync('apply', edit(pending, 'newer'))
    } finally {
      hook.mock.restore()
      syncBuiltinESMExports()
      release.resolve()
      await worker
    }
    const status = buildStatus(db, id)
    assert.equal(status.build.state, 'queued')
    assert.equal(status.fingerprint, newer.fingerprint)
    assert.equal(db.prepare('SELECT note FROM samples').get().note, 'newer')
    await publish(db, newer)
    assert.deepEqual((await page(root)).meta, newer.meta)
  },
)

test('a background job refuses a different project at the authorized path', async (t) => {
  const { db, id, root, sync } = await setup(t)
  const initial = await sync('initialize')
  await publish(db, initial)
  const pending = await sync('apply', edit(initial, '不得写入替代目录'))
  const replacement = { ...pending.meta, project_id: randomUUID() }
  const file = join(root, '.studio/meta.json')
  await writeFile(file, JSON.stringify(replacement))
  await runRebuild(db, id)
  assert.equal(buildStatus(db, id).build.state, 'failed')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), replacement)
  assert.deepEqual((await page(root)).meta, initial.meta)
})

test(
  'a delayed first registration cannot roll back a concurrent edit or rebuild job',
  { timeout: 20000 },
  async (t) => {
    const { db, root, sync, dir } = await setup(t)
    const initial = await sync('initialize')
    const copy = join(dir, 'new-project')
    await cp(root, copy, { recursive: true })
    const { execFile } = childProcess
    const ready = Promise.withResolvers()
    const release = Promise.withResolvers()
    const hook = t.mock.method(
      childProcess,
      'execFile',
      (cmd, args, opts, cb) =>
        execFile(cmd, args, opts, (...result) => {
          ready.resolve()
          release.promise.then(() => cb(...result))
        }),
    )
    syncBuiltinESMExports()
    const slow = register(db, copy)
    await ready.promise
    hook.mock.restore()
    syncBuiltinESMExports()
    let id, newer
    try {
      id = await register(db, copy)
      newer = await synchronize(db, id, 'apply', edit(initial, 'newer'))
    } finally {
      release.resolve()
    }
    await assert.rejects(slow, { status: 409 })
    assert.equal(buildStatus(db, id).fingerprint, newer.fingerprint)
    assert.equal(
      db.prepare('SELECT note FROM samples WHERE project=?').get(id).note,
      'newer',
    )
    await publish(db, newer)
    assert.deepEqual((await page(copy)).meta, newer.meta)
  },
)
