import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Check,
  Minus,
  PencilLine,
} from 'lucide-react'
import {
  Art,
  AssetCode,
  Badge,
  Category,
  SelectItem,
  ViewProps,
} from './shared'
import { Disclosure } from './components/ui'
export default function Review(p: ViewProps) {
  const [index, setIndex] = useState(0)
  const count = p.items.length
  const i = Math.min(index, count - 1)
  const strip = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ from: 0, to: 48 })
  const virtual = count > 80
  // The filmstrip's pitch is the 52px thumbnail plus the 8px gap.
  const pitch = 60
  useLayoutEffect(() => {
    const el = strip.current!
    const left = i * pitch
    if (left < el.scrollLeft || left + pitch > el.scrollLeft + el.clientWidth)
      el.scrollLeft = left - (el.clientWidth - pitch) / 2
  }, [i])
  useLayoutEffect(() => {
    const el = strip.current!
    if (!virtual) return
    function update() {
      setRange({
        from: Math.max(0, Math.floor(el.scrollLeft / pitch) - 3),
        to: Math.min(
          count,
          Math.ceil((el.scrollLeft + el.clientWidth) / pitch) + 3,
        ),
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [count, virtual])
  const from = virtual ? Math.min(range.from, count - 1) : 0
  const to = virtual ? Math.min(range.to, count) : count
  const { loadRange } = p
  useEffect(() => {
    loadRange?.(from, to, i)
  }, [from, to, i, loadRange])
  const s = p.items[i]
  const media = s && p.media.get(s.path)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement
      if (
        e.defaultPrevented ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
        el.isContentEditable ||
        Boolean(el.closest('[role="radiogroup"], [role="listbox"], [role="menu"], .assistant, .rail')) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector('dialog[open], [data-popover-open="true"]')
      )
        return
      if (count <= 0) return
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        setIndex((prev) => (Math.min(prev, count - 1) + 1) % count)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setIndex((prev) => (Math.min(prev, count - 1) + count - 1) % count)
      } else if (s && !e.repeat && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        p.decide(s, 'accepted')
      } else if (s && !e.repeat && e.key.toLowerCase() === 'x') {
        e.preventDefault()
        p.decide(s, 'rejected')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [count, s, p.decide])
  return (
    <div className="review">
      <div className="frame">
        <button
          aria-label="上一张"
          className="icon"
          onClick={() => setIndex((i + count - 1) % count)}
        >
          <ChevronLeft />
        </button>
        {s ? (
          <Art media={p.media} sample={s} />
        ) : (
          <span role="status">正在读取样本…</span>
        )}
        <button
          aria-label="下一张"
          className="icon"
          onClick={() => setIndex((i + 1) % count)}
        >
          <ChevronRight />
        </button>
      </div>
      {s ? (
        <>
          <div className="actions wrap">
            <SelectItem p={p} s={s} />
            <AssetCode sample={s} media={p.media} />
            <strong>{s.title}</strong>
            <Badge state={s.decision} />
            <Category p={p} s={s} />
            <small>
              {i + 1} / {count}
            </small>
            <span className="grow" />
            <button type="button" className="icon" aria-label="编辑" title="编辑" onClick={() => p.edit(s)}>
              <PencilLine size={17} />
            </button>
            <button className="btn" onClick={() => p.decide(s, 'rejected')}>
              <Minus />
              未采用
            </button>
            <button
              className="btn primary"
              onClick={() => p.decide(s, 'accepted')}
            >
              <Check />
              采用
            </button>
          </div>
          <Disclosure summary="来源与提示词">
            <p className="source">
              {media?.source ??
                (s.tile != null ? '示例任务 · 风之信使' : '原图未连接')}{' '}
              · {media?.model || '模型未记录'}
              <br />
              {media?.prompt || '未记录提示词'}
            </p>
          </Disclosure>
        </>
      ) : (
        <div className="review-placeholder">
          <small>
            {i + 1} / {count}
          </small>
        </div>
      )}
      <div ref={strip} className="film" style={{ overflowAnchor: 'none' }}>
        {Array.from(p.items.slice(from, to), (item, n) => (
          <button
            key={from + n}
            disabled={!item}
            aria-label={item ? undefined : '正在读取样本'}
            style={{
              flex: 'none',
              marginLeft: n === 0 ? from * pitch : 0,
              marginRight: from + n === to - 1 ? (count - to) * pitch : 0,
            }}
            aria-pressed={from + n === i}
            onClick={() => setIndex(from + n)}
          >
            {item ? (
              <Art compact sample={item} media={p.media} />
            ) : (
              <span className="art page-placeholder" />
            )}
          </button>
        ))}
      </div>
    </div>
  )
}
