import { useRef, useState } from 'react'
import type { CatalogSnapshot, LocalData } from '../domain/types'
import { Button } from './components'
import { checklistName, type ChecklistName } from './gear-checklist'
import { resolveEntity } from './model'

const MAX_PREVIEW_ROWS = 10

function ChecklistPreview({ text }: { text: string }) {
  const preview = useRef<HTMLTextAreaElement>(null)
  const [state, setState] = useState<'idle' | 'pending' | 'copied' | 'manual'>('idle')
  const copy = async () => {
    setState('pending')
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      setState('manual')
      preview.current?.focus()
      preview.current?.select()
    }
  }
  return <div>
    <p>Check any custom item names before copying. The list omits character names and notes.</p>
    <textarea aria-label="Checklist text" readOnly ref={preview} rows={Math.min(MAX_PREVIEW_ROWS, text.split('\n').length)} value={text}/>
    <Button type="button" tone="secondary" disabled={state === 'pending'} onClick={() => void copy()}>Copy checklist</Button>
    <span aria-live="polite">{state === 'copied' ? 'Checklist copied.' : state === 'manual' ? 'Clipboard unavailable. Copy the selected text.' : ''}</span>
  </div>
}

export function GearChecklist({ localData, catalogs, partial, format }: {
  localData: LocalData; catalogs: readonly CatalogSnapshot[]; partial: boolean
  format: (name: ChecklistName) => string
}) {
  const [open, setOpen] = useState(false)
  // Pass only item names to the formatter. Stock notes, character and Playthrough
  // names, saved labels and share URLs never belong in the clipboard projection
  const text = open ? (partial ? 'Partial list · Some selections could not be counted.\n' : '') + format(item => checklistName(item, ref => {
    const definition = resolveEntity(localData, catalogs, ref)
    return definition?.kind === 'item' ? definition.name : undefined
  })) : ''
  return <details className="gear-checklist" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Preview checklist</summary>
    {/* A clipboard result only applies to the exact text that was on screen */}
    {open && <ChecklistPreview key={text} text={text}/>}
  </details>
}
