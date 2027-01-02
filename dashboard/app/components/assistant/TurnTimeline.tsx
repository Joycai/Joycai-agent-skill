import { useId } from 'react'
import { CheckCheck, Sparkles } from 'lucide-react'
import { previewUrl } from '../../browser-library'
import type { Snapshot } from '../../sync'
import { Disclosure } from '../ui'
import type { Turn } from './types'

export function Ribbon() {
  const uid = useId().replace(/:/g, '')
  const frontId = `fb-ribbon-front-${uid}`
  const backId = `fb-ribbon-back-${uid}`
  return (
    <svg width="68" height="68" viewBox="0 0 80 80" fill="none" aria-hidden>
      <defs>
        <linearGradient id={frontId} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#c4adff" />
          <stop offset=".48" stopColor="#7442ee" />
          <stop offset="1" stopColor="#a38eff" />
        </linearGradient>
        <linearGradient id={backId} x1=".8" y1="0" x2=".2" y2="1">
          <stop stopColor="#e6bdff" />
          <stop offset=".4" stopColor="#967cff" />
          <stop offset="1" stopColor="#4947ed" />
        </linearGradient>
      </defs>
      <g transform="rotate(24 40 40)" strokeWidth="11">
        <ellipse cx="40" cy="40" rx="18" ry="30" stroke={`url(#${frontId})`} />
        <ellipse cx="40" cy="40" rx="30" ry="18" stroke={`url(#${backId})`} />
        <path d="M22 40a18 30 0 0 0 18 30" stroke={`url(#${frontId})`} />
      </g>
    </svg>
  )
}

export function Matches({
  turn,
  snapshot,
  disabled,
  onSelect,
}: {
  turn: Turn
  snapshot: Snapshot | null
  disabled: boolean
  onSelect: (ids: string[]) => void
}) {
  const ids = turn.matches
  if (!ids) return null
  if (
    !snapshot ||
    snapshot.fingerprint !== turn.fingerprint ||
    snapshot.meta.revision !== turn.rev
  )
    return <small className="match-status">项目已变化，请重新筛选。</small>
  if (!ids.length)
    return <small className="match-status">没有匹配的样本。</small>
  const samples = [...turn.previous.values()].filter(
    (s) => s.sample_id && ids.includes(s.sample_id),
  )
  return (
    <div className="matches">
      {samples.map((s) => {
        const url = turn.urls?.get(s.path)
        return (
          <div key={s.path} className="match">
            {url && (
              <img
                src={previewUrl(url)}
                alt=""
                width="42"
                height="42"
                loading="lazy"
              />
            )}
            <span title={s.path}>
              <bdi>{s.title || s.path}</bdi>
            </span>
          </div>
        )
      })}
      <button
        className="btn lit"
        disabled={disabled}
        onClick={() => onSelect(ids)}
      >
        <CheckCheck />
        选中匹配的 {ids.length} 张
      </button>
    </div>
  )
}

export function TurnHeader({
  turn,
  snapshot,
  running,
  onRetry,
}: {
  turn: Turn
  snapshot: Snapshot | null
  running: boolean
  onRetry: (query: string) => void
}) {
  return (
    <>
      <div className="user">{turn.user}</div>
      {turn.attachments && turn.attachments.length > 0 && (
        <div className="turn-attachments">
          {turn.attachments.map((a) =>
            a.url ? (
              <img
                key={a.uploadId}
                src={a.url}
                alt={a.name || '附件图片'}
                title={a.name}
              />
            ) : null,
          )}
        </div>
      )}
      {turn.source && (
        <small className="run-label">
          {turn.source}
          {turn.tokens ? ' · ' + turn.tokens + ' tokens' : ''}
        </small>
      )}
      <p>
        <Sparkles size={15} />
        <span className="answer">{turn.status || turn.text}</span>
      </p>
      {turn.error && (
        <button
          className="retry"
          disabled={running}
          onClick={() => onRetry(turn.user)}
        >
          放回输入框
        </button>
      )}
      {turn.descriptions && (
        <Disclosure
          className="observations"
          summary={`逐图观察 · ${turn.descriptions.length} 张`}
        >
          {turn.previous.size === turn.descriptions.length ? (
            [...turn.previous.values()].map((s, index) => {
              const url =
                snapshot?.fingerprint === turn.fingerprint
                  ? turn.urls?.get(s.path)
                  : undefined
              return (
                <div className="match" key={s.path}>
                  {url && (
                    <img
                      src={previewUrl(url)}
                      alt=""
                      width="54"
                      height="54"
                      loading="lazy"
                    />
                  )}
                  <div>
                    <strong>
                      {index + 1}. <bdi>{s.title || s.path}</bdi>
                    </strong>
                    <div dir="auto">{turn.descriptions?.[index]}</div>
                  </div>
                </div>
              )
            })
          ) : (
            turn.descriptions.map((desc, index) => (
              <div className="match" key={index}>
                <div>
                  <strong>观察 #{index + 1}</strong>
                  <div dir="auto">{desc}</div>
                </div>
              </div>
            ))
          )}
        </Disclosure>
      )}
    </>
  )
}
