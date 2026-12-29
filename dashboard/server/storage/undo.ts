import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { Meta, Change, CategoryOp, Patch } from '../../shared/library.ts'
import { SyncError } from '../core/errors.ts'

type Edit = {
  operation_id: string
  fingerprint: string
  changes: Change[]
  category_op?: CategoryOp
  subcategories?: Record<string, string[]>
}
type Inverse = {
  categories: string[]
  subcategories?: Record<string, string[]>
  changes: Change[]
  category_op?: CategoryOp
}
type Entry = {
  id: string
  from_hash: string
  to_hash: string
  revision: number
  delta: string
}

export function ensureUndo(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS sample_undo(
    seq INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id TEXT UNIQUE NOT NULL,from_hash TEXT NOT NULL,to_hash TEXT NOT NULL,
    revision INTEGER NOT NULL,delta TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS sample_undo_project ON sample_undo(project,seq);`)
}

function latest(db: DatabaseSync, id: string) {
  return db
    .prepare(
      'SELECT * FROM sample_undo WHERE project=? ORDER BY seq DESC LIMIT 1',
    )
    .get(id) as Entry | undefined
}

// The browser holds only opaque operation IDs. A prior approval or a stale
// tab cannot undo a different version, or supply an arbitrary inverse patch.
export function undoMutation(
  db: DatabaseSync,
  id: string,
  known: string,
  key: string,
) {
  const top = latest(db, id)
  if (!top || !key || top.id !== key || top.to_hash !== known)
    throw new SyncError('项目或撤销记录已变化，请重新同步。', 409)
  return {
    ...(JSON.parse(top.delta) as Inverse),
    operation_id: randomUUID(),
    fingerprint: known,
    base_revision: top.revision,
  }
}

export function checkpoint(before: Meta, edit: Edit, undo?: string) {
  const touchesSubcategories =
    before.subcategories !== undefined ||
    edit.subcategories !== undefined ||
    edit.category_op?.type === 'rename_sub' ||
    edit.category_op?.type === 'delete_sub' ||
    edit.category_op?.type === 'reorder_sub' ||
    edit.changes.some((c) => c.patch.subcategory !== undefined)
  const delta: Inverse = {
    categories: before.categories,
    ...(touchesSubcategories && {
      subcategories: before.subcategories ?? {},
    }),
    changes: [],
  }
  if (!undo && edit.category_op) {
    if (edit.category_op.type === 'rename') {
      delta.category_op = {
        type: 'rename',
        from: edit.category_op.to,
        to: edit.category_op.from,
      }
    } else if (edit.category_op.type === 'delete') {
      for (const s of before.samples) {
        if (s.category === edit.category_op.name) {
          delta.changes.push({
            path: s.path,
            patch: {
              category: edit.category_op.name,
              ...(s.subcategory ? { subcategory: s.subcategory } : {}),
            },
          })
        }
      }
    } else if (edit.category_op.type === 'rename_sub') {
      delta.category_op = {
        type: 'rename_sub',
        category: edit.category_op.category,
        from: edit.category_op.to,
        to: edit.category_op.from,
      }
    } else if (edit.category_op.type === 'delete_sub') {
      for (const s of before.samples) {
        if (
          s.category === edit.category_op.category &&
          s.subcategory === edit.category_op.name
        ) {
          delta.changes.push({
            path: s.path,
            patch: { subcategory: edit.category_op.name },
          })
        }
      }
    } else if (edit.category_op.type === 'reorder') {
      delta.category_op = {
        type: 'reorder',
        order: [...before.categories],
      }
    } else if (edit.category_op.type === 'reorder_sub') {
      delta.category_op = {
        type: 'reorder_sub',
        category: edit.category_op.category,
        order: [...(before.subcategories?.[edit.category_op.category] ?? [])],
      }
    }
  } else if (!undo && edit.changes.length) {
    const samples = new Map(before.samples.map((s) => [s.path, s]))
    for (const { path, patch } of edit.changes) {
      const old = samples.get(path)
      if (!old) throw new SyncError('样本范围已变化。', 409)
      const inverse: Patch & { review_required?: true } = {}
      if (patch.note !== undefined && old.note !== patch.note)
        inverse.note = old.note
      if (
        patch.decision !== undefined &&
        (old.decision !== patch.decision || old.review_required)
      ) {
        inverse.decision = old.decision
        if (old.review_required) inverse.review_required = true
      }
      if (patch.category !== undefined && old.category !== patch.category)
        inverse.category = old.category
      if (
        patch.subcategory !== undefined &&
        (old.subcategory ?? '') !== patch.subcategory
      ) {
        inverse.subcategory = old.subcategory ?? ''
      } else if (
        patch.category !== undefined &&
        old.category !== patch.category &&
        old.subcategory
      ) {
        inverse.subcategory = old.subcategory
      }
      if (Object.keys(inverse).length)
        delta.changes.push({ path, patch: inverse })
    }
  }
  return { edit, undo, delta }
}

// Commit the inverse with the projection. Undo creates a new revision, so
// rebase the next item only if its result was the exact prior baseline.
export function saveUndo(
  db: DatabaseSync,
  id: string,
  fingerprint: string,
  revision: number,
  { edit, undo, delta }: ReturnType<typeof checkpoint>,
) {
  if (undo) {
    const removed = db
      .prepare(
        'DELETE FROM sample_undo WHERE project=? AND id=? AND to_hash=? RETURNING from_hash',
      )
      .get(id, undo, edit.fingerprint)
    const prior = latest(db, id)
    if (prior && prior.to_hash === removed?.from_hash) {
      db.prepare('UPDATE sample_undo SET to_hash=?,revision=? WHERE id=?').run(
        fingerprint,
        revision,
        prior.id,
      )
    }
    return
  }
  const prior = latest(db, id)
  if (prior && prior.to_hash !== edit.fingerprint)
    db.prepare('DELETE FROM sample_undo WHERE project=?').run(id)
  db.prepare(
    `INSERT INTO sample_undo(project,id,from_hash,to_hash,revision,delta)
    VALUES(?,?,?,?,?,?)`,
  ).run(
    id,
    edit.operation_id,
    edit.fingerprint,
    fingerprint,
    revision,
    JSON.stringify(delta),
  )
  db.prepare(
    'DELETE FROM sample_undo WHERE project=? AND seq IN (SELECT seq FROM sample_undo WHERE project=? ORDER BY seq DESC LIMIT -1 OFFSET 20)',
  ).run(id, id)
}
