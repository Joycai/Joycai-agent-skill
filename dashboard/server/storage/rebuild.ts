import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export type BuildMode = 'incremental' | 'full'
type Job = {
  project: string
  fingerprint: string
  revision: number
  state: 'queued' | 'running' | 'failed' | 'ready'
  first_at: number
  due: number
  attempts: number
  error: string | null
  mode: BuildMode | null
  owner: string | null
  pid: number | null
  lease: number
}
const quiet = 1500
const maxDelay = 12000
// Longer than the bridge's 180s child timeout. On restart a dead owner can
// be reclaimed immediately. A stuck worker cannot retain the lease forever.
const leaseMs = 210000

export function ensureRebuildQueue(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS rebuild_jobs(
    project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
    first_at INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL,
    error TEXT, mode TEXT, owner TEXT, pid INTEGER, lease INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS rebuild_due ON rebuild_jobs(due) WHERE state!='ready';`)
}

function job(db: DatabaseSync, project: string) {
  return db
    .prepare('SELECT * FROM rebuild_jobs WHERE project=?')
    .get(project) as Job | undefined
}

// Called in the same transaction as the snapshot/index commit. Discovery
// of the same dirty version (including polls) must not extend the debounce
// or discard a failure. A newer revision keeps the old worker's lease until
// it notices the supersession and exits.
export function targetPage(
  db: DatabaseSync,
  project: string,
  fingerprint: string,
  revision: number,
  dirty: boolean,
) {
  const previous = job(db, project)
  if (
    previous?.fingerprint === fingerprint &&
    (previous.state !== 'ready') === dirty
  )
    return
  const now = Date.now()
  const first = previous?.state === 'queued' ? previous.first_at : now
  db.prepare(
    `INSERT INTO rebuild_jobs
      (project,fingerprint,revision,state,first_at,due,attempts)
      VALUES(?,?,?,?,?,?,0)
      ON CONFLICT(project) DO UPDATE SET fingerprint=excluded.fingerprint,
      revision=excluded.revision,state=excluded.state,first_at=excluded.first_at,
      due=excluded.due,attempts=0,error=NULL,mode=NULL`,
  ).run(
    project,
    fingerprint,
    revision,
    dirty ? 'queued' : 'ready',
    first,
    dirty ? Math.min(now + quiet, first + maxDelay) : 0,
  )
}

export function pageStatus(db: DatabaseSync, id: string) {
  const item = job(db, id)
  if (!item) return
  return {
    fingerprint: item.fingerprint,
    needs_build: item.state !== 'ready',
    build: {
      state: item.state,
      revision: item.revision,
      attempts: item.attempts,
      ...(item.mode && { mode: item.mode }),
      ...(item.state === 'failed' && { retryAt: item.due }),
      ...(item.error && { error: item.error }),
    },
    buildError: item.error ?? undefined,
  }
}

export function expedite(db: DatabaseSync, id: string) {
  db.prepare(
    `UPDATE rebuild_jobs SET state='queued',error=NULL,due=0
    WHERE project=? AND state IN ('failed','queued')`,
  ).run(id)
}

function held(row: Job, now: number) {
  if (!row.owner || !row.pid || row.lease <= now) return false
  if (row.pid !== process.pid) {
    try {
      process.kill(row.pid, 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false
    }
  }
  return true
}

export function nextProject(
  db: DatabaseSync,
  busy: Map<string, Promise<unknown>>,
) {
  const now = Date.now()
  const due = db
    .prepare(
      `SELECT r.* FROM rebuild_jobs r
       JOIN projects p ON p.id = r.project
       WHERE r.state!='ready' AND r.due<=? AND p.dirty=1 AND r.fingerprint=p.fingerprint
       ORDER BY r.due`,
    )
    .all(now) as Job[]
  return due.find((row) => !busy.has(row.project) && !held(row, now))?.project
}

export function claim(db: DatabaseSync, id: string, immediate: boolean) {
  const now = Date.now()
  const row = job(db, id)
  if (
    !row ||
    row.state === 'ready' ||
    (!immediate && row.due > now) ||
    held(row, now)
  )
    return
  // Match the exact observed lease, also when stealing an expired lease.
  return db
    .prepare(
      `UPDATE rebuild_jobs SET state='running',owner=?,pid=?,lease=?,
    attempts=attempts+1,error=NULL WHERE project=? AND fingerprint=? AND owner IS ?
    AND state=? AND due=? AND fingerprint=(SELECT fingerprint FROM projects WHERE id=? AND dirty=1)
    RETURNING *`,
    )
    .get(
      randomUUID(),
      process.pid,
      now + leaseMs,
      id,
      row.fingerprint,
      row.owner,
      row.state,
      row.due,
      id,
    ) as Job | undefined
}

// The caller wraps successful completion and the new scan cache in one
// transaction. A slow result cannot acknowledge a newer save.
export function complete(db: DatabaseSync, run: Job, mode: BuildMode) {
  return (
    db
      .prepare(
        `UPDATE rebuild_jobs SET state='ready',mode=?,error=NULL,due=0,
    owner=NULL,lease=0,pid=NULL WHERE project=? AND owner=? AND fingerprint=? AND state='running'
    AND fingerprint=(SELECT fingerprint FROM projects WHERE id=? AND dirty=1)`,
      )
      .run(mode, run.project, run.owner, run.fingerprint, run.project)
      .changes === 1
  )
}

export function fail(db: DatabaseSync, run: Job, message: string) {
  const backoff = Math.min(300000, 30000 * 2 ** Math.min(4, run.attempts - 1))
  return (
    db
      .prepare(
        `UPDATE rebuild_jobs SET state='failed',due=?,error=?,owner=NULL,lease=0,pid=NULL
    WHERE project=? AND owner=? AND fingerprint=? AND state='running'`,
      )
      .run(
        Date.now() + backoff,
        message,
        run.project,
        run.owner,
        run.fingerprint,
      ).changes === 1
  )
}

export function release(db: DatabaseSync, run: Job) {
  db.prepare(
    `UPDATE rebuild_jobs SET state=CASE WHEN state='running' THEN 'queued' ELSE state END,
    owner=NULL,pid=NULL,lease=0 WHERE project=? AND owner=?`,
  ).run(run.project, run.owner)
}
