import { Select } from './Select'
import { NPC_TRADE_LABEL } from '../catalog/acquisition-guidance'
import { NATIVE_GAME_DATA } from '../catalog/native-game'
import { ReferenceGuidance } from './ReferenceGuidance'
import { BattleStartEquipment, EquipmentEffectEvidence } from './EquipmentEffects'
import { StatText } from './StatText'
import { MissingSourceNotice } from './MissingSourceNotice'
import { starterEntitySourceLabel } from '../catalog/provenance'
import { nativeDescription, referenceDescription } from '../catalog/native-description'
import { nativeAbilitySummary } from '../catalog/native-ability-summary'
import { nativeFieldFacts } from '../catalog/native-field-facts'
import { equipmentReferenceTarget, nativeEquipmentSummary } from '../catalog/native-equipment-summary'
import { nativeEquipmentFacts } from '../catalog/native-equipment-facts'
import { nativeMechanic } from '../catalog/native-mechanics'
import { descriptionTextMatches, ReferenceDescription } from './ReferenceDescription'
import { catalogSource } from '../domain/catalog-source'
import { MoneyText } from './MoneyText'
import { acquisitionMode, ACQUISITION_MODE_QUERY } from './acquisition-mode'
import type { PartyGear } from './gear-presentation'
import { ItemStock } from './ItemStock'
import { ItemAcquisition, NpcTradeDetails } from './ItemAcquisition'
import { DefinitionClaimsPanel, DefinitionSourcesPanel } from './DefinitionDetailSections'
import { ReferenceDefinitionFacts } from './ReferenceDefinitionFacts'
import { PersonalDefinitionSources } from './PersonalDefinitionSources'
import './reference-hierarchy.css'
import { modState, modListPriority } from '../domain/mods'
import { modCardIncludesEntry } from '../domain/mod-library'
import { buildModLibraryCards, modCatalogEntry } from './mod-library-data'
import { BUNDLED_CATALOGS, bundledCatalogForSnapshot, CURRENT_CATALOG } from '../catalog/bundled'
import { standingReferenceOptions } from './reference-library'
import { modCatalogTitle } from '../domain/mod-layers'
import { normalizeWeaponType, skillWeaponLabel, skillWeaponRule, UNRESTRICTED_WEAPON_SKILLS_MOD, WEAPON_TYPES } from '../domain/skill-weapons'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { definitionLineageRootRef, entityDefinitionKey, preferredDefinitionRef } from '../domain'
import type { CatalogEntity, CatalogSnapshot, CatalogRef, EntityRef, LocalData, GameSetupRevisionId } from '../domain/types'
import { Badge, BoundedFacetOptions, Button, EmptyState, InlineNotice, ScreenHeader } from './components'
import { WorkspacePrimaryAction } from './WorkspaceHeader'
import { WorkspaceMoreActions } from './WorkspaceMoreActions'
import { Icon } from './icons'
import { formatAppError, knowledgeTone } from './model'
import { DefinitionEditor, definitionKindLabel, findDefinitionOption, useDefinitionLibrary, type DefinitionOption } from './definitions'
import { ModBadge } from './DefinitionModLabel'
import { routeWithOverlay, useNavigation, type ReferencePageRoute } from './navigation'
import { Sheet } from './Sheet'
import { KnowledgeValue } from './KnowledgeValue'
import { ArtworkPlaceholder, CatalogArtwork, CatalogArtworkSource, hasExternalCatalogArtwork } from './WikiSprite'
import { DefinitionArtwork, GameIcon } from './GameIcon'
import { sourceDisplay, visibleDefinitionFacts } from './source-display'
import { ClassOverview } from './ClassOverview'
import { ClassResearch } from './ClassResearch'
import { nativeDefinitionLabel, nativeDefinitionScope, nativeDisplayName, nativeIdentity, nativeRecord, nativeSourceRecord, NATIVE_SOURCE_PREFIX } from '../domain/native-game'
import { NativeClassSourceDetails, NativeDefinitionDetails, NativeEnemySourceDetails } from './NativeDefinitionDetails'
import { EnemyTechnicalDetails } from './EnemyTechnicalDetails'
import { bundledModLabel } from '../domain/bundled-mods'
import { BundledModSourceDetails } from './BundledModSourceDetails'
import { ENEMY_MODE_QUERY, isNativeEnemy, NativeEnemyHero, NativeEnemyStats, useEnemySettings } from './NativeEnemyDetails'
import { resolveReferenceEnemyMode } from '../domain/enemy-difficulty'
import { DefinitionLink, NavigationLink } from './NavigationLink'
import { routeForSearchTarget } from './search-navigation'
import { SearchField, moveResultFocus } from './SearchField'
import { ReferenceCategoryFilters, ReferenceFacetSection } from './ReferenceFacets'
import { duplicateSearchLabels, nameMatchRank, searchTerms } from './search-text'
import { BASE_GAME_MOD, DEFINITION_KIND_GROUPS, DEFINITION_KIND_LABELS, OPTIONAL_REFERENCE_AUDIENCES, referenceSlotLabel, REFERENCE_FACETS, type OptionalReferenceAudience } from './reference-facets'
import {
  aggregateKnowledgeCounts,
  buildReferenceSearchItems,
  findReferenceSearchItem,
  tradeCostText,
  partitionPersonalDefinitionOptions,
  partitionReferenceItems,
  referenceFilterOptions,
  withRequiredMod,
  type ReferenceFilters,
  type ReferenceSearchItem,
} from './search'
import {
  commitReferenceRouteState,
  DEFAULT_REFERENCE_ROUTE_STATE,
  readReferenceRouteState,
  referenceQuery,
  REFERENCE_PAGE_SIZE,
  ROUTE_MAX_RESULT_LIMIT,
  type ReferenceRouteState,
} from './route-state'

const BROWSE_KINDS = ['item', 'class', 'ability', 'monster'] as const
const INLINE_MONSTER_LIMIT = 8
// Five choices and All fit in the bounded list at the standard row height
const SHORT_LIBRARY_LIST_LIMIT = 5

// Only the packaged base rows share the version above the list. Preserve the source on every exception
function sharesBaseScope(item: ReferenceSearchItem) {
  return bundledCatalogForSnapshot(item.catalog) === CURRENT_CATALOG && nativeIdentity(item.entity)?.mode === 'base'
}

function referenceDefinitionKey(item: ReferenceSearchItem): string {
  return entityDefinitionKey({ kind: 'catalog', catalogId: item.catalog.id, catalogRevisionId: item.catalog.revisionId, entityId: item.entity.id })
}

function SkillSummary({ entity }: { entity: Pick<CatalogEntity, 'kind' | 'fields'> }) {
  const className = entity.fields.Class ?? { state: 'unknown' as const }
  const cost = entity.fields.Cost ?? { state: 'unknown' as const }
  return <div className="skill-summary"><span><strong>Class:</strong> <KnowledgeValue compact value={className}/></span><span><strong>Weapons:</strong> {skillWeaponLabel(skillWeaponRule(entity))}</span><span><strong>Cost:</strong> <KnowledgeValue compact value={cost}/></span></div>
}

function toggleValue(values: readonly string[], value: string): readonly string[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value]
}

function numericInput(value: string): number | undefined {
  if (value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function ppLabel(item: ReferenceSearchItem): string {
  if (item.ppCost.state === 'known') return `${item.ppCost.value} PP`
  if (item.ppCost.state === 'conflicting') return 'PP conflict'
  if (item.ppCost.state === 'unknown') return 'PP unknown'
  return 'PP n/a'
}

const NEW_DATA_ISSUE_URL = 'https://github.com/j-256/crykit/issues/new'

function DataIssueLink({ item }: { item: ReferenceSearchItem }) {
  const { route } = useNavigation()
  // Only packaged data belongs in an external draft. Imports can carry private names and source metadata
  const entity = bundledCatalogForSnapshot(item.catalog)?.entities[item.entity.id]
  const url = new URL(NEW_DATA_ISSUE_URL)
  if (entity) {
    const scope = nativeDefinitionLabel(entity) ?? nativeMechanic(entity)?.scope
    const mode = nativeIdentity(entity) && acquisitionMode(entity, route.query[ACQUISITION_MODE_QUERY]?.[0])
    const name = item.trade ? `${item.trade.result.name} (${NPC_TRADE_LABEL})` : nativeDisplayName(entity)
    url.searchParams.set('title', `Data issue: ${name}`)
    url.searchParams.set('body', [
      `Entry: ${name}`, scope && `Game data: ${scope}`, mode && `Game mode: ${mode.label}`,
      '', 'What looks wrong?', '',
    ].filter(line => line !== undefined).join('\n'))
  }
  return <footer className="reference-report"><a href={url.href} rel="noreferrer" target="_blank">Report a data issue <span aria-hidden="true">↗</span></a></footer>
}

function DetailView({ item, modAvailability, onOpenDefinition, stock }: { stock?: ReactNode; item: ReferenceSearchItem; modAvailability?: DefinitionOption['modAvailability']; onOpenDefinition: (ref: EntityRef) => void }) {
  const target: CatalogRef = { kind: 'catalog', catalogId: item.catalog.id, catalogRevisionId: item.catalog.revisionId, entityId: item.entity.id }
  const mechanic = nativeMechanic(item.entity)
  const nativeLabel = nativeDefinitionLabel(item.entity) ?? bundledModLabel(item.entity) ?? mechanic?.scope
  const enemy = isNativeEnemy(item.entity)
  const settings = useEnemySettings(item.catalog, enemy ? item.entity : undefined)
  const record = nativeSourceRecord(item.entity)
  const sourceLabel = starterEntitySourceLabel(item.entity)
  const description = nativeDescription(item.entity)
  const status = nativeIdentity(item.entity)?.database === 'status' && description
  const statusCategory = status && typeof record?.Category === 'number' && NATIVE_GAME_DATA.enums.SangStatusCategory?.[record.Category]
  const statusBadge = statusCategory === 'Buff' || statusCategory === 'Debuff' || statusCategory === 'Stance' ? statusCategory : undefined
  const isClass = item.entity.kind === 'class'
  // Database absence stays in the source record rather than repeating as gameplay copy
  const generatedDescription = description !== undefined && (typeof record?.Description !== 'string' || !record.Description.trim())
  const nativeFacts = nativeFieldFacts(item.catalog, item.entity)
  const equipment = nativeEquipmentFacts(item.catalog, item.entity)
  const ability = useMemo(() => nativeAbilitySummary(item.catalog, item.entity), [item.catalog, item.entity])
  const summary = nativeEquipmentSummary(item.entity, equipment, nativeFacts)
  const visibleFacts = [...new Map([...visibleDefinitionFacts(item.entity).map(([field, value]) => [field, nativeFacts.find(fact => fact.field === field)?.value ?? value] as const), ...equipment?.facts.map(fact => [fact.field, fact.value] as const) ?? []])]
  const archivedFacts = visibleFacts.filter(([field, value]) => field === 'Description' && value.state === 'known' && typeof value.value === 'string' && (descriptionTextMatches(value.value, referenceDescription(item.entity)) || description?.complete && value.value === item.entity.rawDescription))
  const facts = visibleFacts.filter(([field]) => !(statusBadge && field === 'Category') && !(field === 'Description' && generatedDescription) && !nativeFacts.some(fact => fact.field === field && fact.redundantWith) && !archivedFacts.some(([archived]) => archived === field) && (!equipment?.archivedFields.some(([archived]) => archived === field) || equipment.facts.some(fact => fact.field === field)))
  const verifiedNativeFacts = [...nativeFacts, ...equipment?.facts ?? []]
  const sourcesDiffer = facts.some(([, value]) => value.state === 'conflicting')
  const uncertain = sourcesDiffer || facts.some(([, value]) => value.state === 'unknown') || Boolean(description && !description.complete)
  const sourceRefs = [...new Map(item.entity.sources.map(source => [JSON.stringify(source), source])).values()]
  const separateArtwork = Boolean(summary || item.trade)
  const artworkEntity = item.trade?.result ?? item.entity
  const artwork = <CatalogArtwork catalogId={item.catalog.id} detailed entity={artworkEntity}/>
  const monsterList = ability && ability.monsters.length > 0 && <ul>{ability.monsters.map(monster => <li key={monster.id}><DefinitionLink definitionRef={{ ...target, entityId: monster.id }} onOpenDefinition={onOpenDefinition}><CatalogArtwork catalogId={item.catalog.id} compact entity={monster}/>{nativeDisplayName(monster)}</DefinitionLink></li>)}</ul>
  const factSections = !enemy && <ReferenceDefinitionFacts insertAfter={isClass ? { field: 'Available as a starting class', rows: <ClassOverview catalog={item.catalog} entity={item.entity} onOpenDefinition={onOpenDefinition}/> } : undefined} ability={ability} corroboration={{ catalog: item.catalog, entity: item.entity }} definition={item.entity} facts={summary ? facts.filter(([field]) => !summary.summaryFields.has(field)) : facts} requirementsInSummary={summary?.hasProficiency} planningFacts={nativeFacts} verifiedNativeFacts={verifiedNativeFacts}>
    {isClass && <ReferenceGuidance catalog={item.catalog} entity={item.entity} kind="master-directions"/>}
    {isClass && <ClassResearch catalog={item.catalog} definitionRef={target} entity={item.entity} key={referenceDefinitionKey(item)}/>}
    {monsterList && <section aria-label="Used by" className="ability-users"><h3>Used by</h3>{ability.monsters.length > INLINE_MONSTER_LIMIT ? <details><summary>{ability.monsters.length} monsters</summary>{monsterList}</details> : monsterList}</section>}
  </ReferenceDefinitionFacts>
  const nativeDetails = <NativeDefinitionDetails catalog={item.catalog} enemyMode={settings.nativeMode} entity={item.entity} onOpenDefinition={onOpenDefinition} technicalDetails={enemy ? <EnemyTechnicalDetails catalog={item.catalog} entity={item.entity} facts={facts} mode={settings.nativeMode} onOpenDefinition={onOpenDefinition} preview={settings.preview} verifiedNativeFacts={nativeFacts}/> : undefined}/>
  const gameDescription = status || (description?.statusLines && !description.equipmentLines ? description : undefined)
  const sourcePanel = <DefinitionSourcesPanel key={referenceDefinitionKey(item)} label={`Sources for ${item.title}`} sources={sourceRefs} includeNativeSources={Boolean(isClass || enemy || item.trade || gameDescription || description?.equipmentLines || ability?.power || description && typeof record?.AbilityID === 'number')} uncertain={uncertain} hasExternalContent={item.claims.length > 0 || hasExternalCatalogArtwork(item.catalog.id, artworkEntity)}>{enemy && <NativeEnemySourceDetails catalog={item.catalog} entity={item.entity} mode={settings.nativeMode} onOpenDefinition={onOpenDefinition}/>}{gameDescription && gameDescription.lines.length > 0 && <section><h4>Game description</h4><p style={{ whiteSpace: 'pre-line' }}><StatText>{gameDescription.lines.join('\n')}</StatText></p></section>}{description?.equipmentLines && <EquipmentEffectEvidence catalog={item.catalog} entity={item.entity} lines={description.equipmentLines}/>} {uncertain && <NativeClassSourceDetails catalog={item.catalog} entity={item.entity} onOpenDefinition={onOpenDefinition}/>}<BundledModSourceDetails entity={item.entity}/><CatalogArtworkSource catalogId={item.catalog.id} entity={artworkEntity}/>{item.claims.length > 0 && <DefinitionClaimsPanel claims={item.claims}/>}</DefinitionSourcesPanel>
  return <div className={`panel__body stack reference-detail${enemy ? ' reference-detail--enemy' : ''}`}>
    {enemy ? <NativeEnemyHero catalog={item.catalog} settingsControl={settings.control} entity={item.entity} preview={settings.preview} meta={<>{modAvailability?.requiredMod && <ModBadge name={modAvailability.requiredMod} state={modAvailability.state}/>}{sourcePanel}</>} name={<h2>{nativeDisplayName(item.entity)}</h2>} description={record?.Description ? <ReferenceDescription catalog={item.catalog} entity={item.entity} hideGeneratedSummary/> : undefined}/> : <div className={separateArtwork ? 'reference-equipment' : 'reference-identity'}>
      {separateArtwork && artwork}
      <div className="reference-title">{!separateArtwork && artwork}<h2>{item.title}</h2></div>
      <div className="reference-card__meta"><Badge>{item.kindLabel ?? summary?.type ?? statusBadge ?? definitionKindLabel(item.entity.kind)}</Badge><span className="reference-source-label">{nativeLabel ?? sourceLabel ?? modCatalogTitle(item.catalog)}</span>{modAvailability?.requiredMod && <ModBadge name={modAvailability.requiredMod} state={modAvailability.state}/>}{!nativeLabel && !sourceLabel && <Badge tone={knowledgeTone(item.catalog.applicability)}>{item.catalog.applicability.state === 'known' ? item.catalog.applicability.value : 'Applicability unknown'}</Badge>}{sourcesDiffer && <Badge tone="warning">Sources differ</Badge>}{sourcePanel}</div>
      {ability?.effects.map(effect => <p className="reference-ability-effect" key={effect}><StatText>{effect}</StatText></p>)}
      {!item.trade && <ReferenceDescription catalog={item.catalog} entity={item.entity} showClassMaster={!isClass} onOpenDefinition={onOpenDefinition} omitGeneratedLines={ability && [ability.costLine, ability.scopeLine, ...ability.returnLines, description?.power && `${description.power.label}: ${description.power.expression}`]} hideGeneratedSummary/>}
      {summary?.hasProficiency && <div className="equipment-proficiency">
        <p>Requires {summary.type.toLowerCase()} proficiency.</p>
        {summary.classes.length > 0 && <details><summary>Classes with this proficiency</summary><ul className="proficient-classes">{summary.classes.map(job => {
          const definition = equipmentReferenceTarget(item.catalog, 'job', job.databaseId, summary.mode)
          const label = <><GameIcon iconKey={job.iconKey} placeholderKind="class"/>{job.name}</>
          return <li key={job.databaseId}>{definition ? <DefinitionLink preserveQuery definitionRef={{ ...target, entityId: definition.id }} onOpenDefinition={onOpenDefinition}>{label}</DefinitionLink> : label}</li>
        })}</ul></details>}
      </div>}
      {item.entity.aliases.length > 0 && <small>Aliases: {item.entity.aliases.join(', ')}</small>}
    </div>}
    {status && <BattleStartEquipment catalog={item.catalog} status={item.entity} onOpenDefinition={onOpenDefinition}/>}
    {(ability || isClass) && factSections}
    {stock}
    {item.entity.kind === 'item' && <ItemAcquisition key={`acquisition:${referenceDefinitionKey(item)}`} catalog={item.catalog} entity={item.entity} onOpenDefinition={onOpenDefinition}/>}
    {enemy && <NativeEnemyStats entity={item.entity} preview={settings.preview}/>}
    {item.trade && <NpcTradeDetails catalog={item.catalog} trade={item.trade} onOpenDefinition={onOpenDefinition}/>}
    {item.trade ? <details className="reference-technical">
      <summary><Icon name="chevron-down"/>Technical details</summary>
      {nativeDetails}
      {factSections}
    </details> : <>
      {nativeDetails}
      {!ability && !isClass && factSections}
    </>}
    <DataIssueLink item={item}/>
  </div>
}

function PersonalDetail({ option, onEdit, onOpenDefinition, collectionAction, stock, readOnly = false }: { stock?: ReactNode; option: DefinitionOption; onEdit: () => void; onOpenDefinition: (ref: EntityRef) => void; collectionAction: ReactNode; readOnly?: boolean }) {
  const { localData, catalogs: baseline } = useDefinitionLibrary()
  const definition = option.record
  const root = definitionLineageRootRef(localData, option.ref)
  const source = root.kind === 'catalog' ? catalogSource(baseline, root) : undefined
  const primarySourceId = source && nativeDefinitionLabel(source.entity) ? definition.sources.find(entry => entry.sourceId.startsWith(NATIVE_SOURCE_PREFIX))?.sourceId : undefined
  const facts = visibleDefinitionFacts(definition)
  const nativeEntity = source ? { ...source.entity, name: option.name, rawDescription: option.description, aliases: definition.aliases, fields: definition.fields, sources: definition.sources } : undefined
  const enemy = nativeEntity && isNativeEnemy(nativeEntity) ? nativeEntity : undefined
  const settings = useEnemySettings(source?.catalog, enemy)
  const history = <details className="definition-disclosure"><summary>Definition history</summary><dl className="definition-list"><div className="definition-row"><dt>Revision</dt><dd>{'revision' in definition ? definition.revision : 'Catalog base'}</dd></div>{'baseRef' in definition && definition.baseRef && <div className="definition-row"><dt>Based on</dt><dd><Button onClick={() => onOpenDefinition(definition.baseRef!)} tone="quiet">View source definition</Button></dd></div>}{'previousRevision' in definition && definition.previousRevision && <div className="definition-row"><dt>Previous revision</dt><dd><Button onClick={() => onOpenDefinition(definition.previousRevision!)} tone="quiet">View previous revision</Button></dd></div>}<div className="definition-row"><dt>Exact identity</dt><dd>{option.key}</dd></div></dl></details>
  const sourcePanel = <PersonalDefinitionSources key={option.key} definition={definition} enemyMode={settings.nativeMode} source={source} nativeEntity={nativeEntity} onOpenDefinition={onOpenDefinition}/>
  return <div className={`panel__body stack reference-detail${enemy ? ' reference-detail--enemy' : ''}`}>
    <WorkspacePrimaryAction><div className="cluster">{!readOnly && root.kind === 'personal' && <Button icon="edit" onClick={onEdit} tone="secondary">{option.preferred ? 'Edit custom definition' : 'Edit latest custom definition'}</Button>}{collectionAction}</div></WorkspacePrimaryAction>
    {enemy && source ? <NativeEnemyHero catalog={source.catalog} settingsControl={settings.control} entity={enemy} preview={settings.preview} name={<h2>{option.name}</h2>} meta={<><Badge>Saved catalog version</Badge><Badge tone={option.preferred ? 'positive' : 'warning'}>{option.preferred ? 'Preferred revision' : 'Historical revision'}</Badge>{option.modAvailability?.requiredMod && <ModBadge name={option.modAvailability.requiredMod} state={option.modAvailability.state}/>}{sourcePanel}</>} description={option.description !== source.entity.rawDescription || nativeSourceRecord(enemy)?.Description || nativeRecord(enemy.legacy) && enemy.legacy.nativeDescriptionSupplemental === true ? <p><MoneyText>{option.description ?? 'No description supplied.'}</MoneyText></p> : undefined}/> : <><div className="reference-identity"><div className="reference-card__meta"><Badge>{definitionKindLabel(option.kind)}</Badge><Badge>Custom definition</Badge>{option.modAvailability?.requiredMod && <ModBadge name={option.modAvailability.requiredMod} state={option.modAvailability.state}/>}<Badge tone={option.preferred ? 'positive' : 'warning'}>{option.preferred ? 'Preferred revision' : 'Historical revision'}</Badge>{sourcePanel}</div><div className="reference-title">{source ? <CatalogArtwork catalogId={source.catalog.id} detailed entity={source.entity}/> : <ArtworkPlaceholder detailed entity={definition}/>}<h2>{option.name}</h2></div><p><MoneyText>{option.description ?? 'No raw description supplied.'}</MoneyText></p>{option.aliases.length > 0 && <small>Aliases: {option.aliases.join(', ')}</small>}</div></>}
    <p className="definition-scope">{root.kind === 'catalog' ? 'Read-only catalog version. Saved Builds and observations keep this version.' : 'Shared across your Playthroughs. Editing creates a new version; saved records keep the old one.'}</p>
    {history}
    {stock}
    {source && nativeEntity && definition.kind === 'item' && <ItemAcquisition key={`acquisition:${entityDefinitionKey(option.ref)}`} catalog={source.catalog} entity={nativeEntity} onOpenDefinition={onOpenDefinition}/>}
    {enemy && <NativeEnemyStats entity={enemy} preview={settings.preview}/>}
    {source && primarySourceId && <NativeDefinitionDetails catalog={source.catalog} enemyMode={settings.nativeMode} entity={nativeEntity!} onOpenDefinition={onOpenDefinition} technicalDetails={enemy ? <EnemyTechnicalDetails catalog={source.catalog} entity={enemy} facts={facts} mode={settings.nativeMode} onOpenDefinition={onOpenDefinition} personal={definition} preview={settings.preview}/> : undefined}/>}
    <ClassResearch catalog={source?.catalog} definitionRef={option.ref} entity={definition} key={option.key} sourceEntity={source?.entity}/>
    {!enemy && <ReferenceDefinitionFacts definition={definition} facts={facts}/>}
  </div>
}

export interface ReferenceViewProps {
  readonly activeParty?: PartyGear
  // Viewing an archive can extend the display catalogs. Only offer edits against the same workspace sources the stock form can save
  readonly stockCatalogs?: readonly CatalogSnapshot[]
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly onOpenData?: () => void
  readonly onPromoteDefinitions?: (sourceGameSetupRevisionId: GameSetupRevisionId, definitionRefs: readonly EntityRef[], label: string) => Promise<void>
}

export function ReferenceView({
  localData, catalogs, stockCatalogs, loadingArchive, retryArchive, activeParty, onOpenData, onPromoteDefinitions,
  temporary = false, temporaryAction, associationCatalogs = catalogs,
}: ReferenceViewProps & {
  readonly loadingArchive?: boolean
  readonly retryArchive?: () => void
  readonly temporary?: boolean
  readonly temporaryAction?: ReactNode
  readonly associationCatalogs?: readonly CatalogSnapshot[]
}) {
  const navigation = useNavigation()
  const baseline = catalogs
  const page = navigation.route.page.page === 'reference' ? navigation.route.page : { page: 'reference', view: 'list' } as const
  const { options } = useDefinitionLibrary()
  const route = readReferenceRouteState()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const filterToggleRef = useRef<HTMLButtonElement>(null)
  const layoutRef = useRef<HTMLDivElement>(null)
  const queryBarRef = useRef<HTMLDivElement>(null)
  const [promotionRefs, setPromotionRefs] = useState<readonly EntityRef[]>([])
  const [promotionGameSetupId, setPromotionGameSetupId] = useState<GameSetupRevisionId | ''>(localData.planningGameSetupRevisionId ?? '')
  const [promotionLabel, setPromotionLabel] = useState('Reviewed custom definitions')
  const [promotionBusy, setPromotionBusy] = useState(false)
  const [promotionError, setPromotionError] = useState<string>()
  const exactRef = page.view === 'detail' && page.ref.kind === 'catalog' ? page.ref : undefined
  const requestedEnemyMode = navigation.route.query[ENEMY_MODE_QUERY]?.[0]
  const detailCatalogs = useMemo(() => exactRef && !catalogs.some(catalog => catalog.id === exactRef.catalogId && catalog.revisionId === exactRef.catalogRevisionId) ? [...catalogs, ...BUNDLED_CATALOGS.filter(catalog => catalog.id === exactRef.catalogId && catalog.revisionId === exactRef.catalogRevisionId)] : catalogs, [catalogs, exactRef])
  const items = useMemo(() => {
    if (page.view !== 'detail') return buildReferenceSearchItems(detailCatalogs)
    if (!exactRef) return []
    const selected = findReferenceSearchItem(detailCatalogs, exactRef)
    if (!selected) return []
    const mode = resolveReferenceEnemyMode(selected.catalog, selected.entity, requestedEnemyMode)
    const alternate = mode?.entityId && mode.entityId !== selected.entity.id ? findReferenceSearchItem(detailCatalogs, { ...exactRef, entityId: mode.entityId }) : undefined
    return alternate ? [selected, alternate] : [selected]
  }, [detailCatalogs, exactRef, page.view, requestedEnemyMode])
  const optionsByKey = useMemo(() => new Map(options.map(option => [option.key, option])), [options])
  const modCards = useMemo(() => buildModLibraryCards(associationCatalogs, options, localData), [associationCatalogs, options, localData])
  const scopedMod = route.libraryMod ? modCards.find(card => card.id === route.libraryMod) : undefined
  const scopedOptions = useMemo(() => route.libraryMod ? options.filter(option => option.preferred && scopedMod && modCardIncludesEntry(scopedMod, modCatalogEntry(option, associationCatalogs, localData))) : standingReferenceOptions(options, baseline, localData), [options, baseline, associationCatalogs, localData, route.libraryMod, scopedMod])
  const scopedKeys = useMemo(() => new Set(scopedOptions.map(option => option.key)), [scopedOptions])
  const allSearchableItems = useMemo(() => items.filter(item => scopedKeys.has(referenceDefinitionKey(item))).map(item => {
    const requiredMod = optionsByKey.get(referenceDefinitionKey(item))?.modAvailability?.requiredMod
    return requiredMod ? withRequiredMod(item, requiredMod) : item
  }), [scopedKeys, items, optionsByKey])
  const searchableItems = useMemo(() => allSearchableItems.filter(item => item.audience === 'default' || route.audiences.includes(item.audience)), [allSearchableItems, route.audiences])
  const hiddenAudienceItems = useMemo(() => allSearchableItems.filter(item => item.audience !== 'default' && !route.audiences.includes(item.audience)), [allSearchableItems, route.audiences])
  const availablePersonalOptions = useMemo(() => scopedOptions.filter(option => option.ref.kind === 'personal'), [scopedOptions])
  const personalOptions = useMemo(() => options.filter((option) => option.ref.kind === 'personal'), [options])
  const preferredPersonalOptions = useMemo(() => personalOptions.filter((option) => option.preferred), [personalOptions])
  const unrestrictedWeaponSkills = modState(localData.planningGameSetupRevisionId ? localData.gameSetups[localData.planningGameSetupRevisionId] : undefined, UNRESTRICTED_WEAPON_SKILLS_MOD)
  const referenceFilters = useMemo<ReferenceFilters>(() => ({
    query: route.query,
    weapon: route.weapon,
    unrestrictedWeaponSkills,
    kinds: route.kinds,
    categories: route.categories,
    sources: route.sources,
    classes: route.classes,
    slots: route.slots,
    elements: route.elements,
    mods: route.mods,
    ...(route.ppMin === undefined && route.ppMax === undefined ? {} : { pp: { min: route.ppMin, max: route.ppMax, unit: 'PP' } }),
  }), [route.categories, route.kinds, route.ppMax, route.ppMin, route.query, route.sources, route.weapon, route.classes, route.slots, route.elements, route.mods, unrestrictedWeaponSkills])
  const { categoryOptions, categoryGroups, kindOptions, fieldFacetOptions, libraryOptions, recipeLabel, categoryLabel } = useMemo(
    () => referenceFilterOptions(searchableItems, availablePersonalOptions, referenceFilters),
    [searchableItems, availablePersonalOptions, referenceFilters],
  )
  const kindLabels = { ...DEFINITION_KIND_LABELS, recipe: recipeLabel }
  const partition = useMemo(() => partitionReferenceItems(searchableItems, referenceFilters), [referenceFilters, searchableItems])
  const results = useMemo(() => [...partition.confirmed, ...(!route.weapon || route.includeUncertainSkills ? partition.possible : [])], [partition.confirmed, partition.possible, route.weapon, route.includeUncertainSkills])
  const personalPartition = useMemo(() => partitionPersonalDefinitionOptions(availablePersonalOptions, referenceFilters), [availablePersonalOptions, referenceFilters])
  const personalResults = useMemo(() => [...personalPartition.confirmed, ...(!route.weapon || route.includeUncertainSkills ? personalPartition.possible : [])], [personalPartition.confirmed, personalPartition.possible, route.weapon, route.includeUncertainSkills])
  const hiddenPartition = useMemo(() => partitionReferenceItems(hiddenAudienceItems, referenceFilters), [hiddenAudienceItems, referenceFilters])
  const hiddenResults = useMemo(() => [...hiddenPartition.confirmed, ...(!route.weapon || route.includeUncertainSkills ? hiddenPartition.possible : [])], [hiddenPartition.confirmed, hiddenPartition.possible, route.weapon, route.includeUncertainSkills])
  const hiddenAudienceMatches = OPTIONAL_REFERENCE_AUDIENCES.map(audience => ({ ...audience, count: hiddenResults.filter(item => item.audience === audience.value).length })).filter(audience => audience.count > 0)
  const audienceOptions = OPTIONAL_REFERENCE_AUDIENCES.filter(audience =>
    route.audiences.includes(audience.value) || allSearchableItems.some(item => item.audience === audience.value)
  ).map(audience => ({
    ...audience,
    count: (route.audiences.includes(audience.value) ? results : hiddenResults).filter(item => item.audience === audience.value).length,
  }))
  const visibleResults = useMemo(() => {
    const terms = searchTerms(route.query)
    const possible = new Set([...partition.possible, ...personalPartition.possible])
    // Keep inactive mods and unconfirmed evidence identifiable even when their names are exact
    const score = (entry: ReferenceSearchItem | DefinitionOption, availability: DefinitionOption['modAvailability']) => {
      const rank = 'entity' in entry
        ? nameMatchRank(terms, entry.title, entry.aliases, entry.primaryName)
        : nameMatchRank(terms, nativeDisplayName(entry.record), entry.aliases)
      return { availability, possible: possible.has(entry), rank }
    }
    return [
      ...personalResults.map(option => ({ kind: 'personal' as const, option, ...score(option, option.modAvailability) })),
      ...results.map(item => ({ kind: 'catalog' as const, item, ...score(item, optionsByKey.get(referenceDefinitionKey(item))?.modAvailability) })),
    ].sort((a, b) => modListPriority(a.availability) - modListPriority(b.availability) || Number(a.possible) - Number(b.possible) || a.rank - b.rank).slice(0, route.resultLimit)
  }, [partition.possible, personalPartition.possible, personalResults, results, optionsByKey, route.query, route.resultLimit])
  const duplicate = useMemo(() => duplicateSearchLabels(results, item =>
    JSON.stringify([item.title, item.entity.kind, item.context])
  ), [results])
  const totalResults = personalResults.length + results.length
  const confirmedCount = partition.confirmed.length + personalPartition.confirmed.length
  const possibleCount = totalResults - confirmedCount
  const invertedRange = route.ppMin !== undefined && route.ppMax !== undefined && route.ppMin > route.ppMax
  const resultCount = invertedRange ? 'Check PP range' : `${confirmedCount.toLocaleString()} ${confirmedCount === 1 ? 'match' : 'matches'}${possibleCount ? ` · ${possibleCount.toLocaleString()} possible` : ''}`
  const baseResult = visibleResults.find(result => result.kind === 'catalog' && sharesBaseScope(result.item))
  const resultSummary = <>{resultCount}{baseResult?.kind === 'catalog' && <small>Base game · {nativeDefinitionScope(baseResult.item.entity)}</small>}</>
  const selectedRef = page.view === 'detail' ? page.ref : undefined
  const selectionInScope = !temporary || !selectedRef || scopedKeys.has(entityDefinitionKey(selectedRef))
  const selectedSource = selectionInScope && selectedRef?.kind === 'catalog' ? items.find((item) => item.catalog.id === selectedRef.catalogId && item.catalog.revisionId === selectedRef.catalogRevisionId && item.entity.id === selectedRef.entityId) : undefined
  const selectedMode = resolveReferenceEnemyMode(selectedSource?.catalog, selectedSource?.entity, navigation.route.query[ENEMY_MODE_QUERY]?.[0])
  const selected = selectedMode?.entityId && selectedMode.entityId !== selectedSource?.entity.id ? items.find(item => item.catalog === selectedSource?.catalog && item.entity.id === selectedMode.entityId && (!temporary || scopedKeys.has(referenceDefinitionKey(item)))) : selectedSource
  const selectedDefinitionRef: EntityRef | undefined = selected ? { kind: 'catalog', catalogId: selected.catalog.id, catalogRevisionId: selected.catalog.revisionId, entityId: selected.entity.id } : selectedRef
  const selectedPersonal = selectionInScope && selectedRef?.kind === 'personal' ? findDefinitionOption(options, selectedRef) : undefined
  const stockName = selectedPersonal?.kind === 'item' ? selectedPersonal.name : selected?.entity.kind === 'item' && !selected.trade ? selected.entity.name : undefined
  const stock = !temporary && stockCatalogs && selectedDefinitionRef && stockName &&
    <ItemStock activeParty={activeParty} item={selectedDefinitionRef} name={stockName} catalogs={stockCatalogs} localData={localData}/>
  const selectedAvailability = selectedDefinitionRef ? optionsByKey.get(entityDefinitionKey(selectedDefinitionRef))?.modAvailability : undefined
  useEffect(() => {
    if (selectedRef?.kind === 'catalog' && selected && selectedRef.entityId !== selected.entity.id) navigation.navigate({ ...navigation.route, page: { page: 'reference', view: 'detail', ref: { ...selectedRef, entityId: selected.entity.id } } }, { replace: true })
  }, [navigation, selected, selectedRef])
  const missingDetail = page.view === 'detail' && !selected && !selectedPersonal
  const promoting = !!onPromoteDefinitions && page.view === 'promote'
  const editorOverlay = navigation.route.overlays[0]
  const editingRef = editorOverlay?.kind === 'definition-editor' && editorOverlay.mode === 'override' ? editorOverlay.ref : undefined
  const editingOption = editingRef ? findDefinitionOption(options, editingRef) : undefined
  const missingEditingRef = Boolean(editingRef && !editingOption)
  const knowledgeCounts = useMemo(() => aggregateKnowledgeCounts(results), [results])
  const gameSetups = Object.values(localData.gameSetups).sort((left, right) => right.createdAt.localeCompare(left.createdAt))

  const updateRoute = useCallback((change: Partial<ReferenceRouteState>, mode: 'push' | 'replace' = 'replace') => {
    commitReferenceRouteState({ ...route, ...change }, mode)
  }, [route])

  const updateFilter = (change: Partial<ReferenceRouteState>, mode: 'push' | 'replace' = 'replace') => {
    updateRoute({ ...change, selectedKey: undefined, resultLimit: REFERENCE_PAGE_SIZE }, mode)
    // Mobile filters share the list's scroll container. Keep them in place until View results
    if (filtersOpen && filterToggleRef.current?.offsetHeight && change.query === undefined) return
    const layout = layoutRef.current
    const bar = queryBarRef.current
    if (layout && bar && layout.getBoundingClientRect().top < bar.getBoundingClientRect().top) layout.scrollIntoView({ block: 'start' })
  }

  // Older URLs can select a citation that has no sidebar choice. Keep it visible and independently removable
  const librarySelection = libraryOptions.filter(option => route.sources.includes(option.value))
  const activeFilters: { key: string; label: string; clear: Partial<ReferenceRouteState> }[] = [
    ...(route.libraryMod ? [{ key: 'libraryMod', label: `Mod: ${scopedMod?.title ?? 'Unavailable mod'}`, clear: { libraryMod: undefined } }] : []),
    ...route.kinds.map(kind => ({ key: `kind:${kind}`, label: kindLabels[kind], clear: { kinds: route.kinds.filter(value => value !== kind) } })),
    ...route.categories.map(category => ({ key: `category:${category}`, label: categoryLabel(category), clear: { categories: route.categories.filter(value => value !== category) } })),
    ...route.audiences.map(audience => ({ key: `audience:${audience}`, label: OPTIONAL_REFERENCE_AUDIENCES.find(option => option.value === audience)!.label, clear: { audiences: route.audiences.filter(value => value !== audience) } })),
    ...REFERENCE_FACETS.flatMap(facet => (route[facet.key] ?? []).map(value => ({ key: `${facet.key}:${value}`, label: `${facet.label}: ${facet.key === 'slots' ? referenceSlotLabel(value) : value}`, clear: { [facet.key]: route[facet.key]?.filter(entry => entry !== value) } }))),
    ...route.sources.map(source => ({ key: `source:${source}`, label: librarySelection.find(option => option.value === source)?.label ?? `Source: ${sourceDisplay(source).label}`, clear: { sources: route.sources.filter(value => value !== source) } })),
    ...(route.weapon ? [{ key: 'weapon', label: `Weapon skills: ${route.weapon}`, clear: { weapon: undefined, includeUncertainSkills: undefined } }] : []),
    ...(route.includeUncertainSkills ? [{ key: 'uncertainSkills', label: 'Uncertain weapon skills', clear: { includeUncertainSkills: undefined } }] : []),
    ...(route.ppMin === undefined ? [] : [{ key: 'ppMin', label: `PP minimum: ${route.ppMin}`, clear: { ppMin: undefined } }]),
    ...(route.ppMax === undefined ? [] : [{ key: 'ppMax', label: `PP maximum: ${route.ppMax}`, clear: { ppMax: undefined } }]),
  ]

  const browseKinds = !activeFilters.length && !route.query.trim() && kindOptions.length > 1
    ? BROWSE_KINDS.filter(kind => kindOptions.some(option => option.value === kind && option.count > 0)) : []

  const resetFilters = (query = '') => {
    // Temporary catalogs own their scope even when the player clears every list filter
    commitReferenceRouteState({ ...DEFAULT_REFERENCE_ROUTE_STATE, query, libraryMod: temporary && scopedMod ? route.libraryMod : undefined }, 'push')
    if (filterToggleRef.current?.offsetHeight) showResults()
    else searchRef.current?.focus()
  }
  const showResults = () => {
    setFiltersOpen(false)
    filterToggleRef.current?.focus({ preventScroll: true })
    layoutRef.current?.scrollIntoView({ block: 'start' })
  }
  const changeQuery = (query: string) => {
    updateFilter({ query })
    if (filtersOpen) setFiltersOpen(false)
  }

  // A bare list URL restores this profile's last filters. Carry them into detail links, including new tabs
  const detailQuery = !Object.keys(navigation.route.query).length && (route.query || activeFilters.length || route.resultLimit !== REFERENCE_PAGE_SIZE)
    ? referenceQuery(route) : navigation.route.query
  const navigate = (next: ReferencePageRoute, replace = false) => navigation.navigate({ ...navigation.route, page: next, overlays: [] }, { replace })
  const resultsRoute = { page: { page: 'reference', view: 'list' }, overlays: [], query: navigation.route.query } as const
  const resultsBreadcrumb = selectedRef && <nav aria-label="Breadcrumb"><NavigationLink className="button button--quiet reference-results-link" route={resultsRoute} onNavigate={navigation.navigate}><Icon name="arrow-left"/>Reference results</NavigationLink></nav>
  const openDetail = (ref: EntityRef) => navigate({ page: 'reference', view: 'detail', ref })

  const promote = async () => {
    if (!onPromoteDefinitions || !promotionGameSetupId || !promotionRefs.length || !promotionLabel.trim()) return
    setPromotionBusy(true)
    setPromotionError(undefined)
    try {
      await onPromoteDefinitions(promotionGameSetupId, promotionRefs, promotionLabel.trim())
      setPromotionRefs([])
      navigation.close()
    } catch (reason) {
      setPromotionError(formatAppError(reason, 'The Game Setup revision could not be created.'))
    } finally {
      setPromotionBusy(false)
    }
  }

  const renderFieldFacet = (facet: typeof REFERENCE_FACETS[number]) => {
    const selected = route[facet.key] ?? []
    const options = fieldFacetOptions[facet.key]
    if (!options.length && !selected.length) return null
    // A temporary catalog is already scoped to its mod and has its own removable selection
    if (facet.key === 'mods' && (route.libraryMod || !options.some(option => option.value !== BASE_GAME_MOD))) return null
    const slot = facet.key === 'slots'
    const searchable = facet.key === 'mods' ? options.length > SHORT_LIBRARY_LIST_LIMIT : !slot
    return <ReferenceFacetSection active={selected.length} key={facet.key} selection={slot ? selected.map(referenceSlotLabel) : selected} title={facet.label}>
      <BoundedFacetOptions alwaysSearch={searchable} groupLabel={`Reference ${facet.key} filters`} onClear={() => updateFilter({ [facet.key]: [] }, 'push')}
        onToggle={value => updateFilter({ [facet.key]: toggleValue(selected, value) }, 'push')}
        options={slot ? options.map(option => ({ ...option, label: referenceSlotLabel(option.value) })) : options}
        searchLabel={`Search reference ${facet.key}`} searchPlaceholder={`Find ${facet.key}`} selected={selected}/>
      {slot && <small>Class permissions and hand requirements still apply.</small>}
    </ReferenceFacetSection>
  }

  const hiddenMatchNotice = (route.query.trim() || (!totalResults && route.categories.length > 0)) && hiddenAudienceMatches.length > 0 && <div className="reference-additional" role="status">
    <span className={totalResults ? 'sr-only' : undefined}>{hiddenResults.length} additional {hiddenResults.length === 1 ? 'match is' : 'matches are'} hidden</span>
    {hiddenAudienceMatches.map(audience => <Button aria-label={`Show ${audience.label}`} icon="plus" key={audience.value} onClick={() => updateFilter({ audiences: [...route.audiences, audience.value] }, 'push')} tone="quiet">
      {audience.label} ({audience.count.toLocaleString()})
    </Button>)}
  </div>

  const collectionAction = temporary || !preferredPersonalOptions.length || !gameSetups.length ? null : <Button icon="layers" onClick={() => { setPromotionRefs(preferredPersonalOptions.map(option => option.ref)); navigate({ page: 'reference', view: 'promote' }) }} tone="secondary">Collect into Game Setup revision</Button>

  return <>
    <ScreenHeader breadcrumb={resultsBreadcrumb} className={selectedRef ? 'reference-entry-header' : 'reference-list-header'} actions={selectedRef || temporary || !onOpenData ? undefined : <><Button icon="upload" onClick={onOpenData} tone="secondary">Import reference</Button>{collectionAction && <WorkspaceMoreActions title="Reference actions"><p className="definition-scope">Use your custom definitions in a reusable Game Setup.</p>{collectionAction}</WorkspaceMoreActions>}</>} description={temporary ? `Search only ${scopedMod?.title ?? 'this mod'}'s catalog.` : onOpenData ? 'Browse native definitions and the mods you add to Reference.' : 'Base-game definitions'} eyebrow="Game reference" title={selectedRef ? <span className="sr-only">Reference</span> : 'Reference'}/>
    {temporary && <InlineNotice title="Temporary mod catalog"><p>Browsing this catalog does not add it to Reference or change any Game Setup.</p><div className="cluster">{temporaryAction}<Button onClick={() => navigation.navigate({ page: { page: 'reference', view: 'list' }, overlays: [], query: {} })} tone="secondary">Return to Reference</Button></div></InlineNotice>}
    {loadingArchive && <p role="status">Loading the exact vanilla catalog...</p>}
    {missingDetail && !loadingArchive && <MissingSourceNotice reference={page.view === 'detail' ? page.ref : undefined} catalogs={detailCatalogs} onRetry={retryArchive} onImport={onOpenData}/>}
    {catalogs.length === 0 && personalOptions.length === 0 ? <EmptyState aside={<>Your saved plans and records are still available.</>} description="Import a reference pack to browse definitions." icon="book" title="Reference library is empty"><Button icon="upload" onClick={onOpenData}>Import a reference pack</Button></EmptyState> : <div className={`reference-layout${selectedRef ? ' reference-layout--detail' : ' reference-layout--list'}`} ref={layoutRef}>
      {!selectedRef && <div className="reference-query panel" ref={queryBarRef}>
        <SearchField inputRef={searchRef} label="Search reference" onChange={changeQuery} placeholder="Name, effect or area" resultsRef={resultsRef} value={route.query}/>
        <span className="reference-result-count" role="status">{resultSummary}</span>
      </div>}
      {!selectedRef && <aside aria-label="Reference filters" className="panel facet-panel">
        <div className="panel__header reference-filter-heading"><h2>Filters</h2></div>
        <button aria-controls="reference-filter-options" aria-expanded={filtersOpen} className="mobile-filter-toggle" onClick={() => setFiltersOpen(value => !value)} ref={filterToggleRef} type="button">
          <span>{filtersOpen ? 'Hide filters' : 'Filters'}</span>
          {activeFilters.length > 0 && <Badge>{activeFilters.length} active</Badge>}
          <Icon name="chevron-down"/>
          <span aria-hidden="true" className="reference-mobile-count">{resultSummary}</span>
        </button>
        <div className={`reference-filter-options${filtersOpen ? ' is-open' : ''}`} id="reference-filter-options">
          <ReferenceFacetSection active={route.kinds.length} selection={route.kinds.map(kind => kindLabels[kind])} title="Type">
            <div aria-label="Reference type filters" className="reference-kind-groups" role="group">
              <button aria-pressed={route.kinds.length === 0} className="filter-chip" onClick={() => updateFilter({ kinds: [] }, 'push')} type="button">All types</button>
              {DEFINITION_KIND_GROUPS.map(group => {
                const choices = group.kinds.flatMap(kind => {
                  const option = kindOptions.find(entry => entry.value === kind)
                  return option ? [<button aria-pressed={route.kinds.includes(kind)} className="filter-chip" key={kind} onClick={() => updateFilter({ kinds: toggleValue(route.kinds, kind) as typeof route.kinds }, 'push')} type="button">{kindLabels[kind]} <span className="filter-chip__count">{option.count}</span></button>] : []
                })
                return choices.length > 0 && <div key={group.label}><h4>{group.label}</h4><div className="reference-kind-options">{choices}</div></div>
              })}
            </div>
          </ReferenceFacetSection>
          {(categoryOptions.length > 0 || route.categories.length > 0) && <ReferenceFacetSection title="Category" active={route.categories.length} selection={route.categories.map(categoryLabel)}><ReferenceCategoryFilters categoryLabel={categoryLabel} groups={categoryGroups} onClear={() => updateFilter({ categories: [] }, 'push')} onToggle={value => updateFilter({ categories: toggleValue(route.categories, value) }, 'push')} options={categoryOptions} selected={route.categories}/></ReferenceFacetSection>}
          {REFERENCE_FACETS.filter(facet => facet.key !== 'mods').map(renderFieldFacet)}
          <ReferenceFacetSection active={route.weapon ? 1 : 0} selection={route.weapon ? [route.weapon] : []} title="Weapon skills">
            <label className="field"><span className="field__label">Weapon skills usable with</span>
              <Select onChange={event => updateFilter({ weapon: normalizeWeaponType(event.target.value) }, 'push')} value={route.weapon ?? ''}>
                <option value="">Any skill or definition</option>
                {WEAPON_TYPES.map(weapon => <option key={weapon} value={weapon}>{weapon}</option>)}
              </Select>
            </label>
          </ReferenceFacetSection>
          <ReferenceFacetSection active={(route.ppMin === undefined ? 0 : 1) + (route.ppMax === undefined ? 0 : 1)} title="PP cost"><div className="grid-2"><label className="field"><span className="field__label">Minimum</span><input inputMode="numeric" onChange={(event) => updateFilter({ ppMin: numericInput(event.target.value) })} type="number" value={route.ppMin ?? ''}/></label><label className="field"><span className="field__label">Maximum</span><input inputMode="numeric" onChange={(event) => updateFilter({ ppMax: numericInput(event.target.value) })} type="number" value={route.ppMax ?? ''}/></label></div>{invertedRange ? <small role="alert">Minimum PP exceeds maximum.</small> : <small>Unknown or conflicting PP costs may still match.</small>}</ReferenceFacetSection>
          <h3 className="facet-group-label">Library</h3>
          {REFERENCE_FACETS.filter(facet => facet.key === 'mods').map(renderFieldFacet)}
          {libraryOptions.length > 0 && <ReferenceFacetSection active={librarySelection.length} selection={librarySelection.map(option => option.label)} title="Custom definitions &amp; imports">
            <BoundedFacetOptions alwaysSearch={libraryOptions.length > SHORT_LIBRARY_LIST_LIMIT} groupLabel="Custom definitions and imports" onClear={() => updateFilter({ sources: [] }, 'push')}
              onToggle={value => updateFilter({ sources: toggleValue(route.sources, value) }, 'push')}
              options={libraryOptions} searchLabel="Search custom definitions and imports" searchPlaceholder="Find imports" selected={route.sources}/>
          </ReferenceFacetSection>}
          {audienceOptions.length > 0 && <ReferenceFacetSection active={route.audiences.length} selection={audienceOptions.filter(option => route.audiences.includes(option.value)).map(option => option.label)} title="Additional reference">
            <div aria-label="Additional reference filters" className="reference-kind-options" role="group">{audienceOptions.map(audience => <button aria-pressed={route.audiences.includes(audience.value)} className="filter-chip" key={audience.value} onClick={() => updateFilter({ audiences: toggleValue(route.audiences, audience.value) as readonly OptionalReferenceAudience[] }, 'push')} title={audience.description} type="button">{audience.label} <span className="filter-chip__count">{audience.count}</span></button>)}</div>
          </ReferenceFacetSection>}
          <ReferenceFacetSection title="Library details">
            <h4>Catalog knowledge in matches</h4><div className="reference-knowledge"><Badge tone="positive">{knowledgeCounts.known} known</Badge><Badge tone="warning">{knowledgeCounts.unknown} unknown</Badge><Badge tone="danger">{knowledgeCounts.conflicting} source differences</Badge></div>
            <h4>Reference packs</h4>{catalogs.map(catalog => <div className="source-claim" key={JSON.stringify([catalog.id, catalog.revisionId])}><span className="source-claim__line"/><div><strong>{catalog.id}</strong><p>Revision {catalog.revisionId}</p><small>{catalog.schemaVersion} · {Object.keys(catalog.entities).length} definitions</small></div></div>)}
            {personalOptions.length > 0 && <><h4>Custom definitions</h4><p className="settings-section__intro">{preferredPersonalOptions.length} preferred {preferredPersonalOptions.length === 1 ? 'definition' : 'definitions'} and {personalOptions.length - preferredPersonalOptions.length} older versions.</p></>}
          </ReferenceFacetSection>
          {filtersOpen && <div className="reference-show-results"><Button onClick={showResults} type="button">{invertedRange ? 'Review PP range' : `View results (${totalResults.toLocaleString()})`}</Button></div>}
        </div>
      </aside>}
      <section className={selected && isNativeEnemy(selected.entity) ? "reference-entry" : "panel"}>
        {!selectedRef && <h2 className="sr-only">Reference results</h2>}
        {!selectedRef && browseKinds.length > 0 && <div aria-label="Browse by type" className="reference-browse" role="group">
          {browseKinds.map(kind => <button key={kind} type="button" onClick={event => {
            updateFilter({ kinds: [kind] }, 'push')
            // The shortcuts give way to the active filters. Keep keyboard focus in the list controls
            if (event.detail === 0) (filterToggleRef.current?.offsetHeight ? filterToggleRef.current : searchRef.current)?.focus({ preventScroll: true })
          }}>{kindLabels[kind]}</button>)}
        </div>}
        {!selectedRef && activeFilters.length > 0 && <div aria-label="Active reference filters" className="reference-active-filters" role="group">
          {activeFilters.map(filter => <button aria-label={`Remove ${filter.label} filter`} className="filter-chip" key={filter.key} onClick={() => {
            updateFilter(filter.clear, 'push')
            if (!filterToggleRef.current?.offsetHeight) searchRef.current?.focus({ preventScroll: true })
            else if (!filtersOpen) filterToggleRef.current.focus({ preventScroll: true })
          }} title="Remove filter" type="button"><span>{filter.label}</span><Icon name="close"/></button>)}
          <Button aria-label={route.query ? 'Clear all filters and search' : undefined} onClick={() => resetFilters()} tone="quiet">{route.query ? 'Clear all' : 'Clear all filters'}</Button>
        </div>}
        {!selectedRef && !invertedRange && !totalResults && hiddenMatchNotice}
        {!selectedRef && route.weapon && <div className="panel__header"><div><h2>Skills usable with {route.weapon}</h2><p>Weapon skills only, including multi-weapon and any-weapon skills.</p>{partition.possible.length + personalPartition.possible.length > 0 && <label className="check-row"><input checked={route.includeUncertainSkills ?? false} onChange={event => updateFilter({ includeUncertainSkills: event.target.checked }, 'push')} type="checkbox"/><span>Include skills with unknown or conflicting requirements ({partition.possible.length + personalPartition.possible.length})</span></label>}{unrestrictedWeaponSkills === 'enabled' && <p>Unrestricted Weapon Skills is enabled. All documented weapon skills match; original requirements are shown below.</p>}</div></div>}
        {selectedPersonal ? <PersonalDetail stock={stock} readOnly={temporary} collectionAction={collectionAction} key={selectedPersonal.key} onOpenDefinition={openDetail} onEdit={() => navigation.navigate(routeWithOverlay(navigation.route, { kind: 'definition-editor', mode: 'override', ref: preferredDefinitionRef(localData, selectedPersonal.ref) }))} option={selectedPersonal}/> : selected ? <DetailView stock={stock} key={selected.key} item={selected} modAvailability={selectedAvailability} onOpenDefinition={openDetail}/> : invertedRange ? <div className="panel__body">
          <InlineNotice title="Minimum PP exceeds maximum" tone="warning"><Button onClick={() => updateFilter({ ppMin: route.ppMax, ppMax: route.ppMin }, 'push')} tone="secondary">Swap minimum and maximum</Button></InlineNotice>
        </div> : totalResults ? <div onKeyDown={event => moveResultFocus(event, searchRef.current)} ref={resultsRef}>
          {partition.confirmed.length + personalPartition.confirmed.length === 0 && partition.possible.length + personalPartition.possible.length > 0 && <div className="panel__body"><InlineNotice title="Only possible matches">Unknown or conflicting details may match these filters. Check the sources.</InlineNotice></div>}
          {visibleResults.map(result => {
            if (result.kind === 'personal') {
              const option = result.option
              const possible = result.possible
              const root = definitionLineageRootRef(localData, option.ref)
              const source = root.kind === 'catalog' ? catalogSource(baseline, root) : undefined
              return <NavigationLink className="reference-card" data-search-result data-mod-state={option.modAvailability?.requiredMod ? option.modAvailability.state : undefined} key={option.key} route={{ ...routeForSearchTarget({ kind: 'definition', ref: option.ref }), query: detailQuery }} onNavigate={navigation.navigate}>
                <div className="reference-card__art">{source ? <CatalogArtwork catalogId={source.catalog.id} entity={source.entity}/> : <ArtworkPlaceholder entity={option.record}/>}</div>
                <div className="reference-card__content">
                  <div className="reference-title"><h3>{option.name}</h3><Badge>{definitionKindLabel(option.kind)}</Badge><Badge>Custom</Badge></div>
                  <div className="reference-card__meta">
                    {option.modAvailability?.requiredMod && <ModBadge name={option.modAvailability.requiredMod} state={option.modAvailability.state}/>}
                    {possible && <Badge tone="warning">Possible match</Badge>}
                    <Badge tone={option.preferred ? 'positive' : 'warning'}>{option.preferred ? 'Preferred revision' : 'Historical revision'}</Badge>
                    {option.ppCost?.state === 'known' && <Badge tone="info">{option.ppCost.value} PP</Badge>}
                  </div>
                  {route.weapon && <SkillSummary entity={option.record}/>}
                  <p><MoneyText>{option.description ?? `${option.sourceLabel} · ${option.stockLabel}`}</MoneyText></p>
                </div>
              </NavigationLink>
            }
            const { item, possible, availability } = result
            const sourceLabel = sharesBaseScope(item) ? undefined : nativeDefinitionLabel(item.entity) ?? bundledModLabel(item.entity) ?? nativeMechanic(item.entity)?.scope ?? starterEntitySourceLabel(item.entity) ?? modCatalogTitle(item.catalog)
            const identity = duplicate(item) ? nativeIdentity(item.entity) : undefined
            const ref: EntityRef = { kind: 'catalog', catalogId: item.catalog.id, catalogRevisionId: item.catalog.revisionId, entityId: item.entity.id }
            return <NavigationLink className="reference-card" data-search-result data-mod-state={availability?.requiredMod ? availability.state : undefined} key={item.key} route={{ ...routeForSearchTarget({ kind: 'definition', ref }), query: detailQuery }} onNavigate={navigation.navigate}>
              <div className="reference-card__art"><DefinitionArtwork catalogs={catalogs} compact={false} localData={localData} value={item.trade ? { ...ref, entityId: item.trade.result.id } : ref}/></div>
              <div className="reference-card__content">
                <div className="reference-title">
                  <h3>{item.title}</h3>
                  <Badge>{item.kindLabel ?? definitionKindLabel(item.entity.kind)}</Badge>
                  {(item.entity.kind === 'passive' || item.entity.kind === 'innate') && <Badge tone={item.ppCost.state === 'known' ? 'info' : item.ppCost.state === 'conflicting' ? 'danger' : 'warning'}>{ppLabel(item)}</Badge>}
                  {(sourceLabel || identity) && <span className="reference-source-label">{[sourceLabel, identity && `Record #${identity.databaseId}`].filter(Boolean).join(' · ')}</span>}
                </div>
                <div className="reference-card__meta">
                  {item.context && <span>{item.context}</span>}
                  {availability?.requiredMod && <ModBadge name={availability.requiredMod} state={availability.state}/>}
                  {possible && <Badge tone="warning">Possible match</Badge>}
                  {item.knowledgeCounts.conflicting > 0 && <Badge tone="danger">Sources differ</Badge>}
                </div>
                {route.weapon && <SkillSummary entity={item.entity}/>}
                {item.trade ? <p className="reference-description"><MoneyText>{tradeCostText(item.trade)}</MoneyText></p> : <ReferenceDescription compact catalog={item.catalog} entity={item.entity} hideGeneratedSummary fallback=""/>}
              </div>
            </NavigationLink>
          })}
          {totalResults > route.resultLimit && route.resultLimit < ROUTE_MAX_RESULT_LIMIT && <div className="panel__body"><Button onClick={() => updateRoute({ resultLimit: Math.min(ROUTE_MAX_RESULT_LIMIT, route.resultLimit + REFERENCE_PAGE_SIZE) }, 'replace')} tone="secondary">Show {Math.min(REFERENCE_PAGE_SIZE, totalResults - route.resultLimit)} more</Button></div>}
          {totalResults > ROUTE_MAX_RESULT_LIMIT && route.resultLimit >= ROUTE_MAX_RESULT_LIMIT && <div className="panel__body"><InlineNotice title="Result display limit reached">Refine the name, category, type, or PP filters to reach entries beyond the first {ROUTE_MAX_RESULT_LIMIT.toLocaleString()} matches.</InlineNotice></div>}
          {hiddenMatchNotice}
        </div> : !hiddenMatchNotice && <div className="panel__body">
          <InlineNotice title="No matches">
            {route.query.trim() && activeFilters.some(filter => !temporary || filter.key !== 'libraryMod')
              ? <Button onClick={() => resetFilters(route.query)} tone="secondary">Clear filters and keep search</Button>
              : route.query.trim() ? 'Try a shorter name or a different spelling.' : 'Remove a filter to broaden the results.'}
          </InlineNotice>
        </div>}
      </section>
    </div>}
    {missingEditingRef && <InlineNotice title="Definition override unavailable" tone="warning">This definition is unavailable. Close the editor and choose another. The original reference is unchanged. <Button onClick={() => navigation.close()} tone="quiet">Close editor</Button></InlineNotice>}
    {editingRef && editingOption && <DefinitionEditor allowedKinds={[]} baseRef={editingRef} key={entityDefinitionKey(editingRef)} onClose={() => navigation.close()} onSaved={(ref) => navigation.navigate({ ...navigation.route, page: { page: 'reference', view: 'detail', ref }, overlays: [] }, { replace: true })} open routeIndex={0}/>}
    <Sheet description="Create a Game Setup revision from your custom definitions. Existing checkpoints and the active Game Setup stay unchanged." onClose={() => navigation.close()} open={promoting} title="Collect into Game Setup revision" width="wide"><div className="stack">
      <InlineNotice title="Create from custom definitions">Creates a new Game Setup revision without activating it or changing saved records.</InlineNotice>
      <div className="grid-2"><label className="field"><span className="field__label">Source Game Setup revision</span><Select onChange={(event) => setPromotionGameSetupId(event.target.value as GameSetupRevisionId)} value={promotionGameSetupId}><option value="">Choose Game Setup revision</option>{gameSetups.map((gameSetup) => <option key={gameSetup.id} value={gameSetup.id}>{gameSetup.label} · revision {gameSetup.revision}</option>)}</Select></label><label className="field"><span className="field__label">New revision label</span><input onChange={(event) => setPromotionLabel(event.target.value)} required value={promotionLabel}/></label></div>
      <fieldset className="definition-collection"><legend>Preferred custom definitions</legend>{preferredPersonalOptions.map((option) => { const checked = promotionRefs.some((ref) => entityDefinitionKey(ref) === option.key); return <label className="check-row" key={option.key}><input checked={checked} onChange={(event) => setPromotionRefs((current) => event.target.checked ? [...current, option.ref] : current.filter((ref) => entityDefinitionKey(ref) !== option.key))} type="checkbox"/><span><strong>{option.name}</strong><small>{definitionKindLabel(option.kind)} · {option.sourceLabel}</small></span></label> })}</fieldset>
      {promotionError && <InlineNotice title="Game Setup revision not created" tone="danger">{promotionError} Your selected definitions remain checked.</InlineNotice>}
      <div className="form-actions"><Button disabled={promotionBusy} onClick={() => navigation.close()} tone="quiet">Cancel</Button><Button disabled={promotionBusy || !promotionGameSetupId || !promotionRefs.length || !promotionLabel.trim()} icon="check" onClick={() => void promote()}>{promotionBusy ? 'Creating revision...' : 'Create Game Setup revision'}</Button></div>
    </div></Sheet>
  </>
}
