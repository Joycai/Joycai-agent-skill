import { NextRequest, NextResponse } from 'next/server'
import { SyncError } from '../../../server/core/errors'
import {
  failureResponse,
  jsonOk,
  noStore,
  readJsonBody,
  sessionExpiredResponse,
  verifySession,
} from '../../../server/http/guard'
import { connect } from '../../../server/storage/db'
import { probe } from '../../../server/agent/orchestrator'
import { probeImage } from '../../../server/image-probe'
import { fetchProviderModels, providerAction } from '../../../server/providers'
import { probeVision } from '../../../server/vision-probe'
import type { ProviderRequest } from '../../../shared/providers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const parsed = await readJsonBody(req)
  if (!parsed.ok) return parsed.response
  if (!verifySession(req)) return sessionExpiredResponse()
  const request = parsed.data.request as ProviderRequest
  const db = connect()
  try {
    const value =
      request?.op === 'probe'
        ? await probe(db, request, req.signal)
        : request?.op === 'probeVision'
          ? await probeVision(db, request, req.signal)
          : request?.op === 'probeImage'
            ? await probeImage(db, request, req.signal)
            : request?.op === 'fetchModels'
              ? await fetchProviderModels(db, request, req.signal)
              : await providerAction(db, request)
    return jsonOk(value)
  } catch (e) {
    if (!(e instanceof SyncError)) {
      console.error(e)
      return NextResponse.json(
        { message: '无法更新供应商配置，请检查本机凭据和设置。' },
        { status: 503, headers: noStore },
      )
    }
    return failureResponse(e)
  } finally {
    db.close()
  }
}
