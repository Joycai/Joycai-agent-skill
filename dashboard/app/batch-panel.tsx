import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Plus, RefreshCw } from 'lucide-react'
import type { BatchRequest, BatchSummary } from '../shared/batch'
import { live } from './sync'
import { BatchProgress } from './components/batch/BatchProgress'
import { BatchReport } from './components/batch/BatchReport'
import { BatchSetup } from './components/batch/BatchSetup'
import { batchMessage, type BatchPanelProps } from './components/batch/types'
import './styles/batch.css'

export default function BatchPanel(props: BatchPanelProps) {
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
    let inFlight = false
    async function status() {
      inFlight = true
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
        if (!controller.signal.aborted) setLoadError(batchMessage(e))
      } finally {
        inFlight = false
      }
    }
    timer = setTimeout(status, 0)
    return () => {
      clearTimeout(timer)
      if (inFlight) controller.abort()
    }
  }, [open, pending, id, version])
  async function submit(request: BatchRequest) {
    setPending(true)
    setError('')
    try {
      const data = await live<BatchSummary>('batch', { request })
      setJob(data.state === 'discarded' ? null : data)
      setDraft(false)
      props.onMutated?.()
    } catch (e) {
      setError(batchMessage(e))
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
            <BatchSetup {...controls} />
          </>
        ) : (
          <>
            <BatchProgress {...controls} key={job.job} job={job} />
            {complete && (
              <BatchReport {...controls} job={job} key={'report-' + job.job} />
            )}
          </>
        )}
      </div>
    </div>
  )
}
