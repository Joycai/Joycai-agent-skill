'use client'

import { useRef, useState, type InputHTMLAttributes, type RefObject } from 'react'
import { Eye, EyeOff, Search, X } from 'lucide-react'

export function SearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  inputRef,
  shortcut,
  maxLength,
  className = '',
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  ariaLabel?: string
  inputRef?: RefObject<HTMLInputElement | null>
  shortcut?: string
  maxLength?: number
  className?: string
}) {
  const internalRef = useRef<HTMLInputElement>(null)
  const resolvedRef = inputRef ?? internalRef
  return (
    <div
      className={'ui-search' + (className ? ' ' + className : '')}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button')) {
          resolvedRef.current?.focus()
        }
      }}
    >
      <Search size={15} />
      <input
        ref={resolvedRef}
        type="search"
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="ui-search-clear"
          aria-label="清除搜索"
          onClick={() => {
            onChange('')
            resolvedRef.current?.focus()
          }}
        >
          <X size={13} />
        </button>
      ) : shortcut ? (
        <kbd>{shortcut}</kbd>
      ) : null}
    </div>
  )
}

export function PasswordField({
  className = '',
  disabled,
  showLabel = '显示内容',
  hideLabel = '隐藏内容',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  showLabel?: string
  hideLabel?: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className={'ui-pw' + (className ? ' ' + className : '')}>
      <input
        type={visible ? 'text' : 'password'}
        className="ui-input"
        disabled={disabled}
        {...props}
      />
      <button
        type="button"
        className="ui-pw-toggle"
        disabled={disabled}
        aria-label={visible ? hideLabel : showLabel}
        title={visible ? hideLabel : showLabel}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  )
}
