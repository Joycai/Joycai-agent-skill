import { useRef, useState } from 'react'
import { live, uploadAttachment, type Snapshot } from '../sync'
import { visionLimit, type AttachmentRef } from '../../shared/agent'
import { ALLOWED_IMAGE_TYPES } from '../components/assistant/types'

export function useAssistantAttachments({
  snapshot,
  thread,
  media,
  running,
  busy,
}: {
  snapshot: Snapshot | null
  thread: { current: string }
  media: boolean
  running: boolean
  busy: boolean
}) {
  const [attachments, setAttachments] = useState<AttachmentRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const pendingCountRef = useRef(0)
  const uploadAbortRef = useRef<AbortController | null>(null)

  async function addFiles(files: FileList | File[]) {
    if (!snapshot?.initialized || media || running || busy) return
    const valid = Array.from(files).filter((f) =>
      ALLOWED_IMAGE_TYPES.has(f.type),
    )
    if (!valid.length) {
      setUploadError('仅支持 PNG、JPEG、WebP 或 GIF 图片。')
      return
    }
    const remaining = visionLimit - (attachments.length + pendingCountRef.current)
    if (remaining <= 0) {
      setUploadError(`最多添加 ${visionLimit} 张附件图片。`)
      return
    }
    setUploadError(
      valid.length > remaining
        ? `最多添加 ${visionLimit} 张附件图片，已忽略多余文件。`
        : '',
    )
    const toUpload = valid.slice(0, remaining)
    thread.current ||= crypto.randomUUID()
    const controller = new AbortController()
    uploadAbortRef.current = controller
    pendingCountRef.current += toUpload.length
    setUploading(true)
    try {
      for (const file of toUpload) {
        if (controller.signal.aborted) break
        const ref = await uploadAttachment(
          snapshot.id,
          thread.current,
          file,
          controller.signal,
        )
        if (controller.signal.aborted) break
        setAttachments((prev) => [...prev, ref])
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setUploadError(e instanceof Error ? e.message : '图片上传失败。')
      }
    } finally {
      pendingCountRef.current = Math.max(
        0,
        pendingCountRef.current - toUpload.length,
      )
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null
      if (pendingCountRef.current === 0) setUploading(false)
    }
  }

  function removeAttachment(uploadId: string) {
    setAttachments((prev) => prev.filter((a) => a.uploadId !== uploadId))
    if (snapshot?.id && thread.current)
      void live('discardUpload', {
        uploadId,
        project: snapshot.id,
        thread: thread.current,
      }).catch(() => null)
  }

  function handlePaste(e: React.ClipboardEvent) {
    if (!snapshot?.initialized || media) return
    const items = e.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length) {
      e.preventDefault()
      void addFiles(files)
    }
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (!snapshot?.initialized || media) return
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault()
      if (!dragging) setDragging(true)
    }
  }

  function handleDragLeave(e: React.DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragging(false)
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    if (!snapshot?.initialized || media) return
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer?.files?.length) {
      void addFiles(e.dataTransfer.files)
    }
  }

  function clearAttachments() {
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    if (snapshot?.id && thread.current) {
      for (const a of attachments) {
        void live('discardUpload', {
          uploadId: a.uploadId,
          project: snapshot.id,
          thread: thread.current,
        }).catch(() => null)
      }
    }
    setAttachments([])
    setUploadError('')
    setUploading(false)
    setDragging(false)
  }

  function resetAttachments() {
    setAttachments([])
    setUploadError('')
  }

  return {
    attachments,
    uploading,
    uploadError,
    dragging,
    fileInput,
    addFiles,
    removeAttachment,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    clearAttachments,
    resetAttachments,
  }
}
