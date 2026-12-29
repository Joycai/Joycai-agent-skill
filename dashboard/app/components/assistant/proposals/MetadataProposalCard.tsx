import { useState } from 'react'
import { ArrowLeftRight, ArrowRight, Trash2, Upload } from 'lucide-react'
import { labels, type Sample } from '../../../../shared/library'
import { previewUrl } from '../../../browser-library'
import type { Snapshot } from '../../../sync'
import { useAssistantRows } from '../../../use-assistant-rows'
import type { Turn } from '../types'

export function MetadataDeltas({
  turn,
  snapshot,
}: {
  turn: Turn
  snapshot: Snapshot | null
}) {
  const [page, setPage] = useState(0)
  const size = 20
  const changes = turn.changes.slice(page * size, (page + 1) * size)
  const paths = changes.map((c) => c.path).filter((p) => !turn.previous.has(p))
  const details = useAssistantRows(
    snapshot,
    paths.length && snapshot?.fingerprint === turn.fingerprint
      ? { paths }
      : undefined,
  )
  const pages = Math.ceil(turn.changes.length / size)
  return (
    <>
      {pages > 1 && (
        <div className="actions">
          <button
            className="btn"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </button>
          {page + 1} / {pages}
          <button
            className="btn"
            disabled={page + 1 === pages}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
      {details.loading ? (
        <small role="status">正在读取差异…</small>
      ) : details.error ? (
        <small role="alert">
          {details.error}{' '}
          <button className="retry" onClick={details.retry}>
            重试
          </button>
        </small>
      ) : (
        changes.map(({ path, patch }) => {
          const old =
            turn.previous.get(path) ??
            details.data?.samples.find((s) => s.path === path)
          return (
            <div className="change-set" key={path}>
              {old && <strong>{old.title}</strong>}
              <small>{path}</small>
              {(['category', 'subcategory', 'decision', 'note'] as const).map(
                (field) => {
                  const value = patch[field]
                  if (value === undefined) return null
                  const display = (s: string) =>
                    field === 'decision'
                      ? labels[s as Sample['decision']]
                      : s ||
                        (field === 'category'
                          ? '未分类'
                          : field === 'subcategory'
                            ? '无二级分类'
                            : '无备注')
                  return (
                    <div key={field} className="delta">
                      <small>
                        {
                          {
                            category: '分类',
                            subcategory: '二级分类',
                            decision: '采用',
                            note: '备注',
                          }[field]
                        }
                      </small>
                      {old && (
                        <>
                          <span>{display(old[field] ?? '')}</span>
                          <ArrowRight size={13} />
                        </>
                      )}
                      <b>{display(value)}</b>
                    </div>
                  )
                },
              )}
            </div>
          )
        })
      )}
    </>
  )
}

export function ImportProposalCards({ turn }: { turn: Turn }) {
  if (!turn.imports?.length) return null
  return (
    <>
      {turn.imports.map((imp) => {
        const thumb = turn.attachments?.find(
          (a) => a.uploadId === imp.uploadId,
        )?.url
        return (
          <div className="import-card" key={imp.uploadId}>
            <div className="import-card-head">
              <Upload size={13} />
              <span>导入新样本</span>
            </div>
            <div className="import-card-body">
              {thumb && (
                <img src={thumb} alt={imp.title || imp.filename} />
              )}
              <div className="import-card-meta">
                <strong>
                  {imp.directory}/{imp.filename}
                </strong>
                {imp.title && <small>标题：{imp.title}</small>}
                {imp.category && (
                  <small>
                    分类：{imp.category}
                    {imp.subcategory ? ' / ' + imp.subcategory : ''}
                  </small>
                )}
                {imp.decision && <small>状态：{labels[imp.decision]}</small>}
                {imp.note && <small>备注：{imp.note}</small>}
              </div>
            </div>
          </div>
        )
      })}
    </>
  )
}

export function ReplaceProposalCards({
  turn,
  snapshot,
}: {
  turn: Turn
  snapshot: Snapshot | null
}) {
  if (!turn.replacements?.length) return null
  return (
    <>
      {turn.replacements.map((rep) => {
        const oldUrl =
          turn.urls?.get(rep.targetPath) ??
          snapshot?.inventory.find((item) => item.path === rep.targetPath)?.url
        const newUrl = turn.attachments?.find(
          (a) => a.uploadId === rep.uploadId,
        )?.url
        return (
          <div
            className="replace-card"
            key={rep.targetPath + ':' + rep.uploadId}
          >
            <div className="replace-card-head">
              <ArrowLeftRight size={13} />
              <span>替换样本图片</span>
            </div>
            <div className="replace-compare">
              <div className="replace-pane">
                <small>原图</small>
                {oldUrl ? (
                  <img src={previewUrl(oldUrl)} alt="原图" />
                ) : (
                  <div className="replace-missing">无预览</div>
                )}
              </div>
              <div className="replace-pane">
                <small>新图</small>
                {newUrl ? (
                  <img src={newUrl} alt="新图" />
                ) : (
                  <div className="replace-missing">无预览</div>
                )}
              </div>
            </div>
            <div className="replace-meta">
              <strong>{rep.targetPath}</strong>
              <small>原因：{rep.reason}</small>
              {(rep.category !== undefined || rep.subcategory !== undefined) && (
                <small>
                  分类：{rep.category ?? '保持原分类'}
                  {rep.subcategory !== undefined
                    ? ' / ' + (rep.subcategory || '清空二级分类')
                    : ''}
                </small>
              )}
              {rep.decision && <small>状态：{labels[rep.decision]}</small>}
              {rep.note !== undefined && (
                <small>备注：{rep.note ? rep.note : '（清空备注）'}</small>
              )}
            </div>
            <small className="replace-warn">
              原图将备份至 .studio/backups/replaced/ ，并记录到
              .studio/replace-audit.json。
            </small>
          </div>
        )
      })}
    </>
  )
}

export function DeleteProposalCard({ turn }: { turn: Turn }) {
  const delCount = turn.deletions?.length ?? 0
  if (!delCount) return null
  return (
    <div className="proposal-deletions">
      <strong>
        <Trash2 size={13} /> 拟永久删除（{delCount} 张）
      </strong>
      <ul>
        {turn.deletions!.map((d) => {
          const old = turn.previous.get(d.path)
          return (
            <li key={d.path}>
              <b>{old?.title || d.path}</b>
              <small>{d.path}</small>
              <small>原因：{d.reason}</small>
            </li>
          )
        })}
      </ul>
      <small className="delete-warn">
        将删除磁盘上的原图文件，不可通过撤销恢复；操作记录写入
        .studio/delete-audit.json。
      </small>
    </div>
  )
}
