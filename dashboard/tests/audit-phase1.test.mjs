import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { runMigrations } from '../server/storage/migrations.ts'
import { checkpoint } from '../server/storage/undo.ts'
import { isBlockedPrivateHost, assertSafeOrigin } from '../server/providers/secrets.ts'
import { nextProject, release, targetPage, claim } from '../server/storage/rebuild.ts'
import { approveProposal } from '../server/agent/proposals/pipeline.ts'
import { ensureAgentSchema, hashProposal, agentLimits } from '../server/agent/run-store.ts'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('undo checkpoint preserves empty subcategories when adding first subcategory', () => {
  const before = {
    schema_version: 1,
    project_id: 'p1',
    revision: 1,
    categories: ['人物'],
    samples: [
      { path: 'a.png', title: 'A', category: '人物', decision: 'pending', note: '' },
    ],
  }
  const res = checkpoint(before, {
    operation_id: 'op-1',
    fingerprint: 'fp1',
    changes: [],
    subcategories: { 人物: ['立绘'] },
  })
  assert.deepEqual(res.delta.subcategories, {})
})

test('SSRF guard blocks private/metadata IPs while allowing loopback', () => {
  assert.equal(isBlockedPrivateHost('127.0.0.1'), false)
  assert.equal(isBlockedPrivateHost('localhost'), false)
  assert.equal(isBlockedPrivateHost('[::1]'), false)
  assert.equal(isBlockedPrivateHost('169.254.169.254'), true)
  assert.equal(isBlockedPrivateHost('10.0.0.1'), true)
  assert.equal(isBlockedPrivateHost('172.16.5.4'), true)
  assert.equal(isBlockedPrivateHost('192.168.1.10'), true)
  assert.equal(isBlockedPrivateHost('[::ffff:127.0.0.1]'), true)
  assert.throws(() => assertSafeOrigin('https://169.254.169.254/latest', 'env'))
  assert.ok(assertSafeOrigin('http://127.0.0.1:8080/v1', 'none'))
})

test('rebuild queue skips stale non-dirty row without starving healthy projects', () => {
  const db = new DatabaseSync(':memory:')
  runMigrations(db)
  db.prepare("INSERT INTO projects(id,root,title,project_id,fingerprint,dirty,opened) VALUES('p1','/tmp/p1','P1','id1','fp-new',0,1)").run()
  db.prepare("INSERT INTO projects(id,root,title,project_id,fingerprint,dirty,opened) VALUES('p2','/tmp/p2','P2','id2','fp-2',1,2)").run()
  targetPage(db, 'p1', 'fp-old', 1, true)
  targetPage(db, 'p2', 'fp-2', 2, true)
  db.prepare('UPDATE rebuild_jobs SET due=0').run()
  assert.equal(nextProject(db, new Map()), 'p2')
  const claimed = claim(db, 'p2', true)
  assert.ok(claimed)
  release(db, claimed)
  const row = db.prepare('SELECT state, owner FROM rebuild_jobs WHERE project=?').get('p2')
  assert.equal(row.state, 'queued')
  assert.equal(row.owner, null)
  db.close()
})

test('ensureAgentSchema keeps active remote visual runs alive up to visualMs', () => {
  const db = new DatabaseSync(':memory:')
  runMigrations(db)
  db.prepare("INSERT INTO projects(id,root,title,project_id,fingerprint,dirty,opened) VALUES('p1','/tmp/p1','P1','id1','fp1',0,1)").run()
  const started = Date.now() - agentLimits.ms - 30_000 // >95s, <245s
  db.prepare("INSERT INTO agent_runs(run,project,thread,model,context,started,state,question) VALUES('r1','p1','t1','remote:m','ctx',?,'running','q')").run(started)
  ensureAgentSchema(db)
  const row = db.prepare("SELECT state FROM agent_runs WHERE run='r1'").get()
  assert.equal(row.state, 'running')
  db.close()
})

test('approveProposal rejects unexecuted imagePlan-only proposal without consuming it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-audit-p1-'))
  try {
    mkdirSync(join(dir, '.studio'), { recursive: true })
    writeFileSync(join(dir, '.studio/project.json'), JSON.stringify({ project_id: 'pid' }))
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare("INSERT INTO projects(id,root,title,project_id,fingerprint,dirty,opened) VALUES('p1',?,'P1','pid','fp1',0,1)").run(dir)
    const runId = '00000000-0000-4000-8000-000000000001'
    const thread = '00000000-0000-4000-8000-000000000002'
    const expires = Date.now() + 60_000
    const payload = {
      id: 'p1',
      thread,
      runId,
      fingerprint: 'fp1',
      revision: 1,
      scope: [],
      changes: [],
      imagePlan: {
        mode: 'generate',
        prompt: 'test',
        referencePaths: [],
        referenceSampleIds: [],
      },
      expires,
    }
    const digest = hashProposal(payload)
    db.prepare("INSERT INTO agent_runs(run,project,thread,model,context,started,state,question,proposal,digest,expires) VALUES(?, 'p1', ?, 'local:codex', 'ctx', ?, 'pending', 'q', ?, ?, ?)").run(
      runId,
      thread,
      Date.now(),
      JSON.stringify(payload),
      digest,
      expires,
    )
    // Expect rejection before state changes (inspectScope will fail with 409/503 if dir not initialized;
    // keep test focused on state preservation).
    await assert.rejects(() =>
      approveProposal(
        db,
        { id: 'p1', thread, runId, digest, expires },
        undefined,
        { get: () => Buffer.alloc(0), discard: () => {} },
      ),
    )
    const row = db.prepare('SELECT state FROM agent_runs WHERE run=?').get(runId)
    assert.notEqual(row.state, 'applied')
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
