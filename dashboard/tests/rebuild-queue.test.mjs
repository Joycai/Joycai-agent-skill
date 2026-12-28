import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  claim,
  complete,
  ensureRebuildQueue,
  fail,
  nextProject,
  pageStatus,
  targetPage,
} from '../server/storage/rebuild.ts'

function queue(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(
    'CREATE TABLE projects(id TEXT PRIMARY KEY, fingerprint TEXT, dirty INTEGER)',
  )
  ensureRebuildQueue(db)
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  const target = (id, fingerprint) => {
    db.prepare(
      `INSERT INTO projects VALUES (?,?,1)
        ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint`,
    ).run(id, fingerprint)
    targetPage(db, id, fingerprint, 1, true)
  }
  const next = () => nextProject(db, new Map())
  return {
    db,
    target,
    next,
    advance: (ms) => {
      now += ms
    },
  }
}

test('debounce extends on fresh input, ignores repeat polls and caps the wait during continuous edits', (t) => {
  const { db, target, next, advance } = queue(t)
  target('a', 'first')
  advance(1000)
  target('a', 'second')
  advance(1000)
  assert.equal(next(), undefined)
  target('a', 'second')
  advance(500)
  assert.equal(next(), 'a')
  const job = claim(db, 'a', false)
  assert.equal(job.fingerprint, 'second')
  assert.ok(complete(db, job, 'full'))
  target('b', '0')
  for (let i = 1; i <= 12; i++) {
    advance(1000)
    target('b', String(i))
  }
  assert.equal(next(), 'b')
  assert.equal(claim(db, 'b', false).fingerprint, '12')
})

test('an expired worker cannot complete the replacement job or bypass failed-job backoff', (t) => {
  const { db, target, next, advance } = queue(t)
  target('a', 'one')
  const old = claim(db, 'a', true)
  assert.ok(old)
  assert.equal(claim(db, 'a', true), undefined)
  advance(300000)
  assert.equal(next(), 'a')
  const replacement = claim(db, 'a', false)
  assert.notEqual(replacement.owner, old.owner)
  assert.equal(complete(db, old, 'full'), false)
  assert.equal(fail(db, old, 'stale'), false)
  assert.equal(fail(db, replacement, 'try again'), true)
  const failed = pageStatus(db, 'a')
  assert.equal(failed.build.state, 'failed')
  assert.ok(failed.build.retryAt > Date.now())
  target('a', 'one')
  assert.deepEqual(pageStatus(db, 'a'), failed)
  assert.equal(next(), undefined)
  target('b', 'two')
  advance(2000)
  assert.equal(next(), 'b')
  assert.ok(complete(db, claim(db, 'b', false), 'full'))
  advance(failed.build.retryAt - Date.now())
  assert.equal(next(), 'a')
})
