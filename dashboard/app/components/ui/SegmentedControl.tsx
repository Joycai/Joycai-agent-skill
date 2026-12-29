'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'

export type SegmentedOption<T extends string | number> = {
  value: T
  label: ReactNode
  title?: string
  disabled?: boolean
  ariaLabel?: string
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  disabled = false,
  className = '',
}: {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel: string
  size?: 'sm' | 'md'
  fullWidth?: boolean
  disabled?: boolean
  className?: string
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const pillRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const root = rootRef.current
    const pill = pillRef.current
    if (!root || !pill) return
    let ready = root.hasAttribute('data-ready')
    let raf1 = 0
    let raf2 = 0

    function move() {
      if (!root || !pill) return
      const active = root.querySelector<HTMLButtonElement>(
        'button[aria-checked="true"]',
      )
      if (!active || active.offsetWidth === 0) return
      pill.style.width = `${active.offsetWidth}px`
      pill.style.transform = `translateX(${active.offsetLeft}px)`
      if (!ready) {
        ready = true
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => root.setAttribute('data-ready', ''))
        })
      }
    }

    move()
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(move) : null
    observer?.observe(root)
    window.addEventListener('resize', move)
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      observer?.disconnect()
      window.removeEventListener('resize', move)
    }
  }, [value, options.length])

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (disabled) return
    if (
      e.key !== 'ArrowRight' &&
      e.key !== 'ArrowLeft' &&
      e.key !== 'ArrowDown' &&
      e.key !== 'ArrowUp' &&
      e.key !== 'Home' &&
      e.key !== 'End'
    )
      return
    const enabled = options.filter((o) => !o.disabled)
    if (!enabled.length) return
    const idx = enabled.findIndex((o) => o.value === value)
    let nextIdx: number
    if (e.key === 'Home') {
      nextIdx = 0
    } else if (e.key === 'End') {
      nextIdx = enabled.length - 1
    } else {
      const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
      nextIdx =
        idx < 0
          ? dir === 1
            ? 0
            : enabled.length - 1
          : (idx + dir + enabled.length) % enabled.length
    }
    const next = enabled[nextIdx]
    if (next) {
      e.preventDefault()
      onChange(next.value)
      const targetIdx = options.findIndex((o) => o.value === next.value)
      const buttons = rootRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="radio"]',
      )
      buttons?.[targetIdx]?.focus()
    }
  }

  const hasChecked = options.some((o) => o.value === value && !o.disabled)
  const firstEnabledIdx = options.findIndex((o) => !o.disabled)

  return (
    <div
      ref={rootRef}
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={
        'ui-seg' +
        (size === 'sm' ? ' sm' : '') +
        (fullWidth ? ' full' : '') +
        (className ? ' ' + className : '')
      }
    >
      <span ref={pillRef} className="ui-seg-pill" aria-hidden="true" />
      {options.map((opt, idx) => {
        const active = opt.value === value
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={
              disabled || opt.disabled
                ? -1
                : active || (!hasChecked && idx === firstEnabledIdx)
                  ? 0
                  : -1
            }
            aria-label={opt.ariaLabel}
            title={opt.title}
            disabled={disabled || opt.disabled}
            onClick={() => {
              if (!active) onChange(opt.value)
            }}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
