import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { SyncError } from '../core/errors'
import { connect } from '../storage/db'
import { runAgent, safeFailure } from '../agent/orchestrator'
import type { AgentEvent, RunInput } from '../../shared/agent'

export const SESSION_COOKIE = 'framebase-session'

const g = globalThis as typeof globalThis & {
  framebaseHttpSession?: string
}

export function getSessionToken(): string {
  return (g.framebaseHttpSession ??= randomUUID())
}

export const noStore = {
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
}

export function requestOrigin(req: NextRequest): string | null {
  const host = req.headers.get('host')
  return host && /^(localhost|127\.0\.0\.1):\d+$/.test(host)
    ? 'http://' + host
    : null
}

export function verifyJsonOrigin(req: NextRequest): boolean {
  const origin = requestOrigin(req)
  const contentType = req.headers.get('content-type') || ''
  return Boolean(
    origin &&
      req.headers.get('origin') === origin &&
      contentType === 'application/json' &&
      req.headers.get('x-framebase') === '1',
  )
}

export function verifyMultipartOrigin(req: NextRequest): boolean {
  const origin = requestOrigin(req)
  return Boolean(
    origin &&
      req.headers.get('origin') === origin &&
      req.headers.get('x-framebase') === '1',
  )
}

export function verifyGetOrigin(req: NextRequest): boolean {
  return Boolean(
    requestOrigin(req) &&
      req.cookies.get(SESSION_COOKIE)?.value === getSessionToken() &&
      req.headers.get('sec-fetch-site') !== 'cross-site',
  )
}

export function verifySession(req: NextRequest): boolean {
  return req.cookies.get(SESSION_COOKIE)?.value === getSessionToken()
}

export function sessionExpiredResponse() {
  return NextResponse.json(
    { message: '本机会话已过期，请刷新页面。' },
    { status: 403, headers: noStore },
  )
}

export function setSessionCookie(response: NextResponse) {
  response.cookies.set(SESSION_COOKIE, getSessionToken(), {
    httpOnly: true,
    sameSite: 'strict',
    path: '/api',
  })
  return response
}

export function jsonOk(value: unknown) {
  return NextResponse.json(value, { headers: noStore })
}

export function failureResponse(error: unknown) {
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

export async function readJsonBody(
  req: NextRequest,
  maxBytes = 8_000_000,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  if (!verifyJsonOrigin(req)) {
    return { ok: false, response: new Response(null, { status: 403 }) }
  }
  const body = await req.text()
  if (body.length > maxBytes) {
    return { ok: false, response: new Response(null, { status: 413 }) }
  }
  try {
    const parsed = JSON.parse(body)
    return { ok: true, data: (parsed ?? {}) as Record<string, unknown> }
  } catch {
    return { ok: false, response: new Response(null, { status: 400 }) }
  }
}

export function streamAgentResponse(input: RunInput, client: AbortSignal) {
  let db: ReturnType<typeof connect>
  try {
    db = connect()
  } catch (e) {
    return failureResponse(e)
  }
  const encoder = new TextEncoder()
  const closed = new AbortController()
  const signal = AbortSignal.any([client, closed.signal])
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(event: AgentEvent) {
        if (signal.aborted) return
        try {
          controller.enqueue(
            encoder.encode('data: ' + JSON.stringify(event) + '\n\n'),
          )
        } catch {
          closed.abort()
        }
      }
      try {
        await runAgent(db, input, signal, send)
      } catch (e) {
        send({ type: 'error', message: safeFailure(e) })
      } finally {
        db.close()
        if (!closed.signal.aborted) {
          try {
            controller.close()
          } catch {
            // client disconnected concurrently
          }
        }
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
