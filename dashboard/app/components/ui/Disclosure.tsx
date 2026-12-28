'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'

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
  const detailsRef = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (open === undefined && defaultOpen && detailsRef.current) {
      detailsRef.current.open = true
    }
  }, [])
  return (
    <details
      ref={detailsRef}
      className={'ui-disclosure' + (className ? ' ' + className : '')}
      open={open}
    >
      <summary>{summary}</summary>
      <div className="ui-disclosure-body">{children}</div>
    </details>
  )
}
