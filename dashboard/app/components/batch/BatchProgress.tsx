import { useEffect, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import type { BatchSummary } from '../../../shared/batch'
import { ProgressBar, useConfirm } from '../ui'
import {
  BatchConsent,
  batchModes,
  batchRoutes,
  BatchSize,
  batchStates,
  isCurrentBatch,
  type BatchControls,
} from './types'

export function BatchProgress({
  job,
  pending,
  busy,
  snapshot,
  open,
  providers,
  submit,
}: BatchControls & { job: BatchSummary }) {
  const [consent, setConsent] = useState(false)
  const { confirm, confirmSheet } = useConfirm()
  const { id, done, total, state, batchSize } = job
  const [size, setSize] = useState(batchSize)
  useEffect(() => setSize(batchSize), [batchSize])
  const target = batchRoutes(providers).find(
    ({ target: t }) =>
      t.modelId === job.modelId &&
      t.endpoint === job.endpoint &&
      t.model === job.model &&
      t.verifiedAt === job.verifiedAt &&
      t.visionVerifiedAt === job.visionVerifiedAt,
  )?.target
  const stale = !isCurrentBatch(job, snapshot)
  const stopped = state === 'paused' || state === 'failed'
  useEffect(() => setConsent(false), [open, state, done, !!target, stale, size])
  return (
    <div className="batch-stack">
      <section className="batch-progress">
        <div className="actions" role="status">
          <strong>{batchStates[state]}</strong>
          <span>
            {done} / {total} 张
          </span>
        </div>
        <ProgressBar value={done} max={total} ariaLabel="视觉分析进度" />
        <small>
          缓存命中 {job.cached} 张 · 调用 {job.calls} 次
          {job.tokens ? ' · ' + job.tokens + ' tokens' : ''}
        </small>
      </section>
      <div>
        <strong>
          {batchModes[job.mode][0]} · 每批 {batchSize} 张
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
              <BatchConsent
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
            onClick={async () => {
              const ok = await confirm({
                title: '放弃批量任务',
                message: '放弃任务后无法继续，已缓存的分析结果仍保留在本机。',
                confirmLabel: '放弃任务',
                danger: true,
              })
              if (ok) submit({ op: 'discard', id, job: job.job })
            }}
          >
            放弃任务
          </button>
        </>
      )}
      {confirmSheet}
    </div>
  )
}
