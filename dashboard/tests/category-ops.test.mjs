import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './fixture.mjs'
import { synchronize } from '../server/project/sync.ts'
import { undoMutation } from '../server/storage/undo.ts'
import { defaultQuery } from '../shared/catalog.ts'
import { renameCategory, deleteCategory, addSubcategory, renameSubcategory, deleteSubcategory, reorderCategories, reorderSubcategories, uncategorized } from '../shared/library.ts'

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

test('library subcategory ops and parent rename/delete cascade', () => {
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

  const added = addSubcategory(base, '角色', ' 主角 ')
  assert.deepEqual(added.subcategories, { 角色: ['主角'] })
  assert.equal(added.revision, 1)
  assert.throws(() => addSubcategory(added, '角色', '主角'))
  assert.throws(() => addSubcategory(added, '角色', uncategorized))
  assert.throws(() => addSubcategory(added, '不存在', '主角'))

  const withSubSample = {
    ...added,
    samples: [
      { ...added.samples[0], subcategory: '主角' },
      added.samples[1],
    ],
  }
  const renamedSub = renameSubcategory(withSubSample, '角色', '主角', ' 英雄 ')
  assert.deepEqual(renamedSub.subcategories, { 角色: ['英雄'] })
  assert.equal(renamedSub.samples[0].subcategory, '英雄')
  assert.throws(() => renameSubcategory(renamedSub, '角色', '英雄', '英雄'))
  assert.throws(() => renameSubcategory(renamedSub, '角色', '英雄', uncategorized))
  assert.throws(() => renameSubcategory(renamedSub, '角色', '不存在', '新名'))

  // Parent rename moves subcategories[from] -> subcategories[to]
  const renamedParent = renameCategory(renamedSub, '角色', '人物')
  assert.deepEqual(renamedParent.categories, ['人物', '场景'])
  assert.deepEqual(renamedParent.subcategories, { 人物: ['英雄'] })
  assert.equal(renamedParent.samples[0].category, '人物')
  assert.equal(renamedParent.samples[0].subcategory, '英雄')

  // deleteSubcategory clears sample.subcategory and removes empty key
  const deletedSub = deleteSubcategory(renamedParent, '人物', '英雄')
  assert.deepEqual(deletedSub.subcategories, {})
  assert.equal(deletedSub.samples[0].category, '人物')
  assert.equal(deletedSub.samples[0].subcategory, '')
  assert.throws(() => deleteSubcategory(deletedSub, '人物', '英雄'))

  // Parent delete removes subcategories[name] and clears sample.subcategory
  const reAdded = addSubcategory(renamedParent, '人物', '配角')
  const deletedParent = deleteCategory(reAdded, '人物')
  assert.deepEqual(deletedParent.categories, ['场景'])
  assert.deepEqual(deletedParent.subcategories, {})
  assert.equal(deletedParent.samples[0].category, '')
  assert.equal(deletedParent.samples[0].subcategory, '')
})

test('synced category_op rename_sub and delete_sub update catalog and support undo', async (t) => {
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
      subcategories: { 角色: ['主角'] },
      changes: [
        {
          path: 'inputs/a.png',
          patch: { category: '角色', subcategory: '主角' },
        },
      ],
    },
    opened.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(seeded.meta.subcategories, { 角色: ['主角'] })
  assert.equal(seeded.page.samples[0].subcategory, '主角')

  const renamed = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: seeded.meta.revision,
      fingerprint: seeded.fingerprint,
      categories: seeded.meta.categories,
      subcategories: seeded.meta.subcategories,
      changes: [],
      category_op: {
        type: 'rename_sub',
        category: '角色',
        from: '主角',
        to: '英雄',
      },
    },
    seeded.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(renamed.meta.subcategories, { 角色: ['英雄'] })
  assert.equal(renamed.page.samples[0].subcategory, '英雄')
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
  assert.deepEqual(undoneRename.meta.subcategories, { 角色: ['主角'] })
  assert.equal(undoneRename.page.samples[0].subcategory, '主角')

  const deleted = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: undoneRename.meta.revision,
      fingerprint: undoneRename.fingerprint,
      categories: undoneRename.meta.categories,
      subcategories: undoneRename.meta.subcategories,
      changes: [],
      category_op: {
        type: 'delete_sub',
        category: '角色',
        name: '主角',
      },
    },
    undoneRename.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(deleted.meta.subcategories ?? {}, {})
  assert.equal(deleted.page.samples[0].category, '角色')
  assert.equal(deleted.page.samples[0].subcategory ?? '', '')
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
  assert.deepEqual(undoneDelete.meta.subcategories, { 角色: ['主角'] })
  assert.equal(undoneDelete.page.samples[0].subcategory, '主角')
})

test('library reorderCategories and reorderSubcategories validate permutations', () => {
  const base = {
    schema_version: 1,
    project_id: 'p1',
    revision: 0,
    categories: ['角色', '场景', '道具'],
    subcategories: { 角色: ['常服', '变身', '礼服'] },
    samples: [],
  }

  // No-op returns exact same reference
  assert.equal(reorderCategories(base, ['角色', '场景', '道具']), base)
  assert.equal(reorderSubcategories(base, '角色', ['常服', '变身', '礼服']), base)

  const reordered = reorderCategories(base, ['道具', '角色', '场景'])
  assert.deepEqual(reordered.categories, ['道具', '角色', '场景'])
  assert.equal(reordered.revision, 1)

  assert.throws(() => reorderCategories(reordered, ['道具', '角色']))
  assert.throws(() => reorderCategories(reordered, ['道具', '道具', '场景']))
  assert.throws(() => reorderCategories(reordered, ['道具', '未知', '场景']))

  const reorderedSub = reorderSubcategories(reordered, '角色', [
    '礼服',
    '常服',
    '变身',
  ])
  assert.deepEqual(reorderedSub.subcategories, {
    角色: ['礼服', '常服', '变身'],
  })
  assert.equal(reorderedSub.revision, 2)

  assert.throws(() => reorderSubcategories(reorderedSub, '未知', ['礼服']))
  assert.throws(() =>
    reorderSubcategories(reorderedSub, '角色', ['礼服', '常服']),
  )
  assert.throws(() =>
    reorderSubcategories(reorderedSub, '角色', ['礼服', '礼服', '变身']),
  )
  assert.throws(() =>
    reorderSubcategories(reorderedSub, '角色', ['礼服', '常服', '未知']),
  )
})

test('synced category_op reorder and reorder_sub persist and support undo', async (t) => {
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
      categories: ['角色', '场景', '道具'],
      subcategories: { 角色: ['常服', '变身', '礼服'] },
      changes: [],
    },
    opened.fingerprint,
    defaultQuery,
  )

  const reordered = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: seeded.meta.revision,
      fingerprint: seeded.fingerprint,
      categories: seeded.meta.categories,
      subcategories: seeded.meta.subcategories,
      changes: [],
      category_op: { type: 'reorder', order: ['道具', '角色', '场景'] },
    },
    seeded.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(reordered.meta.categories, ['道具', '角色', '场景'])
  assert.ok(reordered.undoId)

  const reorderInverse = undoMutation(
    db,
    id,
    reordered.fingerprint,
    reordered.undoId,
  )
  const undoneReorder = await synchronize(
    db,
    id,
    'apply',
    reorderInverse,
    reordered.fingerprint,
    defaultQuery,
    reordered.undoId,
  )
  assert.deepEqual(undoneReorder.meta.categories, ['角色', '场景', '道具'])

  const reorderedSub = await synchronize(
    db,
    id,
    'apply',
    {
      operation_id: randomUUID(),
      base_revision: undoneReorder.meta.revision,
      fingerprint: undoneReorder.fingerprint,
      categories: undoneReorder.meta.categories,
      subcategories: undoneReorder.meta.subcategories,
      changes: [],
      category_op: {
        type: 'reorder_sub',
        category: '角色',
        order: ['礼服', '常服', '变身'],
      },
    },
    undoneReorder.fingerprint,
    defaultQuery,
  )
  assert.deepEqual(reorderedSub.meta.subcategories, {
    角色: ['礼服', '常服', '变身'],
  })
  assert.ok(reorderedSub.undoId)

  const subInverse = undoMutation(
    db,
    id,
    reorderedSub.fingerprint,
    reorderedSub.undoId,
  )
  const undoneSub = await synchronize(
    db,
    id,
    'apply',
    subInverse,
    reorderedSub.fingerprint,
    defaultQuery,
    reorderedSub.undoId,
  )
  assert.deepEqual(undoneSub.meta.subcategories, {
    角色: ['常服', '变身', '礼服'],
  })
})
