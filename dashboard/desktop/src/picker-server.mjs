import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { LIMITS, TIMINGS } from './config.mjs'

export function isBearerTokenEqual(header, token) {
  if (typeof header !== 'string' || !token) return false
  const expected = Buffer.from(`Bearer ${token}`, 'utf8')
  const actual = Buffer.from(header, 'utf8')
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

export async function startPickerServer({ pickDirectory }) {
  const token = randomBytes(32).toString('hex')
  let busy = false

  const server = createHttpServer(async (req, res) => {
    const sendJson = (status, body) => {
      if (res.headersSent || res.writableEnded || res.destroyed) return
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(body))
    }

    if (req.method !== 'POST' || req.url !== '/pick-directory') {
      sendJson(404, { error: 'not_found' })
      return
    }
    if (!isBearerTokenEqual(req.headers.authorization, token)) {
      sendJson(401, { error: 'unauthorized' })
      return
    }
    if (busy) {
      sendJson(409, { error: 'dialog_busy' })
      return
    }

    // Lock synchronously before any await to prevent stacked native dialogs.
    busy = true
    try {
      let prompt = '选择 Reference Image Studio 项目根目录'
      let raw = ''
      try {
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > LIMITS.maxPickerBodyBytes) {
            sendJson(413, { error: 'payload_too_large' })
            return
          }
          chunks.push(chunk)
        }
        if (!req.complete || res.destroyed) {
          return
        }
        raw = Buffer.concat(chunks).toString('utf8')
      } catch {
        return
      }
      if (raw) {
        try {
          const parsed = JSON.parse(raw)
          if (typeof parsed?.prompt === 'string' && parsed.prompt.trim()) {
            prompt = parsed.prompt.trim().slice(0, 200)
          }
        } catch {
          /* fallback to default prompt */
        }
      }

      const result = await pickDirectory(prompt)
      if (!result || result.canceled || !result.filePaths?.length) {
        sendJson(200, { canceled: true })
        return
      }
      sendJson(200, { canceled: false, path: result.filePaths[0] })
    } catch {
      sendJson(500, { error: 'dialog_failed' })
    } finally {
      busy = false
    }
  })

  server.requestTimeout = TIMINGS.pickerRequestTimeoutMs
  server.headersTimeout = TIMINGS.pickerHeadersTimeoutMs

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  if (!addr || typeof addr !== 'object') {
    server.close()
    throw new Error('无法启动桌面目录选择器服务。')
  }

  return {
    server,
    token,
    url: `http://127.0.0.1:${addr.port}/pick-directory`,
    close() {
      try {
        server.closeAllConnections?.()
        server.close()
      } catch {
        /* ignore */
      }
    },
  }
}
