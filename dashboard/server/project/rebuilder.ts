import type { DatabaseSync } from 'node:sqlite'
import { cli, metrics } from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import {
  getRebuilderWorker,
  getRuntimeStore,
  setRebuilderWorker,
} from '../core/runtime-store.ts'
import { connect, withTransaction } from '../storage/db.ts'
import * as queue from '../storage/rebuild.ts'
import { getProjectRow, priorScan } from './media.ts'
import { stamp } from './watcher.ts'

export type RefreshFn = (db: DatabaseSync, id: string) => Promise<unknown>

export function buildStatus(db: DatabaseSync, id: string) {
  const status = queue.pageStatus(db, id)
  if (!status) throw new SyncError('该项目尚未启用静态页同步。', 404)
  return status
}

export function retryBuild(db: DatabaseSync, id: string) {
  queue.expedite(db, id)
  return buildStatus(db, id)
}

// Never keep the request connection alive or block the foreground operation
// queue while Python prepares the page. Both publishers use a fingerprint CAS:
// Python under the project lock and SQLite under the job's unique lease.
export async function runRebuild(
  db: DatabaseSync,
  id: string,
  immediate = true,
  refresh?: RefreshFn,
) {
  const run = queue.claim(db, id, immediate)
  if (!run) return
  try {
    const row = getProjectRow(db, id)
    if (!row.project_id || row.fingerprint !== run.fingerprint)
      throw new SyncError('重建目标已变更，请重新同步。', 409)
    const prior = priorScan(db, row, true)
    const built = await cli(row.root, 'build', metrics(), {
      prior,
      expected: run.fingerprint,
    })
    if (
      !built.state.initialized ||
      built.state.needs_build ||
      built.state.needs_sync ||
      built.state.meta.project_id !== row.project_id ||
      built.state.meta.revision !== run.revision ||
      built.state.fingerprint !== run.fingerprint
    )
      throw new SyncError('重建期间项目发生变化，请重新同步。', 409)
    const signature = await stamp(row.root)
    withTransaction(db, () => {
      if (queue.complete(db, run, built.incremental ? 'incremental' : 'full')) {
        db.prepare('UPDATE projects SET dirty=0, stamp=? WHERE id=?').run(
          signature,
          id,
        )
        // Only the generated file signatures and renderer baseline change.
        // Keep the existing sanitized projection and all sample rows intact.
        db.prepare(
          'UPDATE project_scans SET cache=? WHERE project=? AND fingerprint=?',
        ).run(JSON.stringify(built.cache), id, run.fingerprint)
      }
    })
  } catch (error) {
    const message =
      error instanceof SyncError
        ? error.message
        : '静态页更新失败，请检查目录权限和项目文件。'
    if (
      queue.fail(db, run, message) &&
      error instanceof SyncError &&
      error.status === 409 &&
      refresh
    ) {
      // External Skill edits may have superseded this target. A fresh
      // inspection can adopt the new revision, never replay the old patch.
      await refresh(db, id).catch(() => {})
    }
  } finally {
    queue.release(db, run)
  }
}

// A single local worker drains all projects even when the tab is closed.
// Reopening the process reclaims abandoned jobs directly from SQLite.
export function startRebuilder(refresh?: RefreshFn) {
  if (getRebuilderWorker()) return
  const pending = getRuntimeStore().edits
  let db: DatabaseSync | undefined
  let active = false
  async function tick() {
    if (active) return
    active = true
    try {
      db ??= connect()
      const id = queue.nextProject(db, pending)
      if (id) await runRebuild(db, id, false, refresh)
    } catch (error) {
      console.error('静态页队列暂时不可用', error)
      db?.close()
      db = undefined
    } finally {
      active = false
    }
  }
  setRebuilderWorker(setInterval(tick, 500).unref(), () => {
    try {
      db?.close()
    } catch {
      // ignore already-closed DB
    }
    db = undefined
  })
}
