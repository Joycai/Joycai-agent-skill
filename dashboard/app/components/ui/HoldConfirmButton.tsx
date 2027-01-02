'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'

export function HoldConfirmButton({
  onConfirm,
  disabled = false,
  holdMs = 2000,
  className = '',
  holdingLabel,
  ariaDescription,
  children,
}: {
  onConfirm: () => void
  disabled?: boolean
  holdMs?: number
  className?: string
  holdingLabel?: string
  ariaDescription?: string
  children: ReactNode
}) {
  const [holding, setHolding] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activePointerIdRef = useRef<number | null>(null)
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const onConfirmRef = useRef(onConfirm)
  onConfirmRef.current = onConfirm

  const cancel = useCallback(() => {
    activePointerIdRef.current = null
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setHolding(false)
  }, [])

  const start = useCallback(() => {
    if (disabledRef.current || timerRef.current !== null) return
    setHolding(true)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      activePointerIdRef.current = null
      setHolding(false)
      if (!disabledRef.current) onConfirmRef.current()
    }, holdMs)
  }, [holdMs])

  useEffect(() => {
    if (disabled) cancel()
  }, [disabled, cancel])

  useEffect(() => {
    if (!holding) return
    const onBlur = () => cancel()
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') cancel()
    }
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [holding, cancel])

  useEffect(() => cancel, [cancel])

  return (
    <button
      type="button"
      disabled={disabled}
      aria-description={
        ariaDescription ??
        `按住 ${Math.max(0.1, Number((holdMs / 1000).toFixed(1)))} 秒以确认操作`
      }
      style={{ '--hold-ms': `${holdMs}ms` } as CSSProperties}
      className={
        'btn danger-solid ui-hold-btn' + (className ? ' ' + className : '')
      }
      data-holding={holding ? 'true' : undefined}
      onPointerDown={(e) => {
        if (disabled || !e.isPrimary) return
        if (e.pointerType === 'mouse' && e.button !== 0) return
        activePointerIdRef.current = e.pointerId
        e.currentTarget.setPointerCapture?.(e.pointerId)
        start()
      }}
      onPointerMove={(e) => {
        if (activePointerIdRef.current !== e.pointerId) return
        const rect = e.currentTarget.getBoundingClientRect()
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        ) {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture?.(e.pointerId)
          }
          cancel()
        }
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onBlur={cancel}
      onKeyDown={(e) => {
        if (e.repeat) return
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          start()
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') cancel()
      }}
    >
      <span className="ui-hold-content">
        {holding && holdingLabel ? holdingLabel : children}
      </span>
    </button>
  )
}
