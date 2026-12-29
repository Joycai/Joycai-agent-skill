import type { DatabaseSync } from 'node:sqlite'
import { SyncError } from '../core/errors.ts'
import { getRuntimeStore } from '../core/runtime-store.ts'
import { withTransaction } from '../storage/db.ts'
import { unobserve } from './watcher.ts'

export function recents(db: DatabaseSync) {
  const pinned = db
    .prepare(
      'SELECT id,title,root AS folder,opened,pinned,pinned_at FROM projects WHERE pinned=1 ORDER BY COALESCE(pinned_at, opened) DESC, opened DESC',
    )
    .all() as Record<string, unknown>[]
  const unpinned = db
    .prepare(
      'SELECT id,title,root AS folder,opened,pinned,pinned_at FROM projects WHERE pinned=0 ORDER BY opened DESC LIMIT 10',
    )
    .all() as Record<string, unknown>[]
  return [...pinned, ...unpinned].map((r) => ({
    id: String(r.id),
    title: String(r.title),
    folder: String(r.folder),
    opened: Number(r.opened),
    pinned: Boolean(r.pinned),
    ...(r.pinned_at != null && { pinnedAt: Number(r.pinned_at) }),
  }))
}

export function pinProject(db: DatabaseSync, id: string, pinned: boolean) {
  const existing = db.prepare('SELECT id FROM projects WHERE id=?').get(id)
  if (!existing) throw new SyncError('项目记录不存在。', 404)
  const pinnedAt = pinned ? Date.now() : null
  db.prepare('UPDATE projects SET pinned=?, pinned_at=? WHERE id=?').run(
    Number(pinned),
    pinnedAt,
    id,
  )
  return {
    id,
    pinned,
    ...(pinnedAt !== null && { pinnedAt }),
    recents: recents(db),
  }
}

export async function removeProject(db: DatabaseSync, id: string) {
  const store = getRuntimeStore()
  const pending = store.edits
  const before = pending.get(id)
  const task = (async () => {
    await before?.catch(() => {})
    const removed = withTransaction(db, () => {
      const activeAgent = db
        .prepare(
          "SELECT 1 FROM agent_runs WHERE project=? AND state='running' LIMIT 1",
        )
        .get(id)
      const activeBatch = db
        .prepare(
          "SELECT 1 FROM batch_jobs WHERE project=? AND state='running' LIMIT 1",
        )
        .get(id)
      if (activeAgent || activeBatch) {
        throw new SyncError(
          '该项目有正在运行的 AI 或批量任务，请先取消后再移除记录。',
          409,
        )
      }
      const row = db
        .prepare('SELECT id, root FROM projects WHERE id=?')
        .get(id) as { id: string; root: string } | undefined
      if (!row) return null
      // operations and agent_runs reference projects(id) without ON DELETE CASCADE.
      db.prepare('DELETE FROM agent_runs WHERE project=?').run(id)
      db.prepare('DELETE FROM operations WHERE project=?').run(id)
      db.prepare('DELETE FROM projects WHERE id=?').run(id)
      return row
    })
    if (removed) {
      store.prompts.delete(id)
      unobserve(removed.root)
      for (const [key, entry] of store.uploads) {
        if (entry.project === id) {
          clearTimeout(entry.timer)
          store.uploads.delete(key)
        }
      }
      for (const [key, entry] of store.repairs) {
        if (entry.root === removed.root) {
          store.repairs.delete(key)
        }
      }
    }
    return {
      id,
      removed: Boolean(removed),
      recents: recents(db),
    }
  })()
  pending.set(id, task)
  try {
    return await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
}
