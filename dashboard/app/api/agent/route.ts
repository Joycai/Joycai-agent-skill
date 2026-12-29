import { NextRequest } from 'next/server'
import { SyncError } from '../../../server/core/errors'
import {
  failureResponse,
  jsonOk,
  noStore,
  readJsonBody,
  sessionExpiredResponse,
  streamAgentResponse,
  verifyGetOrigin,
  verifySession,
} from '../../../server/http/guard'
import { connect } from '../../../server/storage/db'
import { parseQuery } from '../../../server/storage/browse'
import {
  listLocalModels,
  localStatus,
} from '../../../server/agent/local/engines/registry'
import { pendingImage } from '../../../server/media/backends/local-cli-backend'
import {
  approve,
  cancelRun,
  executePlan,
} from '../../../server/agent/orchestrator'
import {
  updateReferenceIndexWithAi,
  type UpdateReferenceIndexInput,
} from '../../../server/agent/document-index'
import type { LocalRoute, Proposal, RunInput, RunKey } from '../../../shared/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const parsed = await readJsonBody(req)
  if (!parsed.ok) return parsed.response
  if (!verifySession(req)) return sessionExpiredResponse()
  const params = parsed.data
  const action = String(params.action ?? '')

  if (action === 'localStatus') {
    return jsonOk(await localStatus())
  }
  if (action === 'localModels') {
    try {
      return jsonOk({
        models: await listLocalModels(
          String(params.engine ?? ''),
          String(params.stamp ?? ''),
          req.signal,
        ),
      })
    } catch (e) {
      return failureResponse(e)
    }
  }
  if (action === 'agent') {
    return streamAgentResponse(params.input as RunInput, req.signal)
  }

  const db = connect()
  try {
    if (action === 'cancelRun') {
      return jsonOk(cancelRun(db, params.key as RunKey))
    }
    if (action === 'executePlan') {
      return jsonOk(
        await executePlan(
          db,
          params.key as Proposal,
          params.local as LocalRoute,
          req.signal,
        ),
      )
    }
    if (action === 'approve') {
      const query = parseQuery(
        params.query as Parameters<typeof parseQuery>[0],
      )
      return jsonOk(await approve(db, params.key as Proposal, query))
    }
    if (action === 'updateReferenceIndex') {
      return jsonOk(
        await updateReferenceIndexWithAi(
          db,
          params as unknown as UpdateReferenceIndexInput,
          req.signal,
        ),
      )
    }
    throw new SyncError('无效请求。', 400)
  } catch (e) {
    return failureResponse(e)
  } finally {
    db.close()
  }
}

export async function GET(req: NextRequest) {
  if (!verifyGetOrigin(req)) return new Response(null, { status: 403 })
  const q = req.nextUrl.searchParams
  const db = connect()
  try {
    const png = pendingImage(db, {
      id: q.get('project') || '',
      runId: q.get('artwork') || '',
      thread: q.get('thread') || '',
      digest: q.get('digest') || '',
    })
    return new Response(new Uint8Array(png), {
      headers: {
        ...noStore,
        'Content-Type': 'image/png',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  } catch (e) {
    return failureResponse(e)
  } finally {
    db.close()
  }
}
