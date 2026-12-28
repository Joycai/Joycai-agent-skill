import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { SyncError } from '../../../server/core/errors'
import { connect } from '../../../server/storage/db'
import {
  buildStatus,
  retryBuild,
  deleteSamples,
  lookupPrompt,
  recents,
  synchronize,
} from '../../../server/project/sync'
import {
  chooseProject,
  diagnoseProject,
  repairProject,
} from '../../../server/project/repair'
import { imageFile } from '../../../server/project/media'

import { browse, parseQuery } from '../../../server/storage/browse'
import { undoMutation } from '../../../server/storage/undo'
import { listLocalModels, localStatus } from '../../../server/agent/local/engines/registry'
import { pendingImage } from '../../../server/media/backends/local-cli-backend'
import { fetchProviderModels, providerAction } from '../../../server/providers'
import { batchAction } from '../../../server/batch'
import { probeVision } from '../../../server/vision-probe'
import {
  runAgent,
  approve,
  cancelRun,
  executePlan,
  probe,
  safeFailure,
} from '../../../server/agent/orchestrator'
import {
  storeUpload,
  getUpload,
  discardUpload,
  MAX_UPLOAD_BYTES,
} from '../../../server/uploads'
import { validateUploadBuffer } from '../../../server/vision-images'
import type { AgentEvent, RunInput } from '../../../shared/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const cookie = 'framebase-session'
const session = randomUUID()
const noStore = {
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
}
function host(req: NextRequest) {
  const host = req.headers.get('host')
  return host && /^(localhost|127\.0\.0\.1):\d+$/.test(host)
    ? 'http://' + host
    : null
}
function failure(error: unknown) {
  const status = error instanceof SyncError ? error.status : 503
  const message =
    error instanceof SyncError
      ? error.message
      : (error as NodeJS.ErrnoException)?.code === 'ENOENT'
        ? '无法访问目录，请检查项目位置和 .studio/project.json。'
        : '服务异常，请重新载入以核对磁盘记录。'
  if (status === 503 && !(error instanceof SyncError)) console.error(error)
  const payload =
    error instanceof SyncError && error.extra
      ? { message, ...error.extra }
      : { message }
  return NextResponse.json(payload, { status, headers: noStore })
}

function stream(input: RunInput, client: AbortSignal) {
  const db = connect()
  const encoder = new TextEncoder()
  const closed = new AbortController()
  const signal = AbortSignal.any([client, closed.signal])
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(event: AgentEvent) {
        if (!signal.aborted)
          controller.enqueue(
            encoder.encode('data: ' + JSON.stringify(event) + '\n\n'),
          )
      }
      try {
        await runAgent(db, input, signal, send)
      } catch (e) {
        send({ type: 'error', message: safeFailure(e) })
      } finally {
        db.close()
        if (!closed.signal.aborted) controller.close()
      }
    },
    cancel() {
      closed.abort()
    },
  })
  return new Response(body, {
    headers: {
      ...noStore,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    },
  })
}

export async function POST(req: NextRequest) {
  const origin = host(req)
  const contentType = req.headers.get('content-type') || ''
  if (contentType.startsWith('multipart/form-data')) {
    if (
      !origin ||
      req.headers.get('origin') !== origin ||
      req.headers.get('x-framebase') !== '1'
    )
      return new Response(null, { status: 403 })
    if (req.cookies.get(cookie)?.value !== session)
      return NextResponse.json(
        { message: '本机会话已过期，请刷新页面。' },
        { status: 403 },
      )
    try {
      const form = await req.formData()
      const project = form.get('project')
      const thread = form.get('thread')
      const file = form.get('file')
      if (
        typeof project !== 'string' ||
        !project ||
        typeof thread !== 'string' ||
        !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(thread) ||
        !(file instanceof File)
      )
        throw new SyncError('无效的上传参数。', 400)
      if (file.size < 1 || file.size > MAX_UPLOAD_BYTES)
        throw new SyncError('上传图片大小须在 1 字节至 32 MiB 之间。', 413)
      const buffer = Buffer.from(await file.arrayBuffer())
      const info = await validateUploadBuffer(buffer, req.signal)
      const meta = storeUpload({
        project,
        thread,
        name: file.name,
        buffer,
        mime: info.mime,
        width: info.width,
        height: info.height,
        sha256: info.sha256,
      })
      const url =
        '/api/sync?' +
        new URLSearchParams({
          project,
          thread,
          upload: meta.uploadId,
          sha: meta.sha256,
        }).toString()
      return NextResponse.json({ ...meta, url }, { headers: noStore })
    } catch (e) {
      return failure(e)
    }
  }
  if (
    !origin ||
    req.headers.get('origin') !== origin ||
    contentType !== 'application/json' ||
    req.headers.get('x-framebase') !== '1'
  )
    return new Response(null, { status: 403 })
  const body = await req.text()
  if (body.length > 8_000_000) return new Response(null, { status: 413 })
  let params
  try {
    params = JSON.parse(body)
  } catch {
    return new Response(null, { status: 400 })
  }
  const { action, id, mutation, known } = params ?? {}
  if (action !== 'recent' && req.cookies.get(cookie)?.value !== session)
    return NextResponse.json(
      { message: '本机会话已过期，请刷新页面。' },
      { status: 403 },
    )
  if (action === 'localStatus')
    return NextResponse.json(await localStatus(), { headers: noStore })
  if (action === 'localModels') {
    try {
      return NextResponse.json(
        {
          models: await listLocalModels(
            params.engine,
            params.stamp,
            req.signal,
          ),
        },
        { headers: noStore },
      )
    } catch (e) {
      return failure(e)
    }
  }
  if (action === 'agent') return stream(params.input, req.signal)
  const db = connect()
  try {
    if (action === 'buildStatus' || action === 'retryBuild') {
      if (typeof id !== 'string') throw new SyncError('无效项目。', 400)
      return NextResponse.json(
        action === 'buildStatus' ? buildStatus(db, id) : retryBuild(db, id),
        { headers: noStore },
      )
    }
    if (action === 'batch')
      return NextResponse.json(await batchAction(db, params.request), {
        headers: noStore,
      })
    if (action === 'providers') {
      const { request } = params
      const value =
        request?.op === 'probe'
          ? await probe(db, request, req.signal)
          : request?.op === 'probeVision'
            ? await probeVision(db, request, req.signal)
            : request?.op === 'fetchModels'
              ? await fetchProviderModels(db, request, req.signal)
              : await providerAction(db, request)
      return NextResponse.json(value, { headers: noStore })
    }
    if (action === 'cancelRun')
      return NextResponse.json(cancelRun(db, params.key), { headers: noStore })
    if (action === 'executePlan')
      return NextResponse.json(
        await executePlan(db, params.key, params.local, req.signal),
        { headers: noStore },
      )
    if (action === 'discardUpload') {
      if (
        typeof params.uploadId !== 'string' ||
        !params.uploadId ||
        typeof params.project !== 'string' ||
        !params.project ||
        typeof params.thread !== 'string' ||
        !params.thread
      )
        throw new SyncError('无效的附件编号。', 400)
      return NextResponse.json(
        {
          discarded: discardUpload(params.uploadId, {
            project: params.project,
            thread: params.thread,
          }),
        },
        { headers: noStore },
      )
    }
    if (
      [
        'page',
        'refs',
        'rows',
        'scope',
        'propose',
        'warnings',
        'export',
      ].includes(action)
    )
      return NextResponse.json(browse(db, params, lookupPrompt), {
        headers: noStore,
      })
    const query = parseQuery(params.query)
    if (action === 'undo') {
      if (
        typeof id !== 'string' ||
        typeof known !== 'string' ||
        typeof params.undoId !== 'string'
      )
        throw new SyncError('无效撤销请求。', 400)
      const inverse = undoMutation(db, id, known, params.undoId)
      return NextResponse.json(
        await synchronize(
          db,
          id,
          'apply',
          inverse,
          known,
          query,
          params.undoId,
        ),
        { headers: noStore },
      )
    }
    if (action === 'approve')
      return NextResponse.json(await approve(db, params.key, query), {
        headers: noStore,
      })
    if (action === 'recent') {
      const response = NextResponse.json(recents(db), { headers: noStore })
      response.cookies.set(cookie, session, {
        httpOnly: true,
        sameSite: 'strict',
        path: '/api/sync',
      })
      return response
    }
    if (action === 'choose') {
      return NextResponse.json(await chooseProject(db, query), {
        headers: noStore,
      })
    }
    if (action === 'diagnose') {
      return NextResponse.json(
        await diagnoseProject(db, { id, repairToken: params.repairToken }),
        { headers: noStore },
      )
    }
    if (action === 'repair') {
      return NextResponse.json(
        await repairProject(db, { id, repairToken: params.repairToken }, query),
        { headers: noStore },
      )
    }
    if (action === 'delete') {
      if (typeof id !== 'string') throw new SyncError('无效项目。', 400)
      return NextResponse.json(
        await deleteSamples(
          db,
          id,
          params.paths,
          params.reason,
          known,
          query,
        ),
        { headers: noStore },
      )
    }
    if (
      typeof id !== 'string' ||
      !['open', 'refresh', 'audit', 'apply', 'poll', 'initialize'].includes(
        action,
      )
    )
      throw new SyncError('无效请求。', 400)
    try {
      const snapshot = await synchronize(db, id, action, mutation, known, query)
      return NextResponse.json(snapshot, { headers: noStore })
    } catch (e) {
      if (action === 'open' && e instanceof SyncError && e.status === 422) {
        throw new SyncError(e.message, 422, { repairId: id })
      }
      throw e
    }
  } catch (e) {
    if (action === 'providers' && !(e instanceof SyncError))
      return NextResponse.json(
        { message: '无法更新供应商配置，请检查本机凭据和设置。' },
        { status: 503, headers: noStore },
      )
    return failure(e)
  } finally {
    db.close()
  }
}

export async function GET(req: NextRequest) {
  if (
    !host(req) ||
    req.cookies.get(cookie)?.value !== session ||
    req.headers.get('sec-fetch-site') === 'cross-site'
  )
    return new Response(null, { status: 403 })
  const q = req.nextUrl.searchParams
  if (q.has('upload')) {
    try {
      const upload = getUpload(
        q.get('project') || '',
        q.get('thread') || '',
        q.get('upload') || '',
        q.get('sha') || '',
      )
      return new Response(new Uint8Array(upload.buffer), {
        headers: {
          ...noStore,
          'Content-Type': upload.mime,
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      })
    } catch (e) {
      return failure(e)
    }
  }
  const db = connect()
  try {
    if (q.has('artwork')) {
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
    return failure(e)
  } finally {
    db.close()
  }
}
