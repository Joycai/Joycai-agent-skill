import {
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { LIMITS } from './config.mjs'

export function createLogTail(maxChars = LIMITS.maxLogTailChars) {
  let buffer = ''
  return {
    append(chunk) {
      buffer = (buffer + String(chunk)).slice(-maxChars)
    },
    get() {
      return buffer
    },
    clear() {
      buffer = ''
    },
  }
}

export function rotateLogIfNeeded(logFile, maxBytes = LIMITS.maxLogFileBytes) {
  try {
    if (!existsSync(logFile)) return false
    const size = statSync(logFile).size
    if (size < maxBytes) return false
    const backup = `${logFile}.1`
    renameSync(logFile, backup)
    return true
  } catch {
    return false
  }
}

export function createAsyncLogWriter(logDir, maxBytes = LIMITS.maxLogFileBytes) {
  mkdirSync(logDir, { recursive: true })
  const logFile = join(logDir, 'server.log')
  rotateLogIfNeeded(logFile, maxBytes)
  const stream = createWriteStream(logFile, { flags: 'a', mode: 0o600 })
  stream.on('error', () => {
    /* ignore async log stream failure */
  })
  return {
    logFile,
    write(chunk) {
      try {
        if (!stream.destroyed && !stream.writableEnded) stream.write(chunk)
      } catch {
        /* ignore */
      }
    },
    close() {
      try {
        if (!stream.destroyed && !stream.writableEnded) stream.end()
      } catch {
        /* ignore */
      }
    },
  }
}
