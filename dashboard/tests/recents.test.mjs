import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CURRENT_SCHEMA_VERSION, runMigrations } from '../server/storage/migrations.ts'
import {
  pinProject,
  recents,
  register,
  removeProject,
} from '../server/project/sync.ts'
import { observe } from '../server/project/watcher.ts'
import { getRuntimeStore } from '../server/core/runtime-store.ts'
import {
  connectDrafts,
  listRecentDrafts,
  loadDraft,
  pinDraft,
  removeDraft,
  saveDraft,
} from '../server/storage/drafts.ts'
import {
  formatFolderLeaf,
  formatRelativeTime,
  mergeRecents,
  mostRecentWorkspace,
} from '../shared/recent.ts'
import { setup } from './fixture.mjs'

async function makeFixtureRoot(base, name) {
  const root = join(base, name)
  await mkdir(join(root, '.studio'), { recursive: true })
  await mkdir(join(root, 'inputs'), { recursive: true })
  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({ schema_version: 1, title: name, scan_roots: ['inputs'] }),
  )
  await writeFile(
    join(root, 'inputs/a.png'),
    Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cf0000000301010018dd8db00000000049454e44ae426082',
      'hex',
    ),
  )
  return root
}

test('schema migration upgrades v1 projects table with pinned and pinned_at', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'fb-mig-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const db = new DatabaseSync(join(dir, 'library.sqlite'))
  t.after(() => db.close())
  // First bootstrap full v1-compatible tables, then recreate projects without pinned/pinned_at at user_version=1.
  runMigrations(db)
  db.exec(`
    DROP TABLE projects;
    CREATE TABLE projects(
      id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      project_id TEXT, fingerprint TEXT, cached TEXT, stamp TEXT,
      dirty INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL
    );
    INSERT INTO projects(id,root,title,opened) VALUES('sync:old','/tmp/old','Old Project',1000);
    PRAGMA user_version = 1;
  `)
  runMigrations(db)
  assert.equal(
    db.prepare('PRAGMA user_version').get().user_version,
    CURRENT_SCHEMA_VERSION,
  )
  const cols = db
    .prepare("SELECT name FROM pragma_table_info('projects')")
    .all()
    .map((c) => c.name)
  assert.ok(cols.includes('pinned'))
  assert.ok(cols.includes('pinned_at'))
  const row = db.prepare('SELECT pinned, pinned_at FROM projects WHERE id=?').get('sync:old')
  assert.equal(row.pinned, 0)
  assert.equal(row.pinned_at, null)
})

test('pinned synced projects sort first and survive the 10-unpinned cap', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'fb-pin-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const db = new DatabaseSync(join(dir, 'library.sqlite'))
  t.after(() => db.close())
  db.exec('PRAGMA foreign_keys=ON;')
  runMigrations(db)

  const ids = []
  for (let i = 0; i < 12; i++) {
    const root = await makeFixtureRoot(dir, `proj-${String(i).padStart(2, '0')}`)
    const id = await register(db, root)
    db.prepare('UPDATE projects SET opened=? WHERE id=?').run(1000 + i * 10, id)
    ids.push(id)
  }

  pinProject(db, ids[0], true)
  await new Promise((r) => setTimeout(r, 5))
  pinProject(db, ids[1], true)

  const list = recents(db)
  assert.equal(list.length, 12)
  assert.equal(list[0].id, ids[1])
  assert.equal(list[0].pinned, true)
  assert.equal(list[1].id, ids[0])
  assert.equal(list[1].pinned, true)
  assert.ok(list.slice(2).every((r) => !r.pinned))
  assert.equal(list[2].id, ids[11])

  pinProject(db, ids[1], false)
  const afterUnpin = recents(db)
  assert.equal(afterUnpin.length, 11)
  assert.equal(afterUnpin[0].id, ids[0])
  assert.equal(afterUnpin[0].pinned, true)
  assert.ok(!afterUnpin.some((r) => r.id === ids[1]))
})

test('removeProject cleans DB rows & runtime caches without deleting disk files', async (t) => {
  const { db, id, root, sync } = await setup(t)
  const initialized = await sync('initialize')
  const runId = 'run-' + randomUUID()
  db.prepare(
    "INSERT INTO operations(id,project,request,state,created) VALUES(?,?,'{}','applied',?)",
  ).run('op-' + randomUUID(), id, Date.now())
  db.prepare(
    "INSERT INTO agent_runs(run,project,thread,model,context,started,state,question) VALUES(?,?,'t1','m','c',?,'done','q')",
  ).run(runId, id, Date.now())
  db.prepare(
    'INSERT INTO vision_requests(run,verified_at,image_count,requested_at) VALUES(?,?,1,?)',
  ).run(runId, Date.now(), Date.now())

  const storedRoot = String(
    db.prepare('SELECT root FROM projects WHERE id=?').get(id).root,
  )
  observe(storedRoot)
  const store = getRuntimeStore()
  store.prompts.set(id, { fingerprint: initialized.fingerprint, prompts: new Map() })

  const res = await removeProject(db, id)
  assert.equal(res.removed, true)
  assert.equal(db.prepare('SELECT 1 FROM projects WHERE id=?').get(id), undefined)
  assert.equal(db.prepare('SELECT 1 FROM operations WHERE project=?').get(id), undefined)
  assert.equal(db.prepare('SELECT 1 FROM agent_runs WHERE project=?').get(id), undefined)
  assert.equal(
    db.prepare('SELECT 1 FROM vision_requests WHERE run=?').get(runId),
    undefined,
  )
  assert.equal(db.prepare('SELECT 1 FROM samples WHERE project=?').get(id), undefined)
  assert.equal(db.prepare('SELECT 1 FROM rebuild_jobs WHERE project=?').get(id), undefined)
  assert.equal(store.prompts.has(id), false)
  assert.equal(store.watchers.has(storedRoot), false)

  // Verify disk files remain completely intact.
  const manifest = JSON.parse(
    await readFile(join(root, '.studio/project.json'), 'utf8'),
  )
  assert.equal(manifest.schema_version, 1)
  assert.ok((await readFile(join(root, '.studio/meta.json'), 'utf8')).length > 0)
  assert.ok((await readFile(join(root, 'inputs/a.png'))).length > 0)

  // Re-registering the same folder succeeds cleanly.
  const reId = await register(db, root)
  assert.ok(reId.startsWith('sync:'))
})

test('removeProject refuses removal when an agent run is actively running', async (t) => {
  const { db, id, sync } = await setup(t)
  await sync('initialize')
  db.prepare(
    "INSERT INTO agent_runs(run,project,thread,model,context,started,state,question) VALUES(?,?,'t1','m','c',?,'running','q')",
  ).run('run-' + randomUUID(), id, Date.now())
  await assert.rejects(() => removeProject(db, id), { status: 409 })
})

test('drafts store migrates legacy table, pins past cap, supports demo pin, and protects demo deletion', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'fb-drafts-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  // Seed legacy table without pinned/pinned_at columns.
  const legacy = new DatabaseSync(join(dir, 'prototype.sqlite'))
  legacy.exec(`
    CREATE TABLE drafts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL,
      meta TEXT NOT NULL, version INTEGER NOT NULL, opened INTEGER NOT NULL
    );
  `)
  legacy.close()

  const db = connectDrafts(dir)
  t.after(() => db.close())

  const baseMeta = {
    schema_version: 1,
    project_id: 'demo',
    revision: 0,
    categories: [],
    samples: [],
  }

  for (let i = 0; i < 12; i++) {
    const res = saveDraft(db, {
      id: `local:d${i}`,
      title: `草稿 ${i}`,
      folder: `folder-${i}`,
      meta: { ...baseMeta, project_id: `d${i}` },
      version: 0,
    })
    assert.deepEqual(res, { version: 1 })
    db.prepare('UPDATE drafts SET opened=? WHERE id=?').run(2000 + i * 10, `local:d${i}`)
  }

  const pinnedOld = pinDraft(db, 'local:d0', true)
  assert.equal(pinnedOld.pinned, true)
  await new Promise((resolve) => setTimeout(resolve, 2))
  const demoPin = pinDraft(db, 'demo', true, {
    title: '风之信使',
    folder: '示例项目',
    meta: baseMeta,
  })
  assert.equal(demoPin.pinned, true)
  assert.equal(demoPin.version, 1)

  const recentList = listRecentDrafts(db)
  assert.equal(recentList.length, 12)
  assert.equal(recentList[0].id, 'demo')
  assert.equal(recentList[1].id, 'local:d0')
  assert.equal(loadDraft(db, 'demo').version, 1)

  // Updating a pinned draft preserves its pinned state.
  saveDraft(db, {
    id: 'local:d0',
    title: '草稿 0 改名',
    folder: 'folder-0',
    meta: { ...baseMeta, project_id: 'd0' },
    version: 1,
  })
  assert.equal(
    listRecentDrafts(db).find((d) => d.id === 'local:d0')?.pinned,
    true,
  )

  assert.throws(() => removeDraft(db, 'demo'))
  assert.deepEqual(removeDraft(db, 'local:d0'), { id: 'local:d0', removed: true })
  assert.equal(loadDraft(db, 'local:d0'), null)
})

test('shared recent helpers merge, pick most recent, and format metadata', () => {
  const merged = mergeRecents(
    [
      { id: 'sync:a', title: 'A', folder: '/x/a', opened: 100, pinned: true, pinnedAt: 500 },
      { id: 'sync:b', title: 'B', folder: '/x/b', opened: 900, pinned: false },
      { id: 'sync:c', title: 'C', folder: '/x/c', opened: 800, pinned: false },
      { id: 'sync:a', title: 'A2', folder: '/x/a', opened: 200 },
    ],
    1,
  )
  assert.deepEqual(
    merged.map((r) => r.id),
    ['sync:a', 'sync:b'],
  )
  assert.equal(merged[0].title, 'A2')
  assert.equal(merged[0].pinned, true)
  assert.equal(mostRecentWorkspace(merged)?.id, 'sync:b')
  assert.equal(formatFolderLeaf('/Users/me/projects/hero/'), 'hero')
  assert.equal(formatFolderLeaf('示例项目'), '示例项目')
  assert.equal(formatRelativeTime(1000, 1000 + 20_000), '刚刚')
  assert.equal(formatRelativeTime(1000, 1000 + 5 * 60_000), '5 分钟前')
  assert.equal(formatRelativeTime(1000, 1000 + 3 * 3_600_000), '3 小时前')
})
