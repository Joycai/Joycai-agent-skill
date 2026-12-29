import { useEffect, useRef, useState } from 'react'
import { live, uploadAttachment, type Snapshot } from '../sync'
import { visionLimit, type AttachmentRef } from '../../shared/agent'
import { ALLOWED_IMAGE_TYPES } from '../components/assistant/types'

export function useAssistantAttachments({
  snapshot,
  thread,
  media,
  enabled = true,
  running,
  busy,
}: {
  snapshot: Snapshot | null
  thread: { current: string }
  media: boolean
  enabled?: boolean
  running: boolean
  busy: boolean
}) {
  const [attachments, setAttachments] = useState<AttachmentRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const pendingCountRef = useRef(0)
  const controllersRef = useRef<Set<AbortController>>(new Set())
  const epochRef = useRef(0)
  const canAccept = Boolean(snapshot?.initialized && !media && enabled)

  useEffect(() => {
    return () => {
      epochRef.current++
      for (const c of controllersRef.current) c.abort('unmount')
      controllersRef.current.clear()
    }
  }, [])

  async function addFiles(files: FileList | File[]) {
    if (!canAccept || running || busy || !snapshot) return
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
    const batchProjectId = snapshot.id
    thread.current ||= crypto.randomUUID()
    const batchThreadId = thread.current
    const batchEpoch = epochRef.current
    const controller = new AbortController()
    controllersRef.current.add(controller)
    pendingCountRef.current += toUpload.length
    setUploading(true)
    try {
      for (const file of toUpload) {
        if (controller.signal.aborted || epochRef.current !== batchEpoch) break
        const ref = await uploadAttachment(
          batchProjectId,
          batchThreadId,
          file,
          controller.signal,
        )
        if (controller.signal.aborted || epochRef.current !== batchEpoch) {
          void live('discardUpload', {
            uploadId: ref.uploadId,
            project: batchProjectId,
            thread: batchThreadId,
          }).catch(() => null)
          break
        }
        setAttachments((prev) => [...prev, ref])
      }
    } catch (e) {
      if (!controller.signal.aborted && epochRef.current === batchEpoch) {
        setUploadError(e instanceof Error ? e.message : '图片上传失败。')
      }
    } finally {
      controllersRef.current.delete(controller)
      pendingCountRef.current = Math.max(
        0,
        pendingCountRef.current - toUpload.length,
      )
      if (epochRef.current === batchEpoch && pendingCountRef.current === 0) {
        setUploading(false)
      }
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
    if (!canAccept) return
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
    if (!canAccept) return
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
    if (!canAccept) return
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer?.files?.length) {
      void addFiles(e.dataTransfer.files)
    }
  }

  function clearAttachments() {
    epochRef.current++
    for (const c of controllersRef.current) c.abort('clear')
    controllersRef.current.clear()
    pendingCountRef.current = 0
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
