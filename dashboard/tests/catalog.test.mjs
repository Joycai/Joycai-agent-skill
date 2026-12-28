import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { defaultQuery } from '../shared/catalog.ts'
import {
  ensureSampleIndex,
  updateSampleIndex,
  mediaId,
} from '../server/storage/sample-index.ts'
import {
  counts,
  ensureCatalog,
  queryPage,
  queryRefs,
  queryRows,
  querySamples,
} from '../server/storage/catalog.ts'

function library(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY,fingerprint TEXT);
    INSERT INTO projects VALUES ('A','old'),('B','old');
    CREATE TABLE samples(
      project TEXT REFERENCES projects(id) ON DELETE CASCADE, sample_id TEXT,
      path TEXT NOT NULL, category TEXT NOT NULL, decision TEXT NOT NULL,
      note TEXT NOT NULL, available INTEGER NOT NULL,
      PRIMARY KEY(project,sample_id), UNIQUE(project,path)
    );
    CREATE INDEX sample_filters ON samples(project,category,decision);`)
  ensureSampleIndex(db)
  return db
}

function fixture(n = 10) {
  const samples = Array.from({ length: n }, (_, i) => ({
    sample_id: 's' + i,
    title: ['星空', '阿尔卑斯', 'Álbum', 'A\u0301lbum', '海岸'][i % 5],
    path: '图/Frame_' + i + '.png',
    category: ['', '人像', '场景'][i % 3],
    note: i === 1 ? '100%_正确 \u00c9toile' : '',
    decision: ['accepted', 'rejected', 'pending'][i % 3],
    content_sha256: 'f'.repeat(64),
  }))
  return {
    initialized: true,
    fingerprint: 'old',
    meta: {
      schema_version: 1,
      project_id: 'data',
      revision: 1,
      categories: ['人像', '场景'],
      samples,
    },
    inventory: samples.map((s, i) => ({
      path: s.path,
      archived: false,
      deleted: false,
      exists: true,
      source: '任务' + i,
      model: 'M' + i,
      prompt: 'private text',
    })),
  }
}

test('backfills an offline preview once, keeps missing files, excludes hidden samples and isolates projects', (t) => {
  const db = library(t),
    state = fixture(7)
  state.initialized = false
  state.inventory[3].exists = false
  state.inventory[4].archived = true
  state.inventory[5].deleted = true
  state.inventory.pop()
  const preview = mediaId(state, state.meta.samples[0])
  db.prepare(
    "INSERT INTO samples(project,sample_id,path,category,decision,note,available) VALUES('A',?,?,'','accepted','',1)",
  ).run(preview, state.meta.samples[0].path)
  assert.throws(() =>
    ensureCatalog(db, 'A', { ...state, fingerprint: 'stale' }),
  )
  ensureCatalog(db, 'A', state)
  ensureCatalog(db, 'A', {
    get meta() {
      throw Error('already indexed')
    },
  })
  ensureCatalog(db, 'B', fixture(11))
  assert.equal(counts(db, 'B').total, 11)
  const { total, byCategory, byDecision } = counts(db, 'A')
  assert.equal(total, 4)
  assert.deepEqual(Object.fromEntries(byCategory), { '': 2, 场景: 1, 人像: 1 })
  assert.deepEqual(byDecision, { accepted: 2, rejected: 1, pending: 1 })
  const page = queryPage(db, 'A', defaultQuery, 0, 10)
  assert.equal(page.total, 4)
  assert.equal(page.rows.length, 4)
  assert.equal(page.rows[0].sample.sample_id, preview)
  assert.equal(page.rows[3].available, false)
  assert.equal(page.rows[3].sample.content_sha256, undefined)
  assert.equal(page.rows[3].source, '任务3')
  assert.equal(page.rows[3].model, 'M3')
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM sample_catalog').all()).includes(
      'private text',
    ),
  )
  assert.equal(queryRows(db, 'A', ['s0'], true).length, 0)
  state.initialized = true
  updateSampleIndex(db, 'A', state)
  assert.equal(queryRows(db, 'A', ['s0', 's4', 's5', 's6'], true).length, 1)
  updateSampleIndex(db, 'A', fixture(0))
  assert.deepEqual(queryPage(db, 'A', defaultQuery, 0, 8), {
    rows: [],
    total: 0,
  })
  assert.equal(counts(db, 'B').total, 11)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('literal Unicode substring search and intersecting filters share the same ordered selection', (t) => {
  const db = library(t),
    state = fixture()
  updateSampleIndex(db, 'A', state)
  const ids = (q, keys, byId) =>
    queryRefs(db, 'A', { ...defaultQuery, ...q }, keys, byId).map(
      (r) => r.sample_id,
    )
  for (const search of ['100%_', '  étoile  ', 'FRamE_1.', '正确'])
    assert.deepEqual(ids({ search }), ['s1'])
  for (const search of ['x%', '__', "' OR 1=1 --", 'private text'])
    assert.deepEqual(ids({ search }), [])
  assert.deepEqual(ids({ search: '场景' }), ['s2', 's5', 's8'])
  assert.deepEqual(ids({ category: '' }), ['s0', 's3', 's6', 's9'])
  assert.deepEqual(ids({ category: '人像', decision: 'accepted' }), [])
  assert.deepEqual(
    ids({ category: '人像', decision: 'rejected', search: '阿尔' }),
    ['s1'],
  )
  assert.deepEqual(
    ids({ sort: 'reverse' }, ['s1', 's3', 's5', 's5', 'bad'], true),
    ['s5', 's3', 's1'],
  )
  assert.deepEqual(ids({}, []), [])
  const keys = [state.meta.samples[5].path, state.meta.samples[1].path]
  assert.deepEqual(ids({}, keys), ['s1', 's5'])
  assert.deepEqual(
    queryRows(db, 'A', keys).map((r) => r.sample.path),
    keys,
  )
  assert.deepEqual(
    queryRows(db, 'A', ['s5', 's1'], true).map((r) => r.sample.path),
    keys,
  )
  assert.deepEqual(
    querySamples(db, 'A', defaultQuery, keys).map((r) => r.sample_id),
    ['s1', 's5'],
  )
  assert.deepEqual(ids({ sort: 'constructor' }), ids({}))
})

test('every page uses stable zh-CN sorting before and after reordered or edited labels', (t) => {
  const db = library(t),
    state = fixture(103)
  const { compare } = new Intl.Collator('zh-CN')
  for (let pass = 0; pass < 2; pass++) {
    if (pass) {
      state.meta.samples.reverse()
      Object.assign(state.meta.samples[25], { category: '表情', title: '大树' })
      state.inventory[1].source = '改名'
    }
    updateSampleIndex(db, 'A', state)
    for (const sort of ['default', 'reverse', 'category', 'name']) {
      const q = { ...defaultQuery, sort }
      const expected = [...state.meta.samples]
      if (sort === 'reverse') expected.reverse()
      if (sort === 'category' || sort === 'name') {
        const field = sort === 'name' ? 'title' : sort
        expected.sort((a, b) => compare(a[field], b[field]))
      }
      const pages = []
      for (let offset = 0; offset <= 110; offset += 11) {
        const { rows, total } = queryPage(db, 'A', q, offset, 11)
        assert.equal(total, 103)
        assert.ok(rows.length <= 11)
        pages.push(...rows.map((r) => r.sample))
      }
      assert.deepEqual(pages, expected)
      assert.deepEqual(querySamples(db, 'A', q), expected)
      assert.deepEqual(
        queryRefs(db, 'A', q),
        expected.map(({ path, sample_id }) => ({ path, sample_id })),
      )
    }
  }
  assert.equal(queryRows(db, 'A', ['s1'], true)[0].source, '改名')
})

test('10k rows return bounded windows, share stable ordering and touch only changed presentation records', (t) => {
  const db = library(t),
    state = fixture(10000)
  state.meta.samples.forEach((s, i) => (s.title = '图 ' + i))
  updateSampleIndex(db, 'A', state)
  db.exec(`CREATE TABLE changes(sample TEXT);
    CREATE TRIGGER catalog_update BEFORE UPDATE ON sample_catalog BEGIN
      INSERT INTO changes VALUES(NEW.sample_id); END;`)
  updateSampleIndex(db, 'A', state)
  Object.assign(state.meta.samples[8712], {
    title: '新标题',
    note: '独有标记',
    category: '新分类',
  })
  updateSampleIndex(db, 'A', state)
  assert.deepEqual(
    db
      .prepare('SELECT sample FROM changes')
      .all()
      .map((c) => c.sample),
    ['s8712'],
  )
  const page = queryPage(db, 'A', defaultQuery, 9984, 64)
  assert.equal(page.total, 10000)
  assert.equal(page.rows.length, 16)
  assert.equal(page.rows.at(-1).sample.sample_id, 's9999')
  assert.ok(JSON.stringify(page).length < 10000)
  const filtered = queryPage(
    db,
    'A',
    { ...defaultQuery, search: '独有标记' },
    0,
    64,
  )
  assert.equal(filtered.total, 1)
  assert.equal(filtered.rows[0].sample.sample_id, 's8712')
  const ids = state.meta.samples.map((s) => s.sample_id).reverse()
  const refs = queryRefs(db, 'A', defaultQuery, ids, true)
  assert.equal(refs.length, 10000)
  assert.equal(refs[0].sample_id, 's0')
  db.exec("DELETE FROM projects WHERE id='A'")
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM sample_catalog').get().n,
    0,
  )
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM sample_catalog_ready').get().n,
    0,
  )
})
