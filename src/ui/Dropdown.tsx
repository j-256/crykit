import { useEffect, useRef, type PropsWithChildren, type RefObject } from 'react'

const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 6
const MIN_WIDTH = 360
const MAX_WIDTH = 480
const COMPACT_MIN_WIDTH = 320
const COMPACT_MAX_WIDTH = 360
const openDropdowns: HTMLDivElement[] = []

export function Dropdown({ open, id, title, labelledBy, anchorRef, initialFocusRef, onClose, onDismiss, role = 'dialog', size = 'standard', className = '', children }: PropsWithChildren<{ open: boolean; id: string; title: string; labelledBy?: string; anchorRef: RefObject<HTMLElement | null>; initialFocusRef: RefObject<HTMLElement | null>; onClose: () => void; onDismiss: () => void; role?: 'dialog' | 'listbox' | 'group'; size?: 'standard' | 'compact' | 'field' | 'wide'; className?: string }>) {
  const popupRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const dismissRef = useRef(onDismiss)
  closeRef.current = onClose
  dismissRef.current = onDismiss

  useEffect(() => {
    const popup = popupRef.current
    const anchor = anchorRef.current
    if (!open || !popup || !anchor) return
    const viewport = window.visualViewport
    const position = () => {
      const bounds = anchor.getBoundingClientRect()
      const leftEdge = (viewport?.offsetLeft ?? 0) + VIEWPORT_MARGIN
      const topEdge = (viewport?.offsetTop ?? 0) + VIEWPORT_MARGIN
      const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - VIEWPORT_MARGIN * 2
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight) - VIEWPORT_MARGIN * 2
      const below = Math.max(0, bottomEdge - bounds.bottom - ANCHOR_GAP)
      const above = Math.max(0, bounds.top - topEdge - ANCHOR_GAP)
      const availableWidth = rightEdge - leftEdge
      popup.style.maxWidth = `${availableWidth}px`
      if (size === 'field') {
        popup.style.minWidth = `${Math.min(bounds.width, availableWidth)}px`
        popup.style.width = 'max-content'
      } else if (size === 'wide') {
        popup.style.width = `${Math.min(MAX_WIDTH, availableWidth)}px`
      } else {
        const minimum = size === 'compact' ? COMPACT_MIN_WIDTH : MIN_WIDTH
        const maximum = size === 'compact' ? COMPACT_MAX_WIDTH : MAX_WIDTH
        popup.style.width = `${Math.min(Math.max(bounds.width, minimum), maximum, availableWidth)}px`
      }
      // Measure at the larger available height so content that fits below stays there
      // Unconstraining a long list while measuring would reset its scroll position
      popup.style.maxHeight = `${Math.max(above, below)}px`
      // A percentage height on nested controls cannot resolve against an
      // auto-sized popup with only a maximum. Share the measured limit instead
      popup.style.setProperty('--dropdown-height-limit', popup.style.maxHeight)
      const { width, height } = popup.getBoundingClientRect()
      const upwards = height > below && above > below
      popup.style.left = `${Math.max(leftEdge, Math.min(bounds.left, rightEdge - width))}px`
      popup.style.top = `${Math.max(topEdge, upwards ? bounds.top - ANCHOR_GAP - height : bounds.bottom + ANCHOR_GAP)}px`
    }
    openDropdowns.push(popup)
    // Wait for the containing modal to enter the top layer before its dropdown
    const frame = window.requestAnimationFrame(() => {
      // A wide picker on a phone can lose most of its results to wrapping
      // Leave room above a low field on first open, then respect manual scroll
      const narrow = (viewport?.width ?? window.innerWidth) <= MAX_WIDTH
      const lowerHalf = anchor.getBoundingClientRect().top >= (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) / 2
      const alignEnd = size === 'wide' && narrow && lowerHalf
      anchor.scrollIntoView({ block: alignEnd ? 'end' : 'nearest', inline: 'nearest', behavior: 'instant' })
      popup.showPopover({ source: anchor })
      position()
      initialFocusRef.current?.focus({ preventScroll: true })
    })
    const isOutside = (target: EventTarget | null) => popup.matches(':popover-open') && target instanceof Node && !popup.contains(target) && !anchor.contains(target)
    let outsidePointerDown = false
    let restoreFocusOnCleanup = true
    const dismiss = () => {
      restoreFocusOnCleanup = false
      dismissRef.current()
    }
    const pointerDown = (event: PointerEvent) => { outsidePointerDown = openDropdowns.at(-1) === popup && event.isPrimary && event.button === 0 && isOutside(event.target) }
    const pointerCancel = () => { outsidePointerDown = false }
    const click = (event: MouseEvent) => {
      if (!outsidePointerDown || !isOutside(event.target)) return
      outsidePointerDown = false
      if (size !== 'field' && event.target instanceof Element && event.target.closest('[data-definition-trigger]')) return
      // A backdrop click dismisses this layer without also closing its modal
      if (event.target === anchor.closest('dialog')) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      dismiss()
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || openDropdowns.at(-1) !== popup) return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeRef.current()
    }
    const focusIn = (event: FocusEvent) => {
      if (isOutside(event.target) && !outsidePointerDown) dismiss()
    }
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node && popup.contains(event.target))) position()
    }
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    observer.observe(popup)
    const content = new MutationObserver(position)
    content.observe(popup, { childList: true, characterData: true, subtree: true })
    window.addEventListener('resize', position)
    document.addEventListener('scroll', scroll, true)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('pointercancel', pointerCancel, true)
    document.addEventListener('click', click, true)
    document.addEventListener('keydown', keyDown, true)
    document.addEventListener('focusin', focusIn, true)
    // Escape can exit fullscreen before the page receives keydown. An entry notification
    // can also arrive after a picker opened inside the stage and must leave it open
    const fullscreenChange = () => { if (!document.fullscreenElement) dismiss() }
    document.addEventListener('fullscreenchange', fullscreenChange)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      content.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', scroll, true)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointercancel', pointerCancel, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('keydown', keyDown, true)
      document.removeEventListener('focusin', focusIn, true)
      document.removeEventListener('fullscreenchange', fullscreenChange)
      const restoreFocus = popup.contains(document.activeElement) || document.activeElement === document.body
      const index = openDropdowns.indexOf(popup)
      if (index >= 0) openDropdowns.splice(index, 1)
      if (popup.matches(':popover-open')) popup.hidePopover()
      if (restoreFocusOnCleanup && restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true })
    }
  }, [anchorRef, initialFocusRef, open, size])

  // Label presses need a local focus target until the browser forwards the click to their control
  // Otherwise the workspace can receive focus and dismiss the popup before the checkbox toggles
  return open ? <div tabIndex={-1} aria-label={title} aria-labelledby={labelledBy} aria-modal={role === 'dialog' ? false : undefined} className={`definition-dropdown ${className}`} id={id} popover="manual" ref={popupRef} role={role}>{children}</div> : null
}
