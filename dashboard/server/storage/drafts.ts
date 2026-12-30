import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { validateMeta, type Meta } from '../../shared/library.ts'
import type { RecentWorkspace } from '../../shared/recent.ts'

function hasDraftColumn(db: DatabaseSync, column: string): boolean {
  return !!db
    .prepare("SELECT 1 FROM pragma_table_info('drafts') WHERE name=?")
    .get(column)
}

export function connectDrafts(dir?: string): DatabaseSync {
  const baseDir = process.env.FRAMEBASE_DATA_DIR || join(process.cwd(), '.local')
  const targetDir =
    dir ||
    (process.env.FRAMEBASE_TEST === '1' ? join(baseDir, 'test') : baseDir)
  mkdirSync(targetDir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(targetDir, 'prototype.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL,
      meta TEXT NOT NULL, version INTEGER NOT NULL, opened INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, pinned_at INTEGER
    )`)
  if (!hasDraftColumn(db, 'pinned') || !hasDraftColumn(db, 'pinned_at')) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!hasDraftColumn(db, 'pinned')) {
        db.exec('ALTER TABLE drafts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
      }
      if (!hasDraftColumn(db, 'pinned_at')) {
        db.exec('ALTER TABLE drafts ADD COLUMN pinned_at INTEGER')
      }
      db.exec('COMMIT')
    } catch (e) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // ignore if already rolled back
      }
      throw e
    }
  }
  return db
}

function mapDraftRow(row: Record<string, unknown>): RecentWorkspace {
  return {
    id: String(row.id),
    title: String(row.title),
    folder: String(row.folder),
    opened: Number(row.opened),
    pinned: Boolean(row.pinned),
    ...(row.pinned_at != null && { pinnedAt: Number(row.pinned_at) }),
  }
}

export function listRecentDrafts(db: DatabaseSync): RecentWorkspace[] {
  const pinned = db
    .prepare(
      'SELECT id,title,folder,opened,pinned,pinned_at FROM drafts WHERE pinned=1 ORDER BY COALESCE(pinned_at, opened) DESC, opened DESC',
    )
    .all() as Record<string, unknown>[]
  const unpinned = db
    .prepare(
      'SELECT id,title,folder,opened,pinned,pinned_at FROM drafts WHERE pinned=0 ORDER BY opened DESC LIMIT 10',
    )
    .all() as Record<string, unknown>[]
  return [...pinned, ...unpinned].map(mapDraftRow)
}

export function loadDraft(db: DatabaseSync, id: string) {
  const saved = db
    .prepare('SELECT meta,version FROM drafts WHERE id=?')
    .get(id)
  return saved
    ? { meta: JSON.parse(String(saved.meta)), version: Number(saved.version) }
    : null
}

export function saveDraft(
  db: DatabaseSync,
  input: {
    id: string
    title: string
    folder: string
    meta: unknown
    version: number
  },
): { version: number } | null {
  const { id, title, folder, meta, version } = input
  const result =
    version === 0
      ? db
          .prepare(
            'INSERT OR IGNORE INTO drafts(id,title,folder,meta,version,opened) VALUES (?,?,?,?,1,?)',
          )
          .run(id, title, folder, JSON.stringify(meta), Date.now())
      : db
          .prepare(
            'UPDATE drafts SET title=?,folder=?,meta=?,version=version+1,opened=? WHERE id=? AND version=?',
          )
          .run(title, folder, JSON.stringify(meta), Date.now(), id, version)
  if (!result.changes) return null
  return { version: version + 1 }
}

export function pinDraft(
  db: DatabaseSync,
  id: string,
  pinned: boolean,
  seed?: { title: string; folder: string; meta: unknown },
): { id: string; pinned: boolean; pinnedAt?: number; version: number } | null {
  const existing = db
    .prepare('SELECT id, version FROM drafts WHERE id=?')
    .get(id) as { id: string; version: number } | undefined
  const now = Date.now()
  const pinnedAt = pinned ? now : null
  if (!existing) {
    if (id !== 'demo' || !seed) return null
    validateMeta(seed.meta as Meta)
    db.prepare(
      `INSERT INTO drafts(id,title,folder,meta,version,opened,pinned,pinned_at)
       VALUES (?,?,?,?,1,0,?,?)
       ON CONFLICT(id) DO UPDATE SET pinned=excluded.pinned, pinned_at=excluded.pinned_at`,
    ).run(
      id,
      seed.title,
      seed.folder,
      JSON.stringify(seed.meta),
      Number(pinned),
      pinnedAt,
    )
    const saved = db
      .prepare('SELECT version FROM drafts WHERE id=?')
      .get(id) as { version: number } | undefined
    if (!saved) return null
    return {
      id,
      pinned,
      ...(pinnedAt !== null && { pinnedAt }),
      version: Number(saved.version),
    }
  }
  db.prepare('UPDATE drafts SET pinned=?, pinned_at=? WHERE id=?').run(
    Number(pinned),
    pinnedAt,
    id,
  )
  return {
    id,
    pinned,
    ...(pinnedAt !== null && { pinnedAt }),
    version: Number(existing.version),
  }
}

export function removeDraft(
  db: DatabaseSync,
  id: string,
): { id: string; removed: boolean } {
  if (id === 'demo') {
    throw new Error('Built-in demo project cannot be removed')
  }
  const result = db.prepare('DELETE FROM drafts WHERE id=?').run(id)
  return { id, removed: result.changes > 0 }
}
