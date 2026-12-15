import { summarizeGear, type GearDemand } from '../domain/gear'
import { gearSupply, type GearChoices } from './gear-presentation'
import { equipmentRole, isWeapon } from '../domain/mechanics-facts'
import { readRouteViewState, writeRouteViewState } from './navigation/history'
import { Select } from './Select'
import { statColorStyle } from './stat-colors'
import { BuildLibraryImport } from './BuildLibraryImport'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react'
import { passiveRoles } from '../domain/passive-roles'
import { nativeDefinitionLabel, nativeDisplayName } from '../domain/native-game'
import { entityDefinitionKey, logicalEntityKey } from '../domain'
import type { BuildRevisionContent, CatalogEntityKind, EntityRef, GameSetupRevision, SlotDefinition } from '../domain/types'
import { modListPriority } from '../domain/mods'
import { definitionModAvailability, modPlanningReason } from '../catalog/mods'
import { assessEquipmentPermission, type BuildEquipmentPermissions } from '../domain/build-mechanics'
import { Dropdown } from './Dropdown'
import { definitionKindLabel, findDefinitionOption, useDefinitionLibrary, type DefinitionOption } from './definitions'
import { Icon, type IconName } from './icons'
import { DefinitionArtwork, GameIcon } from './GameIcon'
import { matchesEquipmentSlot, matchesSlot, subCommandLabel } from './definition-fields'
import { definitionChoiceSourceLabel, ppCostLabel, similarNameOptions } from './build-evidence'
import { BuildSelectionDetails, BuildSelectionFacts, PickerClassCommand, PickerClassProficiencies, isNativeMonk } from './BuildSelectionDetails'
import { HistoricalInnateLearningBadge, ModBadge } from './DefinitionModLabel'
import { preferredDefinitionChoices } from './definition-preferences'
import { Button, InlineNotice } from './components'
import { useBuildModSelection } from './BuildModSelectionGate'
import { buildReferenceName } from '../domain/build-reference-names'
import { PICKER_STAT_FIELDS, pickerAvailableForSetup, pickerCategoryKey, pickerEquipmentAssessment, pickerHandedness, pickerListedStat, pickerRemainingPp, pickerSearchEntry, pickerSearchMatch } from './build-picker'
import { referenceCategoryLabel } from './reference-categories'
import './build-picker.css'

export const BUILD_DEFINITION_PAGE_SIZE = 100
const MAX_CONFLICT_EXAMPLES = 3
const FIELD_ICONS: Readonly<Record<string, IconName>> = Object.freeze({ Class: 'crystal', 'Sub-command': 'tome', 'Main hand': 'sword', 'Off hand': 'shield', Head: 'character', Body: 'chest', 'Accessory 1': 'ring', 'Accessory 2': 'ring' })
export interface DefinitionChoiceGroup {
  readonly key: string
  readonly label: string
  readonly refs: readonly EntityRef[]
}
// The optional clear choice precedes index zero so definition indices stay stable across groups
const EMPTY_CHOICE_INDEX = -1

// Keep Compare and filter controls out of the combobox list. The touch layout
// shares rows between the listbox and its sibling actions. Reserve the first
// row for the empty option, then a heading, choice and action per result
// The last row holds Show more when the results are paginated
const FIRST_RESULT_TRACK = 2
const RESULT_TRACKS = 3
const resultTrack = (index: number) => FIRST_RESULT_TRACK + index * RESULT_TRACKS
const NO_PRIORITY_GROUPS: readonly DefinitionChoiceGroup[] = []

interface PickerReturn {
  label: string
  query: string
  key: string
  link: string
  expanded: boolean
  comparisonTop: number
  resultsTop: number
  category: string
  sort: string
  includeUnavailable: boolean
  includeAlternatives: boolean
  compatibleOnly: boolean
  withinPp: boolean
  enoughStock: boolean
}
const PICKER_RETURN = 'buildComparison'

function ChoiceStock({ demand, choices, detailed = false }: { demand: GearDemand; choices: GearChoices; detailed?: boolean }) {
  const { stock, required } = demand
  const supply = gearSupply(demand)
  if (!supply || (!detailed && required === 1 && stock.kind === 'unknown' && !stock.positionId)) return null
  const { missing, protected: reserved } = summarizeGear([demand])
  const label = [
    (detailed || required > 1) && `${choices.scope} needs ${required}`,
    (detailed || stock.kind === 'covered') && supply.available,
    stock.kind !== 'covered' && supply.label,
    missing && reserved && `${reserved} protected`,
  ].filter(Boolean).join(' · ')
  return <small className="picker-stock" data-stock={stock.kind} title={`${choices.playthrough} · ${supply.available}`}>{label}</small>
}

function BuildPickerToolbar({ activeCount, expanded, onToggle, onChooseLibrary, children }: PropsWithChildren<{ activeCount: number; expanded: boolean; onToggle: () => void; onChooseLibrary?: () => void }>) {
  const id = useId()
  return <div className="build-picker-toolbar">
    <button aria-controls={id} aria-expanded={expanded} className="build-picker-filter-toggle" onClick={onToggle} type="button"><Icon name="chevron-down"/>Search filters{activeCount > 0 && <small>{activeCount} active</small>}</button>
    <BuildLibraryImport onChooseLibrary={onChooseLibrary}/>
    <div className="build-picker-filters__controls" hidden={!expanded} id={id}>{children}</div>
  </div>
}

export function BuildDefinitionField({ label, allowedKinds, value, open, query, resultLimit, allowEmpty = true, showSelectionDetails = true, gameSetup, equipmentPermissions, equipmentSlot, gearChoices, buildContent, equipmentSlots, passiveIndex, excludedRefs, priorityGroups = NO_PRIORITY_GROUPS, otherGroupLabel = 'Other choices', onOpen, onClose, onDismiss, onQueryChange, onResultLimitChange, onChange, onInspect, onConfigureMod }: {
  label: string
  allowedKinds: readonly CatalogEntityKind[]
  value: EntityRef | null
  open: boolean
  query: string
  resultLimit: number
  allowEmpty?: boolean
  showSelectionDetails?: boolean
  gameSetup?: GameSetupRevision
  equipmentPermissions?: BuildEquipmentPermissions
  equipmentSlot?: SlotDefinition
  gearChoices?: GearChoices
  buildContent?: BuildRevisionContent
  equipmentSlots?: readonly SlotDefinition[]
  passiveIndex?: number
  excludedRefs?: readonly EntityRef[]
  priorityGroups?: readonly DefinitionChoiceGroup[]
  otherGroupLabel?: string
  onOpen: () => void
  onClose: () => void
  onDismiss: () => void
  onQueryChange: (query: string) => void
  onResultLimitChange: (limit: number) => void
  onChange: (value: EntityRef | null) => void
  onConfigureMod?: (name: string) => void
  onInspect: (option: DefinitionOption | undefined) => void
}) {
  const { localData, catalogs, planningOptions: options, availablePlanningOptions: libraryOptions, onRequestBundledSearch, bundledSearchPending, bundledSearchError } = useDefinitionLibrary()
  useEffect(() => { if (open) onRequestBundledSearch() }, [open, onRequestBundledSearch])
  const selectedBase = findDefinitionOption(options, value)
  const selected = useMemo(() => selectedBase ? { ...selectedBase, modAvailability: definitionModAvailability(localData, selectedBase.ref, gameSetup, catalogs) } : undefined, [catalogs, gameSetup, localData, selectedBase])
  const availableOptions = useMemo(() => {
    if (!open) return []
    const available = libraryOptions.map(option => ({ ...option, modAvailability: definitionModAvailability(localData, option.ref, gameSetup, catalogs) }))
    return selected && !available.some(option => option.key === selected.key) ? [...available, selected] : available
  }, [catalogs, gameSetup, libraryOptions, localData, open, selected])
  const similarNames = useMemo(() => similarNameOptions(localData, availableOptions), [availableOptions, localData])
  const optionName = (option: DefinitionOption) => label === 'Sub-command' ? subCommandLabel(option) : nativeDisplayName(option.record, option.name)
  const inputRef = useRef<HTMLInputElement>(null)
  const skipNextFocus = useRef(false)
  const selectionPending = useRef(false)
  const modSelection = useBuildModSelection()
  const id = useId()
  const [activeIndex, setActiveIndex] = useState<number>()
  const [comparisonKey, setComparisonKey] = useState<string>()
  const comparison = availableOptions.find(option => option.key === comparisonKey)
  const panelRef = useRef<HTMLElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const resultsTop = useRef(0)
  const returning = useRef<PickerReturn>(undefined)
  const comparisonBack = useRef<HTMLButtonElement>(null)
  const stockToggle = useRef<HTMLInputElement>(null)
  const unarmed = equipmentSlot && equipmentRole(equipmentSlot) === 'mainHand' && isNativeMonk(buildContent?.primaryClass) && equipmentPermissions?.classTypes && !equipmentPermissions.classTypes.some(isWeapon)
  const restingUnarmed = unarmed && !value
  const unarmedIcon = <GameIcon iconKey="skill:unarmed skill"/>
  const [includeAlternatives, setIncludeAlternatives] = useState(false)
  const [includeUnavailable, setIncludeUnavailable] = useState(true)
  const [compatibleOnly, setCompatibleOnly] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [withinPp, setWithinPp] = useState(false)
  const [enoughStock, setEnoughStock] = useState(false)
  const [category, setCategory] = useState('')
  const [sort, setSort] = useState('name')
  useLayoutEffect(() => {
    const saved = open ? readRouteViewState<PickerReturn>(PICKER_RETURN) : undefined
    const match = saved?.label === label && saved.query === query ? saved : undefined
    returning.current = match
    setComparisonKey(match?.key)
    if (!open) setExpanded(false)
    if (!match) return
    setExpanded(match.expanded)
    resultsTop.current = match.resultsTop
    setCategory(match.category)
    setSort(match.sort)
    setIncludeUnavailable(match.includeUnavailable)
    setIncludeAlternatives(match.includeAlternatives)
    setCompatibleOnly(match.compatibleOnly)
    setWithinPp(match.withinPp)
    setEnoughStock(match.enoughStock === true)
  }, [label, open, query])
  useEffect(() => {
    if (!comparison) return
    const saved = returning.current
    if (!saved) { comparisonBack.current?.focus(); return }
    // Position and focus after the dropdown has entered the top layer
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current
      if (!panel) return
      const link = [...panel.querySelectorAll('a')].find(anchor => anchor.href === saved.link)
      const focusTarget = link ?? comparisonBack.current
      focusTarget?.focus({ preventScroll: true })
      panel.scrollTop = saved.comparisonTop
    })
    return () => cancelAnimationFrame(frame)
  }, [comparison?.key])
  const allowedKindKey = allowedKinds.join(',')
  const excludedKeys = useMemo(() => new Set(excludedRefs?.map(ref => logicalEntityKey(localData, ref))), [excludedRefs, localData])
  const definitionIndex = useMemo(() => new Map(open ? options.map(option => [option.key, option.record]) : []), [open, options])
  const slotOptions = useMemo(() => {
    const kinds = new Set(allowedKindKey.split(','))
    return availableOptions.filter(option => option.key === selected?.key || kinds.has(option.kind) && !excludedKeys.has(logicalEntityKey(localData, option.ref)) && (equipmentSlot ? matchesEquipmentSlot(option, equipmentSlot) : matchesSlot(option, label)))
  }, [allowedKindKey, availableOptions, equipmentSlot, excludedKeys, label, localData, selected?.key])
  const stock = useMemo(() => gearChoices && equipmentSlot
    ? new Map(slotOptions.map(option => [option.key, gearChoices.assess(equipmentSlot.id, option.ref)])) : undefined,
  [equipmentSlot, gearChoices, slotOptions])
  const permissionAssessments = useMemo(() => new Map(equipmentPermissions && open ? slotOptions.map(option => [option.key, buildContent && equipmentSlot && equipmentSlots
    ? pickerEquipmentAssessment(option, buildContent, equipmentSlot, equipmentSlots, ref => definitionIndex.get(entityDefinitionKey(ref)), ref => logicalEntityKey(localData, ref))
    : assessEquipmentPermission(option.record, equipmentPermissions)]) : []), [buildContent, definitionIndex, equipmentPermissions, equipmentSlot, equipmentSlots, localData, open, slotOptions])
  const remainingPp = useMemo(() => buildContent && passiveIndex !== undefined ? pickerRemainingPp(buildContent, passiveIndex, gameSetup, ref => definitionIndex.get(entityDefinitionKey(ref))) : undefined, [buildContent, definitionIndex, gameSetup, passiveIndex])
  const equippedElsewhere = useMemo(() => new Set(buildContent && passiveIndex !== undefined
    ? buildContent.passives.flatMap((selection, index) => index === passiveIndex ? [] : [logicalEntityKey(localData, selection.ref)])
    : []), [buildContent, localData, passiveIndex])
  const categories = useMemo(() => [...new Set(slotOptions.filter(option => pickerAvailableForSetup(option, includeUnavailable, selected?.key)).flatMap(option => pickerCategoryKey(option) ?? []))].sort((a, b) => referenceCategoryLabel(a).localeCompare(referenceCategoryLabel(b))), [includeUnavailable, selected?.key, slotOptions])
  const searchEntries = useMemo(() => new Map(slotOptions.map(option => [option.key, pickerSearchEntry(option, label === 'Sub-command' ? subCommandLabel(option) : nativeDisplayName(option.record, option.name))])), [label, slotOptions])
  const searchMatches = useMemo(() => new Map([...searchEntries].map(([key, entry]) => [key, pickerSearchMatch(entry, query)])), [query, searchEntries])
  const priorityByKey = useMemo(() => {
    const priorities = new Map<string, number>()
    if (!priorityGroups.length) return priorities
    const memberships = new Map<string, number>()
    priorityGroups.forEach((group, index) => group.refs.forEach(ref => {
      const key = logicalEntityKey(localData, ref)
      if (!memberships.has(key)) memberships.set(key, index)
    }))
    for (const option of slotOptions) {
      const priority = memberships.get(logicalEntityKey(localData, option.ref))
      if (priority !== undefined) priorities.set(option.key, priority)
    }
    return priorities
  }, [localData, priorityGroups, slotOptions])
  const matchingChoices = useMemo(() => {
    if (!open) return []
    const choices = includeAlternatives ? slotOptions : preferredDefinitionChoices(slotOptions, selected?.key)
    return choices.filter(option => (option.key === selected?.key || (option.kind === 'innate' ? (option.record.kind === 'innate' && passiveRoles(option.record).learnable === 'true') : option.kind !== 'passive' || passiveRoles(option.record).learnable !== 'false') && pickerAvailableForSetup(option, includeUnavailable) && (!category || pickerCategoryKey(option) === category) && (!withinPp || remainingPp === undefined || option.ppCost?.state === 'known' && option.ppCost.value <= remainingPp)) && searchMatches.get(option.key))
      .sort((a, b) => {
        const priorityDifference = (priorityByKey.get(a.key) ?? priorityGroups.length) - (priorityByKey.get(b.key) ?? priorityGroups.length)
        if (priorityDifference) return priorityDifference
        if (sort !== 'name') {
          const left = pickerListedStat(a, sort)
          const right = pickerListedStat(b, sort)
          const difference = Number(left === undefined) - Number(right === undefined) || (right ?? 0) - (left ?? 0)
          if (difference) return difference
        }
        return (searchMatches.get(a.key)?.rank ?? 0) - (searchMatches.get(b.key)?.rank ?? 0) || modListPriority(a.modAvailability) - modListPriority(b.modAvailability) || Number(permissionAssessments.get(a.key)?.status === 'invalid') - Number(permissionAssessments.get(b.key)?.status === 'invalid') || optionName(a).localeCompare(optionName(b))
      })
  }, [category, includeAlternatives, includeUnavailable, label, open, permissionAssessments, priorityByKey, priorityGroups.length, remainingPp, searchMatches, selected?.key, slotOptions, sort, withinPp])
  const duplicatePassives = matchingChoices.filter(option => option.key !== selected?.key && equippedElsewhere.has(logicalEntityKey(localData, option.ref)))
  const uniqueChoices = matchingChoices.filter(option => option.key === selected?.key || !equippedElsewhere.has(logicalEntityKey(localData, option.ref)))
  const stocked = enoughStock && stock ? uniqueChoices.filter(option => stock.get(option.key)?.stock.kind === 'covered') : uniqueChoices
  const hiddenConflicts = compatibleOnly ? stocked.filter(option => option.key !== selected?.key && permissionAssessments.get(option.key)?.status === 'invalid') : []
  const candidates = compatibleOnly ? stocked.filter(option => option.key === selected?.key || permissionAssessments.get(option.key)?.status !== 'invalid') : stocked
  const conflictReasons = [...new Set(hiddenConflicts.flatMap(option => permissionAssessments.get(option.key)?.reason ?? []))]
  const needsDualWield = conflictReasons.some(reason => reason.includes('requires Dual Wield'))
  const activeFilterCount = Number(Boolean(category)) + Number(sort !== 'name') + Number(includeAlternatives) + Number(!includeUnavailable) + Number(Boolean(equipmentPermissions) && compatibleOnly)
  const visible = candidates.slice(0, resultLimit)
  const visibleGroups = visible.reduce<{ key: string; label?: string; start: number; options: DefinitionOption[] }[]>((groups, option, index) => {
    const priority = priorityByKey.get(option.key)
    const group = priority === undefined ? undefined : priorityGroups[priority]
    const key = group?.key ?? 'other'
    const previous = groups.at(-1)
    if (previous?.key === key) previous.options.push(option)
    else groups.push({ key, label: group?.label ?? (priorityGroups.length ? otherGroupLabel : undefined), start: index, options: [option] })
    return groups
  }, [])
  const hasMore = candidates.length > resultLimit
  const firstIndex = allowEmpty ? EMPTY_CHOICE_INDEX : 0
  const lastIndex = hasMore ? visible.length : visible.length - 1
  useEffect(() => { setActiveIndex(undefined) }, [query, open, equipmentPermissions, gameSetup, category, compatibleOnly, includeAlternatives, includeUnavailable, sort, withinPp, equippedElsewhere, priorityGroups, enoughStock, stock])
  useLayoutEffect(() => { if (open) inputRef.current?.select() }, [open])
  useEffect(() => { if (open) selectionPending.current = false }, [open])
  const closePicker = () => { inputRef.current?.focus({ preventScroll: true }); onClose() }
  const choose = (ref: EntityRef | null) => {
    selectionPending.current = true
    const option = findDefinitionOption(availableOptions, ref)
    const accept = () => { onInspect(option); if (ref === null || value === null || entityDefinitionKey(ref) !== entityDefinitionKey(value)) onChange(ref) }
    closePicker()
    if (option && modSelection) modSelection.select({ option, accept, cancel: () => onInspect(selected), restoreFocus: () => {
      if (inputRef.current?.isConnected) { skipNextFocus.current = document.activeElement !== inputRef.current; inputRef.current.focus({ preventScroll: true }) }
    } })
    else accept()
  }
  const move = (index: number) => {
    if (lastIndex < firstIndex) return
    const next = Math.max(firstIndex, Math.min(lastIndex, index))
    setActiveIndex(next)
    onInspect(visible[next])
    document.getElementById(`${id}-option-${next}`)?.scrollIntoView({ block: 'nearest' })
  }
  return <div className="build-field">
    <label htmlFor={id}>{label}</label>
    <div className="build-field__input">
      <span className="build-field__artwork">{selected ? <DefinitionArtwork catalogs={catalogs} localData={localData} value={selected.ref}/> : restingUnarmed ? unarmedIcon : <Icon name={FIELD_ICONS[label] ?? (allowedKinds.includes('passive') ? 'spark' : 'box')}/>}</span>
      <input aria-activedescendant={open && !comparison && activeIndex !== undefined ? `${id}-option-${activeIndex}` : undefined} aria-autocomplete="list" aria-controls={open ? `${id}-list` : undefined} aria-expanded={open} aria-haspopup={comparison ? 'dialog' : 'listbox'} autoComplete="off" data-definition-trigger="true" id={id} onChange={(event) => onQueryChange(event.target.value)} onClick={() => { if (!open) onOpen() }} onFocus={() => { if (skipNextFocus.current) { skipNextFocus.current = false; return } onInspect(selected); if (!open) onOpen() }} onKeyDown={(event) => {
        if (comparison && event.key === 'Enter') { event.preventDefault(); comparisonBack.current?.focus(); return }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!open) onOpen()
          else if (activeIndex === undefined) move(event.key === 'ArrowUp' ? lastIndex : 0)
          else move(activeIndex + (event.key === 'ArrowDown' ? 1 : -1))
        }
        if (open && (event.key === 'Home' || event.key === 'End')) { event.preventDefault(); move(event.key === 'Home' ? 0 : lastIndex) }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (open && allowEmpty && activeIndex === EMPTY_CHOICE_INDEX) choose(null)
          else if (open && activeIndex !== undefined && visible[activeIndex]) choose(visible[activeIndex].ref)
          else if (open && candidates.length === 1) choose(candidates[0]!.ref)
          else if (open && hasMore && activeIndex === visible.length) onResultLimitChange(resultLimit + BUILD_DEFINITION_PAGE_SIZE)
        }
      }} placeholder={restingUnarmed && !open ? 'Unarmed' : 'Search names, stats, effects...'} ref={inputRef} role="combobox" value={open ? query : (selected ? optionName(selected) : value ? (buildContent && buildReferenceName(buildContent, value)) ?? 'Unresolved selection' : '')}/>
      {value && allowEmpty ? <button aria-label={`Clear ${label}`} onClick={() => { onInspect(undefined); onChange(null); if (open) onDismiss() }} type="button"><Icon name="close"/></button> : <Icon name="search"/>}
    </div>
    <Dropdown anchorRef={inputRef} className="build-definition-dropdown" id={comparison ? `${id}-list` : `${id}-picker`} initialFocusRef={inputRef} onClose={closePicker} onDismiss={onDismiss} open={open} size="wide" role={comparison ? 'dialog' : 'group'} title={comparison ? `Compare ${optionName(comparison)}` : `Choose ${label}`}>
      <BuildPickerToolbar activeCount={activeFilterCount} expanded={expanded} onToggle={() => setExpanded(!expanded)} onChooseLibrary={onConfigureMod ? () => { onDismiss(); onConfigureMod('') } : undefined}>
        {equipmentSlot && <div className="build-picker-filters__selects"><label>Equipment category<Select data-draft-exempt onChange={event => setCategory(event.target.value)} value={category}><option value="">All categories</option>{categories.map(key => <option key={key} value={key}>{referenceCategoryLabel(key)}</option>)}</Select></label><label>Sort results<Select data-draft-exempt onChange={event => setSort(event.target.value)} value={sort}><option value="name">Name</option>{PICKER_STAT_FIELDS.map(stat => <option key={stat} style={statColorStyle(stat)} value={stat}>Highest listed {stat}</option>)}</Select></label></div>}
        {equipmentPermissions && <label className="check-row"><input checked={compatibleOnly} data-draft-exempt onChange={event => setCompatibleOnly(event.target.checked)} type="checkbox"/>Hide known equipment conflicts</label>}
        {equipmentPermissions && <small className="field__hint">Keeps unknown compatibility visible. Uncheck to see conflicting choices.</small>}
        <label className="check-row"><input checked={includeUnavailable} data-draft-exempt onChange={event => setIncludeUnavailable(event.target.checked)} type="checkbox"/>Include disabled or unconfirmed mods</label>
        <label className="check-row"><input checked={includeAlternatives} data-draft-exempt onChange={event => setIncludeAlternatives(event.target.checked)} type="checkbox"/>Include other sources and mode variants</label>
      </BuildPickerToolbar>
      {comparison ? <section ref={panelRef} className="picker-results picker-comparison" onClickCapture={event => {
        const link = event.target instanceof Element && event.target.closest('a[href]')
        if (!link || !(link instanceof HTMLAnchorElement) || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link.target === '_blank') return
        writeRouteViewState(PICKER_RETURN, { label, query, key: comparison.key, link: link.href, comparisonTop: event.currentTarget.scrollTop, resultsTop: resultsTop.current,
          expanded, category, sort, includeUnavailable, includeAlternatives, compatibleOnly, withinPp, enoughStock } satisfies PickerReturn)
      }} aria-label={`Compare ${optionName(comparison)}`}>
        <div className="cluster"><Button tone="secondary" type="button" ref={comparisonBack} onClick={() => {
          writeRouteViewState(PICKER_RETURN, undefined)
          returning.current = undefined
          setComparisonKey(undefined)
          requestAnimationFrame(() => {
            if (!resultsRef.current) return
            const trigger = document.getElementById(`${id}-compare-${comparison.key}`)
            // A stock edit in Reference can hide the compared item. Keep the
            // filter reachable instead of restoring an absent row's position
            if (!trigger?.getClientRects().length) {
              const fallback = stockToggle.current?.checked ? stockToggle.current : inputRef.current
              fallback?.focus()
              return
            }
            resultsRef.current.scrollTop = resultsTop.current
            trigger.focus({ preventScroll: true })
          })
        }}>Back to results</Button><Button type="button" onClick={() => choose(comparison.ref)}>Choose {optionName(comparison)}</Button></div>
        {gearChoices && equipmentSlot && <ChoiceStock choices={gearChoices} demand={gearChoices.assess(equipmentSlot.id, comparison.ref)} detailed/>}
        <BuildSelectionDetails option={comparison} comparedWith={selected} catalogs={catalogs} localData={localData} gameSetup={gameSetup} showClassPermissions={label !== 'Sub-command'}/>
      </section> : <div className="picker-results" ref={resultsRef}>
        {bundledSearchPending && <p role="status">Loading mod choices...</p>}
        {bundledSearchError && <InlineNotice title="Mod choices unavailable" tone="warning">{bundledSearchError} Reload to try again.</InlineNotice>}
        <div className="build-picker-results-summary"><span role="status">{unarmed && !query && !candidates.length ? 'Unarmed combat' : `${candidates.length} ${candidates.length === 1 ? 'result · Enter to select' : 'results'}`}</span>
          {gearChoices && stock && <label className="check-row picker-stock-toggle"><input checked={enoughStock} aria-describedby={`${id}-stock`} data-draft-exempt onChange={event => setEnoughStock(event.target.checked)} ref={stockToggle} type="checkbox"/>Enough in stock</label>}
          {passiveIndex !== undefined && <span className="cluster"><small>{remainingPp === undefined ? 'PP budget unknown' : `${remainingPp} PP available`}</small><label className="check-row" title="Includes points freed by replacing this passive. Only known costs can fit a known budget."><input checked={withinPp} data-draft-exempt disabled={remainingPp === undefined} onChange={event => setWithinPp(event.target.checked)} type="checkbox"/>Fits budget</label></span>}{hiddenConflicts.length > 0 && <button onClick={() => setCompatibleOnly(false)} type="button">Show {hiddenConflicts.length} {hiddenConflicts.length === 1 ? 'conflict' : 'conflicts'}</button>}</div>
        {gearChoices && stock && <p className={enoughStock ? 'picker-stock-scope' : 'sr-only'} id={`${id}-stock`}>{gearChoices.playthrough} · Counts all {gearChoices.scope} slots and excludes protected copies.</p>}
        <div className="picker-entries" style={{ gridTemplateRows: `repeat(${resultTrack(visible.length)}, auto)` }}>
          <div aria-label={`Choose ${label}`} className="picker-options" id={`${id}-list`} role="listbox">
            {allowEmpty && <button aria-selected={value === null} className={`picker-result picker-result--empty${activeIndex === EMPTY_CHOICE_INDEX ? ' picker-result--active' : ''}`} id={`${id}-option-${EMPTY_CHOICE_INDEX}`} onPointerEnter={event => { if (!selectionPending.current && event.pointerType !== 'touch') { setActiveIndex(EMPTY_CHOICE_INDEX); onInspect(undefined) } }} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(null)} role="option" tabIndex={-1} type="button">{unarmed && unarmedIcon}<span className="picker-result__content"><strong>{unarmed ? 'Unarmed' : 'Leave empty'}</strong></span></button>}
            {visibleGroups.map((group, groupIndex) => <div className="picker-options__group" style={{ gridRow: `${resultTrack(group.start)} / span ${group.options.length * RESULT_TRACKS}` }} aria-labelledby={group.label ? `${id}-group-${groupIndex}` : undefined} key={group.key} role={group.label ? 'group' : undefined}>
              {group.options.map((option, offset) => {
                const index = group.start + offset
                const classSource = option.kind === 'class' ? nativeDefinitionLabel(option.record) : undefined
                const assessment = permissionAssessments.get(option.key)
                const modReason = modPlanningReason(option.modAvailability)
                const demand = stock?.get(option.key)
                return <div className="picker-choice" key={option.key}>
                  {offset === 0 && group.label && <div className="build-picker-group-heading" id={`${id}-group-${groupIndex}`}>{group.label}</div>}
                  <button
                    aria-selected={value ? entityDefinitionKey(value) === option.key : false}
                    className={`picker-result${activeIndex === index ? ' picker-result--active' : ''}`}
                    data-mod-state={option.modAvailability?.requiredMod ? option.modAvailability.state : undefined}
                    data-permission-state={assessment?.status}
                    id={`${id}-option-${index}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(option.ref)}
                    onPointerEnter={event => { if (!open || selectionPending.current || event.pointerType === 'touch') return; setActiveIndex(index); onInspect(option) }}
                    role="option" tabIndex={-1} type="button"
                  >
                    <DefinitionArtwork catalogs={catalogs} localData={localData} value={option.ref}/>
                    <span className="picker-result__content">
                      <span className="picker-result__heading">
                        <strong>{optionName(option)}</strong>
                        {gearChoices && demand && <ChoiceStock choices={gearChoices} demand={demand}/>}
                        {option.kind === 'class' && label !== 'Sub-command' && !option.modAvailability?.requiredMod && <PickerClassCommand option={option}/>}
                        {classSource && <small className="picker-result__source" title={definitionChoiceSourceLabel(option)}>{classSource}</small>}
                        {option.kind === 'innate' && !option.modAvailability?.requiredMod && <HistoricalInnateLearningBadge record={option.record}/>}
                        {option.modAvailability?.requiredMod && <ModBadge name={option.modAvailability.requiredMod} showState={false} state={option.modAvailability.state}/>}
                        {['passive', 'innate'].includes(option.kind) && <small className="picker-result__cost">{ppCostLabel(option)}</small>}
                      </span>
                      {option.kind === 'class' && label !== 'Sub-command' && option.modAvailability?.requiredMod && <PickerClassCommand option={option}/>}
                      {!classSource && <small>{definitionKindLabel(option.kind)} · {definitionChoiceSourceLabel(option)}</small>}
                      {pickerHandedness(option) && <small className="picker-result__handedness">{pickerHandedness(option)}</small>}
                      {modReason && <small className="picker-result__mod-reason">{modReason}</small>}
                      {assessment?.reason && <small className="picker-result__permission">{assessment.reason}</small>}
                      {sort !== 'name' && <small>Listed {sort}: {pickerListedStat(option, sort) ?? 'Unknown'}</small>}
                      {searchMatches.get(option.key)?.explanation && <small className="picker-result__match">{searchMatches.get(option.key)!.explanation}</small>}
                      {label !== 'Sub-command' && <small className={option.kind === 'class' ? 'picker-result__class-facts' : 'picker-result__description'}>{option.kind === 'class' ? <PickerClassProficiencies option={option}/> : <BuildSelectionFacts interactiveHelp={false} option={option}/>}</small>}
                    </span>
                  </button>
                </div>
              })}
            </div>)}
            {hasMore && <button className={`picker-result picker-result--more${activeIndex === visible.length ? ' picker-result--active' : ''}`} id={`${id}-option-${visible.length}`} onMouseDown={(event) => event.preventDefault()} onClick={() => onResultLimitChange(resultLimit + BUILD_DEFINITION_PAGE_SIZE)} role="option" aria-selected={false} tabIndex={-1} type="button">Show more results</button>}
          </div>
          {visible.map((option, index) => <button className="picker-choice__compare" key={option.key} style={{ gridRowEnd: resultTrack(index + 1) }} id={`${id}-compare-${option.key}`} aria-label={`Compare ${optionName(option)}`} onClick={() => { resultsTop.current = resultsRef.current?.scrollTop ?? 0; setComparisonKey(option.key) }} type="button">Compare</button>)}
        </div>
        <div aria-atomic="true" aria-live="polite">
          {!candidates.length && !(unarmed && !query) && !bundledSearchPending && <div className="definition-dropdown__empty">
            {hiddenConflicts.length ? <>
              <strong>{hiddenConflicts.length} matching {hiddenConflicts.length === 1 ? 'choice is' : 'choices are'} hidden by equipment conflicts.</strong>
              <ul>{conflictReasons.slice(0, MAX_CONFLICT_EXAMPLES).map(reason => <li key={reason}>{reason}</li>)}</ul>
              <p>{needsDualWield ? 'Choose a class that grants Dual Wield, or choose a permitted off-hand item. Off hand can also stay empty.' : 'Change your class or equipment, or uncheck Hide known equipment conflicts.'}</p>
            </> : !stocked.length && uniqueChoices.length ? 'No matching item has enough confirmed copies. Uncheck Enough in stock to see all matches.'
              : duplicatePassives.length ? 'That passive is already equipped. Clear its other slot or choose another.'
              : 'No matches. Try another name, stat, or effect, or change Search filters.'}
          </div>}
        </div>
      </div>}
    </Dropdown>
    {showSelectionDetails && selected && <div className="build-field__evidence">
      {gearChoices && equipmentSlot && <ChoiceStock choices={gearChoices} demand={gearChoices.assess(equipmentSlot.id, selected.ref)}/>}
      {label !== 'Sub-command' && <BuildSelectionFacts option={selected}/>}{pickerHandedness(selected) && <p className="field__hint">{pickerHandedness(selected)}</p>}{modPlanningReason(selected.modAvailability) && <p className="field__hint">{modPlanningReason(selected.modAvailability)} Your selection is kept.</p>}{selected.modAvailability?.requiredMod && onConfigureMod && <div className="build-field__mod-action"><Button aria-label={`${selected.name} mod settings`} onClick={() => onConfigureMod(selected.modAvailability!.requiredMod!)} tone="quiet" type="button">Mod settings</Button></div>}<details><summary aria-label={`Details for ${selected.name}`}>Details</summary><BuildSelectionDetails alternatives={similarNames.get(selected.key)} catalogs={catalogs} gameSetup={gameSetup} localData={localData} option={selected} showClassPermissions={label !== 'Sub-command'}/></details></div>}
  </div>
}
