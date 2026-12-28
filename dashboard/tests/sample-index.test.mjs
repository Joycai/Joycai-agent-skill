import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  ensureSampleIndex,
  mediaId,
  updateSampleIndex,
} from '../server/storage/sample-index.ts'

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY);
    INSERT INTO projects VALUES ('one'),('two');
    CREATE TABLE samples(
      project TEXT REFERENCES projects(id) ON DELETE CASCADE, sample_id TEXT,
      path TEXT NOT NULL, category TEXT NOT NULL, decision TEXT NOT NULL,
      note TEXT NOT NULL, available INTEGER NOT NULL,
      PRIMARY KEY(project,sample_id), UNIQUE(project,path)
    );
    CREATE INDEX sample_filters ON samples(project,category,decision);
    CREATE TABLE attempts(action TEXT, project TEXT, sample TEXT);
    CREATE TRIGGER adding BEFORE INSERT ON samples BEGIN
      INSERT INTO attempts VALUES('inserted',NEW.project,NEW.sample_id);
    END;
    CREATE TRIGGER changing BEFORE UPDATE ON samples BEGIN
      INSERT INTO attempts VALUES('updated',NEW.project,NEW.sample_id);
    END;
    CREATE TRIGGER removing BEFORE DELETE ON samples BEGIN
      INSERT INTO attempts VALUES('deleted',OLD.project,OLD.sample_id);
    END;`)
  function index(state, id = 'one') {
    db.exec('DELETE FROM attempts; BEGIN IMMEDIATE')
    try {
      const totals = updateSampleIndex(db, id, state)
      db.exec('COMMIT')
      return totals
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function attempts() {
    return db
      .prepare('SELECT * FROM attempts ORDER BY rowid')
      .all()
      .map((r) => [r.action, r.project, r.sample])
  }
  function rows(project = 'one') {
    return db
      .prepare('SELECT * FROM samples WHERE project=? ORDER BY sample_id')
      .all(project)
  }
  return { db, index, attempts, rows }
}

function projection(n) {
  const samples = Array.from({ length: n }, (_, i) => ({
    sample_id: 'id-' + i,
    path: 'inputs/' + i + '.png',
    title: '图 ' + i,
    category: '',
    decision: 'pending',
    note: '',
    content_sha256: 'a'.repeat(64),
  }))
  return {
    initialized: true,
    meta: {
      schema_version: 1,
      project_id: 'shared',
      categories: [],
      revision: 0,
      samples,
    },
    inventory: samples.map((s) => ({
      path: s.path,
      exists: true,
      archived: false,
      deleted: false,
    })),
  }
}
const unchanged = { inserted: 0, updated: 0, deleted: 0 }

test('migrates the old projection in place and only backfills rows when synced', (t) => {
  const { db, index, attempts, rows } = fixture(t)
  db.exec(
    "INSERT INTO samples VALUES ('one','id-0','inputs/0.png','','pending','existing',1); DELETE FROM attempts;",
  )
  ensureSampleIndex(db)
  ensureSampleIndex(db)
  assert.deepEqual(attempts(), [])
  assert.equal(rows()[0].note, 'existing')
  const state = projection(1)
  state.meta.samples[0].note = 'existing'
  assert.deepEqual(index(state), { ...unchanged, updated: 1 })
  assert.deepEqual(attempts(), [['updated', 'one', 'id-0']])
  assert.equal(rows()[0].content_sha256, 'a'.repeat(64))
  assert.equal(rows()[0].title, '图 0')
  assert.deepEqual(index(state), unchanged)
  assert.deepEqual(attempts(), [])
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('10k samples: reordering or a metadata-only revision writes no rows, a single edit writes one', (t) => {
  const { db, index, attempts } = fixture(t)
  ensureSampleIndex(db)
  const state = projection(10000)
  assert.deepEqual(index(state), { ...unchanged, inserted: 10000 })
  assert.equal(attempts().length, 10000)
  state.meta.revision++
  state.meta.samples.reverse()
  state.inventory.reverse()
  assert.deepEqual(index(state), unchanged)
  assert.deepEqual(attempts(), [])
  Object.assign(state.meta.samples[1], {
    decision: 'accepted',
    category: '风景',
    note: '湖泊',
  })
  assert.deepEqual(index(state), { ...unchanged, updated: 1 })
  assert.deepEqual(attempts(), [['updated', 'one', 'id-9998']])
  state.meta.samples[1].content_sha256 = 'b'.repeat(64)
  state.meta.samples[2].review_required = true
  state.meta.samples[3].title = '傍晚'
  assert.deepEqual(index(state), { ...unchanged, updated: 3 })
  assert.deepEqual(
    attempts(),
    ['id-9998', 'id-9997', 'id-9996'].map((id) => ['updated', 'one', id]),
  )
})

test('keeps unavailable metadata, drops missing digests, restores active files and isolates copied projects', (t) => {
  const { db, index, rows, attempts } = fixture(t)
  ensureSampleIndex(db)
  const state = projection(5)
  index(state)
  index(state, 'two')
  const original = rows('two')
  const changed = structuredClone(state)
  changed.inventory[0].exists = false
  changed.inventory[1].archived = true
  changed.inventory[2].deleted = true
  changed.inventory.splice(3, 1)
  assert.deepEqual(index(changed), { ...unchanged, updated: 4 })
  assert.deepEqual(
    rows().map((r) => r.available),
    [0, 0, 0, 0, 1],
  )
  assert.deepEqual(
    rows().map((r) => r.content_sha256),
    [null, 'a'.repeat(64), 'a'.repeat(64), null, 'a'.repeat(64)],
  )
  assert.deepEqual(index(changed), unchanged)
  assert.deepEqual(attempts(), [])
  assert.deepEqual(index(state), { ...unchanged, updated: 4 })
  assert.deepEqual(index(projection(0)), { ...unchanged, deleted: 5 })
  assert.equal(rows().length, 0)
  assert.deepEqual(rows('two'), original)
})

test('renames in place, handles path swaps and ID replacements without touching unrelated rows', (t) => {
  const { db, index, attempts, rows } = fixture(t)
  ensureSampleIndex(db)
  const state = projection(4)
  index(state)
  const [a, b, c] = state.meta.samples
  state.inventory[0].path = a.path = 'inputs/new.png'
  assert.deepEqual(index(state), { ...unchanged, updated: 1 })
  assert.deepEqual(attempts(), [['updated', 'one', 'id-0']])
  const newPath = a.path
  a.path = b.path
  b.path = newPath
  c.sample_id = 'id-C'
  assert.deepEqual(index(state), { ...unchanged, inserted: 3, deleted: 3 })
  assert.deepEqual(
    rows().map((r) => [r.sample_id, r.path]),
    [
      ['id-0', 'inputs/1.png'],
      ['id-1', 'inputs/new.png'],
      ['id-3', 'inputs/3.png'],
      ['id-C', 'inputs/2.png'],
    ],
  )
  assert.deepEqual(index(state), unchanged)
  assert.deepEqual(attempts(), [])
})

test('legacy handles survive provisional ID churn, then switch to persistent IDs', (t) => {
  const { db, index, rows } = fixture(t)
  ensureSampleIndex(db)
  const state = projection(1)
  state.initialized = false
  index(state)
  const sample = state.meta.samples[0]
  const key = mediaId(state, sample)
  assert.match(key, /^[0-9a-f]{64}$/)
  assert.equal(rows()[0].sample_id, key)
  sample.sample_id = 'new'
  assert.deepEqual(index(state), unchanged)
  state.initialized = true
  assert.deepEqual(index(state), { ...unchanged, deleted: 1, inserted: 1 })
  assert.equal(rows()[0].sample_id, 'new')
})

test('duplicate input or a failing trigger leaves the previous projection intact', (t) => {
  const { db, index, attempts, rows } = fixture(t)
  ensureSampleIndex(db)
  const state = projection(3)
  index(state)
  const original = rows()
  for (const key of ['sample_id', 'path']) {
    const invalid = structuredClone(state)
    invalid.meta.samples[1][key] = invalid.meta.samples[0][key]
    assert.throws(() => index(invalid), /重复/)
    assert.deepEqual(rows(), original)
    assert.deepEqual(attempts(), [])
  }
  db.exec(`CREATE TRIGGER reject_update BEFORE UPDATE ON samples
             BEGIN SELECT RAISE(ABORT,'test rollback'); END;`)
  state.meta.samples.pop()
  state.meta.samples[0].note = 'change'
  assert.throws(() => index(state), /test rollback/)
  assert.deepEqual(attempts(), [])
  assert.deepEqual(rows(), original)
})
