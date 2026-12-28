import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './fixture.mjs'
import { synchronize } from '../server/sync.ts'
import { undoMutation } from '../server/undo.ts'
import { defaultQuery } from '../app/catalog.ts'
import {
  renameCategory,
  deleteCategory,
  uncategorized,
} from '../app/library.ts'

test('library renameCategory and deleteCategory validate and transform metadata', () => {
  const base = {
    schema_version: 1,
    project_id: 'p1',
    revision: 0,
    categories: ['角色', '场景'],
    samples: [
      {
        path: 'a.png',
        title: 'A',
        category: '角色',
        decision: 'pending',
        note: '',
      },
      {
        path: 'b.png',
        title: 'B',
        category: '场景',
        decision: 'accepted',
        note: '',
      },
    ],
  }
  const renamed = renameCategory(base, '角色', ' 主角 ')
  assert.deepEqual(renamed.categories, ['主角', '场景'])
  assert.equal(renamed.samples[0].category, '主角')
  assert.equal(renamed.samples[1].category, '场景')
  assert.equal(renamed.revision, 1)

  assert.throws(() => renameCategory(renamed, '主角', '场景'))
  assert.throws(() => renameCategory(renamed, '主角', uncategorized))
  assert.throws(() => renameCategory(renamed, '主角', '主角'))
  assert.throws(() => renameCategory(renamed, '不存在', '新名'))

  const deleted = deleteCategory(renamed, '主角')
  assert.deepEqual(deleted.categories, ['场景'])
  assert.equal(deleted.samples[0].category, '')
  assert.equal(deleted.samples[1].category, '场景')
  assert.equal(deleted.revision, 2)
  assert.throws(() => deleteCategory(deleted, '不存在'))
})

test('synced category_op rename and delete update catalog and support undo', async (t) => {
  const { db, id, sync } = await setup(t)
  const opened = await sync('initialize')

  const seeded = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: opened.meta.revision,
      fingerprint: opened.fingerprint,
      categories: ['角色'],
      changes: [{ path: 'inputs/a.png', patch: { category: '角色' } }],
    },
    opened.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(seeded.meta.categories, ['角色'])
  assert.equal(new Map(seeded.counts.byCategory).get('角色'), 1)

  const renamed = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: seeded.meta.revision,
      fingerprint: seeded.fingerprint,
      categories: seeded.meta.categories,
      changes: [],
      category_op: { type: 'rename', from: '角色', to: '主角' },
    },
    seeded.fingerprint,
    { ...defaultQuery, category: '主角' },
  )
  assert.deepEqual(renamed.meta.categories, ['主角'])
  assert.equal(renamed.page.samples[0].category, '主角')
  assert.equal(new Map(renamed.counts.byCategory).get('主角'), 1)
  assert.ok(renamed.undoId)

  const renameInverse = undoMutation(
    db,
    id,
    renamed.fingerprint,
    renamed.undoId,
  )
  const undoneRename = await synchronize(
    db,
    id,
    'apply',
    renameInverse,
    renamed.fingerprint,
    defaultQuery,
    renamed.undoId,
  )
  assert.deepEqual(undoneRename.meta.categories, ['角色'])
  assert.equal(undoneRename.page.samples[0].category, '角色')
  assert.equal(new Map(undoneRename.counts.byCategory).get('角色'), 1)

  const deleted = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: undoneRename.meta.revision,
      fingerprint: undoneRename.fingerprint,
      categories: undoneRename.meta.categories,
      changes: [],
      category_op: { type: 'delete', name: '角色' },
    },
    undoneRename.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(deleted.meta.categories, [])
  assert.equal(deleted.page.samples[0].category, '')
  assert.equal(new Map(deleted.counts.byCategory).get(''), 1)
  assert.ok(deleted.undoId)

  const deleteInverse = undoMutation(
    db,
    id,
    deleted.fingerprint,
    deleted.undoId,
  )
  const undoneDelete = await synchronize(
    db,
    id,
    'apply',
    deleteInverse,
    deleted.fingerprint,
    defaultQuery,
    deleted.undoId,
  )
  assert.deepEqual(undoneDelete.meta.categories, ['角色'])
  assert.equal(undoneDelete.page.samples[0].category, '角色')
  assert.equal(new Map(undoneDelete.counts.byCategory).get('角色'), 1)
})
