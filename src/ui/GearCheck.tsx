import { useEffect, useId, useRef, useState } from 'react'
import { definitionModAvailability } from '../catalog/mods'
import { entityDefinitionKey, selectedPlaythrough } from '../domain/core'
import { checkpointGear, summarizeGear } from '../domain/gear'
import { teamMemberName } from '../domain/team-checkpoints'
import type { BuildRevisionId, CatalogSnapshot, GearItem, LocalData, TeamScenario, ValidationReport } from '../domain/types'
import { DefinitionArtwork } from './GameIcon'
import { StockButton } from './ItemStock'
import { NavigationLink } from './NavigationLink'
import { copyLabel, gearSupply, gearUsage, needsAttention } from './gear-presentation'
import { Icon } from './icons'
import { ownRecordValue, resolveEntity } from './model'
import { useNavigation, type AppRoute } from './navigation'
import { readRouteViewState, writeRouteViewState } from './navigation/history'
import { routeForSearchTarget } from './search-navigation'
import './gear-check.css'

interface Context {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly disabled?: boolean
}

type GearSource =
  | { kind: 'team' | 'build'; id: string; slots: readonly (BuildRevisionId | null)[]; label: string }
  | { kind: 'party'; scenario: TeamScenario; report: ValidationReport }

interface GearVisit {
  readonly needsOnly: boolean
  readonly includeProtected: boolean
  readonly link: string
}

function memberLabel(localData: LocalData, source: GearSource) {
  if (source.kind === 'build') return () => undefined
  const playthrough = selectedPlaythrough(localData)
  const members = source.kind === 'party'
    ? source.scenario.memberIds.map(id => ({ id, name: playthrough && ownRecordValue(playthrough.characters, id)?.name }))
    : source.slots.map((id, index) => ({
      id: String(index), name: id ? teamMemberName(localData, id, `Member ${index + 1}`) : undefined,
    }))
  const labels = new Map(members.map(({ id, name }, index) => [
    id, !name ? `Member ${index + 1}` : members.some((other, i) => index !== i && other.name === name) ? `${name} (slot ${index + 1})` : name,
  ]))
  return (id: string) => labels.get(id) ?? 'Unknown member'
}

function observation(localData: LocalData, { stock }: GearItem) {
  if (stock.kind === 'unchecked' || !stock.positionId) return undefined
  const playthrough = selectedPlaythrough(localData)
  return playthrough && ownRecordValue(playthrough.inventory, stock.positionId)
}

function GearRow({ item, localData, catalogs, disabled, memberName, onStock, onReference, returnTo }: Context & {
  returnTo?: string
  item: GearItem
  memberName: ReturnType<typeof memberLabel>
  onStock: () => void
  onReference: (route: AppRoute, link: string) => void
}) {
  const sources = gearUsage(item, memberName).map(source => ({
    ...source, entity: resolveEntity(localData, catalogs, source.ref),
  }))
  const position = observation(localData, item)
  const supply = gearSupply(item)
  // A first observation pins a version. When the plan uses several, let the player choose which one to record
  const chooseSource = Boolean(supply && !position && sources.length > 1)
  const editable = sources.find(source => source.entity?.kind === 'item')
  const protectedCount = position?.protectedQuantity ?? 0
  return <li className="gear-row" data-stock={item.stock.kind}>
    <div className="gear-row__identity">
      {sources.map(({ ref, entity, uses }, index) => {
        const key = entityDefinitionKey(ref)
        const { requiredMod } = definitionModAvailability(localData, ref, undefined, catalogs)
        const label = (entity?.name ?? 'Item unavailable') + (sources.length > 1 ? ` · Source ${index + 1}` : '')
        return <div className="gear-source" key={key}>
          <DefinitionArtwork localData={localData} catalogs={catalogs} value={ref}/>
          <div>
            {entity?.kind === 'item' ? <NavigationLink data-gear-return={returnTo === key || undefined} route={routeForSearchTarget({ kind: 'definition', ref })}
              onNavigate={route => onReference(route, key)}>{label}</NavigationLink>
              : <strong>Item unavailable</strong>}
            {requiredMod && <span className="gear-source__mod">{requiredMod}</span>}
            <div className="gear-source__uses">{uses.map((use, i) => <span key={i}>{use}</span>)}</div>
            {chooseSource && entity?.kind === 'item' && <StockButton item={ref} name={label} editing={false} disabled={disabled} onOpen={onStock}/>}
          </div>
        </div>
      })}
    </div>
    <div className="gear-row__amount">
      <strong>Need {item.required}</strong>
      {supply && <span>{supply.available}</span>}
    </div>
    {supply && <div className="gear-row__status">
      <strong><Icon name={needsAttention(item) ? 'warning' : 'check'}/>{supply.label}</strong>
      {protectedCount > 0 && item.stock.kind !== 'protected' && <span>{protectedCount} protected</span>}
      {position?.wishlist && <span>Wishlist</span>}
    </div>}
    {supply && !chooseSource && editable?.entity && <StockButton item={editable.ref} name={editable.entity.name} editing={Boolean(position)} disabled={disabled} onOpen={onStock}/>}
  </li>
}

const TITLES = { team: 'Team gear', build: 'Build gear', party: 'Party gear' } as const

export function GearCheck(props: Context & { source: GearSource }) {
  const { localData, source } = props
  const identity = source.kind === 'party' ? source.scenario.id : source.id
  const visitKey = JSON.stringify(['gear', localData.id, localData.selectedPlaythroughId, source.kind, identity])
  return <GearDisclosure {...props} key={visitKey} visitKey={visitKey}/>
}

function GearDisclosure({ localData, catalogs, source, disabled, visitKey }: Context & { source: GearSource; visitKey: string }) {
  const navigation = useNavigation()
  const playthrough = selectedPlaythrough(localData)
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const filter = useRef<HTMLButtonElement>(null)
  const stockOpened = useRef(false)
  const stockOpen = navigation.route.overlays[0]?.kind === 'stock'
  const [visit] = useState(() => typeof window === 'undefined' ? undefined : readRouteViewState<GearVisit>(visitKey))
  const [open, setOpen] = useState(Boolean(visit))
  const [needsOnly, setNeedsOnly] = useState(visit?.needsOnly === true)
  const [includeProtected, setIncludeProtected] = useState(visit?.includeProtected === true)
  const policy = source.kind === 'party' ? source.scenario.inventoryPolicy : undefined
  const checked = Boolean(playthrough && (policy?.enforceStock ?? true))
  const revisions = source.kind === 'party' ? [] : source.slots.map(id => id ? ownRecordValue(localData.buildRevisions, id) : null)
  const incomplete = source.kind === 'party'
    ? source.report.issues.some(issue => issue.code === 'BUILD_REVISION_REFERENCE_MISSING' || issue.code === 'CHARACTER_REFERENCE_MISSING')
    : revisions.includes(undefined)
  const { items, skipped } = source.kind === 'party' ? source.report.gear
    : checkpointGear(localData, revisions.map(revision => revision ?? null), includeProtected)
  const summary = summarizeGear(items)
  const needs = items.filter(needsAttention)
  const visible = checked && needsOnly ? needs : items
  const hasProtected = items.some(item => observation(localData, item)?.protectedQuantity)
  const memberName = memberLabel(localData, source)
  const title = TITLES[source.kind]
  const label = source.kind === 'party' ? source.scenario.label : source.label

  useEffect(() => {
    // Return to the pinned source after Reference. A changed observation may have removed it from the filtered list
    if (!visit || !panel.current) return
    writeRouteViewState(visitKey, undefined)
    for (let parent = panel.current.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true
    }
    const link = panel.current.querySelector<HTMLAnchorElement>('[data-gear-return]')
    const target = link ?? filter.current
    target?.focus({ preventScroll: true })
  }, [visit, visitKey])

  useEffect(() => {
    if (stockOpen || !stockOpened.current) return
    stockOpened.current = false
    // The editing button normally restores focus itself. It can disappear when the last missing copy is recorded
    if (document.activeElement === document.body) filter.current?.focus()
  }, [stockOpen])

  if (revisions.some(revision => revision?.publicSourceContext) || (!items.length && !skipped && !incomplete)) return null
  const onReference = (route: AppRoute, link: string) => {
    writeRouteViewState(visitKey, { needsOnly, includeProtected, link } satisfies GearVisit)
    if (!navigation.navigate(route)) writeRouteViewState(visitKey, undefined)
  }
  return <div className="gear-check">
    <button type="button" className="gear-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
      <Icon name="chest"/><strong>{title}</strong>
      <span>{copyLabel(summary.required)} · {items.length} {items.length === 1 ? 'item' : 'items'}{(incomplete || skipped > 0) && ' · Partial list'}</span>
      <Icon name="chevron-down"/>
    </button>
    <div hidden={!open} id={panelId} role="region" aria-label={title} ref={panel}>
      {open && <>
        <div className="gear-controls">
          <div>
            <div className="gear-context">{label}{checked && ` · ${playthrough?.label}`}</div>
            {items.length > 0 && (checked ? <div className="gear-totals" role="status">
              <strong>{summary.confirmed} of {copyLabel(summary.required)} confirmed</strong>
              {summary.missing > 0 && <span className="gear-missing">{summary.missing} missing</span>}
              {summary.protected > 0 && <span>{summary.protected} protected</span>}
              {summary.uncertain > 0 && <span>{summary.uncertain} to check</span>}
            </div> : <p>{playthrough ? 'Stock checks are off for this party plan.' : 'Select a Playthrough to check stock.'}</p>)}
          </div>
          {items.length > 0 && checked && <div aria-label="Filter gear" className="segmented gear-filters" role="group">
            <button aria-pressed={!needsOnly} onClick={() => setNeedsOnly(false)} type="button">All items</button>
            <button aria-pressed={needsOnly} onClick={() => setNeedsOnly(true)} ref={filter} type="button">Needs attention ({needs.length})</button>
          </div>}
        </div>
        {hasProtected && (policy ? <p className="gear-policy">{policy.includeProtected ? 'This plan includes protected copies.' : 'This plan keeps protected copies in reserve.'}</p>
          : <label className="gear-policy"><input type="checkbox" checked={includeProtected} onChange={event => setIncludeProtected(event.target.checked)}/>Include protected copies</label>)}
        {incomplete && <p className="gear-warning">A member or checkpoint is unavailable. Totals cover only the entries shown.</p>}
        {skipped > 0 && <p className="gear-warning">{skipped} {skipped === 1 ? 'selection is' : 'selections are'} outside the Game Setup and excluded from totals.</p>}
        {disabled && <p className="gear-warning">Finish editing to update inventory. Counts use the saved checkpoint.</p>}
        {visible.length > 0 ? <ul className="gear-rows">{visible.map(item =>
          <GearRow key={entityDefinitionKey(item.ref)} item={item} localData={localData} catalogs={catalogs} disabled={disabled}
            memberName={memberName} returnTo={visit?.link} onReference={onReference} onStock={() => { stockOpened.current = true }}/>
        )}</ul> : <p className="gear-empty">{items.length ? 'All listed gear is covered.' : 'No gear could be counted.'}</p>}
      </>}
    </div>
  </div>
}
