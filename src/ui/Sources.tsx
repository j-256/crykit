import { createContext, useContext, useId, useRef, useState, type PropsWithChildren, type ReactNode } from 'react'
import { IconButton } from './components'
import { Dropdown } from './Dropdown'
import './sources.css'

const SourcesContext = createContext(false)
// Supply the cited title or value as the anchor so wrapping cannot strand its marker on another row
type SourcesProps = PropsWithChildren<{ label?: string; title?: string; triggerText?: string; anchor?: ReactNode }>

function SourcesPopup({ label = 'Sources', title = label, triggerText, anchor, children }: SourcesProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const anchorRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const close = () => setOpen(false)
  const triggerProps = { 'aria-controls': open ? id : undefined, 'aria-expanded': open, 'aria-haspopup': 'dialog' as const, onClick: () => setOpen(value => !value), ref: anchorRef }
  const trigger = triggerText
    ? <button {...triggerProps} aria-label={label} className="sources-text-trigger" title={label} type="button">{triggerText}</button>
    : <IconButton {...triggerProps} className="sources-trigger" icon="sources" label={label}/>
  return <>
    {anchor !== undefined ? <div className="sources-attached"><div className="sources-anchor">{anchor}</div>{trigger}</div> : trigger}
    <Dropdown anchorRef={anchorRef} className="sources-popup" id={id} initialFocusRef={headingRef} onClose={close} onDismiss={close} open={open} size="compact" title={title}>
      <header className="sources-popup__header"><h3 ref={headingRef} tabIndex={-1}>{title}</h3><IconButton icon="close" label="Close sources" onClick={close}/></header>
      <div className="sources-popup__body"><SourcesContext value={true}>{children}</SourcesContext></div>
    </Dropdown>
  </>
}

export function Sources({ label = 'Sources', title, triggerText, anchor, children }: SourcesProps) {
  const nested = useContext(SourcesContext)
  if (!nested) return <SourcesPopup anchor={anchor} label={label} title={title} triggerText={triggerText}>{children}</SourcesPopup>
  const heading = title ?? (label === 'Sources' ? undefined : label)
  return <>{anchor}<div className="sources-inline">{heading && <h4>{heading}</h4>}{children}</div></>
}
