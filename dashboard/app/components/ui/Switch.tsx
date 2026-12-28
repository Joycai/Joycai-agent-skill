'use client'

import type { InputHTMLAttributes, ReactNode } from 'react'

export function Switch({
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role'>) {
  return (
    <input
      type="checkbox"
      role="switch"
      className={'ui-switch' + (className ? ' ' + className : '')}
      {...props}
    />
  )
}

export function SwitchRow({
  title,
  description,
  icon,
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  return (
    <label className="ui-switch-row">
      <div className="ui-switch-copy">
        {icon}
        <div>
          <strong>{title}</strong>
          {description && <small>{description}</small>}
        </div>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  )
}
