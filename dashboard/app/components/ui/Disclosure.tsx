'use client'

import { useRef, useState, type ReactNode } from 'react'

export function Disclosure({
  summary,
  open,
  defaultOpen = false,
  onToggle,
  className = '',
  children,
}: {
  summary: ReactNode
  open?: boolean
  defaultOpen?: boolean
  onToggle?: (nextOpen: boolean) => void
  className?: string
  children: ReactNode
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const isControlled = open !== undefined
  return (
    <details
      ref={detailsRef}
      className={'ui-disclosure' + (className ? ' ' + className : '')}
      open={isControlled ? open : internalOpen}
      onToggle={(e) => {
        const next = e.currentTarget.open
        if (!isControlled) setInternalOpen(next)
        onToggle?.(next)
      }}
    >
      <summary>{summary}</summary>
      <div className="ui-disclosure-body">{children}</div>
    </details>
  )
}
