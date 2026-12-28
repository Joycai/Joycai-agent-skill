import { randomUUID } from 'node:crypto'
import { SyncError } from './sync-error.ts'

export const MAX_TOTAL_BYTES = 96 * 1024 * 1024
export const UPLOAD_TTL_MS = 15 * 60 * 1000
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024

export type StoredUpload = {
  uploadId: string
  project: string
  thread: string
  name: string
  sha256: string
  mime: string
  width: number
  height: number
  bytes: number
  expires: number
  buffer: Buffer
}

type UploadEntry = StoredUpload & { timer: NodeJS.Timeout }

const runtime = globalThis as typeof globalThis & {
  framebaseUploads?: Map<string, UploadEntry>
}
const uploads = (runtime.framebaseUploads ??= new Map<string, UploadEntry>())

function pruneExpired(now = Date.now()) {
  for (const [id, entry] of uploads) {
    if (entry.expires <= now) {
      clearTimeout(entry.timer)
      uploads.delete(id)
    }
  }
}

function totalBytes() {
  let sum = 0
  for (const entry of uploads.values()) sum += entry.bytes
  return sum
}

export function storeUpload(input: {
  project: string
  thread: string
  name?: string
  buffer: Buffer
  mime: string
  width: number
  height: number
  sha256: string
}): Omit<StoredUpload, 'buffer'> {
  const bytes = input.buffer.length
  if (bytes < 1 || bytes > MAX_UPLOAD_BYTES)
    throw new SyncError('上传图片大小须在 1 字节至 32 MiB 之间。', 413)
  const now = Date.now()
  pruneExpired(now)
  if (totalBytes() + bytes > MAX_TOTAL_BYTES)
    throw new SyncError('暂存上传空间已满，请先发送或移除旧图片。', 413)
  const uploadId = randomUUID()
  const expires = now + UPLOAD_TTL_MS
  const timer = setTimeout(() => discardUpload(uploadId), UPLOAD_TTL_MS)
  timer.unref()
  const entry: UploadEntry = {
    uploadId,
    project: input.project,
    thread: input.thread,
    name: input.name?.trim() || 'upload',
    sha256: input.sha256,
    mime: input.mime,
    width: input.width,
    height: input.height,
    bytes,
    expires,
    buffer: input.buffer,
    timer,
  }
  uploads.set(uploadId, entry)
  const { buffer: _buffer, timer: _timer, ...meta } = entry
  return meta
}

export function getUpload(
  project: string,
  thread: string,
  uploadId: string,
  sha256: string,
): StoredUpload {
  const entry = uploads.get(uploadId)
  if (!entry || entry.expires <= Date.now()) {
    if (entry) discardUpload(uploadId)
    throw new SyncError('上传的图片已失效，请重新粘贴或拖入。', 404)
  }
  if (
    entry.project !== project ||
    entry.thread !== thread ||
    entry.sha256 !== sha256
  )
    throw new SyncError('上传的图片已失效，请重新粘贴或拖入。', 404)
  const { timer: _timer, ...stored } = entry
  return stored
}

export function discardUpload(
  uploadId: string,
  owner?: { project: string; thread: string },
) {
  const entry = uploads.get(uploadId)
  if (!entry) return false
  if (
    owner &&
    (entry.project !== owner.project || entry.thread !== owner.thread)
  )
    return false
  clearTimeout(entry.timer)
  uploads.delete(uploadId)
  return true
}

export function discardThreadUploads(project: string, thread: string) {
  for (const [id, entry] of uploads) {
    if (entry.project === project && entry.thread === thread) {
      clearTimeout(entry.timer)
      uploads.delete(id)
    }
  }
}
