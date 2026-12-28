import { useLayoutEffect, useRef } from 'react'

export default function Picker({
  value,
  change,
}: {
  value: number
  change: (i: number) => void
}) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = ref.current!
    function move() {
      const button = nav.querySelector<HTMLElement>('[data-active]')!
      const highlight = nav.firstElementChild as HTMLElement
      highlight.style.width = button.offsetWidth + 'px'
      highlight.style.transform = 'translateX(' + button.offsetLeft + 'px)'
    }
    function keys(e: KeyboardEvent) {
      const el = e.target as HTMLElement
      if (
        /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
        el.isContentEditable ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector('dialog[open]')
      )
        return
      if (['1', '2', '3'].includes(e.key)) change(+e.key - 1)
      if (e.key === 'ArrowRight') change((value + 1) % 3)
      if (e.key === 'ArrowLeft') change((value + 2) % 3)
      if (e.key.toLowerCase() === 'r') change(value)
    }
    move()
    requestAnimationFrame(() =>
      requestAnimationFrame(() => nav.setAttribute('data-ready', '')),
    )
    window.addEventListener('resize', move)
    document.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('resize', move)
      document.removeEventListener('keydown', keys)
    }
  }, [value, change])
  return (
    <nav className="proto-picker" aria-label="Prototype variants" ref={ref}>
      <span className="proto-picker-highlight" aria-hidden="true" />
      {['画廊', '列表', '审片'].map((name, i) => (
        <button
          key={name}
          className="proto-picker-item"
          data-active={i === value ? '' : undefined}
          aria-current={i === value ? 'true' : undefined}
          onClick={() => change(i)}
        >
          {name}
        </button>
      ))}
    </nav>
  )
}
