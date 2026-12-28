import { validateMeta } from '../../../shared/library'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Only local draft metadata. Never accept a filesystem path or store image bytes.
function connect() {
  const dir = join(
    process.cwd(),
    '.local',
    process.env.FRAMEBASE_TEST === '1' ? 'test' : '',
  )
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'prototype.sqlite'))
  db.exec(`PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL,
      meta TEXT NOT NULL, version INTEGER NOT NULL, opened INTEGER NOT NULL
    )`)
  return db
}

export async function POST(request: Request) {
  const host = request.headers.get('host')
  if (
    !host ||
    !/^(localhost|127\.0\.0\.1):\d+$/.test(host) ||
    request.headers.get('origin') !== 'http://' + host ||
    request.headers.get('content-type') !== 'application/json'
  )
    return new Response(null, { status: 403 })
  const body = await request.text()
  if (body.length > 8_000_000) return new Response(null, { status: 413 })
  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    return new Response(null, { status: 400 })
  }
  const { action, id, title, folder, meta, version } = parsed ?? {}
  const db = connect()
  try {
    if (action === 'recent')
      return Response.json(
        db
          .prepare(
            'SELECT id,title,folder,opened FROM drafts ORDER BY opened DESC LIMIT 10',
          )
          .all(),
      )
    if (typeof id !== 'string' || !id)
      return new Response(null, { status: 400 })
    if (action === 'load') {
      const saved = db
        .prepare('SELECT meta,version FROM drafts WHERE id=?')
        .get(id)
      return Response.json(
        saved
          ? { meta: JSON.parse(String(saved.meta)), version: saved.version }
          : null,
      )
    }
    if (
      action !== 'save' ||
      typeof title !== 'string' ||
      typeof folder !== 'string' ||
      !Number.isSafeInteger(version) ||
      meta?.schema_version !== 1 ||
      !Array.isArray(meta.samples)
    )
      return new Response(null, { status: 400 })
    try {
      validateMeta(meta)
    } catch {
      return new Response(null, { status: 422 })
    }
    const result =
      version === 0
        ? db
            .prepare('INSERT OR IGNORE INTO drafts VALUES (?,?,?,?,1,?)')
            .run(id, title, folder, JSON.stringify(meta), Date.now())
        : db
            .prepare(
              'UPDATE drafts SET title=?,folder=?,meta=?,version=version+1,opened=? WHERE id=? AND version=?',
            )
            .run(title, folder, JSON.stringify(meta), Date.now(), id, version)
    if (!result.changes) return new Response(null, { status: 409 })
    return Response.json({ version: version + 1 })
  } finally {
    db.close()
  }
}
