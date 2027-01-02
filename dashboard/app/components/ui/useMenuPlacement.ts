'use client'

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react'

export type MenuPlacementState = {
  direction: 'down' | 'up'
  align: 'left' | 'right'
  maxHeight: number
}

export type FloatingMenuState = MenuPlacementState & {
  style: CSSProperties
}

const MENU_LAYOUT_DEFAULTS = {
  gap: 5,
  viewportPad: 8,
  minHeight: 80,
  flipThreshold: 200,
  preferredMaxHeight: 280,
  estimatedWidth: 220,
} as const

function safeShowPopover(el: HTMLElement) {
  if (typeof el.showPopover !== 'function') return
  try {
    if (!el.matches(':popover-open')) el.showPopover()
  } catch {
    // Ignore if already open or detached during rapid toggles.
  }
}

function safeHidePopover(el: HTMLElement) {
  if (typeof el.hidePopover !== 'function') return
  try {
    if (el.matches(':popover-open')) el.hidePopover()
  } catch {
    // Ignore if already closed or detached during unmount.
  }
}

/**
 * Top-layer (`popover="manual"`) viewport-fixed positioning hook for menus.
 * Escapes all `overflow: hidden / auto` ancestors AND renders above native
 * `<dialog>.showModal()` top-layer sheets.
 */
export function useFloatingMenu(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  menuRef: RefObject<HTMLElement | null>,
  options: {
    preferredDirection?: 'down' | 'up'
    preferredAlign?: 'left' | 'right'
    preferredMaxHeight?: number
    estimatedWidth?: number
    gap?: number
    matchTriggerWidth?: boolean
    onOutOfView?: () => void
  } = {},
): FloatingMenuState {
  const {
    preferredDirection = 'down',
    preferredAlign = 'left',
    preferredMaxHeight = MENU_LAYOUT_DEFAULTS.preferredMaxHeight,
    estimatedWidth = MENU_LAYOUT_DEFAULTS.estimatedWidth,
    gap = MENU_LAYOUT_DEFAULTS.gap,
    matchTriggerWidth = false,
    onOutOfView,
  } = options

  const onOutOfViewRef = useRef(onOutOfView)
  useLayoutEffect(() => {
    onOutOfViewRef.current = onOutOfView
  })

  const [state, setState] = useState<FloatingMenuState>({
    direction: preferredDirection,
    align: preferredAlign,
    maxHeight: preferredMaxHeight,
    style: {
      position: 'fixed',
      margin: 0,
      maxHeight: preferredMaxHeight,
    },
  })

  const measure = useCallback(() => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu || typeof window === 'undefined') return

    const triggerRect = trigger.getBoundingClientRect()
    if (
      (triggerRect.width === 0 && triggerRect.height === 0) ||
      triggerRect.bottom < 0 ||
      triggerRect.top > window.innerHeight
    ) {
      onOutOfViewRef.current?.()
      return
    }

    const pad = MENU_LAYOUT_DEFAULTS.viewportPad
    const spaceBelow = Math.max(0, window.innerHeight - triggerRect.bottom - gap - pad)
    const spaceAbove = Math.max(0, triggerRect.top - gap - pad)
    const flipLimit = Math.min(preferredMaxHeight, MENU_LAYOUT_DEFAULTS.flipThreshold)

    let direction: 'down' | 'up' = preferredDirection
    if (preferredDirection === 'down' && spaceBelow < flipLimit && spaceAbove > spaceBelow) {
      direction = 'up'
    } else if (preferredDirection === 'up' && spaceAbove < flipLimit && spaceBelow > spaceAbove) {
      direction = 'down'
    }

    const available = direction === 'down' ? spaceBelow : spaceAbove
    const maxHeight = Math.max(
      MENU_LAYOUT_DEFAULTS.minHeight,
      Math.min(preferredMaxHeight, Math.floor(available)),
    )

    const measuredWidth = menu.offsetWidth || 0
    const rawWidth =
      measuredWidth > 0
        ? Math.max(measuredWidth, matchTriggerWidth ? triggerRect.width : 0)
        : Math.max(matchTriggerWidth ? triggerRect.width : 0, estimatedWidth)
    const menuWidth = Math.min(rawWidth, Math.max(0, window.innerWidth - pad * 2))

    let align: 'left' | 'right' = preferredAlign
    let left =
      preferredAlign === 'right'
        ? triggerRect.right - menuWidth
        : triggerRect.left

    if (
      preferredAlign === 'right' &&
      left < pad &&
      window.innerWidth - triggerRect.left - pad > triggerRect.right - pad
    ) {
      align = 'left'
      left = triggerRect.left
    } else if (
      preferredAlign === 'left' &&
      left + menuWidth > window.innerWidth - pad &&
      triggerRect.right - pad > window.innerWidth - triggerRect.left - pad
    ) {
      align = 'right'
      left = triggerRect.right - menuWidth
    }

    left = Math.max(pad, Math.min(left, window.innerWidth - menuWidth - pad))

    const style: CSSProperties = {
      position: 'fixed',
      margin: 0,
      left: Math.round(left),
      right: 'auto',
      maxHeight,
      ...(matchTriggerWidth ? { minWidth: Math.ceil(triggerRect.width) } : {}),
      ...(direction === 'down'
        ? { top: Math.round(triggerRect.bottom + gap), bottom: 'auto' }
        : {
            bottom: Math.round(window.innerHeight - triggerRect.top + gap),
            top: 'auto',
          }),
    }

    setState((prev) =>
      prev.direction === direction &&
      prev.align === align &&
      prev.maxHeight === maxHeight &&
      prev.style.left === style.left &&
      prev.style.top === style.top &&
      prev.style.bottom === style.bottom &&
      prev.style.minWidth === style.minWidth
        ? prev
        : { direction, align, maxHeight, style },
    )
  }, [
    triggerRef,
    menuRef,
    preferredDirection,
    preferredAlign,
    preferredMaxHeight,
    estimatedWidth,
    gap,
    matchTriggerWidth,
  ])

  useLayoutEffect(() => {
    if (!open) return
    const menu = menuRef.current
    if (!menu) return
    safeShowPopover(menu)
    measure()

    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menu.contains(e.target)) return
      measure()
    }
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => measure())
        : null
    ro?.observe(menu)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', onScroll, true)
      safeHidePopover(menu)
    }
  }, [open, menuRef, measure])

  return state
}
