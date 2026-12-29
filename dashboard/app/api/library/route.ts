import { validateMeta } from '../../../shared/library'
import {
  connectDrafts,
  listRecentDrafts,
  loadDraft,
  pinDraft,
  removeDraft,
  saveDraft,
} from '../../../server/storage/drafts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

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
  const { action, id, title, folder, meta, version, pinned } = parsed ?? {}
  const db = connectDrafts()
  try {
    if (action === 'recent') return Response.json(listRecentDrafts(db))
    if (typeof id !== 'string' || !id)
      return new Response(null, { status: 400 })
    if (action === 'load') return Response.json(loadDraft(db, id))
    if (action === 'pin') {
      if (typeof pinned !== 'boolean')
        return new Response(null, { status: 400 })
      const seed =
        id === 'demo' &&
        typeof title === 'string' &&
        typeof folder === 'string' &&
        meta?.schema_version === 1 &&
        Array.isArray(meta.samples)
          ? { title, folder, meta }
          : undefined
      try {
        const res = pinDraft(db, id, pinned, seed)
        if (!res) return new Response(null, { status: 404 })
        return Response.json(res)
      } catch {
        return new Response(null, { status: 422 })
      }
    }
    if (action === 'remove') {
      if (id === 'demo') return new Response(null, { status: 400 })
      return Response.json(removeDraft(db, id))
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
    const result = saveDraft(db, { id, title, folder, meta, version })
    if (!result) return new Response(null, { status: 409 })
    return Response.json(result)
  } finally {
    db.close()
  }
}
