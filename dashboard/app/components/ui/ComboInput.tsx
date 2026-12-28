'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'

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
  const [placement, setPlacement] = useState<'down' | 'up'>('down')
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase()
    return suggestions.filter((s) => !q || s.toLowerCase().includes(q))
  }, [suggestions, value])

  function clearBlurTimer() {
    if (blurTimer.current !== null) {
      clearTimeout(blurTimer.current)
      blurTimer.current = null
    }
  }

  function computePlacement(): 'down' | 'up' {
    const el = inputRef.current
    if (!el || typeof window === 'undefined') return 'down'
    const rect = el.getBoundingClientRect()
    const clip = el.closest<HTMLElement>(
      '.dialog-body, dialog fieldset, dialog, .batch-panel, .conversation',
    )
    const clipRect = clip?.getBoundingClientRect()
    const topBound = clipRect ? Math.max(0, clipRect.top) : 0
    const bottomBound = clipRect
      ? Math.min(window.innerHeight, clipRect.bottom)
      : window.innerHeight
    const spaceBelow = bottomBound - rect.bottom
    const spaceAbove = rect.top - topBound
    if (spaceBelow < 180 && spaceAbove > spaceBelow) return 'up'
    return 'down'
  }

  useEffect(() => clearBlurTimer, [])

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useEffect(() => {
    if (!open || focusIdx < 0) return
    menuRef.current
      ?.querySelectorAll<HTMLButtonElement>('[role="option"]')
      [focusIdx]?.scrollIntoView({ block: 'nearest' })
  }, [open, focusIdx])

  useEffect(() => {
    if (open && focusIdx >= filtered.length) {
      setFocusIdx(filtered.length - 1)
    }
  }, [open, focusIdx, filtered.length])

  return (
    <div className="ui-combo">
      <input
        ref={inputRef}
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
        aria-controls={open && filtered.length > 0 ? listId : undefined}
        aria-autocomplete="list"
        onClick={() => {
          if (!open && !disabled) {
            clearBlurTimer()
            setPlacement(computePlacement())
            setOpen(true)
          }
        }}
        onFocus={() => {
          clearBlurTimer()
          setPlacement(computePlacement())
          setOpen(true)
          setFocusIdx(-1)
        }}
        onBlur={() => {
          clearBlurTimer()
          blurTimer.current = setTimeout(() => {
            blurTimer.current = null
            setOpen(false)
          }, 120)
        }}
        onChange={(e) => {
          clearBlurTimer()
          onChange(e.target.value)
          setPlacement(computePlacement())
          setOpen(true)
          setFocusIdx(-1)
        }}
        onKeyDown={(e) => {
          if (!open && !disabled && filtered.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setPlacement(computePlacement())
            setOpen(true)
            setFocusIdx(e.key === 'ArrowDown' ? 0 : filtered.length - 1)
            return
          }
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
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
          }
        }}
      />
      {open && !disabled && filtered.length > 0 && (
        <div
          id={listId}
          ref={menuRef}
          className={'ui-select-menu left' + (placement === 'up' ? ' up' : '')}
          role="listbox"
          onPointerDown={(e) => e.preventDefault()}
        >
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
              onMouseEnter={() => setFocusIdx(idx)}
              onPointerDown={(e) => {
                e.preventDefault()
                clearBlurTimer()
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
