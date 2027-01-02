'use client'

import { useState, type ReactNode } from 'react'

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
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const isControlled = open !== undefined
  return (
    <details
      className={'ui-disclosure' + (className ? ' ' + className : '')}
      open={isControlled ? open : internalOpen}
      onToggle={
        isControlled
          ? undefined
          : (e) => {
              const next = e.currentTarget.open
              setInternalOpen(next)
              onToggle?.(next)
            }
      }
    >
      <summary
        onClick={
          isControlled
            ? (e) => {
                e.preventDefault()
                onToggle?.(!open)
              }
            : undefined
        }
      >
        {summary}
      </summary>
      <div className="ui-disclosure-body">{children}</div>
    </details>
  )
}
