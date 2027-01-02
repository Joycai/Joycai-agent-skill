'use client'

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

export type PopoverDismissReason = 'outside' | 'focus' | 'escape'

/**
 * Shared dismiss hook for non-dialog popovers and menus.
 * Closes on outside pointerdown, focus leaving the popover, or Escape
 * (capture-phase with stopPropagation so global shortcuts do not also fire).
 */
export function usePopoverDismiss(
  open: boolean,
  ref: RefObject<HTMLElement | null> | ReadonlyArray<RefObject<HTMLElement | null>>,
  onClose: (reason: PopoverDismissReason) => void,
) {
  const refLatest = useRef(ref)
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => {
    refLatest.current = ref
    onCloseRef.current = onClose
  })

  useEffect(() => {
    if (!open) return
    const containsTarget = (target: EventTarget | null) => {
      if (!(target instanceof Node)) return false
      const current = refLatest.current
      const refs = Array.isArray(current) ? current : [current]
      return refs.some((r) => r.current && r.current.contains(target))
    }
    const onPointerDown = (e: PointerEvent) => {
      if (!containsTarget(e.target)) {
        onCloseRef.current('outside')
      }
    }
    const onFocusIn = (e: FocusEvent) => {
      if (!containsTarget(e.target)) {
        onCloseRef.current('focus')
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current('escape')
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('focusin', onFocusIn)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('focusin', onFocusIn)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])
}
