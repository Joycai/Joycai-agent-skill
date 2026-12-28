'use client'

import { useEffect, useRef, type InputHTMLAttributes, type ReactNode } from 'react'

export function Checkbox({
  indeterminate,
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  indeterminate?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate)
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      className={'ui-cb' + (className ? ' ' + className : '')}
      {...props}
    />
  )
}

export function CheckboxLabel({
  children,
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  indeterminate?: boolean
  children: ReactNode
}) {
  return (
    <label className={'ui-cb-label' + (className ? ' ' + className : '')}>
      <Checkbox {...props} />
      <span>{children}</span>
    </label>
  )
}
