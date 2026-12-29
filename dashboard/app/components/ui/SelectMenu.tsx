'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export type SelectOption = {
  value: string
  label: string
  sub?: string
  badge?: string
  icon?: ReactNode
  disabled?: boolean
}

export type SelectOptionGroup = {
  group: string
  items: SelectOption[]
}

export type SelectMenuEntry = SelectOption | SelectOptionGroup

function isGroup(entry: SelectMenuEntry): entry is SelectOptionGroup {
  return 'group' in entry
}

export function SelectMenu({
  value,
  options,
  onChange,
  name,
  ariaLabel,
  placeholder = '请选择…',
  disabled = false,
  size = 'md',
  align = 'right',
  placement = 'down',
  fullWidth = false,
  leadingIcon,
  className = '',
  footerAction,
}: {
  value: string
  options: readonly SelectMenuEntry[]
  onChange: (value: string) => void
  name?: string
  ariaLabel?: string
  placeholder?: string
  disabled?: boolean
  size?: 'sm' | 'md'
  align?: 'left' | 'right'
  placement?: 'down' | 'up'
  fullWidth?: boolean
  leadingIcon?: ReactNode
  className?: string
  footerAction?: { label: string; icon?: ReactNode; onClick: () => void }
}) {
  const [open, setOpen] = useState(false)
  const [focusIdx, setFocusIdx] = useState(-1)
  const [effectivePlacement, setEffectivePlacement] = useState<'down' | 'up'>(
    placement,
  )
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const flatOptions = useMemo(
    () => options.flatMap((entry) => (isGroup(entry) ? entry.items : [entry])),
    [options],
  )
  const current = flatOptions.find((o) => o.value === value)

  function computePlacement(): 'down' | 'up' {
    const el = triggerRef.current
    if (!el || typeof window === 'undefined') return placement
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
    if (placement === 'down' && spaceBelow < 200 && spaceAbove > spaceBelow) {
      return 'up'
    }
    if (placement === 'up' && spaceAbove < 180 && spaceBelow > spaceAbove) {
      return 'down'
    }
    return placement
  }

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
    if (open && focusIdx >= flatOptions.length) {
      setFocusIdx(flatOptions.length - 1)
    }
  }, [open, focusIdx, flatOptions.length])

  useEffect(() => {
    if (!open) return
    function onPointer(e: PointerEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onFocusIn(e: FocusEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  function choose(opt: SelectOption) {
    if (opt.disabled) return
    setOpen(false)
    triggerRef.current?.focus()
    if (opt.value !== value) onChange(opt.value)
  }

  function nextEnabledIndex(from: number, dir: 1 | -1): number {
    const len = flatOptions.length
    if (!len) return -1
    for (let step = 1; step <= len; step += 1) {
      const idx = (from + dir * step + len * 2) % len
      if (!flatOptions[idx]?.disabled) return idx
    }
    return -1
  }

  function onTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setEffectivePlacement(computePlacement())
        setOpen(true)
        const idx = flatOptions.findIndex((o) => o.value === value && !o.disabled)
        setFocusIdx(idx >= 0 ? idx : nextEnabledIndex(-1, 1))
        return
      }
      const dir = e.key === 'ArrowDown' ? 1 : -1
      setFocusIdx((prev) => nextEnabledIndex(prev, dir))
    } else if (e.key === 'Home' && open) {
      e.preventDefault()
      setFocusIdx(nextEnabledIndex(-1, 1))
    } else if (e.key === 'End' && open) {
      e.preventDefault()
      setFocusIdx(nextEnabledIndex(flatOptions.length, -1))
    } else if ((e.key === 'Enter' || e.key === ' ') && open && focusIdx >= 0) {
      e.preventDefault()
      const opt = flatOptions[focusIdx]
      if (opt && !opt.disabled) choose(opt)
    }
  }

  let optionCursor = -1
  return (
    <div
      ref={wrapRef}
      data-popover-open={open ? 'true' : undefined}
      className={
        'ui-select' +
        (fullWidth ? ' full' : '') +
        (className ? ' ' + className : '')
      }
    >
      {name && <input type="hidden" name={name} value={value} />}
      <button
        ref={triggerRef}
        type="button"
        className={'ui-select-trigger' + (size === 'sm' ? ' sm' : '')}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) {
            setOpen(false)
            return
          }
          setEffectivePlacement(computePlacement())
          const idx = flatOptions.findIndex((o) => o.value === value && !o.disabled)
          setFocusIdx(idx >= 0 ? idx : nextEnabledIndex(-1, 1))
          setOpen(true)
        }}
        onKeyDown={onTriggerKeyDown}
      >
        {leadingIcon && <span className="ui-select-lead">{leadingIcon}</span>}
        <span className="ui-select-text">{current?.label ?? placeholder}</span>
        <ChevronDown size={13} className="ui-select-caret" />
      </button>
      {open && (
        <div
          ref={menuRef}
          className={
            'ui-select-menu' +
            (align === 'left' ? ' left' : '') +
            (effectivePlacement === 'up' ? ' up' : '')
          }
        >
          <div role="listbox" aria-label={ariaLabel}>
            {options.map((entry, gi) => {
              const items = isGroup(entry) ? entry.items : [entry]
              return (
                <div
                  key={isGroup(entry) ? entry.group : entry.value + '-' + gi}
                  role={isGroup(entry) ? 'group' : undefined}
                  aria-label={isGroup(entry) ? entry.group : undefined}
                  className={isGroup(entry) ? 'ui-menu-group' : undefined}
                >
                  {isGroup(entry) && (
                    <div className="ui-menu-group-label">{entry.group}</div>
                  )}
                  {items.map((opt) => {
                    optionCursor += 1
                    const idx = optionCursor
                    const active = opt.value === value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={active}
                        disabled={opt.disabled}
                        className={
                          'ui-menu-option' +
                          (active ? ' selected' : '') +
                          (focusIdx === idx ? ' focused' : '')
                        }
                        onMouseEnter={() => setFocusIdx(idx)}
                        onClick={() => choose(opt)}
                      >
                        <span className="ui-menu-option-main">
                          {opt.icon}
                          <span className="ui-menu-option-copy">
                            <span>{opt.label}</span>
                            {opt.sub && (
                              <span className="ui-menu-option-sub">{opt.sub}</span>
                            )}
                          </span>
                          {opt.badge && (
                            <span className="ui-menu-option-badge">
                              {opt.badge}
                            </span>
                          )}
                        </span>
                        {active && <Check size={13} className="ui-menu-check" />}
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>
          {footerAction && (
            <div className="ui-menu-foot">
              <button
                type="button"
                className="ui-menu-option action"
                onClick={() => {
                  setOpen(false)
                  footerAction.onClick()
                }}
              >
                {footerAction.icon}
                <span>{footerAction.label}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
