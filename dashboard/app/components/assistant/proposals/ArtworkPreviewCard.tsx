import { useState } from 'react'
import { engines, type Artwork, type Proposal } from '../../../../shared/agent'

export function ArtworkPreviewCard({
  artwork,
  proposal,
  ready,
}: {
  ready: () => void
  artwork: Artwork
  proposal: Proposal
}) {
  const [error, setError] = useState(false)
  const url =
    '/api/agent?' +
    new URLSearchParams({
      project: proposal.id,
      artwork: proposal.runId,
      thread: proposal.thread,
      digest: proposal.digest,
    })
  return (
    <div className="art-preview">
      {error ? (
        <small role="alert">预览不可用，请重新生成。</small>
      ) : (
        <>
          <a href={url} target="_blank" rel="noreferrer" title="查看大图">
            <img
              alt={artwork.mode === 'edit' ? '修改版预览' : '生成图片预览'}
              src={url}
              width={artwork.width}
              height={artwork.height}
              onLoad={ready}
              onError={() => setError(true)}
            />
          </a>
          <div className="actions">
            <small>
              {artwork.modelLabel ||
                (artwork.engine === 'remote'
                  ? '远程生图'
                  : engines[artwork.engine])}{' '}
              · {artwork.width} × {artwork.height} ·{' '}
              {Math.ceil(artwork.bytes / 1024)} KB
            </small>
            <span className="grow" />
            <a href={url} download={'framebase-' + proposal.runId + '.png'}>
              下载 PNG
            </a>
          </div>
          <small>
            加入后将保存图片和本次指令，静态页面也会展示。新样本初始为待审核，原图保留。
          </small>
        </>
      )}
    </div>
  )
}
