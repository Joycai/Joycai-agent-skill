import { SyncError } from './errors.ts'

/**
 * Read a Fetch Response body with a strict byte ceiling and cooperative
 * AbortSignal cancellation so hung upstream streams release sockets promptly.
 */
export async function readBoundedBytes(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
  overflowMessage: string,
): Promise<Buffer> {
  if (!res.body) {
    signal.throwIfAborted()
    const ab = await res.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new SyncError(overflowMessage)
    }
    return Buffer.from(ab)
  }
  const reader = res.body.getReader()
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  if (signal.aborted) {
    onAbort()
    signal.throwIfAborted()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new SyncError(overflowMessage)
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    try {
      reader.releaseLock()
    } catch {
      // ignore releaseLock race
    }
  }
  return Buffer.concat(chunks)
}
