import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Images,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings2,
} from 'lucide-react'
import { visionEdge, visionLimit, type Proposal } from '../shared/agent'
import { batchLimit, type BatchMode, type BatchReport, type BatchRequest, type BatchSummary, type BatchTarget } from '../shared/batch'
import { labels, type Change, type Sample } from '../shared/library'
import { previewUrl } from './browser-library'
import type { ProviderState } from '../shared/providers'
import { resolveProtocolEndpoint } from '../shared/model-presets'
import { live, type Snapshot } from './sync'
import type { CatalogScope } from '../shared/catalog'
import { useAssistantRows } from './use-assistant-rows'
import './batch.css'

type Props = {
  open: boolean
  snapshot: Snapshot
  providers: ProviderState | null
  modelId?: string
  scope: Sample[]
  catalog?: CatalogScope
  selected: boolean
  settings: () => void
  busy: boolean
  approve: (key: Proposal, changes: Change[]) => Promise<boolean>
  onSelect: (ids: string[]) => void
}
const modes = {
  category: ['建议分类', '按主体归入人物、风景、动物或静物。'],
  subcategory: [
    '建议二级分类',
    '按人物、服装款式、姿态或场景等视觉特征给出简短二级分类。',
  ],
  filter: ['筛选图片', '找出逆光拍摄、人物轮廓清晰的画面。'],
  decision: [
    '建议采用状态',
    '建议采用主体清晰、构图完整的图片，其余保留待审核。',
  ],
  note: ['拟写备注', '用一句话概括主体与场景，作为新备注。'],
  describe: ['仅描述画面', '描述画面的构图、色调、光线和背景细节。'],
} satisfies Record<BatchMode, string[]>
const states = {
  running: '分析中',
  pausing: '本批结束后暂停',
  paused: '已暂停',
  failed: '分析中断',
  completed: '已完成',
  discarded: '已放弃',
}
const message = (e: unknown) =>
  e instanceof Error ? e.message : '无法读取任务，请重试。'
function current(job: BatchSummary, snapshot: Snapshot) {
  return (
    job.id === snapshot.id &&
    job.fingerprint === snapshot.fingerprint &&
    job.revision === snapshot.meta.revision
  )
}
function routes(providers: ProviderState | null) {
  return (providers?.models ?? []).flatMap((m) => {
    const provider = providers?.providers.find((p) => p.id === m.providerId)
    const effectiveVision =
      m.visionVerifiedAt ?? (m.supportsVision ? m.verifiedAt : null)
    if (!provider || !m.verifiedAt || !effectiveVision) return []
    const target: BatchTarget = {
      modelId: m.id,
      endpoint: resolveProtocolEndpoint(provider, m.protocol, m.model),
      model: m.model,
      verifiedAt: m.verifiedAt,
      visionVerifiedAt: effectiveVision,
    }
    return [{ name: provider.name + ' / ' + m.name, target }]
  })
}
type Controls = Props & {
  pending: boolean
  submit: (request: BatchRequest) => void
}
function Consent({
  count,
  checked,
  change,
  resume,
}: {
  count: number
  checked: boolean
  change: (checked: boolean) => void
  resume?: boolean
}) {
  return (
    <div className="batch-consent">
      <label>
        <input
          type="checkbox"
          aria-label={resume ? '允许继续发送缩略图' : '允许发送本次缩略图'}
          aria-describedby="batch-privacy"
          checked={checked}
          onChange={(e) => change(e.target.checked)}
        />
        允许{resume ? '继续' : '本次'}发送最多 {count} 张缩略图
      </label>
      <small id="batch-privacy">
        仅发送要求、编号和去除元数据的 JPEG（长边 ≤ {visionEdge}{' '}
        px）。图中文字可见，可能产生费用。
        {resume && '中断前未保存的批次可能重复计费。'}
      </small>
    </div>
  )
}
function BatchSize({
  value,
  onChange,
}: {
  value: number
  onChange: (size: number) => void
}) {
  return (
    <label>
      每批张数
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {Array.from({ length: visionLimit }, (_, i) => (
          <option key={i} value={i + 1}>
            {i + 1} 张
          </option>
        ))}
      </select>
    </label>
  )
}
function Setup({
  scope,
  catalog,
  selected,
  snapshot,
  modelId,
  providers,
  open,
  settings,
  busy,
  pending,
  submit,
}: Controls) {
  const [choice, setChoice] = useState(modelId)
  const [mode, setMode] = useState<BatchMode>('category')
  const [batchSize, setBatchSize] = useState(4)
  const [query, setQuery] = useState(modes.category[1])
  const [consent, setConsent] = useState('')
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const available = routes(providers)
  const target =
    available.find((r) => r.target.modelId === choice)?.target ??
    available[0]?.target
  const ids = catalog ? [] : scope.map((s) => s.sample_id!)
  const disclosure = JSON.stringify([
    target,
    snapshot.id,
    snapshot.fingerprint,
    snapshot.meta.revision,
    selected,
    catalog ?? ids,
    mode,
    query,
    batchSize,
  ])
  useEffect(() => {
    setConsent('')
    setError('')
    setResolving(false)
    return () => {
      active.current?.abort()
    }
  }, [disclosure, open])
  const count = catalog?.count ?? ids.length
  const valid = count > 0 && count <= batchLimit && ids.every(Boolean)
  async function start(target: BatchTarget) {
    if (
      !valid ||
      !open ||
      busy ||
      pending ||
      resolving ||
      consent !== disclosure
    )
      return
    setConsent('')
    setError('')
    const controller = new AbortController()
    active.current = controller
    setResolving(true)
    try {
      // Resolve the frozen query only after the user authorizes a batch. Do
      // not send a task if the project, selection or model changes meanwhile.
      const refs = catalog
        ? await live<{ path: string; sample_id: string }[]>(
            'refs',
            {
              id: snapshot.id,
              known: snapshot.fingerprint,
              ...catalog,
            },
            controller.signal,
          )
        : null
      controller.signal.throwIfAborted()
      const samples = refs ? refs.map((r) => r.sample_id) : ids
      if (
        samples.length !== count ||
        !samples.every(Boolean) ||
        new Set(samples).size !== count
      )
        throw Error('任务范围已变化，请重新同步后再试。')
      submit({
        op: 'start',
        id: snapshot.id,
        ...target,
        sendImages: true,
        revision: snapshot.meta.revision,
        fingerprint: snapshot.fingerprint,
        scope: samples,
        query: query.trim(),
        mode,
        batchSize,
        ...(mode === 'subcategory' &&
          snapshot.query?.category && {
            parentCategory: snapshot.query.category,
          }),
      })
    } catch (e) {
      if (!controller.signal.aborted) setError(message(e))
    } finally {
      if (!controller.signal.aborted) setResolving(false)
    }
  }
  return (
    <div className="batch-stack">
      <div className="batch-scope">
        <Images size={18} />
        <strong>
          {selected ? '已选样本' : '当前视图'} · {count} 张
        </strong>
        {valid && <small>最多 {Math.ceil(count / batchSize)} 批</small>}
      </div>
      {!valid && (
        <small role="alert">请选择 1 至 {batchLimit} 张已同步样本。</small>
      )}
      {!target ? (
        <>
          <p>批量分析需要同时通过工具和视觉检测的模型。</p>
          <button className="btn lit" onClick={settings}>
            <Settings2 /> 配置与检测模型
          </button>
        </>
      ) : (
        <fieldset disabled={pending || resolving} className="batch-stack">
          <label>
            视觉模型
            <select
              value={target.modelId}
              onChange={(e) => setChoice(e.target.value)}
            >
              {available.map(({ target, name }) => (
                <option key={target.modelId} value={target.modelId}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <small className="batch-endpoint">
            发送至 <bdi>{target.endpoint}</bdi> · <bdi>{target.model}</bdi>
          </small>
          <div className="batch-options">
            <label>
              任务类型
              <select
                value={mode}
                onChange={(e) => {
                  const value = e.target.value as BatchMode
                  if (query === modes[mode][1] || !query.trim())
                    setQuery(modes[value][1])
                  setMode(value)
                }}
              >
                {Object.entries(modes).map(([key, [title]]) => (
                  <option key={key} value={key}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            <BatchSize value={batchSize} onChange={setBatchSize} />
          </div>
          <label>
            整理要求
            <textarea
              rows={3}
              maxLength={2000}
              placeholder={modes[mode][1]}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {(mode === 'category' || mode === 'subcategory') && (
            <small>
              将自动附带项目已有分类作为优先参考，避免重复创建同义分类。
            </small>
          )}
          <small>
            每张图独立判断。结果缓存在本机
            SQLite。同一项目、模型配置和任务要求下，内容相同的图片可复用结果。关闭面板后仍会处理，修改需确认。
          </small>
          {valid && (
            <Consent
              count={count}
              checked={consent === disclosure}
              change={(ok) => setConsent(ok ? disclosure : '')}
            />
          )}
          {error && <small role="alert">{error}</small>}
          <button
            className="btn primary"
            disabled={busy || !valid || !query.trim() || consent !== disclosure}
            onClick={() => void start(target)}
          >
            <Play />{' '}
            {resolving ? '正在核对范围…' : pending ? '正在启动…' : '开始分析'}
          </button>
        </fieldset>
      )}
    </div>
  )
}
function Progress({
  job,
  pending,
  busy,
  snapshot,
  open,
  providers,
  submit,
}: Controls & { job: BatchSummary }) {
  const [consent, setConsent] = useState(false)
  const { id, done, total, state, batchSize } = job
  const [size, setSize] = useState(batchSize)
  useEffect(() => setSize(batchSize), [batchSize])
  const target = routes(providers).find(
    ({ target: t }) =>
      t.modelId === job.modelId &&
      t.endpoint === job.endpoint &&
      t.model === job.model &&
      t.verifiedAt === job.verifiedAt &&
      t.visionVerifiedAt === job.visionVerifiedAt,
  )?.target
  const stale = !current(job, snapshot)
  const stopped = state === 'paused' || state === 'failed'
  useEffect(() => setConsent(false), [open, state, done, !!target, stale, size])
  return (
    <div className="batch-stack">
      <section className="batch-progress">
        <div className="actions" role="status">
          <strong>{states[state]}</strong>
          <span>
            {done} / {total} 张
          </span>
        </div>
        <progress value={done} max={total} aria-label="视觉分析进度" />
        <small>
          缓存命中 {job.cached} 张 · 调用 {job.calls} 次
          {job.tokens ? ' · ' + job.tokens + ' tokens' : ''}
        </small>
      </section>
      <div>
        <strong>
          {modes[job.mode][0]} · 每批 {batchSize} 张
        </strong>
        <p className="batch-query" dir="auto">
          {job.query}
        </p>
        <small>
          接收方 <bdi>{job.endpoint}</bdi> · <bdi>{job.model}</bdi>
        </small>
      </div>
      {state === 'running' && (
        <button
          className="btn"
          disabled={pending}
          onClick={() => submit({ op: 'pause', id, job: job.job })}
        >
          <Pause /> 暂停
        </button>
      )}
      {(state === 'running' || state === 'pausing') && (
        <small>本机服务在后台逐批保存进度。暂停会等待当前批次完成。</small>
      )}
      {job.error && <small role="alert">{job.error}</small>}
      {stopped && (
        <>
          {!providers ? (
            <small>请在设置中载入模型配置后继续。</small>
          ) : stale || !target ? (
            <small role="alert">
              {stale ? '项目已变更' : '模型或检测记录已变化'}
              ，请放弃后新建任务。
            </small>
          ) : (
            <>
              <div className="batch-options">
                <small>
                  按原任务范围续跑，剩余最多 {Math.ceil((total - done) / size)}{' '}
                  批。
                </small>
                <BatchSize
                  value={size}
                  onChange={(value) => {
                    setConsent(false)
                    setSize(value)
                  }}
                />
              </div>
              <Consent
                resume
                checked={consent}
                change={setConsent}
                count={total - done}
              />
              <button
                className="btn primary"
                disabled={!consent || pending || busy}
                onClick={() => {
                  setConsent(false)
                  submit({
                    op: 'resume',
                    batchSize: size,
                    id,
                    job: job.job,
                    ...target,
                    sendImages: true,
                  })
                }}
              >
                <Play /> 继续分析
              </button>
            </>
          )}
          <button
            className="btn"
            disabled={pending}
            onClick={() => {
              if (
                window.confirm(
                  '放弃任务后无法继续，已缓存的分析结果仍保留在本机。',
                )
              )
                submit({ op: 'discard', id, job: job.job })
            }}
          >
            放弃任务
          </button>
        </>
      )}
    </div>
  )
}

const pageSize = 12
type Report = BatchReport & { changedIds?: string[] }
function Results({
  job,
  snapshot,
  open,
  busy,
  pending,
  onSelect,
  approve,
  submit,
}: Controls & { job: BatchSummary }) {
  const [report, setReport] = useState<Report>()
  const [error, setError] = useState('')
  const [version, refresh] = useState(0)
  const [saving, setSaving] = useState(false)
  const [expired, setExpired] = useState(false)
  const [focused, focus] = useState(false)
  const [page, setPage] = useState(0)
  const heading = useRef<HTMLDivElement>(null)
  const { id, job: key } = job
  const stale = !current(job, snapshot)
  const changed = useMemo(
    () => new Set(report?.changes.map((c) => c.path)),
    [report],
  )
  useEffect(() => {
    if (!open || report) return
    const controller = new AbortController()
    const request: BatchRequest = { op: 'report', id, job: key }
    live<Report>('batch', { request }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setReport(data)
        setError('')
        setExpired(false)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e))
      })
    return () => controller.abort()
  }, [id, key, version, open, report])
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
          .filter((s) => changed.has(s.path))
          .map((s) => s.sample_id),
    )
    return report.rows.filter((row) => ids.has(row.sampleId))
  }, [
    report,
    focused,
    canFocus,
    filter,
    matches,
    changed,
    snapshot.meta.samples,
  ])
  const pages = Math.ceil(visible.length / pageSize)
  const start = page * pageSize
  const rows = visible.slice(start, start + pageSize)
  const details = useAssistantRows(
    snapshot,
    open && !stale && snapshot.page && rows.length
      ? { ids: rows.map((row) => row.sampleId) }
      : undefined,
  )
  const samples = new Map(
    (details.data?.samples ?? snapshot.meta.samples).map((s) => [
      s.sample_id,
      s,
    ]),
  )
  const urls = new Map(
    (details.data?.inventory ?? snapshot.inventory).map((s) => [s.path, s.url]),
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
                  onClick={() => {
                    if (window.confirm('放弃本次结果和提案？本地缓存会保留。'))
                      submit({ op: 'discard', id, job: key })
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
                      } else setError('未确认写入，请重新载入核对项目。')
                    } catch (e) {
                      setError(message(e))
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
          <label>
            <input
              type="checkbox"
              checked={focused}
              onChange={(e) => {
                focus(e.target.checked)
                setPage(0)
              }}
            />{' '}
            仅看{filter ? '匹配' : '变更'}
          </label>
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
          const change = sample && !stale && changed.has(sample.path)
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
                (change ? (
                  <div className="delta">
                    <span>{before}</span>
                    <ArrowRight size={14} />
                    <b>{value}</b>
                  </div>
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
            disabled={!page}
            onClick={() => go(page - 1)}
            aria-label="上一页"
          >
            <ChevronLeft />
          </button>
          {page + 1} / {pages}
          <button
            className="btn"
            disabled={page + 1 >= pages}
            onClick={() => go(page + 1)}
            aria-label="下一页"
          >
            <ChevronRight />
          </button>
        </div>
      )}
    </>
  )
}

export default function BatchPanel(props: Props) {
  const {
    snapshot: { id },
    open,
  } = props
  const [job, setJob] = useState<BatchSummary | null>()
  const [draft, setDraft] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [version, reload] = useState(0)
  const panel = useRef<HTMLDivElement>(null)

  // The server owns execution. Poll only a visible task and never repeat a
  // mutation on network failure, even if its response was interrupted.
  useEffect(() => {
    if (!open || pending) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function status() {
      try {
        const data = await live<BatchSummary | null>(
          'batch',
          { request: { op: 'status', id } },
          controller.signal,
        )
        if (controller.signal.aborted) return
        setJob(data)
        setLoadError('')
        if (data?.state === 'running' || data?.state === 'pausing')
          timer = setTimeout(status, 1000)
      } catch (e) {
        if (!controller.signal.aborted) setLoadError(message(e))
      }
    }
    void status()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open, pending, id, version])
  async function submit(request: BatchRequest) {
    setPending(true)
    setError('')
    try {
      const data = await live<BatchSummary>('batch', { request })
      setJob(data.state === 'discarded' ? null : data)
      setDraft(false)
    } catch (e) {
      setError(message(e))
    } finally {
      setPending(false)
      panel.current?.scrollTo(0, 0)
    }
  }
  const controls = { ...props, pending, submit }
  const complete = job?.state === 'completed'
  return (
    <div className="batch-panel" ref={panel}>
      <div className="batch-stack">
        {loadError && (
          <>
            <small role="alert">{loadError}</small>
            <button className="btn" onClick={() => reload((v) => v + 1)}>
              <RefreshCw /> 刷新任务
            </button>
          </>
        )}
        {error && <small role="alert">{error}</small>}
        {complete && (
          <button
            className="batch-new"
            disabled={pending || props.busy}
            onClick={() => {
              setDraft(!draft)
              setError('')
            }}
          >
            {draft ? (
              <>
                <ChevronLeft size={15} /> 返回上次结果
              </>
            ) : (
              <>
                <Plus size={15} /> 新建任务
              </>
            )}
          </button>
        )}
        {job === undefined ? (
          !loadError && <small>正在读取任务…</small>
        ) : !job || (draft && complete) ? (
          <>
            {complete && (
              <small>启动后将替换上次结果，已缓存的分析仍可复用。</small>
            )}
            <Setup {...controls} />
          </>
        ) : (
          <>
            <Progress {...controls} key={job.job} job={job} />
            {complete && (
              <Results {...controls} job={job} key={'report-' + job.job} />
            )}
          </>
        )}
      </div>
    </div>
  )
}
