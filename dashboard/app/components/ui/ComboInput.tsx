'use client'

import { useMemo, useState } from 'react'

export function ComboInput({
  value,
  onChange,
  suggestions,
  name,
  placeholder,
  disabled = false,
  maxLength,
  ariaLabel,
}: {
  value: string
  onChange: (next: string) => void
  suggestions: readonly string[]
  name?: string
  placeholder?: string
  disabled?: boolean
  maxLength?: number
  ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [focusIdx, setFocusIdx] = useState(-1)
  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase()
    return suggestions.filter((s) => !q || s.toLowerCase().includes(q))
  }, [suggestions, value])

  return (
    <div className="ui-combo">
      <input
        type="text"
        className="ui-input"
        name={name}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoComplete="off"
        role="combobox"
        aria-expanded={open && filtered.length > 0}
        aria-autocomplete="list"
        onFocus={() => {
          setOpen(true)
          setFocusIdx(-1)
        }}
        onBlur={() => {
          setTimeout(() => setOpen(false), 120)
        }}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setFocusIdx(-1)
        }}
        onKeyDown={(e) => {
          if (!open || !filtered.length) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setFocusIdx((prev) => (prev + 1) % filtered.length)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setFocusIdx((prev) => (prev - 1 + filtered.length) % filtered.length)
          } else if (e.key === 'Enter' && focusIdx >= 0) {
            e.preventDefault()
            const chosen = filtered[focusIdx]
            if (chosen !== undefined) {
              onChange(chosen)
              setOpen(false)
            }
          } else if (e.key === 'Escape') {
            setOpen(false)
          }
        }}
      />
      {open && !disabled && filtered.length > 0 && (
        <div className="ui-select-menu left" role="listbox">
          {filtered.map((item, idx) => (
            <button
              key={item}
              type="button"
              role="option"
              aria-selected={item === value}
              className={
                'ui-menu-option' +
                (item === value ? ' selected' : '') +
                (idx === focusIdx ? ' focused' : '')
              }
              onPointerDown={(e) => {
                e.preventDefault()
                onChange(item)
                setOpen(false)
              }}
            >
              <span>{item}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
