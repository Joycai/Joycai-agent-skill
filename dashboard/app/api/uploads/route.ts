import { NextRequest } from 'next/server'
import { SyncError } from '../../../server/core/errors'
import {
  failureResponse,
  jsonOk,
  noStore,
  readJsonBody,
  sessionExpiredResponse,
  verifyGetOrigin,
  verifyMultipartOrigin,
  verifySession,
} from '../../../server/http/guard'
import {
  discardUpload,
  getUpload,
  MAX_UPLOAD_BYTES,
  storeUpload,
} from '../../../server/uploads'
import { validateUploadBuffer } from '../../../server/vision-images'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const contentType = req.headers.get('content-type') || ''
  if (contentType.startsWith('multipart/form-data')) {
    if (!verifyMultipartOrigin(req)) return new Response(null, { status: 403 })
    if (!verifySession(req)) return sessionExpiredResponse()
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
        '/api/uploads?' +
        new URLSearchParams({
          project,
          thread,
          upload: meta.uploadId,
          sha: meta.sha256,
        }).toString()
      return jsonOk({ ...meta, url })
    } catch (e) {
      return failureResponse(e)
    }
  }

  const parsed = await readJsonBody(req)
  if (!parsed.ok) return parsed.response
  if (!verifySession(req)) return sessionExpiredResponse()
  const params = parsed.data
  try {
    if (params.action === 'discardUpload') {
      if (
        typeof params.uploadId !== 'string' ||
        !params.uploadId ||
        typeof params.project !== 'string' ||
        !params.project ||
        typeof params.thread !== 'string' ||
        !params.thread
      )
        throw new SyncError('无效的附件编号。', 400)
      return jsonOk({
        discarded: discardUpload(params.uploadId, {
          project: params.project,
          thread: params.thread,
        }),
      })
    }
    throw new SyncError('无效请求。', 400)
  } catch (e) {
    return failureResponse(e)
  }
}

export async function GET(req: NextRequest) {
  if (!verifyGetOrigin(req)) return new Response(null, { status: 403 })
  const q = req.nextUrl.searchParams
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
    return failureResponse(e)
  }
}
