'use client'

import { useCallback, useEffect, useState, type RefObject } from 'react'

export type MenuPlacementState = {
  direction: 'down' | 'up'
  align: 'left' | 'right'
  maxHeight: number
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
      112,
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
