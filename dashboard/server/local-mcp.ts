import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentEvent } from '../shared/agent.ts'
import { SyncError } from './core/errors.ts'
import type { toolRegistry } from './tools.ts'
import { prepareVisionImages } from './vision-images.ts'

const MAX_BODY_BYTES = 1024 * 1024
const DEFAULT_MAX_CALLS = 64
const DEFAULT_MAX_VISION_BATCHES = 16
const DEFAULT_MAX_INSPECTED_IMAGES = 100

type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export type LocalMcpServer = {
  url: string
  token: string
  port: number
  calls: { name: string; id: string }[]
  setWorkDir: (dir: string) => void
  close: () => Promise<void>
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(payload)
}

function authorized(req: IncomingMessage, expected: Buffer) {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
  const actual = Buffer.from(header.slice(7), 'utf8')
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (part: Buffer) => {
      size += part.length
      if (size > MAX_BODY_BYTES) {
        req.destroy()
        reject(new SyncError('MCP request too large', 413))
        return
      }
      chunks.push(part)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function rpcResult(id: string | number | null, result: unknown) {
  return { jsonrpc: '2.0', id, result }
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

export async function startLocalMcpServer(opts: {
  db: DatabaseSync
  projectId: string
  registry: ReturnType<typeof toolRegistry>
  signal: AbortSignal
  emit?: (event: AgentEvent) => void
  maxCalls?: number
  maxVisionBatches?: number
  maxInspectedImages?: number
}): Promise<LocalMcpServer> {
  const {
    db,
    projectId,
    registry,
    signal,
    emit,
    maxCalls = DEFAULT_MAX_CALLS,
    maxVisionBatches = DEFAULT_MAX_VISION_BATCHES,
    maxInspectedImages = DEFAULT_MAX_INSPECTED_IMAGES,
  } = opts
  const token = randomBytes(32).toString('hex')
  const expectedToken = Buffer.from(token, 'utf8')
  const sessionId = randomUUID()
  const calls: { name: string; id: string }[] = []
  let workDir: string | undefined
  let visionBatches = 0
  let inspectedTotal = 0
  let closed = false
  let queue: Promise<void> = Promise.resolve()

  function runSerial<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn)
    queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async function callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mimeType: string }
    >
    isError?: boolean
  }> {
    if (calls.length >= maxCalls) {
      return {
        isError: true,
        content: [{ type: 'text', text: '工具调用次数已达上限，请直接总结当前结果。' }],
      }
    }
    const callId = `mcp-${calls.length + 1}`
    emit?.({ type: 'tool', name, callId })
    try {
      if (name === 'inspect_images') {
        registry.execute(name, JSON.stringify(args))
        const req = registry.consumeInspect()
        if (!req) {
          throw new SyncError('未指定要查看的样本。')
        }
        if (
          visionBatches >= maxVisionBatches ||
          inspectedTotal + req.samples.length > maxInspectedImages
        ) {
          throw new SyncError('本次看图批次或总张数已达上限，请缩小范围后重试。')
        }
        emit?.({ type: 'vision', stage: 'prepare', count: req.samples.length })
        const urls = await prepareVisionImages(
          db,
          projectId,
          req.samples,
          signal,
        )
        emit?.({ type: 'vision', stage: 'analyze', count: req.samples.length })
        visionBatches++
        const batchIndex = visionBatches
        inspectedTotal += req.samples.length

        const imageBlocks: { type: 'image'; data: string; mimeType: string }[] =
          []
        const metaRows: {
          ref_id: string
          title: string
          category: string
          subcategory?: string
          file?: string
        }[] = []
        for (const [i, url] of urls.entries()) {
          const base64 = url.split(',')[1]
          const s = req.samples[i]
          let file: string | undefined
          if (workDir) {
            file = `inspect-b${batchIndex}-${i + 1}.jpg`
            try {
              await writeFile(
                join(workDir, file),
                Buffer.from(base64, 'base64'),
                { flag: 'wx', mode: 0o600 },
              )
            } catch {
              file = undefined
            }
          }
          metaRows.push({
            ref_id: req.refIds[i],
            title: s.title.slice(0, 200),
            category: s.category,
            ...(s.subcategory ? { subcategory: s.subcategory } : {}),
            ...(file ? { file } : {}),
          })
          imageBlocks.push({
            type: 'image',
            data: base64,
            mimeType: 'image/jpeg',
          })
        }
        calls.push({ name, id: callId })
        emit?.({ type: 'result', name, callId })
        return {
          content: [
            { type: 'text', text: JSON.stringify(metaRows) },
            ...imageBlocks,
          ],
        }
      }
      const output = registry.execute(name, JSON.stringify(args))
      calls.push({ name, id: callId })
      emit?.({ type: 'result', name, callId })
      return { content: [{ type: 'text', text: output }] }
    } catch (e) {
      calls.push({ name, id: callId })
      emit?.({ type: 'result', name, callId })
      const message =
        e instanceof SyncError
          ? e.message
          : '工具执行失败，请检查参数后重试。'
      return { isError: true, content: [{ type: 'text', text: message }] }
    }
  }

  async function handleRpc(msg: JsonRpcRequest) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return rpcError(null, -32600, 'Invalid Request')
    }
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined
    if (!hasId) {
      // Notification (e.g. notifications/initialized, notifications/cancelled)
      return undefined
    }
    const id = msg.id ?? null
    const method = msg.method
    const params =
      msg.params && typeof msg.params === 'object' ? msg.params : {}

    if (method === 'initialize') {
      const protocolVersion =
        typeof params.protocolVersion === 'string'
          ? params.protocolVersion
          : '2025-03-26'
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'framebase', version: '1.0.0' },
      })
    }
    if (method === 'ping') {
      return rpcResult(id, {})
    }
    if (method === 'tools/list') {
      const tools = registry.definitions.map((d) => ({
        name: d.function.name,
        description: d.function.description,
        inputSchema: d.function.parameters,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
      }))
      return rpcResult(id, { tools })
    }
    if (method === 'tools/call') {
      const toolName = params.name
      if (typeof toolName !== 'string' || !toolName) {
        return rpcError(id, -32602, 'Missing tool name')
      }
      const rawArgs = params.arguments
      if (
        rawArgs !== undefined &&
        (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs))
      ) {
        return rpcError(id, -32602, 'Invalid tool arguments')
      }
      const result = await runSerial(() =>
        callTool(toolName, (rawArgs as Record<string, unknown>) ?? {}),
      )
      return rpcResult(id, result)
    }
    return rpcError(id, -32601, `Method not found: ${String(method)}`)
  }

  const server = createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?')[0]
    if (pathname !== '/mcp') {
      sendJson(res, 404, { error: 'Not found' })
      return
    }
    if (!authorized(req, expectedToken)) {
      sendJson(res, 401, { error: 'Unauthorized' })
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    if (req.method === 'GET') {
      res.writeHead(405, { Allow: 'POST, DELETE', 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, {
        Allow: 'POST, DELETE',
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }
    let raw: string
    try {
      raw = await readBody(req)
    } catch (e) {
      if (e instanceof SyncError) {
        sendJson(res, e.status, rpcError(null, -32600, e.message))
        return
      }
      sendJson(res, 400, rpcError(null, -32700, 'Parse error'))
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      sendJson(res, 400, rpcError(null, -32700, 'Parse error'))
      return
    }
    const headers = { 'Mcp-Session-Id': sessionId }
    if (Array.isArray(parsed)) {
      const replies = []
      for (const item of parsed) {
        const reply = await handleRpc(item as JsonRpcRequest)
        if (reply !== undefined) replies.push(reply)
      }
      if (!replies.length) {
        res.writeHead(202, headers)
        res.end()
        return
      }
      sendJson(res, 200, replies, headers)
      return
    }
    const reply = await handleRpc(parsed as JsonRpcRequest)
    if (reply === undefined) {
      res.writeHead(202, headers)
      res.end()
      return
    }
    sendJson(res, 200, reply, headers)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    server.close()
    throw new SyncError('无法启动本机 MCP 服务。')
  }
  const url = `http://127.0.0.1:${addr.port}/mcp`

  async function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', onAbort)
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  }
  const onAbort = () => {
    void close()
  }
  signal.addEventListener('abort', onAbort, { once: true })

  return {
    url,
    token,
    port: addr.port,
    calls,
    setWorkDir(dir: string) {
      workDir = dir
    },
    close,
  }
}
