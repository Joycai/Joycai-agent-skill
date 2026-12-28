import { NextRequest } from 'next/server'
import {
  failureResponse,
  jsonOk,
  readJsonBody,
  sessionExpiredResponse,
  verifySession,
} from '../../../server/http/guard'
import { connect } from '../../../server/storage/db'
import { batchAction } from '../../../server/batch'
import type { BatchRequest } from '../../../shared/batch'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const parsed = await readJsonBody(req)
  if (!parsed.ok) return parsed.response
  if (!verifySession(req)) return sessionExpiredResponse()
  const db = connect()
  try {
    return jsonOk(
      await batchAction(db, parsed.data.request as BatchRequest),
    )
  } catch (e) {
    return failureResponse(e)
  } finally {
    db.close()
  }
}
