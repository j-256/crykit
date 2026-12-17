import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './icons'
import './field-help.css'

const POPUP_WIDTH = 320
const VIEWPORT_GAP = 16
const POPUP_OFFSET = 8
const HOVER_CLOSE_DELAY = 180
const FIELD_HELP_OPENED = 'crykit:field-help-opened'

export function FieldHelp({ label, text, iconOnly = false }: { label: string; text: ReactNode; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLSpanElement>(null)
  const wrapper = useRef<HTMLSpanElement>(null)
  const deferredHover = useRef<{ x: number; y: number } | null>(null)
  const closeTimer = useRef<number | null>(null)
  const id = useId()
  useEffect(() => () => { if (closeTimer.current !== null) window.clearTimeout(closeTimer.current) }, [])
  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
    closeTimer.current = null
  }
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const bounds = trigger.current?.getBoundingClientRect()
      if (!bounds) return
      const width = Math.min(POPUP_WIDTH, window.innerWidth - VIEWPORT_GAP * 2)
      const height = popup.current?.offsetHeight ?? 0
      setPosition({
        left: Math.max(VIEWPORT_GAP, Math.min(bounds.left, window.innerWidth - width - VIEWPORT_GAP)),
        top: bounds.bottom + height + VIEWPORT_GAP > window.innerHeight
          ? Math.max(VIEWPORT_GAP, bounds.top - height - POPUP_OFFSET)
          : bounds.bottom + POPUP_OFFSET,
      })
    }
    const dismiss = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    // Focus and hover can belong to different rows when the page scrolls beneath the pointer
    const close = () => setOpen(false)
    document.dispatchEvent(new Event(FIELD_HELP_OPENED))
    document.addEventListener(FIELD_HELP_OPENED, close)
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener(FIELD_HELP_OPENED, close)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <span
    ref={wrapper}
    className="field-help"
    onPointerEnter={event => {
      if (event.pointerType === 'touch') return
      cancelClose()
      // Focusing a label can scroll another trigger under a stationary pointer
      // Entry from outside the document has no previous target and can report zero movement
      if (event.nativeEvent.relatedTarget && document.activeElement?.matches('.field-help-trigger[aria-expanded="true"]')) {
        deferredHover.current = { x: event.clientX, y: event.clientY }
        return
      }
      deferredHover.current = null
      setOpen(true)
    }}
    onPointerMove={event => {
      const start = deferredHover.current
      if (!start || event.pointerType === 'touch') return
      // WebKit can send a zero-delta move on scroll and omit deltas on subsequent movement
      if (event.movementX || event.movementY || event.clientX !== start.x || event.clientY !== start.y) {
        deferredHover.current = null
        setOpen(true)
      }
    }}
    onPointerLeave={() => { if (!wrapper.current?.contains(document.activeElement)) closeTimer.current = window.setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY) }}
    onFocus={() => { cancelClose(); setOpen(true) }}
    onBlur={event => { if (!wrapper.current?.contains(event.relatedTarget as Node)) setOpen(false) }}
  >
    <button ref={trigger} type="button" className={iconOnly ? "field-help-trigger field-help-trigger--icon" : "field-help-trigger"} aria-label={iconOnly ? `About ${label}` : undefined} aria-expanded={open} aria-describedby={open ? id : undefined} onClick={() => setOpen(true)}>{iconOnly ? <Icon name="info"/> : <span className="field-help-trigger-text">{label}</span>}</button>
    {open && <span ref={popup} id={id} role="tooltip" className="field-help-popup" style={position} onMouseEnter={cancelClose}>{text}</span>}
  </span>
}
