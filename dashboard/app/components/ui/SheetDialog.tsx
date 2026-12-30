'use client'

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'
import { X } from 'lucide-react'

function isPointerOutside(
  e: PointerEvent,
  el: HTMLElement,
): boolean {
  const rect = el.getBoundingClientRect()
  return (
    e.clientX < rect.left ||
    e.clientX > rect.right ||
    e.clientY < rect.top ||
    e.clientY > rect.bottom
  )
}

/**
 * Light-dismiss a native modal <dialog> only when both pointerdown AND pointerup
 * occur outside the dialog bounds (prevents accidental close on text selection drag).
 */
export function useSafeDialogDismiss(
  ref: RefObject<HTMLDialogElement | null>,
  onRequestClose: () => void,
  enabled = true,
) {
  useEffect(() => {
    const dialog = ref.current
    if (!dialog || !enabled) return
    let outsidePointerId: number | null = null
    const onDown = (e: PointerEvent) => {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) {
        outsidePointerId = null
        return
      }
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('[popover]')) {
        outsidePointerId = null
        return
      }
      outsidePointerId =
        dialog.open && isPointerOutside(e, dialog) ? e.pointerId : null
    }
    const onUp = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('[popover]')) {
        outsidePointerId = null
        return
      }
      if (
        outsidePointerId === e.pointerId &&
        dialog.open &&
        isPointerOutside(e, dialog)
      ) {
        onRequestClose()
      }
      outsidePointerId = null
    }
    const onCancel = () => {
      outsidePointerId = null
    }
    dialog.addEventListener('pointerdown', onDown)
    dialog.addEventListener('pointerup', onUp)
    dialog.addEventListener('pointercancel', onCancel)
    return () => {
      dialog.removeEventListener('pointerdown', onDown)
      dialog.removeEventListener('pointerup', onUp)
      dialog.removeEventListener('pointercancel', onCancel)
    }
  }, [ref, onRequestClose, enabled])
}

export type ConfirmOptions = {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

export function ConfirmSheet({
  options,
  onResolve,
}: {
  options: ConfirmOptions | null
  onResolve: (confirmed: boolean) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (options) {
      if (!el.open) el.showModal()
      ;(options.danger ? cancelRef.current : confirmRef.current)?.focus()
    } else if (el.open) {
      el.close()
    }
  }, [options])

  useSafeDialogDismiss(ref, () => onResolve(false), Boolean(options))

  return (
    <dialog
      ref={ref}
      className="confirm-sheet"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onResolve(false)
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {options && (
        <>
          <div className="sheet-head">
            <h2 id={titleId}>{options.title}</h2>
            <span className="grow" />
            <button
              type="button"
              className="icon"
              aria-label="关闭"
              onClick={() => onResolve(false)}
            >
              <X size={17} />
            </button>
          </div>
          <div className="sheet-body">
            <p className="ui-confirm-msg">{options.message}</p>
          </div>
          <div className="sheet-foot">
            <button
              ref={cancelRef}
              type="button"
              className="btn"
              onClick={() => onResolve(false)}
            >
              {options.cancelLabel ?? '取消'}
            </button>
            <button
              ref={confirmRef}
              type="button"
              className={options.danger ? 'btn danger-solid' : 'btn primary'}
              onClick={() => onResolve(true)}
            >
              {options.confirmLabel ?? '确认'}
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}

export function useConfirm() {
  const [options, setOptions] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((ok: boolean) => void) | null>(null)

  useEffect(
    () => () => {
      resolver.current?.(false)
      resolver.current = null
    },
    [],
  )

  const confirm = useCallback((next: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      resolver.current?.(false)
      resolver.current = resolve
      setOptions(next)
    })
  }, [])

  const onResolve = useCallback((confirmed: boolean) => {
    setOptions(null)
    const done = resolver.current
    resolver.current = null
    done?.(confirmed)
  }, [])

  return {
    confirm,
    confirmSheet: <ConfirmSheet options={options} onResolve={onResolve} />,
  }
}
