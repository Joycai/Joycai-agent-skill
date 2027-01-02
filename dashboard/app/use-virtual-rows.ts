import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { resizedTop, windowRange, type Layout } from './window-range'

const threshold = 80
const initial = { start: 0, end: 12, paddingTop: 0, paddingBottom: 0 }

export function useVirtualRows(
  count: number,
  loadRange?: (start: number, end: number) => void,
) {
  const ref = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState(initial)
  const restore = useRef<number | null>(null)
  const virtual = count > threshold

  useLayoutEffect(() => {
    if (!virtual) return
    const el = ref.current
    const maybeViewport = el?.closest<HTMLElement>('.content')
    if (!el || !maybeViewport) return
    const elNode: HTMLDivElement = el
    const viewport: HTMLElement = maybeViewport
    let layout: Layout | undefined

    function update() {
      if (!layout) return
      const restored = restore.current
      const top = restored ?? viewport.scrollTop
      const next = windowRange(count, layout, top, viewport.clientHeight)
      setRange((prev) =>
        prev.start === next.start &&
        prev.end === next.end &&
        prev.paddingTop === next.paddingTop &&
        prev.paddingBottom === next.paddingBottom &&
        restored === null
          ? prev
          : next,
      )
    }
    function measure() {
      const item = elNode.firstElementChild
      if (!item) return
      const style = getComputedStyle(elNode)
      const columns = Number(style.getPropertyValue('--columns')) || 1
      const pitch =
        item.getBoundingClientRect().height + (parseFloat(style.rowGap) || 0)
      if (!pitch || !viewport.clientHeight) return
      const offset =
        elNode.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top +
        viewport.scrollTop
      const next = { columns, pitch, offset }
      if (layout && (columns !== layout.columns || pitch !== layout.pitch)) {
        restore.current = resizedTop(viewport.scrollTop, layout, next)
      }
      layout = next
      update()
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(elNode, { box: 'border-box' })
    viewport.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', update)
      restore.current = null
    }
  }, [count, virtual])

  // The new scroll extent is valid only after React commits both spacers.
  useLayoutEffect(() => {
    if (restore.current !== null) {
      const viewport = ref.current?.closest<HTMLElement>('.content')
      if (viewport) viewport.scrollTop = restore.current
      restore.current = null
    }
  }, [range])

  const current = range.start < count ? range : initial
  const { paddingTop, paddingBottom } = current
  const start = virtual ? current.start : 0
  const end = virtual ? Math.min(current.end, count) : count
  useEffect(() => {
    loadRange?.(start, end)
  }, [start, end, loadRange])
  return {
    ref,
    start,
    end,
    style: virtual
      ? { paddingTop, paddingBottom, overflowAnchor: 'none' as const }
      : undefined,
  }
}
