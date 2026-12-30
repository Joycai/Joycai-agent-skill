'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useFloatingMenu } from './useMenuPlacement'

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
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase()
    return suggestions.filter((s) => !q || s.toLowerCase().includes(q))
  }, [suggestions, value])
  const handleOutOfView = useCallback(() => setOpen(false), [])
  const placement = useFloatingMenu(
    open && !disabled && filtered.length > 0,
    inputRef,
    menuRef,
    {
      preferredDirection: 'down',
      preferredAlign: 'left',
      preferredMaxHeight: 280,
      estimatedWidth: 240,
      gap: 5,
      matchTriggerWidth: true,
      onOutOfView: handleOutOfView,
    },
  )

  function clearBlurTimer() {
    if (blurTimer.current !== null) {
      clearTimeout(blurTimer.current)
      blurTimer.current = null
    }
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
        aria-activedescendant={
          open && focusIdx >= 0 && filtered[focusIdx] !== undefined
            ? `${listId}-opt-${focusIdx}`
            : undefined
        }
        aria-autocomplete="list"
        onClick={() => {
          if (!open && !disabled) {
            clearBlurTimer()
            setOpen(true)
          }
        }}
        onFocus={() => {
          clearBlurTimer()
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
          setOpen(true)
          setFocusIdx(-1)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (!open && !disabled && filtered.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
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
            setFocusIdx((prev) => (prev <= 0 ? filtered.length - 1 : prev - 1))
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
          popover="manual"
          className={
            'ui-select-menu' +
            (placement.align === 'left' ? ' left' : '') +
            (placement.direction === 'up' ? ' up' : '')
          }
          style={placement.style}
          role="listbox"
          onMouseDown={(e) => {
            if (e.button === 0) e.preventDefault()
          }}
        >
          {filtered.map((item, idx) => (
            <button
              key={item}
              id={`${listId}-opt-${idx}`}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={item === value}
              className={
                'ui-menu-option' +
                (item === value ? ' selected' : '') +
                (idx === focusIdx ? ' focused' : '')
              }
              onMouseEnter={() => setFocusIdx(idx)}
              onClick={() => {
                clearBlurTimer()
                onChange(item)
                setOpen(false)
                inputRef.current?.focus()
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
