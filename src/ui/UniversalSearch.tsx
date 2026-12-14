import { teamSlots, teamSlotForViewId } from '../domain/team-checkpoints'
import { normalizeWeaponType, WEAPON_TYPES } from '../domain/skill-weapons'
import { nativeDefinitionLabel, nativeDisplayName, nativeIdentity } from '../domain/native-game'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { entityDefinitionKey, selectedPlaythrough } from '../domain'
import { modListPriority } from '../domain/mods'
import type { DefinitionModAvailability } from '../catalog/mods'
import type { CatalogEntityKind, CatalogSnapshot, EntityRef, LocalData } from '../domain/types'
import { Button, InlineNotice } from './components'
import { DefinitionEditor, definitionKindLabel, useDefinitionLibrary } from './definitions'
import { standingReferenceOptions } from './reference-library'
import { Icon, type IconName } from './icons'
import { DefinitionArtwork } from './GameIcon'
import { routeForSearchTarget, type UniversalSearchTarget } from './search-navigation'
import { Sheet } from './Sheet'
import { routeWithOverlay, useNavigation, type AppRoute } from './navigation'
import { DEFAULT_REFERENCE_ROUTE_STATE, referenceQuery, searchRouteFields } from './route-state'
import { SearchField, moveResultFocus } from './SearchField'
import { ModBadge } from './DefinitionModLabel'
import { catalogSearchDisplay, definitionSearchLabels, personalDefinitionCategoryValues, tradeCostText } from './search'
import { referenceAudience, referenceFieldFacets, type OptionalReferenceAudience } from './reference-facets'
import { duplicateSearchLabels, nameMatchRank, searchTerms, searchText } from './search-text'
import { referenceGuidance } from '../catalog/reference-guidance'
import { starterEntitySourceLabel } from '../catalog/provenance'
import { NavigationLink } from './NavigationLink'
import { useNavigationNotice } from './useNavigationNotice'
import './universal-search.css'

const UNIVERSAL_RESULT_LIMIT = 60
const EXTENDED_SEARCH_AUDIENCES: readonly OptionalReferenceAudience[] = ['alternatives', 'technical']
const ALL_DEFINITION_KINDS: readonly CatalogEntityKind[] = ['item', 'class', 'ability', 'passive', 'innate', 'monsterMagic', 'monster', 'command', 'status', 'recipe', 'location', 'other']
const OPEN_PARENT_DIALOG_SELECTOR = 'dialog[open]:not([data-universal-search])'
const BLOCKED_NAVIGATION_MESSAGE = 'Finish or discard the open form before navigating to this result.'
const SEARCH_TARGET_ICONS: Readonly<Record<UniversalSearchTarget['kind'], IconName>> = Object.freeze({ weaponSkills: 'sword', definition: 'tome', inventory: 'chest', character: 'character', build: 'sword', team: 'team', scenario: 'compare', progress: 'crystal' })

interface UniversalSearchItem {
  readonly key: string
  readonly title: string
  readonly primaryName?: string
  readonly subtitle: string
  readonly keywords: string
  readonly aliases?: readonly string[]
  readonly target: UniversalSearchTarget
  readonly artworkRef?: EntityRef
  readonly nativeContext?: string
  readonly preferred?: boolean
  readonly modAvailability?: DefinitionModAvailability
}

function definitionName(localData: LocalData, optionsByKey: ReadonlyMap<string, string>, ref: EntityRef) {
  const key = entityDefinitionKey(ref)
  return optionsByKey.get(key) ?? (ref.kind === 'personal' ? localData.personalDefinitions[ref.definitionId]?.name : undefined) ?? 'Unresolved definition'
}

export interface UniversalSearchHandle {
  selectQuery(): void
}

export function UniversalSearch({ open, catalogs, ref }: { open: boolean; catalogs: readonly CatalogSnapshot[]; ref: Ref<UniversalSearchHandle> }) {
  const navigation = useNavigation()
  const { localData, options } = useDefinitionLibrary()
  const referenceOptions = useMemo(() => open ? standingReferenceOptions(options, catalogs, localData) : [], [open, options, catalogs, localData])
  const [error, setError] = useState<string>()
  const { noticeRef, revealNotice } = useNavigationNotice()
  const [createdRef, setCreatedRef] = useState<EntityRef>()
  const [expandedSearch, setExpandedSearch] = useState(false)
  const audiences = expandedSearch ? EXTENDED_SEARCH_AUDIENCES : DEFAULT_REFERENCE_ROUTE_STATE.audiences
  const searchRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const revealFirstResult = useCallback(() => {
    // Focusing the sticky input alone can leave the result that Enter opens offscreen
    searchRef.current?.closest('.sheet__body')?.scrollTo({ top: 0 })
  }, [])
  useImperativeHandle(ref, () => ({
    selectQuery() {
      searchRef.current?.focus()
      searchRef.current?.select()
      revealFirstResult()
    },
  }), [revealFirstResult])
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const restoreFocusRef = useRef(false)
  useLayoutEffect(() => {
    if (open) {
      // Capture the editor control before the search Sheet moves focus into its top layer
      const focused = document.activeElement
      returnFocusRef.current = focused instanceof HTMLElement ? focused : null
    } else {
      setError(undefined)
      setCreatedRef(undefined)
      if (!restoreFocusRef.current) return
      restoreFocusRef.current = false
      if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus({ preventScroll: true })
    }
  }, [open])
  const searchIndex = navigation.route.overlays.findLastIndex((overlay) => overlay.kind === 'search')
  const searchOverlay = searchIndex >= 0 ? navigation.route.overlays[searchIndex] : undefined
  const query = searchOverlay?.kind === 'search' ? searchOverlay.query : ''
  const editor = searchIndex >= 0 ? navigation.route.overlays[searchIndex + 1] : undefined
  const creating = editor?.kind === 'definition-editor' && editor.mode === 'new'
  const setQuery = useCallback((value: string) => {
    if (searchIndex < 0) return
    const overlays = navigation.route.overlays.map((overlay, index) => index === searchIndex ? { kind: 'search' as const, query: value } : overlay)
    navigation.navigate({ ...navigation.route, overlays }, { replace: true })
  }, [navigation, searchIndex])
  const created = createdRef?.kind === 'personal' ? localData.personalDefinitions[createdRef.definitionId] : undefined
  const createdKey = createdRef ? `definition:${entityDefinitionKey(createdRef)}` : undefined
  useLayoutEffect(() => {
    // Closing an editor can traverse browser history asynchronously. Only update the parent search
    // once its own route is active and the committed name (which may differ from the query) is known
    if (created && navigation.route.overlays.at(-1)?.kind === 'search' && query !== created.name) setQuery(created.name)
  }, [created, navigation.route.overlays, query, setQuery])
  useEffect(() => {
    // Wait for the nested modal to release focus before restoring keyboard navigation
    if (created && !creating) searchRef.current?.focus()
  }, [created, creating])
  useLayoutEffect(() => {
    if (open) revealFirstResult()
  }, [open, query, expandedSearch, revealFirstResult])
  const items = useMemo(() => {
    if (!open) return []
    const names = new Map(options.map((option) => [option.key, option.name]))
    const snapshots = new Map(catalogs.map(catalog => [JSON.stringify([catalog.id, catalog.revisionId]), catalog]))
    const definitions = referenceOptions.flatMap<UniversalSearchItem>(option => {
      const identity = nativeIdentity(option.record)
      const catalog = option.ref.kind === 'catalog' ? snapshots.get(JSON.stringify([option.ref.catalogId, option.ref.catalogRevisionId])) : undefined
      const entity = catalog && option.ref.kind === 'catalog' && catalog.entities[option.ref.entityId]
      // Only filter catalog results. A player's own definition can share the name of a hidden record
      if (catalog && entity) {
        const audience = referenceAudience(entity, catalog.id)
        if (audience !== 'default' && !audiences.includes(audience)) return []
      }
      const display = catalog && entity ? catalogSearchDisplay(catalog, entity) : undefined
      const trade = display?.trade
      const details = trade ? [display.context, tradeCostText(trade)] : identity ? [display?.context] : [starterEntitySourceLabel(option.record) ?? option.sourceLabel]
      const fields = referenceFieldFacets(option.record, [], option.modAvailability?.requiredMod, catalog)
      const labels = definitionSearchLabels(option.record, personalDefinitionCategoryValues(option), fields)
      const guidance = catalog ? referenceGuidance(catalog, option.record).map(note => note.text) : []
      return {
        key: `definition:${option.key}`, title: display?.title ?? nativeDisplayName(option.record),
        primaryName: display?.primaryName, aliases: display?.aliases ?? option.aliases,
        subtitle: [display?.kindLabel ?? definitionKindLabel(option.kind), ...details].filter(Boolean).join(' · '),
        // Keep the general source term searchable while reserving the visible source and record number for ties
        keywords: [identity && !trade ? 'Game data' : undefined, display?.keywords, option.description, option.record.rawDescription, ...guidance, option.sourceLabel, ...labels, option.modAvailability?.requiredMod].join(' '),
        target: { kind: 'definition', ref: option.ref },
        artworkRef: trade && option.ref.kind === 'catalog' ? { ...option.ref, entityId: trade.result.id } : option.ref,
        nativeContext: identity ? [option.pickerSourceLabel ?? nativeDefinitionLabel(option.record), `Record #${identity.databaseId}`].filter(Boolean).join(' · ') : undefined,
        preferred: option.preferred, modAvailability: option.modAvailability,
      }
    })
    const playthrough = selectedPlaythrough(localData)
    const inventory: UniversalSearchItem[] = Object.values(playthrough?.inventory ?? {}).map(position => {
      const name = definitionName(localData, names, position.ref)
      const title = position.observedName ?? name
      return {
        key: `inventory:${position.id}`, title, subtitle: title === name ? 'Inventory observation' : `Inventory observation · ${name}`,
        keywords: `${position.note ?? ''} ${position.possession}`, artworkRef: position.ref, target: { kind: 'inventory', positionId: position.id },
      }
    })
    const characters: UniversalSearchItem[] = Object.values(playthrough?.characters ?? {}).map(character => ({
      key: `character:${character.id}`, title: character.name, subtitle: 'Character', keywords: `characters ${character.appearanceLabel ?? ''}`, target: { kind: 'character', characterId: character.id },
    }))
    const builds: UniversalSearchItem[] = Object.values(localData.builds).map(build => ({
      key: `build:${build.id}`, title: build.title, subtitle: 'Build', keywords: ['builds', ...build.tags].join(' '), target: { kind: 'build', buildId: build.id },
    }))
    const teams: UniversalSearchItem[] = Object.values(localData.teams).map(team => ({
      key: `team:${team.id}`, title: team.title, subtitle: 'Team', target: { kind: 'team', teamId: team.id },
      keywords: ['teams', ...teamSlots(localData, team).map(id => id ? localData.builds[localData.buildRevisions[teamSlotForViewId(localData, id)?.sourceBuildRevisionId ?? id]?.buildId ?? '']?.title ?? '' : '')].join(' '),
    }))
    const scenarios: UniversalSearchItem[] = Object.values(playthrough?.scenarios ?? {}).map(scenario => ({
      key: `scenario:${scenario.id}`, title: scenario.label, subtitle: 'Party plan', keywords: `party plans ${scenario.kind}`, target: { kind: 'scenario', scenarioId: scenario.id },
    }))
    const progress: UniversalSearchItem[] = Object.values(playthrough?.progress ?? {}).map(record => ({
      key: `progress:${record.id}`, title: record.displayName, subtitle: 'Party progress',
      keywords: `${record.stage.state === 'known' ? record.stage.value : ''} ${definitionName(localData, names, record.subject)}`, target: { kind: 'progress', recordId: record.id },
    }))
    const skillLists: UniversalSearchItem[] = WEAPON_TYPES.map(weapon => ({ key: `weapon-skills:${weapon}`, title: `Skills usable with ${weapon}`, subtitle: 'Weapon skills · all classes', keywords: `${weapon}s ${weapon === 'Staff' ? 'staves' : ''} weapon skills abilities`, target: { kind: 'weaponSkills', weapon } }))
    return [...skillLists, ...definitions, ...inventory, ...characters, ...builds, ...teams, ...scenarios, ...progress].map(item => ({
      ...item, keywords: searchText([item.title, ...(item.aliases ?? []), item.subtitle, item.keywords].join(' ')),
    }))
  }, [open, referenceOptions, options, localData, catalogs, audiences])
  const { results, total } = useMemo(() => {
    const terms = searchTerms(query)
    if (!terms.phrase) return { results: [], total: 0 }
    const weapon = normalizeWeaponType(terms.phrase)
    const matches = items.filter(item => terms.tokens.every(token => item.keywords.includes(token)))
      .map(item => ({
        ...item,
        weaponShortcut: item.target.kind === 'weaponSkills' && item.target.weapon === weapon,
        rank: nameMatchRank(terms, item.title, item.aliases, item.primaryName),
        sortName: item.primaryName ?? item.title,
      }))
      .sort((left, right) => modListPriority(left.modAvailability) - modListPriority(right.modAvailability)
        || Number(right.weaponShortcut) - Number(left.weaponShortcut) || left.rank - right.rank
        || Number(right.key === createdKey) - Number(left.key === createdKey)
        || Number(right.preferred ?? true) - Number(left.preferred ?? true)
        // Keep named encounters together ahead of same-name growth ratings, as in Reference
        || left.sortName.localeCompare(right.sortName) || Number(!left.primaryName) - Number(!right.primaryName)
        || left.title.localeCompare(right.title) || left.key.localeCompare(right.key))
    const duplicate = duplicateSearchLabels(matches, item => JSON.stringify([item.title, item.subtitle]))
    const results = matches.slice(0, UNIVERSAL_RESULT_LIMIT).map(item =>
      item.nativeContext && duplicate(item)
        ? { ...item, subtitle: `${item.subtitle} · ${item.nativeContext}` } : item)
    return { results, total: matches.length }
  }, [createdKey, items, query])
  const blockNavigation = () => {
    setError(BLOCKED_NAVIGATION_MESSAGE)
    // The open search dialog owns recovery focus while the underlying editor is inert
    revealNotice()
  }
  const closeSearch = () => {
    setError(undefined)
    // Route-driven closure removes the dialog before its native close can restore focus
    restoreFocusRef.current = true
    if (!navigation.close()) restoreFocusRef.current = false
  }
  const choose = (route: AppRoute) => {
    if (document.querySelector(OPEN_PARENT_DIALOG_SELECTOR)) {
      blockNavigation()
      return
    }
    const accepted = navigation.navigate(route, { scrollToStart: true })
    if (!accepted) { blockNavigation(); return }
    setError(undefined)
  }
  const hasQuery = Boolean(query.trim())
  // Browse Reference opens a fresh list even when this profile has saved filters
  const referenceRoute: AppRoute = {
    page: { page: 'reference', view: 'list' }, overlays: [],
    ...searchRouteFields(referenceQuery({ ...DEFAULT_REFERENCE_ROUTE_STATE, query, audiences })),
  }
  const create = () => navigation.navigate(routeWithOverlay(navigation.route, { kind: 'definition-editor', mode: 'new' }))
  const referenceLink = <NavigationLink className="button button--quiet universal-search__reference" route={referenceRoute} onNavigate={choose}>
    <Icon name="book"/>{hasQuery ? 'Filter in Reference' : 'Browse Reference'}
  </NavigationLink>
  const shortcuts = <div aria-hidden="true" className="universal-search__keys">
    <span><kbd><Icon name="arrow-up"/><Icon name="arrow-down"/></kbd> Move</span>
    <span><kbd>Enter</kbd> Open</span>
    <span><kbd>Esc</kbd> Close</span>
  </div>
  return <>
    <Sheet footer={shortcuts} initialFocusRef={searchRef} layer={searchIndex + 1} onClose={closeSearch} open={open} title="Search CryKit" universalSearch width="command">
      <div className="universal-search">
        <div className="universal-search__input">
          <SearchField inputRef={searchRef} label="Search CryKit" onChange={value => {
            setCreatedRef(undefined)
            setError(undefined)
            setQuery(value)
          }} placeholder="Name, effect or tag" resultsRef={resultsRef} value={query}/>
        </div>
        <div className="universal-search__options">
          <label className="check-row universal-search__sources">
            <input checked={expandedSearch} onChange={event => setExpandedSearch(event.target.checked)} type="checkbox"/>
            <span>Include mode variants and technical data</span>
          </label>
          {hasQuery && <>
            <span className="universal-search__summary" role="status">
              {total > UNIVERSAL_RESULT_LIMIT ? `First ${results.length} of ${total.toLocaleString()} matches` : total ? `${total} ${total === 1 ? 'match' : 'matches'}` : 'No matches'}
            </span>
            {referenceLink}
          </>}
        </div>
        {error && <div aria-label="Resolve search navigation" className="universal-search__message" ref={noticeRef} role="region" tabIndex={-1}>
          <InlineNotice title="Navigation blocked" tone="warning">
            {error} Your search and open draft remain unchanged.
            <div className="cluster"><Button icon="arrow-left" onClick={closeSearch} tone="secondary" type="button">Return to editor</Button></div>
          </InlineNotice>
        </div>}
        {created && <div className="universal-search__message"><InlineNotice title="Custom definition created">{created.name} is saved.</InlineNotice></div>}
        {!hasQuery ? <div className="universal-search__empty">
          <p>Find a definition, inventory item, character, Build, Team, party plan or progress record.</p>
          <div className="cluster">{referenceLink}<Button icon="plus" onClick={create} tone="quiet">Create custom definition</Button></div>
        </div> :
          <div className="universal-search__results" onKeyDown={event => moveResultFocus(event, searchRef.current)} ref={resultsRef}>
            {results.map(item => <NavigationLink className="universal-search__result" data-search-result data-universal-result="true" data-mod-state={item.modAvailability?.requiredMod ? item.modAvailability.state : undefined} key={item.key} route={routeForSearchTarget(item.target)} onNavigate={choose}>
              <span aria-hidden="true" className="universal-search__artwork">
                {item.artworkRef ? <DefinitionArtwork catalogs={catalogs} localData={localData} value={item.artworkRef}/> : <Icon name={SEARCH_TARGET_ICONS[item.target.kind]}/>}
              </span>
              <span className="universal-search__copy"><strong>{item.title}</strong><small>{item.subtitle}</small></span>
              {item.modAvailability?.requiredMod && <span className="universal-search__result-meta">
                <ModBadge name={item.modAvailability.requiredMod} state={item.modAvailability.state}/>
              </span>}
            </NavigationLink>)}
            {total === 0 && <p>Try a shorter name or check the spelling.</p>}
            <Button icon="plus" onClick={create} tone="quiet">Create "{query.trim().slice(0, 80)}"</Button>
          </div>}
      </div>
    </Sheet>
    {creating && <DefinitionEditor allowedKinds={ALL_DEFINITION_KINDS} initialName={query} key={`universal-create:${query}`} onClose={() => navigation.close()} onSaved={ref => {
      setCreatedRef(ref)
      navigation.close()
    }} open routeIndex={searchIndex + 1}/>}
  </>
}
