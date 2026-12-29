import { NextRequest } from 'next/server'
import { SyncError } from '../../../server/core/errors'
import {
  failureResponse,
  jsonOk,
  readJsonBody,
  setSessionCookie,
  sessionExpiredResponse,
  verifyGetOrigin,
  verifySession,
  noStore,
} from '../../../server/http/guard'
import { connect } from '../../../server/storage/db'
import { browse, parseQuery } from '../../../server/storage/browse'
import { undoMutation } from '../../../server/storage/undo'
import {
  buildStatus,
  deleteSamples,
  lookupPrompt,
  pinProject,
  recents,
  removeProject,
  retryBuild,
  synchronize,
  type Action,
  type Mutation,
} from '../../../server/project/sync'
import {
  chooseProject,
  diagnoseProject,
  handleOpenFailure,
  repairProject,
  templateInitWorkspace,
} from '../../../server/project/repair'
import { applyWorkspaceInitTask } from '../../../server/agent/task-manager'
import { imageFile } from '../../../server/project/media'
import {
  listWorkspaceDocumentsState,
  mutateDocumentCategory,
  readWorkspaceDocument,
  readWorkspaceDocumentImage,
  saveWorkspaceDocument,
  updateWorkspaceDocumentMeta,
} from '../../../server/project/documents'
import type { DocumentCategoryOp } from '../../../shared/documents'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const parsed = await readJsonBody(req)
  if (!parsed.ok) return parsed.response
  const params = parsed.data
  const action = String(params.action ?? '')
  if (action !== 'recent' && !verifySession(req)) {
    return sessionExpiredResponse()
  }
  const db = connect()
  try {
    const id = typeof params.id === 'string' ? params.id : undefined
    const known = typeof params.known === 'string' ? params.known : undefined
    if (action === 'buildStatus' || action === 'retryBuild') {
      if (!id) throw new SyncError('无效项目。', 400)
      return jsonOk(
        action === 'buildStatus' ? buildStatus(db, id) : retryBuild(db, id),
      )
    }
    if (action === 'documents') {
      if (!id) throw new SyncError('无效项目。', 400)
      return jsonOk(await listWorkspaceDocumentsState(db, id))
    }
    if (action === 'document') {
      if (!id || typeof params.path !== 'string')
        throw new SyncError('无效文档请求。', 400)
      return jsonOk(await readWorkspaceDocument(db, id, params.path))
    }
    if (action === 'saveDocument') {
      if (
        !id ||
        typeof params.path !== 'string' ||
        typeof params.content !== 'string'
      )
        throw new SyncError('无效文档保存请求。', 400)
      const expectedMtimeMs =
        typeof params.expectedMtimeMs === 'number' &&
        Number.isFinite(params.expectedMtimeMs)
          ? params.expectedMtimeMs
          : undefined
      return jsonOk(
        await saveWorkspaceDocument(
          db,
          id,
          params.path,
          params.content,
          expectedMtimeMs,
        ),
      )
    }
    if (action === 'updateDocumentMeta') {
      if (!id || typeof params.path !== 'string')
        throw new SyncError('无效文档属性请求。', 400)
      return jsonOk(
        await updateWorkspaceDocumentMeta(db, id, params.path, {
          origin: params.origin,
          category: params.category,
        }),
      )
    }
    if (action === 'documentCategoryOp') {
      if (!id || !params.op || typeof params.op !== 'object')
        throw new SyncError('无效文档分类请求。', 400)
      return jsonOk(
        await mutateDocumentCategory(db, id, params.op as DocumentCategoryOp),
      )
    }
    if (
      ['page', 'refs', 'rows', 'scope', 'propose', 'warnings', 'export'].includes(
        action,
      )
    ) {
      return jsonOk(
        browse(
          db,
          params as Parameters<typeof browse>[1],
          lookupPrompt,
        ),
      )
    }
    const query = parseQuery(
      params.query as Parameters<typeof parseQuery>[0],
    )
    if (action === 'undo') {
      if (!id || !known || typeof params.undoId !== 'string')
        throw new SyncError('无效撤销请求。', 400)
      const inverse = undoMutation(db, id, known, params.undoId)
      return jsonOk(
        await synchronize(
          db,
          id,
          'apply',
          inverse,
          known,
          query,
          params.undoId,
        ),
      )
    }
    if (action === 'recent') {
      return setSessionCookie(jsonOk(recents(db)))
    }
    if (action === 'pinRecent') {
      if (!id || typeof params.pinned !== 'boolean')
        throw new SyncError('无效固定请求。', 400)
      return jsonOk(pinProject(db, id, params.pinned))
    }
    if (action === 'removeRecent') {
      if (!id) throw new SyncError('无效移除请求。', 400)
      return jsonOk(await removeProject(db, id))
    }
    if (action === 'choose') {
      return jsonOk(await chooseProject(db, query))
    }
    if (action === 'diagnose') {
      return jsonOk(
        await diagnoseProject(db, {
          id,
          repairToken:
            typeof params.repairToken === 'string'
              ? params.repairToken
              : undefined,
        }),
      )
    }
    if (action === 'repair') {
      return jsonOk(
        await repairProject(
          db,
          {
            id,
            repairToken:
              typeof params.repairToken === 'string'
                ? params.repairToken
                : undefined,
          },
          query,
        ),
      )
    }
    if (action === 'templateInit') {
      return jsonOk(
        await templateInitWorkspace(
          db,
          {
            id,
            repairToken:
              typeof params.repairToken === 'string'
                ? params.repairToken
                : undefined,
          },
          query,
        ),
      )
    }
    if (action === 'applyWorkspaceInit') {
      if (
        typeof params.taskId !== 'string' ||
        !params.taskId ||
        typeof params.planDigest !== 'string' ||
        !params.planDigest
      ) {
        throw new SyncError('无效的工作区初始化确认请求。', 400)
      }
      return jsonOk(
        await applyWorkspaceInitTask(
          db,
          params.taskId,
          params.planDigest,
          query,
          typeof params.targetKey === 'string' && params.targetKey
            ? params.targetKey
            : undefined,
        ),
      )
    }
    if (action === 'delete') {
      if (!id) throw new SyncError('无效项目。', 400)
      return jsonOk(
        await deleteSamples(
          db,
          id,
          params.paths,
          params.reason,
          known,
          query,
        ),
      )
    }
    if (
      !id ||
      !['open', 'refresh', 'audit', 'apply', 'poll', 'initialize'].includes(
        action,
      )
    ) {
      throw new SyncError('无效请求。', 400)
    }
    try {
      return jsonOk(
        await synchronize(
          db,
          id,
          action as Action,
          params.mutation as Mutation | undefined,
          known,
          query,
        ),
      )
    } catch (e) {
      if (action === 'open') {
        await handleOpenFailure(db, id, e)
      }
      throw e
    }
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
    if (q.has('docImage')) {
      const { data, type } = await readWorkspaceDocumentImage(
        db,
        q.get('project') || '',
        q.get('docImage') || '',
      )
      return new Response(new Uint8Array(data), {
        headers: {
          ...noStore,
          'Content-Type': type,
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      })
    }
    const { data, type } = await imageFile(
      db,
      q.get('project') || '',
      q.get('sample') || '',
      undefined,
      q.get('preview') === '1',
    )
    return new Response(new Uint8Array(data), {
      headers: {
        ...noStore,
        'Content-Type': type,
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  } catch (e) {
    return failureResponse(e)
  } finally {
    db.close()
  }
}
