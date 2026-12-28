import test from 'node:test'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setup } from './fixture.mjs'
import { deleteSamples } from '../server/project/sync.ts'
import { toolRegistry } from '../server/agent/tools/registry.ts'
import { defaultQuery } from '../shared/catalog.ts'

test('toolRegistry propose_delete validates scope and collects deletions', () => {
  const scope = [
    {
      sample_id: 's1',
      path: 'inputs/a.png',
      title: 'A',
      category: '',
      decision: 'pending',
      note: '',
    },
    {
      sample_id: 's2',
      path: 'inputs/b.png',
      title: 'B',
      category: '',
      decision: 'pending',
      note: '',
    },
  ]
  const reg = toolRegistry(scope, false)
  assert.ok(
    reg.definitions.some((d) => d.function.name === 'propose_delete'),
  )
  const out = JSON.parse(
    reg.execute(
      'propose_delete',
      JSON.stringify({ ids: [2], reason: '重复试稿' }),
    ),
  )
  assert.equal(out.status, 'preview_only')
  assert.equal(out.delete_targets, 1)
  assert.deepEqual(reg.deletions(), [
    { path: 'inputs/b.png', reason: '重复试稿' },
  ])
  assert.throws(
    () =>
      reg.execute(
        'propose_delete',
        JSON.stringify({ ids: [9], reason: '越界' }),
      ),
    /越界/,
  )
})

test('deleteSamples checks fingerprint, deletes disk file, writes audit and refreshes index', async (t) => {
  const { db, root, id, sync } = await setup(t)
  const opened = await sync('initialize')
  assert.equal(opened.meta.samples.length, 1)

  await assert.rejects(
    () => deleteSamples(db, id, ['inputs/a.png'], 'test', 'stale-fp'),
    { status: 409 },
  )
  await assert.rejects(
    () => deleteSamples(db, id, ['inputs/a.png'], 'test', undefined),
    { status: 409 },
  )
  await assert.rejects(
    () => deleteSamples(db, id, ['inputs/a.png'], 'test', ''),
    { status: 409 },
  )
  await access(join(root, 'inputs/a.png'))

  const after = await deleteSamples(
    db,
    id,
    ['inputs/a.png'],
    '用户确认删除',
    opened.fingerprint,
    defaultQuery,
  )
  await assert.rejects(() => access(join(root, 'inputs/a.png')))
  const audit = JSON.parse(
    await readFile(join(root, '.studio/delete-audit.json'), 'utf8'),
  )
  assert.equal(audit[0].deleted[0].path, 'inputs/a.png')
  assert.equal(after.counts.total, 0)
  assert.equal(after.page.inventory.length, 0)
  assert.ok(
    !(after.warnings ?? []).some((w) => w.includes('Missing file')),
  )
})
