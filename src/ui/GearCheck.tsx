import { useContext, useEffect, useId, useRef, useState } from 'react'
import { entityDefinitionKey, selectedPlaythrough } from '../domain/core'
import { checkpointGear, summarizeGear } from '../domain/gear'
import type { CatalogSnapshot, GearItem, LocalData } from '../domain/types'
import type { GearShop, ShopChoices } from '../domain/gear-shopping'
import { Button } from './components'
import { GearFinder } from './deferred-screens'
import { GearChecklist } from './GearChecklist'
import { GearIdentity, type GearActions } from './GearIdentity'
import { StockButton } from './ItemStock'
import { packingList } from './gear-checklist'
import { GearCountContext } from './gear-count-context'
import { gearCountList } from './gear-counts'
import { copyLabel, gearItemDetails, gearMemberLabel, gearObservation, missingGearReferences, needsAttention, type GearSource } from './gear-presentation'
import { Icon } from './icons'
import { ownRecordValue } from './model'
import { routeWithOverlay, useNavigation, type AppRoute } from './navigation'
import { readRouteViewState, writeRouteViewState } from './navigation/history'
import { useStockReturnFocus } from './useStockReturnFocus'
import './gear-check.css'

interface Context {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly disabled?: boolean
  readonly draft?: {
    readonly filter?: DraftGearFilter
    readonly select: (filter?: DraftGearFilter) => void
    readonly showSlot: NonNullable<GearActions['onShowDraftSlot']>
  }
}

export type DraftGearFilter = 'all' | 'needs'
type GearView = DraftGearFilter | 'find'

interface GearVisit {
  readonly view: GearView
  readonly shops: ShopChoices
  readonly includeProtected: boolean
  readonly link: string
}

function GearRow({ item, memberName, ...actions }: GearActions & {
  item: GearItem
  memberName: ReturnType<typeof gearMemberLabel>
}) {
  const { localData, catalogs, disabled, onStock } = actions
  const details = gearItemDetails(localData, catalogs, item, memberName)
  const { position, supply, chooseSource, editable } = details
  const protectedCount = position?.protectedQuantity ?? 0
  return <li className="gear-row" data-stock={item.stock.kind} data-draft={actions.onShowDraftSlot ? true : undefined}>
    <GearIdentity {...actions} details={details}/>
    <div className="gear-row__amount">
      <strong>Need {item.required}</strong>
      {supply && <span>{supply.available}</span>}
    </div>
    {supply && <div className="gear-row__status">
      <strong><Icon name={needsAttention(item) ? 'warning' : 'check'}/>{supply.label}</strong>
      {protectedCount > 0 && item.stock.kind !== 'protected' && <span>{protectedCount} protected</span>}
      {position?.wishlist && <span>Wishlist</span>}
    </div>}
    {!actions.onShowDraftSlot && supply && !chooseSource && editable?.entity && <StockButton item={editable.ref} name={editable.entity.name} editing={Boolean(position)} disabled={disabled} onOpen={onStock}/>}
  </li>
}

const TITLES = { team: 'Team gear', build: 'Build gear', party: 'Party gear' } as const

export function GearCheck(props: Context & { source: GearSource }) {
  const { localData, source } = props
  const identity = source.kind === 'party' ? source.scenario.id : source.id
  const visitKey = JSON.stringify(['gear', localData.id, localData.selectedPlaythroughId, source.kind, identity])
  return <GearDisclosure {...props} key={visitKey} visitKey={visitKey}/>
}

function GearDisclosure({ localData, catalogs, source, disabled, draft, visitKey }: Context & { source: GearSource; visitKey: string }) {
  const navigation = useNavigation()
  const openCountList = useContext(GearCountContext)
  const playthrough = selectedPlaythrough(localData)
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const filter = useRef<HTMLButtonElement>(null)
  const countButton = useRef<HTMLButtonElement>(null)
  const returnToCount = useStockReturnFocus(countButton, true)
  const onStock = useStockReturnFocus(filter)
  // The editor only moves within its unsaved loadout. A saved checkpoint's
  // return link or stock override must not carry into this preview
  const [visit] = useState(() => draft || typeof window === 'undefined' ? undefined : readRouteViewState<GearVisit>(visitKey))
  const [savedOpen, setSavedOpen] = useState(Boolean(visit))
  const [savedView, setSavedView] = useState<GearView>(visit?.view ?? 'all')
  const open = draft ? draft.filter !== undefined : savedOpen
  const view = draft ? draft.filter ?? 'all' : savedView
  const select = draft?.select ?? setSavedView
  const toggle = () => draft ? draft.select(open ? undefined : 'all') : setSavedOpen(!open)
  const [shops, setShops] = useState<ShopChoices>(visit?.shops ?? {})
  const [includeProtected, setIncludeProtected] = useState(visit?.includeProtected === true)
  const policy = source.kind === 'party' ? source.scenario.inventoryPolicy : undefined
  const checked = Boolean(playthrough && (policy?.enforceStock ?? true))
  const revisions = source.kind === 'party' ? [] : source.slots.map(id => id ? ownRecordValue(localData.buildRevisions, id) : null)
  const incomplete = source.kind === 'party'
    ? missingGearReferences(source.report)
    : revisions.includes(undefined)
  const { items, skipped } = source.kind === 'party' ? source.report.gear
    : checkpointGear(localData, revisions.map(revision => revision ?? null), includeProtected)
  const partial = incomplete || skipped > 0
  const summary = summarizeGear(items)
  const needs = items.filter(needsAttention)
  const visible = checked && view === 'needs' ? needs : items
  const find = checked && view === 'find'
  const hasProtected = items.some(item => gearObservation(localData, item)?.protectedQuantity)
  const memberName = gearMemberLabel(localData, source)
  const title = TITLES[source.kind]
  const label = source.kind === 'party' ? source.scenario.label : source.label
  const hint = needs.length ? `${needs.length} to review` : checked && items.length ? 'Covered' : undefined

  useEffect(() => {
    // Return to the pinned source after Reference or the map. A stock change can remove it from the filtered list
    if (!visit || !panel.current) return
    writeRouteViewState(visitKey, undefined)
    for (let parent = panel.current.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true
    }
    const link = panel.current.querySelector<HTMLAnchorElement>('[data-gear-return]')
    const target = link ?? filter.current
    target?.focus({ preventScroll: true })
  }, [visit, visitKey])

  if (revisions.some(revision => revision?.publicSourceContext) || (!items.length && !skipped && !incomplete)) return null
  const onReference = (route: AppRoute, link: string) => {
    writeRouteViewState(visitKey, { view, shops, includeProtected, link } satisfies GearVisit)
    if (!navigation.navigate(route)) writeRouteViewState(visitKey, undefined)
  }
  const countItems = find ? items.filter(item => item.stock.kind === 'short') : visible
  const countGear = (shop?: GearShop) => {
    if (!openCountList || disabled || draft || !checked || navigation.route.overlays.length) return false
    const parent = navigation.href({ ...navigation.route, query: {} })
    const list = gearCountList(localData, catalogs, shop ?? countItems, memberName, parent, label, partial)
    if (!shop) countButton.current?.focus({ preventScroll: true })
    if (!navigation.navigate(routeWithOverlay(navigation.route, { kind: 'stock', counts: true }))) return false
    openCountList(list)
    if (!shop) returnToCount()
    onStock()
    return true
  }
  return <div className="gear-check">
    <button type="button" className="gear-toggle" aria-expanded={open} aria-controls={panelId} onClick={toggle}>
      <Icon name="chest"/><strong>{title}</strong>
      <span>{copyLabel(summary.required)} · {items.length} {items.length === 1 ? 'item' : 'items'}{partial ? ' · Partial list' : hint && ` · ${hint}`}</span>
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
          {openCountList && !draft && checked && countItems.length > 0 && <Button ref={countButton} icon="edit" disabled={disabled} type="button" tone="secondary" onClick={() => countGear()}>Count gear</Button>}
          {items.length > 0 && checked && <div aria-label="Filter gear" className="segmented gear-filters" role="group">
            <button aria-pressed={view === 'all'} onClick={() => select('all')} type="button">All items</button>
            <button aria-pressed={view === 'needs'} onClick={() => select('needs')} ref={find ? undefined : filter} type="button">Needs attention ({needs.length})</button>
            {!draft && (summary.missing > 0 || find) && <button aria-pressed={find} onClick={() => setSavedView('find')} ref={find ? filter : undefined} type="button">Find gear</button>}
          </div>}
        </div>
        {hasProtected && (policy || draft ? <p className="gear-policy">{policy?.includeProtected ? 'This plan includes protected copies.' : 'This plan keeps protected copies in reserve.'}</p>
          : <label className="gear-policy"><input type="checkbox" checked={includeProtected} onChange={event => setIncludeProtected(event.target.checked)}/>Include protected copies</label>)}
        {incomplete && <p className="gear-warning">A member or checkpoint is unavailable. Totals cover only the entries shown.</p>}
        {skipped > 0 && <p className="gear-warning">{skipped} {skipped === 1 ? 'selection is' : 'selections are'} outside the Game Setup and excluded from totals.</p>}
        {disabled && !draft && <p className="gear-warning">Finish editing to update inventory. Counts use the saved checkpoint.</p>}
        {find ? summary.missing > 0
          ? <GearFinder localData={localData} catalogs={catalogs} source={source} items={items} disabled={disabled} partial={partial}
            choices={shops} onChoose={setShops} onReview={openCountList && countGear} onStock={onStock} onReference={onReference} returnTo={visit?.link}/>
          : <p className="gear-empty">No confirmed shortages.{needs.length > 0 && ' See Needs attention for the remaining checks.'}</p>
          : visible.length > 0 ? <ul className="gear-rows">{visible.map(item =>
          <GearRow key={entityDefinitionKey(item.ref)} item={item} localData={localData} catalogs={catalogs} disabled={disabled}
            memberName={memberName} returnTo={visit?.link} onReference={onReference} onStock={onStock} onShowDraftSlot={draft?.showSlot}/>
        )}</ul> : <p className="gear-empty">{items.length ? 'All listed gear is covered.' : 'No gear could be counted.'}</p>}
        {!find && visible.length > 0 && <GearChecklist key={view} localData={localData} catalogs={catalogs} partial={partial}
          format={name => packingList(visible, name, checked && view === 'needs')}/>}
      </>}
    </div>
  </div>
}
