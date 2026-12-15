import { teamSlotForViewId } from '../domain/team-checkpoints'
import { useMemo, useRef, useState } from 'react'
import type { BuildRevisionId, CatalogSnapshot, LocalData, SlotDefinition } from '../domain/types'
import type { CheckpointStock } from '../domain/gear'
import { SUGGESTED_BUILD_SLOTS } from '../domain/build-planning'
import { subCommandLabel } from './definition-fields'
import { draftCheckpointChoices, type TeamGearEdit } from './gear-presentation'
import { Button, Field } from './components'
import { entityName, resolveEntity } from './model'
import { Sheet } from './Sheet'
import './team-checkpoint-picker.css'

const CHECKPOINT_PAGE_SIZE = 30

export function teamCheckpointOptions(localData: LocalData, catalogs: readonly CatalogSnapshot[], selectedId: BuildRevisionId | null) {
  return Object.values(localData.buildRevisions).flatMap(revision => {
    if (teamSlotForViewId(localData, revision.id)) return []
    const build = localData.builds[revision.buildId]
    if (!build || build.archived && revision.id !== selectedId) return []
    const setup = localData.gameSetups[revision.gameSetupRevisionId]
    const secondary = revision.content.secondaryClass ? resolveEntity(localData, catalogs, revision.content.secondaryClass) : undefined
    const className = revision.content.primaryClass ? entityName(localData, catalogs, revision.content.primaryClass) : 'No class selected'
    const command = secondary ? subCommandLabel({ name: secondary.name, record: secondary }) : revision.content.secondaryClass ? entityName(localData, catalogs, revision.content.secondaryClass) : 'No sub-command'
    const equipment = (setup?.slots.length ? setup.slots : SUGGESTED_BUILD_SLOTS).flatMap(slot => {
      const selection = revision.content.equipment[slot.id]
      return selection ? [`${slot.label}: ${entityName(localData, catalogs, selection.ref)}`] : []
    })
    const label = `${build.title} · r${revision.revision}`
    return [{ revision, label, title: build.title, className, command, equipment, setup: setup?.label ?? 'Game Setup unavailable', sample: build.tags.includes('sample'), archived: Boolean(build.archived), search: [label, revision.note, className, command, ...equipment, setup?.label].join(' ').toLocaleLowerCase() }]
  }).sort((left, right) => left.sample === right.sample ? left.title.localeCompare(right.title) || right.revision.revision - left.revision.revision : left.sample ? 1 : -1)
}

function fullyStocked(stock: CheckpointStock | undefined) {
  return Boolean(stock && stock.required > 0 && stock.confirmed === stock.required && !stock.skipped)
}

function TeamStock({ stock }: { stock: CheckpointStock }) {
  const { confirmed, required, uncertain, missing, protected: reserved, skipped } = stock
  const details = [
    'Team gear',
    required ? `${confirmed} of ${required} confirmed` : skipped ? undefined : 'No equipment selected',
    missing && `${missing} missing`, reserved && `${reserved} protected`, uncertain && `${uncertain} to check`,
    skipped && `${skipped} outside the Team setup`,
  ].filter(Boolean)
  const status = missing ? 'short' : fullyStocked(stock) ? 'covered' : required || skipped ? 'unknown' : undefined
  return <small className="team-checkpoint-picker__stock" data-stock={status}>{details.join(' · ')}</small>
}

export function TeamCheckpointPicker({ team: { slots, member }, equipmentSlots, localData, catalogs, disabled, onChange }: {
  readonly team: TeamGearEdit
  readonly equipmentSlots?: readonly SlotDefinition[]
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly disabled: boolean
  readonly onChange: (value: BuildRevisionId | null) => void
}) {
  const slotNumber = member + 1
  const value = slots[member] ?? null
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [showSamples, setShowSamples] = useState(true)
  const [stockOnly, setStockOnly] = useState(false)
  const [limit, setLimit] = useState(CHECKPOINT_PAGE_SIZE)
  const searchRef = useRef<HTMLInputElement>(null)
  const { options, playthrough } = useMemo(() => {
    // Each Team slot has its own picker. Resolve searchable source facts and
    // index inventory only for the open one, independently of search text
    if (!open) return { options: [] }
    const gear = equipmentSlots && draftCheckpointChoices(localData, equipmentSlots, { slots, member })
    const options = teamCheckpointOptions(localData, catalogs, value).map(option => ({
      ...option, stock: gear?.assess(option.revision),
    }))
    return { options, playthrough: gear?.playthrough }
  }, [catalogs, equipmentSlots, localData, member, open, slots, value])
  const normalized = query.trim().toLocaleLowerCase()
  const filteringStock = playthrough !== undefined && stockOnly
  const matching = options.filter(option => (showSamples || !option.sample) && (!filteringStock || fullyStocked(option.stock)) && (!normalized || option.search.includes(normalized)))
  const choose = (id: BuildRevisionId | null) => { onChange(id); setOpen(false) }
  return <div className="team-checkpoint-picker">
    <Button aria-label={`Choose checkpoint for Team slot ${slotNumber}`} aria-haspopup="dialog" data-revision-id={value ?? ''} disabled={disabled} icon="search" onClick={() => setOpen(true)} tone="secondary" type="button">{value ? 'Change checkpoint' : 'Choose a build checkpoint'}</Button>
    <Sheet open={open} scrollOnShortScreens title={`Choose checkpoint for Team slot ${slotNumber}`} initialFocusRef={searchRef} onClose={() => setOpen(false)} footer={value && <Button className="team-checkpoint-picker__clear" onClick={() => choose(null)} tone="quiet" type="button">Clear this Team slot</Button>}>
      <div className="team-checkpoint-picker__search">
        <Field label="Search build checkpoints" hint="Name, class, command, gear, setup or note."><input autoComplete="off" onChange={event => { setQuery(event.target.value); setLimit(CHECKPOINT_PAGE_SIZE) }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (matching.length === 1) choose(matching[0]!.revision.id) } }} ref={searchRef} type="search" value={query}/></Field>
        <div className="cluster">
          <label className="check-row"><input checked={showSamples} onChange={event => { setShowSamples(event.target.checked); setLimit(CHECKPOINT_PAGE_SIZE) }} type="checkbox"/><span>Show sample builds</span></label>
          {playthrough !== undefined && <label className="check-row"><input checked={stockOnly} onChange={event => { setStockOnly(event.target.checked); setLimit(CHECKPOINT_PAGE_SIZE) }} type="checkbox"/><span>All Team gear in stock</span></label>}
        </div>
        {playthrough !== undefined && <p className="field__hint">Team totals use stock from {playthrough} and exclude protected copies.</p>}
      </div>
      <p aria-live="polite">{matching.length} {matching.length === 1 ? 'checkpoint' : 'checkpoints'} found</p>
      <ul aria-label="Build checkpoints" className="team-checkpoint-picker__results">{matching.slice(0, limit).map(option =>
        <li key={option.revision.id}>
          <button aria-pressed={option.revision.id === value} className="team-checkpoint-picker__option" data-revision-id={option.revision.id} onClick={() => choose(option.revision.id)} type="button">
            <strong>{option.label}</strong>
            <span>{option.className} · {option.command}</span>
            <small>{option.setup}{option.sample ? ' · Sample build' : ''}{option.archived ? ' · Archived build' : ''}</small>
            <small>{option.equipment.join(' · ') || 'No equipment selected'}</small>
            {option.revision.note && <small>{option.revision.note}</small>}
            {option.revision.id === value && <small>Selected checkpoint</small>}
            {option.stock ? <TeamStock stock={option.stock}/> : playthrough !== undefined && <small>Team stock check unavailable</small>}
          </button>
        </li>
      )}</ul>
      {!matching.length && <p>No checkpoints match. Try another search{!showSamples && ' or show sample builds'}.{filteringStock && ' Uncheck All Team gear in stock to include incomplete checks and shortages.'}</p>}
      {matching.length > limit && <Button onClick={() => setLimit(value => value + CHECKPOINT_PAGE_SIZE)} tone="secondary" type="button">Show more checkpoints</Button>}
    </Sheet>
  </div>
}
