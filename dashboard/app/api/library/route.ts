import { NextRequest } from 'next/server'
import {
  failureResponse,
  jsonOk,
  readJsonBody,
  sessionExpiredResponse,
  setSessionCookie,
  verifySession,
} from '../../../server/http/guard'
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

export async function POST(request: NextRequest) {
  const parsed = await readJsonBody(request)
  if (!parsed.ok) return parsed.response
  const { action, id, title, folder, meta, version, pinned } = parsed.data
  if (action !== 'recent' && !verifySession(request)) {
    return sessionExpiredResponse()
  }
  const db = connectDrafts()
  try {
    if (action === 'recent') {
      const res = jsonOk(listRecentDrafts(db))
      if (!verifySession(request)) setSessionCookie(res)
      return res
    }
    if (typeof id !== 'string' || !id)
      return new Response(null, { status: 400 })
    if (action === 'load') return jsonOk(loadDraft(db, id))
    if (action === 'pin') {
      if (typeof pinned !== 'boolean')
        return new Response(null, { status: 400 })
      const seed =
        id === 'demo' &&
        typeof title === 'string' &&
        typeof folder === 'string' &&
        (meta as { schema_version?: unknown; samples?: unknown } | undefined)
          ?.schema_version === 1 &&
        Array.isArray((meta as { samples?: unknown }).samples)
          ? { title, folder, meta }
          : undefined
      try {
        const res = pinDraft(db, id, pinned, seed)
        if (!res) return new Response(null, { status: 404 })
        return jsonOk(res)
      } catch {
        return new Response(null, { status: 422 })
      }
    }
    if (action === 'remove') {
      if (id === 'demo') return new Response(null, { status: 400 })
      return jsonOk(removeDraft(db, id))
    }
    const metaObj = meta as { schema_version?: unknown; samples?: unknown } | undefined
    if (
      action !== 'save' ||
      typeof title !== 'string' ||
      typeof folder !== 'string' ||
      !Number.isSafeInteger(version) ||
      metaObj?.schema_version !== 1 ||
      !Array.isArray(metaObj.samples)
    )
      return new Response(null, { status: 400 })
    try {
      validateMeta(metaObj as never)
    } catch {
      return new Response(null, { status: 422 })
    }
    const result = saveDraft(db, { id, title, folder, meta: metaObj, version: version as number })
    if (!result) return new Response(null, { status: 409 })
    return jsonOk(result)
  } catch (e) {
    return failureResponse(e)
  } finally {
    db.close()
  }
}
