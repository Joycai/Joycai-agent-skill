import { NextRequest } from 'next/server'
import { SyncError } from '../../../server/core/errors'
import {
  failureResponse,
  jsonOk,
  noStore,
  readJsonBody,
  sessionExpiredResponse,
  verifyGetOrigin,
  verifySession,
} from '../../../server/http/guard'
import { streamAgentResponse } from '../../../server/agent/http-stream'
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
import {
  cancelAiTask,
  clearFinishedAiTasks,
  dismissAiTask,
  getAiTask,
  listAiTasks,
  markRunTaskResolved,
  startAssistantTask,
  startImagePlanTask,
  startIndexUpdateTask,
  startWorkspaceInitTask,
} from '../../../server/agent/task-manager'
import type { StartWorkspaceInitInput } from '../../../server/agent/workspace-init'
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
    try {
      return jsonOk(await localStatus())
    } catch (e) {
      return failureResponse(e)
    }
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
    if (action === 'listTasks') {
      return jsonOk(
        listAiTasks(
          db,
          typeof params.projectId === 'string' ? params.projectId : undefined,
        ),
      )
    }
    if (action === 'getTask') {
      const task = getAiTask(db, String(params.taskId ?? ''))
      if (!task) throw new SyncError('找不到指定的后台任务。', 404)
      return jsonOk({ task })
    }
    if (action === 'startIndexUpdate') {
      return jsonOk({
        task: await startIndexUpdateTask(
          db,
          params as unknown as UpdateReferenceIndexInput,
        ),
      })
    }
    if (action === 'startWorkspaceInit') {
      return jsonOk({
        task: await startWorkspaceInitTask(
          db,
          params as unknown as StartWorkspaceInitInput,
        ),
      })
    }
    if (action === 'startAgent') {
      return jsonOk({
        task: startAssistantTask(
          db,
          params.input as RunInput,
          typeof params.source === 'string' ? params.source : undefined,
        ),
      })
    }
    if (action === 'startImagePlan') {
      return jsonOk({
        task: startImagePlanTask(
          db,
          params.key as Proposal,
          params.local as LocalRoute | undefined,
          typeof params.imageModelId === 'string' && params.imageModelId
            ? params.imageModelId
            : undefined,
        ),
      })
    }
    if (action === 'cancelTask') {
      return jsonOk(await cancelAiTask(db, String(params.taskId ?? '')))
    }
    if (action === 'dismissTask') {
      return jsonOk(
        await dismissAiTask(
          String(params.taskId ?? ''),
          params.resolution === 'applied' ? 'applied' : 'dismissed',
          db,
        ),
      )
    }
    if (action === 'clearFinishedTasks') {
      return jsonOk(await clearFinishedAiTasks(db))
    }
    if (action === 'cancelRun') {
      const key = params.key as RunKey | undefined
      if (!key || typeof key !== 'object' || typeof key.runId !== 'string') {
        throw new SyncError('无效的任务标识。', 400, undefined, 'INVALID_INPUT')
      }
      const res = cancelRun(db, key)
      if (res.cancelled) markRunTaskResolved(key.runId, 'cancelled')
      return jsonOk(res)
    }
    if (action === 'executePlan') {
      return jsonOk(
        await executePlan(
          db,
          params.key as Proposal,
          params.local as LocalRoute | undefined,
          req.signal,
          typeof params.imageModelId === 'string' && params.imageModelId
            ? params.imageModelId
            : undefined,
        ),
      )
    }
    if (action === 'approve') {
      const key = params.key as Proposal | undefined
      if (!key || typeof key !== 'object' || typeof key.runId !== 'string') {
        throw new SyncError('无效的提案标识。', 400, undefined, 'INVALID_INPUT')
      }
      const query = parseQuery(
        params.query as Parameters<typeof parseQuery>[0],
      )
      const res = await approve(db, key, query)
      markRunTaskResolved(key.runId, 'applied')
      return jsonOk(res)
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
