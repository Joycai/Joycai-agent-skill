import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import {
  defaultQuery,
  pageSize,
  pickCatalogQuery,
  sameCatalogQuery,
} from '../shared/catalog.ts'
import { browse, parseQuery } from '../server/storage/browse.ts'
import { synchronize, lookupPrompt, register } from '../server/project/sync.ts'
import { undoMutation } from '../server/storage/undo.ts'
import { setup } from './fixture.mjs'

function compact(
  { db, id },
  action,
  known,
  mutation,
  query = defaultQuery,
  undo,
) {
  return synchronize(db, id, action, mutation, known, query, undo)
}
function read({ db, id }, state, action, params = {}) {
  return browse(
    db,
    { id, action, known: state.fingerprint, ...params },
    lookupPrompt,
  )
}
function patch(state, paths, patch, categories = state.meta.categories) {
  return {
    operation_id: randomUUID(),
    base_revision: state.meta.revision,
    fingerprint: state.fingerprint,
    categories,
    changes: paths.map((path) => ({ path, patch })),
  }
}
function undo(f, state, key) {
  const inverse = undoMutation(f.db, f.id, state.fingerprint, key)
  return compact(f, 'apply', state.fingerprint, inverse, defaultQuery, key)
}

test('the HTTP snapshot stays bounded across preview, search, bulk save, multi-step undo and export', async (t) => {
  const f = await setup(t)
  const { root, id, db } = f
  const files = Array.from(
    { length: 129 },
    (_, i) => 'inputs/p' + String(i).padStart(3, '0') + '.png',
  )
  await Promise.all(
    files.map((path) => copyFile(join(root, 'inputs/a.png'), join(root, path))),
  )
  const preview = await compact(f, 'open')
  assert.equal(preview.page.total, 130)
  assert.equal(preview.page.samples.length, pageSize)
  assert(!preview.meta.samples && !preview.inventory)
  assert.equal(preview.page.inventory.length, pageSize)
  assert(!JSON.stringify(preview).includes('p128.png'))
  const first = await compact(f, 'initialize', preview.fingerprint)
  const last = read(f, first, 'page', { offset: 128 })
  assert.equal(last.samples.length, 2)
  assert.equal(last.samples.at(-1).path, files[128])
  const query = { ...defaultQuery, search: 'P', sort: 'reverse' }
  const refs = read(f, first, 'refs', { query })
  assert.equal(refs.length, 130)
  assert.deepEqual(Object.keys(refs[0]).sort(), ['path', 'sample_id'])
  const paths = [files[0], files[128]]
  const scoped = read(f, first, 'scope', { paths, query })
  assert.deepEqual(
    scoped.samples.map((s) => s.path),
    [...paths].reverse(),
  )
  assert.throws(() => read(f, first, 'scope'), { status: 400 })
  assert.throws(
    () =>
      read(f, first, 'rows', { ids: [refs[1].sample_id, refs[1].sample_id] }),
    { status: 400 },
  )
  assert.deepEqual(
    read(f, first, 'rows', { ids: scoped.samples.map((s) => s.sample_id) })
      .samples,
    scoped.samples,
  )
  assert.match(
    read(f, first, 'propose', { instruction: '统计' }).text,
    /共 130 张/,
  )
  const edit = patch(
    first,
    paths,
    { decision: 'accepted', category: '跨页', note: '风景' },
    ['跨页'],
  )
  const saved = await compact(f, 'apply', first.fingerprint, edit, {
    ...defaultQuery,
    decision: 'pending',
  })
  assert.equal(saved.undoId, edit.operation_id)
  assert.equal(saved.page.total, 128)
  assert.equal(saved.counts.byDecision.accepted, 2)
  assert(!JSON.stringify(saved).includes('p128.png'))
  assert.throws(() => read(f, first, 'page'), { status: 409 })
  const result = read(f, saved, 'page', {
    query: { category: '跨页', decision: 'accepted', search: '风景' },
  })
  assert.deepEqual(
    result.samples.map((s) => s.path),
    paths,
  )
  const second = await compact(
    f,
    'apply',
    saved.fingerprint,
    patch(saved, [paths[1]], { note: '备注' }),
  )
  assert.throws(() => undoMutation(db, id, second.fingerprint, saved.undoId), {
    status: 409,
  })
  const reverted = await undo(f, second, second.undoId)
  assert.equal(read(f, reverted, 'rows', { paths }).samples[1].note, '风景')
  const original = await undo(f, reverted, saved.undoId)
  assert.equal(original.counts.byDecision.accepted, 0)
  assert.equal(original.page.samples.length, pageSize)
  assert.deepEqual(original.meta.categories, [])
  const exported = read(f, original, 'export')
  assert.deepEqual(
    exported,
    JSON.parse(await readFile(join(root, '.studio/meta.json'), 'utf8')),
  )
  assert.equal(exported.samples.length, 130)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sample_undo').get().n, 0)
  assert.throws(
    () => undoMutation(db, id, original.fingerprint, saved.undoId),
    { status: 409 },
  )
})

test('page actions validate bounds and revision; offline migration does not expose URLs or full extension fields', async (t) => {
  const f = await setup(t)
  const { id, root, db, dir } = f
  const initial = await f.sync('initialize')
  const meta = { ...initial.meta, ext: { private: 'only in explicit export' } }
  await writeFile(join(root, '.studio/meta.json'), JSON.stringify(meta))
  await register(db, root)
  db.exec('DELETE FROM sample_catalog_ready;DELETE FROM sample_catalog')
  await rename(root, join(dir, 'away'))
  const offline = await compact(f, 'open')
  assert.ok(offline.offline)
  assert.equal(offline.counts.total, 1)
  assert(!JSON.stringify(offline).includes('only in explicit export'))
  assert.deepEqual(read(f, offline, 'export'), meta)
  assert.equal(offline.page.inventory[0].url, undefined)
  assert.equal(
    read(f, offline, 'page', { offline: true }).inventory[0].url,
    undefined,
  )
  for (const query of [
    null,
    [],
    { decision: 'deleted' },
    { sort: 'default; DROP TABLE samples' },
    { category: 1 },
    { search: true },
    { bad: 'a' },
  ])
    assert.throws(() => parseQuery(query), { status: 400 })
  for (const params of [
    { limit: 129 },
    { limit: 0 },
    { offset: -1 },
    { offset: 0.5 },
    { limit: '50' },
  ])
    assert.throws(() => read(f, offline, 'page', params), { status: 400 })
  assert.throws(() => read(f, offline, 'page', { id: id + 'other' }), {
    status: 404,
  })
  assert.throws(() => read(f, initial, 'export'), { status: 409 })
  assert.equal(db.prepare('SELECT count(*) AS n FROM samples').get().n, 1)
})

test('undo restores content-change warnings even for a repeated pending decision', async (t) => {
  const f = await setup(t)
  await f.sync('initialize')
  const path = 'inputs/a.png'
  await writeFile(join(f.root, path), 'replacement')
  const changed = await compact(f, 'refresh')
  assert.equal(changed.page.samples[0].review_required, true)
  await assert.rejects(
    compact(
      f,
      'apply',
      changed.fingerprint,
      patch(changed, [path], { decision: 'pending', review_required: true }),
    ),
  )
  let state = changed
  for (const decision of ['accepted', 'pending']) {
    const saved = await compact(
      f,
      'apply',
      state.fingerprint,
      patch(state, [path], { decision }),
    )
    assert.equal(saved.page.samples[0].review_required, undefined)
    state = await undo(f, saved, saved.undoId)
    assert.equal(state.page.samples[0].decision, 'pending')
    assert.equal(state.page.samples[0].review_required, true)
    assert.match(state.warnings.join(' '), /review required/)
    assert.equal(read(f, state, 'export').samples[0].review_required, true)
    assert.equal(
      f.db.prepare('SELECT count(*) AS n FROM sample_undo').get().n,
      0,
    )
  }
})

test('subcategory query helpers, parseQuery, and SQLite catalog filtering stay aligned', async (t) => {
  const f = await setup(t)
  const { root } = f
  const files = [
    'inputs/s1.png',
    'inputs/s2.png',
    'inputs/s3.png',
    'inputs/s4.png',
  ]
  await Promise.all(
    files.map((path) => copyFile(join(root, 'inputs/a.png'), join(root, path))),
  )

  const q1 = { ...defaultQuery, category: 'CatA', subcategory: 'Sub1' }
  const q2 = { ...defaultQuery, category: 'CatA', subcategory: 'Sub2' }
  const qLegacy = {
    search: '',
    category: 'CatA',
    subcategory: undefined,
    decision: null,
    sort: 'default',
  }
  assert.deepEqual(pickCatalogQuery(q1), q1)
  assert.equal(pickCatalogQuery(qLegacy).subcategory, null)
  assert.equal(sameCatalogQuery(q1, { ...q1 }), true)
  assert.equal(sameCatalogQuery(q1, q2), false)
  assert.equal(
    sameCatalogQuery({ ...defaultQuery, category: 'CatA' }, q1),
    false,
  )
  assert.equal(
    sameCatalogQuery({ ...defaultQuery, category: 'CatA' }, qLegacy),
    true,
  )

  assert.deepEqual(
    parseQuery({ category: 'CatA', subcategory: 'Sub1' }),
    q1,
  )
  assert.deepEqual(parseQuery({ subcategory: null }), defaultQuery)
  assert.throws(() => parseQuery({ subcategory: 123 }), { status: 400 })
  assert.throws(() => parseQuery({ category: 'CatA', offset: 0 }), {
    status: 400,
  })

  const preview = await compact(f, 'open')
  const first = await compact(f, 'initialize', preview.fingerprint)
  const edit = {
    operation_id: randomUUID(),
    base_revision: first.meta.revision,
    fingerprint: first.fingerprint,
    categories: ['CatA', 'CatB'],
    subcategories: { CatA: ['Sub1', 'Sub2'], CatB: ['Sub1'] },
    changes: [
      { path: 'inputs/a.png', patch: { category: 'CatA', subcategory: 'Sub1' } },
      { path: 'inputs/s1.png', patch: { category: 'CatA', subcategory: 'Sub1' } },
      { path: 'inputs/s2.png', patch: { category: 'CatA', subcategory: 'Sub2' } },
      { path: 'inputs/s3.png', patch: { category: 'CatA', subcategory: '' } },
      { path: 'inputs/s4.png', patch: { category: 'CatB', subcategory: 'Sub1' } },
    ],
  }
  const saved = await compact(f, 'apply', first.fingerprint, edit, q1)
  assert.equal(saved.page.total, 2)
  assert.deepEqual(
    saved.page.samples.map((s) => s.path),
    ['inputs/a.png', 'inputs/s1.png'],
  )
  assert.deepEqual(saved.counts.bySubcategory, {
    CatA: [
      ['Sub1', 2],
      ['Sub2', 1],
    ],
    CatB: [['Sub1', 1]],
  })

  const sub1Page = read(f, saved, 'page', { query: q1 })
  assert.equal(sub1Page.total, 2)
  assert.deepEqual(
    sub1Page.samples.map((s) => s.path),
    ['inputs/a.png', 'inputs/s1.png'],
  )
  const sub1Refs = read(f, saved, 'refs', { query: q1 })
  assert.deepEqual(
    sub1Refs.map((r) => r.path),
    ['inputs/a.png', 'inputs/s1.png'],
  )
  const sub1Scope = read(f, saved, 'scope', {
    query: q1,
    paths: ['inputs/a.png', 'inputs/s1.png'],
  })
  assert.deepEqual(
    sub1Scope.samples.map((s) => s.path),
    ['inputs/a.png', 'inputs/s1.png'],
  )
  assert.match(
    read(f, saved, 'propose', { query: q1, instruction: '统计' }).text,
    /共 2 张/,
  )

  const sub2Page = read(f, saved, 'page', { query: q2 })
  assert.equal(sub2Page.total, 1)
  assert.deepEqual(
    sub2Page.samples.map((s) => s.path),
    ['inputs/s2.png'],
  )

  const parentAll = read(f, saved, 'page', {
    query: { ...defaultQuery, category: 'CatA', subcategory: null },
  })
  assert.equal(parentAll.total, 4)
  assert.deepEqual(
    parentAll.samples.map((s) => s.path),
    ['inputs/a.png', 'inputs/s1.png', 'inputs/s2.png', 'inputs/s3.png'],
  )
})
