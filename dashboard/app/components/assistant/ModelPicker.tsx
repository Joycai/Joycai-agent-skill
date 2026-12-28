import { useEffect, useRef, useState } from 'react'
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
import type { ProviderState } from '../../../shared/providers'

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
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  useEffect(() => {
    if (!open) return
    function onPointer(e: PointerEvent) {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    function onFocusIn(e: FocusEvent) {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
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
        title={label}
        disabled={disabled}
        onClick={() => setOpen((x) => !x)}
      >
        <TriggerIcon size={12} className="model-kind" />
        <span>{label}</span>
        <ChevronDown size={13} className="model-caret" />
      </button>
      {open && (
        <div className="model-menu" role="listbox" aria-label="选择助手模型">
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
                const canSee = Boolean(m.visionVerifiedAt || m.supportsVision)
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
