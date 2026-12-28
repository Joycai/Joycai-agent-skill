'use client'

import { useRef, type ReactNode } from 'react'

export function Disclosure({
  summary,
  open,
  defaultOpen = false,
  className = '',
  children,
}: {
  summary: ReactNode
  open?: boolean
  defaultOpen?: boolean
  className?: string
  children: ReactNode
}) {
  const initialOpen = useRef(Boolean(defaultOpen)).current
  return (
    <details
      className={'ui-disclosure' + (className ? ' ' + className : '')}
      open={open !== undefined ? open : initialOpen || undefined}
    >
      <summary>{summary}</summary>
      <div className="ui-disclosure-body">{children}</div>
    </details>
  )
}
