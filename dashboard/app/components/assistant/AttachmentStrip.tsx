import { X } from 'lucide-react'
import type { AttachmentRef } from '../../../shared/agent'

export function AttachmentStrip({
  attachments,
  uploading,
  uploadError,
  running,
  onRemove,
}: {
  attachments: AttachmentRef[]
  uploading: boolean
  uploadError: string
  running: boolean
  onRemove: (uploadId: string) => void
}) {
  if (!attachments.length && !uploading && !uploadError) return null
  return (
    <div className="attachment-strip">
      {attachments.map((a) => (
        <div className="attachment-chip" key={a.uploadId}>
          {a.url && <img src={a.url} alt={a.name || '附件'} />}
          <span title={a.name}>{a.name || '图片'}</span>
          <button
            type="button"
            className="attachment-remove"
            aria-label={`移除附件 ${a.name || '图片'}`}
            disabled={running}
            onClick={() => onRemove(a.uploadId)}
          >
            <X size={10} />
          </button>
        </div>
      ))}
      {uploading && <small role="status">正在上传…</small>}
      {uploadError && (
        <small className="dock-warn" role="alert">
          {uploadError}
        </small>
      )}
    </div>
  )
}
