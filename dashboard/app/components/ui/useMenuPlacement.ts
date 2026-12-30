'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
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

function getClipBounds(el: HTMLElement): {
  top: number
  bottom: number
  left: number
  right: number
} {
  let top = 0
  let bottom = window.innerHeight
  let left = 0
  let right = window.innerWidth

  let curr = el.parentElement
  while (curr && curr !== document.body && curr !== document.documentElement) {
    const style = window.getComputedStyle(curr)
    const clipY =
      style.overflowY === 'hidden' ||
      style.overflowY === 'clip' ||
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll'
    const clipX =
      style.overflowX === 'hidden' ||
      style.overflowX === 'clip' ||
      style.overflowX === 'auto' ||
      style.overflowX === 'scroll'
    if (clipY || clipX) {
      const r = curr.getBoundingClientRect()
      if (clipY) {
        top = Math.max(top, r.top)
        bottom = Math.min(bottom, r.bottom)
      }
      if (clipX) {
        left = Math.max(left, r.left)
        right = Math.min(right, r.right)
      }
    }
    curr = curr.parentElement
  }
  return { top, bottom, left, right }
}

/**
 * Collision-aware positioning hook for inline menus/popovers.
 * Walks all clipping/scrolling ancestors instead of a hard-coded selector list,
 * flips vertical direction & horizontal alignment, and clamps maxHeight.
 */
export function useMenuPlacement(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  options: {
    preferredDirection?: 'down' | 'up'
    preferredAlign?: 'left' | 'right'
    preferredMaxHeight?: number
    estimatedWidth?: number
  } = {},
): MenuPlacementState {
  const {
    preferredDirection = 'down',
    preferredAlign = 'left',
    preferredMaxHeight = 280,
    estimatedWidth = 220,
  } = options

  const [state, setState] = useState<MenuPlacementState>({
    direction: preferredDirection,
    align: preferredAlign,
    maxHeight: preferredMaxHeight,
  })

  const measure = useCallback(() => {
    const el = triggerRef.current
    if (!el || typeof window === 'undefined') return
    const rect = el.getBoundingClientRect()
    const bounds = getClipBounds(el)
    const spaceBelow = Math.max(0, bounds.bottom - rect.bottom - 10)
    const spaceAbove = Math.max(0, rect.top - bounds.top - 10)

    let direction: 'down' | 'up' = preferredDirection
    if (
      preferredDirection === 'down' &&
      spaceBelow < Math.min(preferredMaxHeight, 200) &&
      spaceAbove > spaceBelow
    ) {
      direction = 'up'
    } else if (
      preferredDirection === 'up' &&
      spaceAbove < Math.min(preferredMaxHeight, 200) &&
      spaceBelow > spaceAbove
    ) {
      direction = 'down'
    }

    const available = direction === 'down' ? spaceBelow : spaceAbove
    const maxHeight = Math.max(
      48,
      Math.min(preferredMaxHeight, Math.floor(available)),
    )

    const spaceRight = bounds.right - rect.left - 8
    const spaceLeft = rect.right - bounds.left - 8
    let align: 'left' | 'right' = preferredAlign
    if (
      preferredAlign === 'right' &&
      spaceLeft < estimatedWidth &&
      spaceRight > spaceLeft
    ) {
      align = 'left'
    } else if (
      preferredAlign === 'left' &&
      spaceRight < estimatedWidth &&
      spaceLeft > spaceRight
    ) {
      align = 'right'
    }

    setState((prev) =>
      prev.direction === direction &&
      prev.align === align &&
      prev.maxHeight === maxHeight
        ? prev
        : { direction, align, maxHeight },
    )
  }, [
    triggerRef,
    preferredDirection,
    preferredAlign,
    preferredMaxHeight,
    estimatedWidth,
  ])

  useEffect(() => {
    if (!open) return
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [open, measure])

  return state
}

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
    preferredMaxHeight = 280,
    estimatedWidth = 220,
    gap = 5,
    matchTriggerWidth = false,
    onOutOfView,
  } = options

  const onOutOfViewRef = useCallback(
    () => onOutOfView?.(),
    [onOutOfView],
  )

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
      onOutOfViewRef()
      return
    }

    const spaceBelow = Math.max(
      0,
      window.innerHeight - triggerRect.bottom - gap - 8,
    )
    const spaceAbove = Math.max(0, triggerRect.top - gap - 8)

    let direction: 'down' | 'up' = preferredDirection
    if (
      preferredDirection === 'down' &&
      spaceBelow < Math.min(preferredMaxHeight, 200) &&
      spaceAbove > spaceBelow
    ) {
      direction = 'up'
    } else if (
      preferredDirection === 'up' &&
      spaceAbove < Math.min(preferredMaxHeight, 200) &&
      spaceBelow > spaceAbove
    ) {
      direction = 'down'
    }

    const available = direction === 'down' ? spaceBelow : spaceAbove
    const maxHeight = Math.max(
      80,
      Math.min(preferredMaxHeight, Math.floor(available)),
    )

    const measuredWidth = menu.offsetWidth || 0
    const rawWidth =
      measuredWidth > 0
        ? Math.max(measuredWidth, matchTriggerWidth ? triggerRect.width : 0)
        : Math.max(matchTriggerWidth ? triggerRect.width : 0, estimatedWidth)
    const menuWidth = Math.min(rawWidth, Math.max(0, window.innerWidth - 16))

    let align: 'left' | 'right' = preferredAlign
    let left =
      preferredAlign === 'right'
        ? triggerRect.right - menuWidth
        : triggerRect.left

    if (
      preferredAlign === 'right' &&
      left < 8 &&
      window.innerWidth - triggerRect.left - 8 > triggerRect.right - 8
    ) {
      align = 'left'
      left = triggerRect.left
    } else if (
      preferredAlign === 'left' &&
      left + menuWidth > window.innerWidth - 8 &&
      triggerRect.right - 8 > window.innerWidth - triggerRect.left - 8
    ) {
      align = 'right'
      left = triggerRect.right - menuWidth
    }

    left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8))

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
    onOutOfViewRef,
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
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', onScroll, true)
      safeHidePopover(menu)
    }
  }, [open, menuRef, measure])

  return state
}
