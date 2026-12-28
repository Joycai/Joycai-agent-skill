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
  children,
}: {
  onConfirm: () => void
  disabled?: boolean
  holdMs?: number
  className?: string
  holdingLabel?: string
  children: ReactNode
}) {
  const [holding, setHolding] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onConfirmRef = useRef(onConfirm)
  onConfirmRef.current = onConfirm

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setHolding(false)
  }, [])

  const start = useCallback(() => {
    if (disabled || timerRef.current !== null) return
    setHolding(true)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setHolding(false)
      onConfirmRef.current()
    }, holdMs)
  }, [disabled, holdMs])

  useEffect(() => {
    if (disabled) cancel()
  }, [disabled, cancel])

  useEffect(() => cancel, [cancel])

  return (
    <button
      type="button"
      disabled={disabled}
      aria-description="按住 2 秒以确认永久删除"
      style={{ '--hold-ms': `${holdMs}ms` } as CSSProperties}
      className={
        'btn danger-solid ui-hold-btn' + (className ? ' ' + className : '')
      }
      data-holding={holding ? 'true' : undefined}
      onPointerDown={(e) => {
        if (disabled) return
        if (e.pointerType === 'mouse' && e.button !== 0) return
        e.currentTarget.setPointerCapture?.(e.pointerId)
        start()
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
