import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react'
import type { BatchReport, BatchRequest, BatchSummary } from '../../../shared/batch'
import { labels } from '../../../shared/library'
import { previewUrl } from '../../browser-library'
import { live } from '../../sync'
import { useAssistantRows } from '../../use-assistant-rows'
import { CheckboxLabel, useConfirm } from '../ui'
import { batchMessage, isCurrentBatch, type BatchControls } from './types'

const pageSize = 12
type Report = BatchReport & { changedIds?: string[] }

export function BatchReport({
  job,
  snapshot,
  open,
  busy,
  pending,
  onSelect,
  approve,
  submit,
  onMutated,
}: BatchControls & { job: BatchSummary }) {
  const [report, setReport] = useState<Report>()
  const [error, setError] = useState('')
  const [version, refresh] = useState(0)
  const [saving, setSaving] = useState(false)
  const [expired, setExpired] = useState(false)
  const [focused, focus] = useState(false)
  const [page, setPage] = useState(0)
  const { confirm, confirmSheet } = useConfirm()
  const heading = useRef<HTMLDivElement>(null)
  const { id, job: key } = job
  const stale = !isCurrentBatch(job, snapshot)
  const changeMap = useMemo(
    () => new Map(report?.changes.map((c) => [c.path, c.patch])),
    [report],
  )
  useEffect(() => {
    if (!open) return
    const request: BatchRequest = { op: 'report', id, job: key }
    let active = true
    const timer = setTimeout(() => {
      live<Report>('batch', { request })
        .then((data) => {
          if (!active) return
          setReport(data)
          setError('')
          setExpired(false)
        })
        .catch((e) => {
          if (active) setError(batchMessage(e))
        })
    }, 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [id, key, version, open])
  const expires = report?.proposal?.expires
  useEffect(() => {
    if (!expires) return
    const timeout = setTimeout(
      () => setExpired(true),
      Math.max(0, expires - Date.now()),
    )
    return () => clearTimeout(timeout)
  }, [expires])
  function reload() {
    setError('')
    setReport(undefined)
    refresh((v) => v + 1)
  }
  const filter = job.mode === 'filter'
  const matches = useMemo(
    () => report?.rows.filter((row) => row.match) ?? [],
    [report],
  )
  const canFocus = filter
    ? matches.length > 0
    : !stale && !!report?.changes.length
  const visible = useMemo(() => {
    if (!report) return []
    if (!focused || !canFocus) return report.rows
    if (filter) return matches
    const ids = new Set(
      report.changedIds ??
        snapshot.meta.samples
          .filter((s) => changeMap.has(s.path))
          .map((s) => s.sample_id),
    )
    return report.rows.filter((row) => ids.has(row.sampleId))
  }, [
    report,
    focused,
    canFocus,
    filter,
    matches,
    changeMap,
    snapshot.meta.samples,
  ])
  const pages = Math.ceil(visible.length / pageSize)
  const safePage = pages > 0 ? Math.min(page, pages - 1) : 0
  const start = safePage * pageSize
  const rows = visible.slice(start, start + pageSize)
  const details = useAssistantRows(
    snapshot,
    open && !stale && snapshot.page && rows.length
      ? { ids: rows.map((row) => row.sampleId) }
      : undefined,
  )
  const samples = useMemo(
    () =>
      new Map(
        (details.data?.samples ?? snapshot.meta.samples).map((s) => [
          s.sample_id,
          s,
        ]),
      ),
    [details.data?.samples, snapshot.meta.samples],
  )
  const urls = useMemo(
    () =>
      new Map(
        (details.data?.inventory ?? snapshot.inventory).map((s) => [
          s.path,
          s.url,
        ]),
      ),
    [details.data?.inventory, snapshot.inventory],
  )
  if (!report)
    return error ? (
      <>
        <small role="alert">{error}</small>
        <button className="btn" onClick={reload}>
          <RefreshCw /> 重新读取结果
        </button>
      </>
    ) : (
      <small role="status">正在读取分析结果…</small>
    )

  const { changes, applied, proposal } = report
  function go(next: number) {
    setPage(next)
    heading.current?.scrollIntoView({ block: 'start' })
  }
  const disabled =
    busy || pending || saving || details.loading || !!details.error
  return (
    <>
      {applied ? (
        <strong role="status">已保存修改</strong>
      ) : stale ? (
        <small role="alert">
          项目已变化，以下仅供回顾。请新建任务后再筛选或应用。
        </small>
      ) : filter ? (
        matches.length ? (
          <button
            className="btn lit"
            disabled={disabled}
            onClick={() => onSelect(matches.map((r) => r.sampleId))}
          >
            <CheckCheck />
            选中匹配的 {matches.length} 张
          </button>
        ) : (
          <small>没有匹配的样本。</small>
        )
      ) : job.mode !== 'describe' && !changes.length ? (
        <small>无需修改现有标注。</small>
      ) : !proposal ? (
        changes.length > 0 && (
          <small role="alert">当前提案无法应用，请核对项目后新建任务。</small>
        )
      ) : (
        <div className="batch-approval">
          {expired ? (
            <button className="btn" disabled={disabled} onClick={reload}>
              <RefreshCw /> 提案已过期，重新核对
            </button>
          ) : (
            <>
              <small>
                核对下方差异后可一次应用全部修改。提案有效至{' '}
                {new Date(proposal.expires).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
                。
              </small>
              <div className="actions">
                <button
                  className="btn"
                  disabled={disabled}
                  onClick={async () => {
                    const ok = await confirm({
                      title: '放弃本次结果',
                      message: '放弃本次结果和提案？本地缓存会保留。',
                      confirmLabel: '放弃',
                      danger: true,
                    })
                    if (ok) submit({ op: 'discard', id, job: key })
                  }}
                >
                  放弃
                </button>
                <button
                  className="btn primary"
                  disabled={disabled}
                  onClick={async () => {
                    setSaving(true)
                    try {
                      if (await approve(proposal, changes)) {
                        setReport({ ...report, applied: true })
                        setError('')
                        onMutated?.()
                      } else setError('未确认写入，请重新载入核对项目。')
                    } catch (e) {
                      setError(batchMessage(e))
                    } finally {
                      setSaving(false)
                    }
                  }}
                >
                  {saving ? '正在应用…' : '确认应用 (' + changes.length + ')'}
                </button>
              </div>
            </>
          )}
          {error && <small role="alert">{error}</small>}
        </div>
      )}
      <div className="actions batch-results" ref={heading}>
        <strong>逐图结果 · {visible.length}</strong>
        {canFocus && (
          <CheckboxLabel
            checked={focused}
            onChange={(e) => {
              focus(e.target.checked)
              setPage(0)
            }}
          >
            仅看{filter ? '匹配' : '变更'}
          </CheckboxLabel>
        )}
      </div>
      {details.loading ? (
        <small role="status">正在读取样本…</small>
      ) : details.error ? (
        <small role="alert">
          {details.error}{' '}
          <button className="btn" onClick={details.retry}>
            重试
          </button>
        </small>
      ) : (
        rows.map((row, i) => {
          const sample = samples.get(row.sampleId)
          const url = !stale && sample && urls.get(sample.path)
          const patch = sample && !stale ? changeMap.get(sample.path) : undefined
          const skippedNoParent =
            job.mode === 'subcategory' &&
            !patch &&
            row.subcategory !== undefined &&
            sample &&
            !sample.category
          const value = row.decision
            ? labels[row.decision]
            : (row.category ?? row.subcategory ?? row.note)
          const before =
            sample &&
            (row.decision
              ? labels[sample.decision]
              : row.category
                ? sample.category || '未分类'
                : row.subcategory
                  ? sample.subcategory || '未设二级分类'
                  : sample.note || '无备注')
          return (
            <div key={row.sampleId} className="batch-row change-set">
              <div className="match">
                {url && (
                  <img
                    alt=""
                    src={previewUrl(url)}
                    width="46"
                    height="46"
                    loading="lazy"
                  />
                )}
                <div>
                  <strong>
                    {start + i + 1}.{' '}
                    <bdi>{sample?.title || sample?.path || row.sampleId}</bdi>
                  </strong>
                  {sample && (
                    <small>
                      <bdi>{sample.path}</bdi>
                    </small>
                  )}
                </div>
              </div>
              <p dir="auto">{row.description}</p>
              {filter && (
                <small className={row.match ? 'batch-hit' : ''}>
                  {row.match ? '符合要求' : '不匹配'}
                </small>
              )}
              {value &&
                (patch ? (
                  <>
                    <div className="delta">
                      <span>{before}</span>
                      <ArrowRight size={14} />
                      <b>{value}</b>
                    </div>
                    {patch.subcategory === '' && sample?.subcategory && (
                      <small dir="auto">
                        二级分类：{sample.subcategory} → 已清空
                      </small>
                    )}
                  </>
                ) : skippedNoParent ? (
                  <small dir="auto">已跳过（缺少一级分类） · {value}</small>
                ) : (
                  <small dir="auto">
                    {stale ? '建议' : '保持'} · {value}
                  </small>
                ))}
            </div>
          )
        })
      )}
      {pages > 1 && (
        <div className="actions batch-pager">
          <button
            className="btn"
            disabled={!safePage}
            onClick={() => go(safePage - 1)}
            aria-label="上一页"
          >
            <ChevronLeft />
          </button>
          {safePage + 1} / {pages}
          <button
            className="btn"
            disabled={safePage + 1 >= pages}
            onClick={() => go(safePage + 1)}
            aria-label="下一页"
          >
            <ChevronRight />
          </button>
        </div>
      )}
      {confirmSheet}
    </>
  )
}
