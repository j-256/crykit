import { Select } from './Select'
import { BABEL_RANDOMIZER_VERSION_NOTE, BABEL_RECOVERY_ENTITY_ID } from '../catalog/quintar-guide-supplement'
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { BUNDLED_MOD_LIBRARY } from '../catalog/mod-library'
import { createMapModLayerLoader, loadWorldMap, mapModPinKey, worldMapTargetRef } from '../catalog/world-map'
import { latestGameSetups } from '../domain/game-setups'
import { completeModLibrary } from '../domain/mod-library'
import { normalizeModName } from '../domain/mods'
import { composeWorldMap, filterWorldMarkers, markerSearch, type WorldMapManifest, type WorldMapModLayer, type WorldMarker } from '../domain/world-map'
import type { CatalogSnapshot, LocalData, ModCatalogPin } from '../domain/types'
import { Button, Field, InlineNotice, ScreenHeader } from './components'
import { Sources } from './Sources'
import { Icon } from './icons'
import { formatAppRoute, useNavigation } from './navigation'
import { ReferenceLink } from './ReferenceLink'
import { MAP_KIND_ICONS, MAP_KIND_LABELS, WorldMapCanvas } from './WorldMapCanvas'
import { useWorkspace } from './WorkspaceProvider'
import { assertActiveProfile } from '../account/profile'
import { MAX_QUERY_VALUES } from './navigation/overlays'
import { MAX_ROUTE_LENGTH } from './navigation/segments'
import { ownRecordValue } from './model'
import './world-map.css'

const PREVIEW_SETUP = 'preview'
const RESULT_LIMIT = 80
const ALL_KINDS = Object.keys(MAP_KIND_LABELS) as WorldMarker['kind'][]
const DEFAULT_KINDS = ALL_KINDS.filter(kind => kind !== 'encounter' && kind !== 'sign' && kind !== 'object')
interface ModChoice { readonly key: string; readonly pin: ModCatalogPin; readonly title: string; readonly version?: string; readonly payloadChecksum?: string; readonly imported: boolean }
function modChoices(catalogs: readonly CatalogSnapshot[]): readonly ModChoice[] {
  return completeModLibrary(catalogs, BUNDLED_MOD_LIBRARY).flatMap(mod => {
    const choices: ModChoice[] = mod.revisions.map(revision => ({ key: mapModPinKey(revision), pin: revision, title: revision.title, version: revision.declaredVersion, payloadChecksum: revision.payloadChecksum, imported: true }))
    for (const source of mod.bundled) {
      const pin = { catalogId: source.id, catalogRevisionId: source.revisionId }
      if (!choices.some(choice => choice.key === mapModPinKey(pin) || choice.payloadChecksum === source.payloadChecksum)) choices.push({ key: mapModPinKey(pin), pin, title: source.title, version: source.declaredVersion, payloadChecksum: source.payloadChecksum, imported: false })
    }
    return choices
  })
}
function regionMarker(region: WorldMapManifest['regions'][number]): WorldMarker {
  const sourceId = region.sourceId ?? 'base'
  return { id: `region:${region.id}`, entityId: -1, kind: 'entrance', sourceId, sourceName: region.sourceName ?? 'Base game', sourceRevisionId: region.sourceRevisionId, change: region.change ?? 'base', name: region.name, region: region.name, biomeId: region.id, layer: region.layer, x: region.x, y: 0, z: region.z, description: 'Named map region', targets: [{ family: 'biome', id: region.id, name: region.name, sourceId, sourceRevisionId: region.sourceRevisionId }] }
}
function MarkerSource({ marker }: { readonly marker: WorldMarker }) {
  return <span className={`world-map-source-badge${marker.change === 'base' ? '' : ' world-map-source-badge--mod'}`}><span aria-hidden="true">{marker.change === 'base' ? '◆' : 'M'}</span>{marker.change === 'base' ? 'Vanilla' : marker.sourceName}{marker.change === 'modified' && <small>Modified</small>}</span>
}
function MarkerDetails({ marker, manifest, catalogs, onClose, link }: { readonly link?: string; readonly marker: WorldMarker; readonly manifest: WorldMapManifest; readonly catalogs: readonly CatalogSnapshot[]; readonly onClose: () => void }) {
  const navigation = useNavigation()
  const [copyState, setCopyState] = useState('')
  const copyLocation = async () => {
    if (!link) {
      setCopyState('Resolve the map source choices before copying this location.')
      return
    }
    try {
      await navigator.clipboard.writeText(link)
      setCopyState('Location link copied')
    } catch {
      setCopyState(link)
    }
  }
  const isRegion = marker.id.startsWith('region:')
  const layerName = manifest.layers.find(layer => layer.id === marker.layer)?.label
  return <section aria-label="Map location details" className="world-map-details">
    <div className="world-map-details__heading"><span className={`world-map-detail-icon world-map-detail-icon--${marker.kind}`}><Icon name={MAP_KIND_ICONS[marker.kind]}/></span><div><p className="eyebrow">{isRegion ? 'Region' : MAP_KIND_LABELS[marker.kind]}</p>{marker.sourceId !== 'base' || marker.warnings?.length ? <Sources anchor={<h2>{marker.name}</h2>} label={`Sources for ${marker.name} location`}><p>{marker.sourceName} · {manifest.source.platform} {manifest.source.gameVersion}</p>{!isRegion && <p>Entity {marker.entityId} · {marker.change === 'base' ? 'Base placement' : marker.change === 'added' ? 'Added by mod' : 'Modified by mod'}</p>}<p>Uses base-game terrain with location and definition changes from mods.</p></Sources> : <h2>{marker.name}</h2>}</div><button aria-label="Close location details" className="icon-button" onClick={onClose} type="button"><Icon name="close"/></button></div>
    <MarkerSource marker={marker}/>
    <p className="world-map-details__description">{marker.description}</p>
    {marker.sourceId === 'base' && marker.change === 'base' && marker.entityId === BABEL_RECOVERY_ENTITY_ID && <p className="field__hint">{BABEL_RANDOMIZER_VERSION_NOTE}</p>}
    <dl className="world-map-facts"><div><dt>Location</dt><dd>{marker.region ?? 'Area unrecorded'}</dd></div><div><dt>Layer</dt><dd>{layerName ?? 'Layer unrecorded'}</dd></div><div><dt>Coordinates</dt><dd>X {marker.x} · Z {marker.z}{!isRegion && <small>Height {marker.y}</small>}</dd></div></dl>
    {marker.targets.length > 0 && <div className="world-map-details__references"><h3>{marker.kind === 'chest' ? 'Contents' : marker.kind === 'resource' ? 'Gathered items' : marker.kind === 'boss' || marker.kind === 'encounter' ? 'Encounter' : 'Reference'}</h3>{marker.targets.map(target => {
      const ref = worldMapTargetRef(target, catalogs)
      const loaded = ref && catalogs.some(catalog => catalog.id === ref.catalogId && catalog.revisionId === ref.catalogRevisionId)
      return <div key={`${target.sourceId}:${target.family}:${target.id}`}>{ref ? <ReferenceLink query={loaded ? {} : { 'library-mod': [ref.catalogId] }} refValue={ref}>{target.name}</ReferenceLink> : <span>{target.name}</span>}</div>
    })}</div>}
    {marker.conditions && marker.conditions.length > 0 && <div className="world-map-requirements"><h3>Interaction conditions</h3><p>Separate interactions and rewards may use different conditions.</p><ul>{marker.conditions.map((condition, index) => <li key={index}>{condition}</li>)}</ul></div>}
    {marker.warnings && marker.warnings.length > 0 && <InlineNotice title="Some details are unrecorded" tone="warning"><ul>{marker.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></InlineNotice>}
    <p className="world-map-state-note">Viewing a location does not mark chests opened, bosses defeated, or story progress.</p>
    <div className="world-map-details__actions"><Button icon="compass" onClick={copyLocation} tone="secondary">Copy location link</Button>{marker.sourceId !== 'base' && <Button icon="tome" onClick={() => navigation.navigate({ page: { page: 'reference', view: 'list' }, overlays: [], query: { 'library-mod': [marker.sourceId] } })} tone="quiet">Browse source mod</Button>}</div>{copyState && (copyState === link ? <input aria-label="Copy location URL" readOnly value={link} onFocus={event => event.target.select()}/> : <p className="field__hint" role="status">{copyState}</p>)}
  </section>
}

export default function WorldMapView({ localData, catalogs }: { readonly localData?: LocalData; readonly catalogs: readonly CatalogSnapshot[] }) {
  const navigation = useNavigation()
  const workspace = useWorkspace()
  const loadModLayer = useMemo(() => createMapModLayerLoader(pin => workspace.repository.readModSource(pin), () => {
    if (!workspace.isCurrent()) throw new Error('This map workspace was retired')
    if (workspace.token) assertActiveProfile(workspace.token)
  }), [workspace.repository])
  const [manifest, setManifest] = useState<WorldMapManifest>()
  const [baseError, setBaseError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ pins: readonly ModCatalogPin[]; layers: readonly WorldMapModLayer[] }>()
  const [modLoading, setModLoading] = useState(false)
  const [modError, setModError] = useState('')
  const [query, setQuery] = useState('')
  const [modQuery, setModQuery] = useState('')
  const [kinds, setKinds] = useState<readonly WorldMarker['kind'][]>(DEFAULT_KINDS)
  const [hiddenSources, setHiddenSources] = useState<readonly string[]>([])
  const [visible, setVisible] = useState<readonly WorldMarker[]>([])
  const deferredQuery = useDeferredValue(query)
  const choices = useMemo(() => modChoices(catalogs), [catalogs])
  const setupId = navigation.route.query.gameSetup?.[0] ?? PREVIEW_SETUP
  const setup = setupId === PREVIEW_SETUP || !localData ? undefined : ownRecordValue(localData.gameSetups, setupId)
  const expansion = BUNDLED_MOD_LIBRARY.find(mod => mod.key === 'equipment-expansion')
  const defaultMod = expansion && choices.find(choice => choice.pin.catalogId === expansion.id && choice.payloadChecksum === expansion.payloadChecksum)
  const previewKeys = navigation.route.query.mods?.[0] === 'none' ? [] : navigation.route.query.mods ?? (defaultMod ? [defaultMod.key] : [])
  const pinKeys = useMemo(() => {
    if (!localData) return []
    if (!setup) return setupId === PREVIEW_SETUP ? previewKeys : []
    if (setup.modComposition) return setup.modComposition.layers.filter(layer => layer.enabled).map(mapModPinKey)
    return setup.mods.state === 'known' ? setup.mods.value.flatMap(name => { const matches = choices.filter(choice => normalizeModName(choice.title) === normalizeModName(name)); return matches.length === 1 ? [matches[0]!.key] : [] }) : []
  }, [localData, setup, setupId, JSON.stringify(previewKeys), choices])
  const pins = useMemo(() => pinKeys.flatMap(key => {
    const existing = choices.find(choice => choice.key === key)
    if (existing) return [existing.pin]
    try { const parsed: unknown = JSON.parse(key); if (Array.isArray(parsed) && parsed.length === 2 && parsed.every(value => typeof value === 'string')) return [{ catalogId: parsed[0] as ModCatalogPin['catalogId'], catalogRevisionId: parsed[1] as ModCatalogPin['catalogRevisionId'] }] } catch { /* Invalid URL selections remain unresolved */ }
    return []
  }), [pinKeys, choices])
  const updateQuery = (changes: Readonly<Record<string, readonly string[] | undefined>>) => {
    const next = { ...navigation.route.query }
    // Closing the detail pane should keep the layer that the selected marker supplied
    if ('marker' in changes && !changes.marker && !('layer' in changes) && layerId !== 0) next.layer = [String(layerId)]
    for (const [key, value] of Object.entries(changes)) { if (value === undefined) delete next[key]; else next[key] = key === 'mods' && value.length === 0 ? ['none'] : value }
    navigation.navigate({ ...navigation.route, query: next }, { replace: true })
  }
  useEffect(() => {
    let cancelled = false
    setBaseError('')
    void loadWorldMap().then(value => { if (!cancelled) setManifest(value) }, () => { if (!cancelled) setBaseError('The bundled map could not be opened. Retry to load its terrain and locations.') })
    return () => { cancelled = true }
  }, [loadAttempt])
  useEffect(() => {
    let cancelled = false
    setModLoading(true)
    setModError('')
    setLoaded(undefined)
    void Promise.all(pins.map(pin => loadModLayer(pin, catalogs))).then(value => { if (!cancelled) { setLoaded({ pins, layers: value }); setModLoading(false) } }, () => { if (!cancelled) { setModError('A selected mod source could not be opened. Its placements have not been substituted.'); setModLoading(false) } })
    return () => { cancelled = true }
  }, [pins, catalogs, loadModLayer])
  // A previous selection can finish loading before the effect for a new URL starts
  const layers = loaded?.pins === pins ? loaded.layers : undefined
  const composed = useMemo(() => manifest ? composeWorldMap(manifest, layers ?? []) : undefined, [manifest, layers])
  const selectedId = navigation.route.query.marker?.[0]
  const regionMarkers = useMemo(() => composed?.regions.map(regionMarker) ?? [], [composed?.regions])
  const selected = composed?.markers.find(marker => marker.id === selectedId) ?? regionMarkers.find(marker => marker.id === selectedId)
  // Regions borrow the entrance icon but have no marker category
  const selectedKind = selected?.id.startsWith('region:') ? undefined : selected?.kind
  const selectedSource = selected?.sourceId
  // Reveal the destination on arrival, while leaving later filter changes under the player's control
  useEffect(() => {
    if (selectedKind) setKinds(previous => previous.includes(selectedKind) ? previous : [...previous, selectedKind])
    if (selectedSource) setHiddenSources(previous => previous.includes(selectedSource) ? previous.filter(id => id !== selectedSource) : previous)
  }, [selectedId, selectedKind, selectedSource])
  const visibleRegions = useMemo(() => composed?.regions.filter(region => !hiddenSources.includes(region.sourceId ?? 'base')) ?? [], [composed?.regions, hiddenSources])
  const layerParameter = Number(navigation.route.query.layer?.[0] ?? selected?.layer ?? 0)
  const validLayer = manifest?.layers.some(layer => layer.id === layerParameter)
  const layerId = validLayer ? layerParameter : 0
  const sources = useMemo(() => [...new Map([...regionMarkers, ...(composed?.markers ?? [])].map(marker => [marker.sourceId, marker.sourceName])).entries()], [composed?.markers, regionMarkers])
  const filterSources = sources.filter(([id]) => !hiddenSources.includes(id)).map(([id]) => id)
  const filtered = useMemo(() => composed ? filterWorldMarkers(composed.markers, { layer: layerId, kinds, sourceIds: filterSources }) : [], [composed, layerId, kinds, JSON.stringify(filterSources)])
  const searching = Boolean(deferredQuery.trim())
  const matches = useMemo(() => searching ? [...regionMarkers.filter(marker => !hiddenSources.includes(marker.sourceId) && markerSearch(marker, deferredQuery)), ...(composed?.markers ?? []).filter(marker => markerSearch(marker, deferredQuery) && kinds.includes(marker.kind) && !hiddenSources.includes(marker.sourceId))] : visible, [searching, deferredQuery, regionMarkers, composed?.markers, kinds, hiddenSources, visible])
  const results = useMemo(() => [...matches].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id)).slice(0, RESULT_LIMIT), [matches])
  const onVisibleChange = useCallback((markers: readonly WorldMarker[]) => setVisible(markers), [])
  const select = (marker: WorldMarker) => updateQuery({ marker: [marker.id], layer: marker.layer === null ? [String(layerId)] : undefined })
  const toggleMod = (key: string) => {
    const choice = choices.find(value => value.key === key)
    const remaining = pinKeys.filter(value => value !== key && (!choice || choices.find(candidate => candidate.key === value)?.pin.catalogId !== choice.pin.catalogId))
    updateQuery({ gameSetup: undefined, mods: pinKeys.includes(key) ? remaining : [...remaining, key], marker: undefined })
  }
  const reorderMod = (key: string, delta: number) => { const ordered = [...pinKeys]; const index = ordered.indexOf(key); const destination = index + delta; if (index < 0 || destination < 0 || destination >= ordered.length) return; [ordered[index], ordered[destination]] = [ordered[destination]!, ordered[index]!]; updateQuery({ gameSetup: undefined, mods: ordered, marker: undefined }) }
  const sourceWarnings = [
    ...(setupId !== PREVIEW_SETUP && !setup ? ['This Game Setup is unavailable. Its mods could not be selected.'] : []),
    ...(setup && !setup.modComposition && setup.mods.state === 'known' ? setup.mods.value.flatMap(name => { const matches = choices.filter(choice => normalizeModName(choice.title) === normalizeModName(name)); return matches.length === 1 ? [] : [`${name}: ${matches.length ? 'multiple source revisions match this name' : 'no exact mod source is available'}. Choose its exact revision in the map preview.`] }) : []),
    ...(setup && !setup.modComposition && setup.mods.state !== 'known' ? ['This Game Setup does not record its mods. Choose source versions to preview.'] : []),
    ...(pinKeys.length !== pins.length ? ['A requested mod revision is invalid and could not be opened.'] : []),
  ]
  const selectionWarnings = [
    ...sourceWarnings,
    ...(navigation.route.query.layer && !validLayer && manifest ? ['The requested map layer is unavailable. Showing the overworld.'] : []),
  ]
  const configurationWarnings = [...composed?.warnings ?? [], ...selectionWarnings]
  // Match the loader's failed-source sentinel. Coverage notes on usable mods do not change their identity
  const unavailable = layers?.some(layer => layer.warnings.length && !layer.entities.length && !layer.definitions.length)
  const resolved = !!localData && !!layers && !unavailable && !modLoading && !modError && !selectionWarnings.length
  const explicitLayer = navigation.route.query.layer
  const redundantLayer = explicitLayer && validLayer && (selectedId ? selected?.layer === layerId : layerId === 0)
  useEffect(() => {
    // Wait for the ordered composition before inferring a layer, since mods can move a marker
    if (resolved && redundantLayer && !navigation.route.overlays.length) updateQuery({ layer: undefined })
  }, [resolved, redundantLayer, navigation.route])

  // A recipient cannot resolve a private setup ID or the sender's implicit default
  const locationHash = selected && resolved && formatAppRoute({
    page: { page: 'map' },
    overlays: [],
    query: {
      marker: [selected.id],
      mods: pins.length ? pins.map(mapModPinKey) : ['none'],
      ...(explicitLayer && !redundantLayer ? { layer: explicitLayer } : {}),
    },
  })
  const link = locationHash && pins.length + (explicitLayer && !redundantLayer ? 1 : 0) <= MAX_QUERY_VALUES && locationHash.length <= MAX_ROUTE_LENGTH ? new URL(locationHash, window.location.origin + window.location.pathname).href : undefined
  const presets = localData ? latestGameSetups(localData) : []
  return <div className="world-map-page">
    <ScreenHeader eyebrow="Explore" title="World Map" description="Find items, people, and places."/>
    <div className="world-map-toolbar"><div className="world-map-search"><Icon name="search"/><input aria-label="Search map" onChange={event => setQuery(event.target.value)} placeholder="Find an item, NPC, boss, or place..." type="search" value={query}/>{query && <button aria-label="Clear map search" onClick={() => setQuery('')} type="button"><Icon name="close"/></button>}</div>{localData && <Field label="Game Setup"><Select aria-label="Game Setup" onChange={event => updateQuery({ gameSetup: event.target.value === PREVIEW_SETUP ? undefined : [event.target.value], mods: undefined, marker: undefined })} value={setup?.id ?? PREVIEW_SETUP}><option value={PREVIEW_SETUP}>Map preview</option>{presets.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}{setup && !presets.some(value => value.id === setup.id) && <option value={setup.id}>{setup.label} · r{setup.revision}</option>}</Select></Field>}</div>
    <div aria-label="Map marker filters" className="world-map-kind-filters" role="group">{ALL_KINDS.map(kind => <button aria-pressed={kinds.includes(kind)} className={`world-map-filter world-map-filter--${kind}`} key={kind} onClick={() => setKinds(previous => previous.includes(kind) ? previous.filter(value => value !== kind) : [...previous, kind])} type="button"><Icon name={MAP_KIND_ICONS[kind]}/><span>{MAP_KIND_LABELS[kind]}</span></button>)}</div>
    {localData && <details className="world-map-mods"><summary><Icon name="layers"/><span>{setup ? `${setup.label} · pinned mods` : 'Preview mod layers'}</span><strong>{sourceWarnings.length ? 'Unresolved' : pinKeys.length === 0 ? 'Vanilla' : `${pinKeys.length} enabled`}</strong>{modLoading && <span role="status">Loading...</span>}</summary><div className="world-map-mods__body"><p>{setup ? "Uses this Game Setup's enabled mods in their saved order. Previewing changes does not save them." : 'Preview bundled or imported mods. Later mods take priority. Saved Game Setups stay unchanged.'}</p><div className="world-map-enabled-mods">{pinKeys.map((key, index) => {
      const choice = choices.find(value => value.key === key)
      return <div className="world-map-enabled-mod" key={key}><span className="world-map-layer-order">{index + 1}</span><span>{choice?.title ?? 'Pinned mod revision'}{choice?.version && <small>v{choice.version}</small>}</span><button aria-label={`Move ${choice?.title ?? 'mod'} earlier`} disabled={index === 0} onClick={() => reorderMod(key, -1)} type="button">↑</button><button aria-label={`Move ${choice?.title ?? 'mod'} later`} disabled={index === pinKeys.length - 1} onClick={() => reorderMod(key, 1)} type="button">↓</button><button aria-label={`Remove ${choice?.title ?? 'mod'} from map preview`} onClick={() => toggleMod(key)} type="button"><Icon name="close"/></button></div>
    })}</div><input aria-label="Search map mods" onChange={event => setModQuery(event.target.value)} placeholder="Find a bundled or imported mod" type="search" value={modQuery}/><div className="world-map-mod-choices">{choices.filter(choice => `${choice.title} ${choice.version ?? ''}`.toLocaleLowerCase().includes(modQuery.trim().toLocaleLowerCase())).map(choice => <label className="world-map-mod-choice" key={choice.key}><input checked={pinKeys.includes(choice.key)} onChange={() => toggleMod(choice.key)} type="checkbox"/><span>{choice.title}<small>{choice.version ? `v${choice.version} · ` : ''}{choice.imported ? 'Imported revision' : 'Bundled source'}</small></span></label>)}</div><Button onClick={() => updateQuery({ gameSetup: undefined, mods: [], marker: undefined })} tone="quiet">Preview vanilla only</Button></div></details>}
    {modError && <InlineNotice title="Mod layer unavailable" tone="warning">{modError}</InlineNotice>}
    {configurationWarnings.length > 0 && <details className="world-map-coverage"><summary><Icon name="info"/>Map coverage notes ({configurationWarnings.length})</summary><ul>{configurationWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
    {baseError ? <InlineNotice title="Map unavailable" tone="danger">{baseError}<Button onClick={() => setLoadAttempt(value => value + 1)} tone="secondary">Retry world map</Button></InlineNotice> : !manifest || !composed ? <div className="world-map-opening" role="status"><Icon name="compass"/><p>Opening the world...</p></div> : <>
      <div className="world-map-layout"><WorldMapCanvas layerId={layerId} onLayerChange={layer => updateQuery({ layer: [String(layer)], marker: undefined })} manifest={{ ...manifest, regions: visibleRegions }} markers={filtered} onSelect={select} onVisibleChange={onVisibleChange} selected={selected?.layer === layerId && (!selectedKind || kinds.includes(selectedKind)) && !hiddenSources.includes(selected.sourceId) ? selected : undefined}/><aside aria-label="Map details and filters" className="world-map-sidebar">{selected ? <MarkerDetails link={link} catalogs={catalogs} key={link ?? selected.id} manifest={manifest} marker={selected} onClose={() => updateQuery({ marker: undefined })}/> : <div className="world-map-discover"><Icon name="compass"/><h2>Explore the map</h2><p>Select a numbered pin to explore its locations, or search for a place or item.</p><div className="world-map-legend"><span><i className="world-map-legend-dot"/>Vanilla locations</span><span><i className="world-map-legend-dot world-map-legend-dot--mod"/>Mod locations <b>M</b></span></div></div>}
        <div className="world-map-source-filters"><fieldset><legend>Show sources</legend><div className="world-map-source-filters__options">{sources.map(([id, name]) => <label key={id}><input checked={!hiddenSources.includes(id)} onChange={() => setHiddenSources(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id])} type="checkbox"/><span>{id === 'base' ? 'Vanilla' : name}</span></label>)}</div></fieldset></div>
      </aside></div>
      {selectedId && !selected && !modLoading && <InlineNotice title="Location unavailable" tone="warning">This marker is not present in the selected source layers.<Button onClick={() => updateQuery({ marker: undefined })} tone="quiet">Clear selection</Button></InlineNotice>}
      <section aria-label="Map location list" className="world-map-results"><header><h2>{searching ? 'Search results' : 'In this view'}</h2><span>{matches.length} {matches.length === 1 ? 'location' : 'locations'}{searching && ' across all layers'}</span></header>{results.length > 0 ? <div className="world-map-result-grid">{results.map(marker => <button aria-describedby={`map-result-${encodeURIComponent(marker.id)}`} aria-label={`Show ${marker.name} on map`} aria-pressed={selected?.id === marker.id} className="world-map-result" key={marker.id} onClick={() => select(marker)} type="button"><span className={`world-map-result__icon world-map-result__icon--${marker.kind}`}><Icon name={MAP_KIND_ICONS[marker.kind]}/></span><span className="world-map-result__copy"><strong>{marker.name}</strong><small id={`map-result-${encodeURIComponent(marker.id)}`}>{marker.id.startsWith('region:') ? 'Region' : marker.region ?? 'Area unrecorded'}{marker.layer === null ? ' · Layer unrecorded' : ` · ${manifest.layers.find(layer => layer.id === marker.layer)?.label ?? 'Layer unrecorded'}`}</small></span>{marker.change !== 'base' && <span className="world-map-result__mod" title={marker.sourceName}>M</span>}</button>)}</div> : <p className="world-map-no-results">{searching ? 'No locations match this search and the selected filters.' : 'No selected marker types are in view. Pan, zoom out, or enable another filter.'}</p>}{matches.length > RESULT_LIMIT && <p className="field__hint">Showing the first {RESULT_LIMIT} locations. Narrow your search or zoom into an area to find more.</p>}</section>
      <p className="world-map-footer">Story visibility and other game versions remain unverified.</p>
    </>}
  </div>
}
