import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useFloatingMenu } from '../ui/useMenuPlacement'
import {
  Check,
  ChevronDown,
  Eye,
  Server,
  Settings2,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { engines, type Engine, type LocalStatus } from '../../../shared/agent'
import { PROTOCOL_LABELS } from '../../../shared/model-presets'
import {
  getEffectiveVisionVerifiedAt,
  type ProviderState,
} from '../../../shared/providers'

export function ModelMenu({
  value,
  label,
  disabled,
  providers,
  available,
  localStatus,
  onSelect,
  onManage,
}: {
  value: string
  label: string
  disabled: boolean
  providers: ProviderState | null
  available: ProviderState['models']
  localStatus?: LocalStatus
  onSelect: (next: string) => void
  onManage: () => void
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const handleOutOfView = useCallback(() => setOpen(false), [])
  const placement = useFloatingMenu(open, triggerRef, menuRef, {
    preferredDirection: 'up',
    preferredAlign: 'left',
    preferredMaxHeight: 320,
    estimatedWidth: 286,
    gap: 8,
    onOutOfView: handleOutOfView,
  })
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  useEffect(() => {
    if (!open) return
    function onPointer(e: PointerEvent) {
      const target = e.target as Node | null
      if (!wrap.current?.contains(target) && !menuRef.current?.contains(target))
        setOpen(false)
    }
    function onFocusIn(e: FocusEvent) {
      const target = e.target as Node | null
      if (!wrap.current?.contains(target) && !menuRef.current?.contains(target))
        setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
        return
      }
      if (!menuRef.current) return
      const options = Array.from(
        menuRef.current.querySelectorAll<HTMLButtonElement>('[role="option"]'),
      )
      if (!options.length) return
      const idx = options.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        options[(idx + 1) % options.length]?.focus()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        options[idx <= 0 ? options.length - 1 : idx - 1]?.focus()
      } else if (e.key === 'Home') {
        e.preventDefault()
        options[0]?.focus()
      } else if (e.key === 'End') {
        e.preventDefault()
        options[options.length - 1]?.focus()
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
  function pick(next: string) {
    setOpen(false)
    triggerRef.current?.focus()
    if (next !== value) onSelect(next)
  }
  const TriggerIcon =
    value === ''
      ? Sparkles
      : value.startsWith('local:')
        ? Terminal
        : Server
  return (
    <div className="model-picker" ref={wrap}>
      <button
        ref={triggerRef}
        type="button"
        className="model-trigger"
        aria-label="助手模型"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title={label}
        disabled={disabled}
        onClick={() => setOpen((x) => !x)}
      >
        <TriggerIcon size={12} className="model-kind" />
        <span>{label}</span>
        <ChevronDown size={13} className="model-caret" />
      </button>
      {open && (
        <div
          ref={menuRef}
          popover="manual"
          className={
            'model-menu' +
            (placement.direction === 'down' ? ' down' : '') +
            (placement.align === 'right' ? ' right' : '')
          }
          style={placement.style}
        >
          <div id={listId} role="listbox" aria-label="选择助手模型">
          <div className="model-group">
            <small>本地</small>
            <button
              type="button"
              role="option"
              aria-selected={value === ''}
              className={value === '' ? 'model-option active' : 'model-option'}
              onClick={() => pick('')}
            >
              <span className="model-option-lead">
                <Sparkles size={14} />
                <span>本地规则 · 不联网</span>
              </span>
              {value === '' && (
                <Check size={14} className="model-option-check" />
              )}
            </button>
          </div>
          <div className="model-group">
            <small>本机代理</small>
            {(Object.keys(engines) as Engine[]).map((k) => {
              const id = 'local:' + k
              const missing = localStatus && !localStatus[k]
              return (
                <button
                  type="button"
                  key={id}
                  role="option"
                  aria-selected={value === id}
                  className={
                    value === id ? 'model-option active' : 'model-option'
                  }
                  onClick={() => pick(id)}
                >
                  <span className="model-option-lead">
                    <Terminal size={14} />
                    <span>{engines[k]} · 本机 CLI</span>
                    {missing && <em className="model-missing">未找到</em>}
                  </span>
                  {value === id && (
                    <Check size={14} className="model-option-check" />
                  )}
                </button>
              )
            })}
          </div>
          {available.length > 0 && (
            <div className="model-group">
              <small>已验证模型</small>
              {available.map((m) => {
                const prov = providers?.providers.find(
                  (p) => p.id === m.providerId,
                )
                const canSee = Boolean(getEffectiveVisionVerifiedAt(m))
                return (
                  <button
                    type="button"
                    key={m.id}
                    role="option"
                    aria-selected={value === m.id}
                    className={
                      value === m.id ? 'model-option active' : 'model-option'
                    }
                    onClick={() => pick(m.id)}
                  >
                    <span className="model-option-lead">
                      <Server size={14} />
                      <span className="model-option-main">
                        <b>{m.name}</b>
                        <span className="model-option-sub">
                          {prov?.name && <span>{prov.name}</span>}
                          <span className="model-proto">
                            {PROTOCOL_LABELS[m.protocol]}
                          </span>
                          {canSee && <Eye size={11} aria-label="支持图片" />}
                        </span>
                      </span>
                    </span>
                    {value === m.id && (
                      <Check size={14} className="model-option-check" />
                    )}
                  </button>
                )
              })}
            </div>
          )}
          </div>
          <div className="model-group model-menu-foot">
            <button
              type="button"
              className="model-option manage"
              onClick={() => {
                setOpen(false)
                onManage()
              }}
            >
              <Settings2 size={13} />
              <span>管理供应商与模型…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
