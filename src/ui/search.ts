import { CURRENT_CATALOG } from '../catalog/bundled'
import { referenceGuidance } from '../catalog/reference-guidance'
import { nativeClassSealReward, nativeEquipmentLoan, nativeNpcTrade, NPC_TRADE_LABEL, type NpcTrade } from '../catalog/acquisition-guidance'
import { coinAmounts } from '../domain/money'
import { skillAcceptsWeapon, skillWeaponRule, type SkillWeaponRule, type WeaponType } from '../domain/skill-weapons'
import type { ModState } from '../domain/mods'
import { nativeCatalogTarget, nativeDefinitionLabel, nativeDisplayName, nativeIdentity, nativeSourceRecord } from '../domain/native-game'
import { referenceDescription } from '../catalog/native-description'
import { nativeFieldFacts } from '../catalog/native-field-facts'
import { enemyEncounter } from '../catalog/native-enemies'
import { nativeEquipmentFacts } from '../catalog/native-equipment-facts'
import { evaluateQuery, partitionQuery } from '../domain/query'
import { normalizeImportedFieldName } from '../interchange/field-names'
import { isImmutableCatalogRecord, isImmutableCatalogSnapshot } from '../interchange/native'
import { referenceCategoryKey, referenceCategoryKeys, referenceCategoryLabel, referenceCategorySearchText } from './reference-categories'
import { BASE_GAME_MOD, combineFacetKnowledge, DEFINITION_KIND_LABELS, facetStringValues, importedCatalogLabel, PERSONAL_SOURCE, referenceAudience, referenceCategoryGroup, referenceCategoryKnowledge, referenceFieldFacets, referenceSlotLabel, REFERENCE_FACETS, type FacetRecord, type ReferenceAudience, type ReferenceFacetFilters, type ReferenceFacetKey } from './reference-facets'
import { duplicateSearchLabels, searchTerms, searchText } from './search-text'
import type {
  CatalogClaim,
  CatalogEntity,
  CatalogEntityKind,
  CatalogSnapshot,
  JsonValue,
  Knowledge,
  QueryNode,
  QueryRecord,
  QueryValue,
} from '../domain/types'

export interface ReferenceEntityKey {
  readonly catalogId: string
  readonly catalogRevisionId: string
  readonly entityId: string
}

export interface KnowledgeCounts {
  readonly known: number
  readonly unknown: number
  readonly conflicting: number
  readonly notApplicable: number
}

interface CatalogSearchDisplay {
  readonly title: string
  readonly primaryName?: string
  readonly context: string
  readonly trade?: NpcTrade
  readonly kindLabel?: string
  readonly aliases: readonly string[]
  readonly keywords?: string
}

export interface ReferenceSearchItem extends CatalogSearchDisplay {
  readonly key: string
  readonly keyParts: ReferenceEntityKey
  readonly entity: CatalogEntity
  readonly catalog: CatalogSnapshot
  readonly claims: readonly CatalogClaim[]
  readonly projection: QueryRecord & Readonly<Record<ReferenceFacetKey, QueryValue>>
  readonly categories: readonly string[]
  readonly sources: readonly string[]
  readonly ppCost: Knowledge<number>
  readonly weaponRule: Knowledge<SkillWeaponRule>
  readonly knowledgeCounts: KnowledgeCounts
  readonly audience: ReferenceAudience
}

export interface NumericBound {
  readonly min?: number
  readonly max?: number
  readonly unit: string
}

export interface ReferenceFilters extends ReferenceFacetFilters {
  readonly query: string
  readonly kinds: readonly CatalogEntityKind[]
  readonly categories: readonly string[]
  readonly sources: readonly string[]
  readonly pp?: NumericBound
  readonly weapon?: WeaponType
  readonly unrestrictedWeaponSkills?: ModState
}

export interface PersonalDefinitionSearchOption {
  readonly record?: FacetRecord
  readonly modAvailability?: { readonly requiredMod?: string }
  readonly kind: CatalogEntityKind
  readonly name: string
  readonly aliases: readonly string[]
  readonly description?: string
  readonly category?: Knowledge<JsonValue>
  readonly ppCost?: Knowledge<number>
  readonly sourceLabel: string
}

export interface ReferenceSearchPartition {
  readonly confirmed: readonly ReferenceSearchItem[]
  readonly possible: readonly ReferenceSearchItem[]
  readonly excluded: readonly ReferenceSearchItem[]
  readonly query: QueryNode
}

export interface FacetOption {
  readonly value: string
  readonly count: number
}

const PP_FIELDS = new Set(['pp', 'pp cost'])
const IMPORT_ID_SUFFIX_LENGTH = 8

export function monsterSearchContext(entity: FacetRecord, catalog?: CatalogSnapshot, encounterLocation?: string): string {
  const identity = nativeIdentity(entity)
  if (identity?.database !== 'monster') return ''
  const level = entity.fields.Level
  const biomeId = nativeSourceRecord(entity)?.LocationBiomeID
  // Same-name enemies can live in different areas. Only resolve the biome in this source and mode
  const location = catalog && typeof biomeId === 'number' && Number.isSafeInteger(biomeId) && biomeId >= 0
    ? nativeCatalogTarget(catalog, 'biome', biomeId, identity.mode)?.name : undefined
  return [level?.state === 'known' ? `Level ${level.value}` : 'Level unresolved', encounterLocation ?? location].filter(Boolean).join(' · ')
}

const RECIPE_CATEGORY = referenceCategoryKey('Recipes')

export function tradeCostText(trade: NpcTrade): string {
  const { ingredients, price } = trade.offers[0]
  const costs = ingredients.map(input => input.count > 1 ? `${input.count} × ${input.name}` : input.name)
  if (trade.offers.some(offer => offer.price !== price)) costs.push('price varies')
  else if (price === undefined) costs.push('price unknown')
  else if (price > 0) costs.push(...coinAmounts(price).map(({ coin, amount }) => `${amount} ${coin}`))
  return `Give ${costs.join(' + ')}`
}

// Both searches use the displayed name for ranking. Old offer names and items given
// remain searchable without being mistaken for the equipment a player receives
export function catalogSearchDisplay(catalog: CatalogSnapshot, entity: CatalogEntity): CatalogSearchDisplay {
  const trade = nativeNpcTrade(catalog, entity)
  if (trade) {
    const stations = [...new Set(trade.offers.map(offer => offer.station))]
    const locations = [...new Set(trade.offers.map(offer => offer.location).filter(Boolean))]
    return {
      title: trade.result.name, kindLabel: NPC_TRADE_LABEL, trade,
      aliases: trade.result.name === entity.name ? entity.aliases : [entity.name, ...entity.aliases],
      context: [stations.join(', '), locations.length > 1 ? `${locations.length} locations` : locations[0]].filter(Boolean).join(' · '),
      keywords: [`${NPC_TRADE_LABEL}s`, 'crafting', tradeCostText(trade), ...locations].join(' '),
    }
  }
  const base = { title: nativeDisplayName(entity), aliases: entity.aliases }
  // Vanilla groups growth ratings, difficulty settings and internal records under the same generic kind
  if (entity.kind === 'other' && catalog.id === CURRENT_CATALOG.id) {
    const category = entity.fields.Category
    const kindLabel = category?.state === 'known' ? facetStringValues(category)[0] : undefined
    return { ...base, kindLabel, context: '' }
  }
  const seal = nativeClassSealReward(catalog, entity)
  if (seal) return { ...base, context: ['Class mastery reward', seal.master, seal.location].filter(Boolean).join(' · '), keywords: 'class master' }
  const loan = nativeEquipmentLoan(catalog, entity)
  if (loan) return { ...base, context: ['Loan', loan.lender, loan.location].filter(Boolean).join(' · '), keywords: 'borrow return' }
  const encounter = enemyEncounter(catalog, entity)
  const context = monsterSearchContext(entity, catalog, encounter?.location)
  if (encounter) return { ...base, title: `${base.title} · ${encounter.label}`, primaryName: base.title, context }
  return { ...base, context }
}

// These terms improve text lookup without converting an incidental mention into a facet match
export function definitionSearchLabels(record: FacetRecord, categories: readonly string[], fields: Record<ReferenceFacetKey, QueryValue>) {
  const identity = nativeIdentity(record)
  return [
    record.kind, DEFINITION_KIND_LABELS[record.kind],
    ...categories.map(referenceCategorySearchText),
    ...REFERENCE_FACETS.flatMap(({ key }) => {
      const values = fields[key].state === 'known' ? facetStringValues(fields[key]) : []
      return key === 'slots' ? values.map(referenceSlotLabel) : values
    }),
    ...(identity ? [nativeDefinitionLabel(record), `Record #${identity.databaseId}`] : []),
  ]
}

function compareText(left: string, right: string): number {
  const normalizedLeft = left.normalize('NFKC').toLocaleLowerCase()
  const normalizedRight = right.normalize('NFKC').toLocaleLowerCase()
  if (normalizedLeft < normalizedRight) return -1
  if (normalizedLeft > normalizedRight) return 1
  return left < right ? -1 : left > right ? 1 : 0
}

function numberKnowledge(value: Knowledge<JsonValue> | undefined): Knowledge<number> | undefined {
  if (!value) return undefined
  if (value.state === 'known') {
    return typeof value.value === 'number'
      ? { state: 'known', value: value.value, ...(value.sources === undefined ? {} : { sources: value.sources }) }
      : { state: 'unknown', reason: 'The documented PP value is not numeric', ...(value.sources === undefined ? {} : { sources: value.sources }) }
  }
  if (value.state === 'conflicting') {
    const numericClaims = value.claims.filter((claim) => typeof claim.value === 'number')
    return numericClaims.length === value.claims.length
      ? { state: 'conflicting', claims: numericClaims.map((claim) => ({ value: claim.value as number, sources: claim.sources, ...(claim.note === undefined ? {} : { note: claim.note }) })) }
      : { state: 'unknown', reason: 'Conflicting PP claims include nonnumeric values' }
  }
  return value
}

function ppCostKnowledge(entity: CatalogEntity): Knowledge<number> {
  if (entity.ppCost) return entity.ppCost
  const field = Object.entries(entity.fields).find(([name]) => PP_FIELDS.has(normalizeImportedFieldName(name)))?.[1]
  return numberKnowledge(field) ?? (
    entity.kind === 'passive' || entity.kind === 'innate'
      ? { state: 'unknown', reason: 'No numeric PP cost was supplied' }
      : { state: 'notApplicable', reason: 'PP cost does not apply to this definition kind' }
  )
}

function personalPpCost(option: PersonalDefinitionSearchOption): Knowledge<number> {
  return option.ppCost ?? (
    option.kind === 'passive' || option.kind === 'innate'
      ? { state: 'unknown', reason: 'No numeric PP cost was supplied' }
      : { state: 'notApplicable', reason: 'PP cost does not apply to this definition kind' }
  )
}

function countKnowledge(values: readonly Knowledge<unknown>[]): KnowledgeCounts {
  const counts = { known: 0, unknown: 0, conflicting: 0, notApplicable: 0 }
  for (const value of values) counts[value.state] += 1
  return counts
}

function entityKnowledge(entity: CatalogEntity, claims: readonly CatalogClaim[]): readonly Knowledge<unknown>[] {
  const values: Knowledge<unknown>[] = [...Object.values(entity.fields), ...claims.map((claim) => claim.value)]
  if (entity.slotKinds) values.push(entity.slotKinds)
  if (entity.ppCost) values.push(entity.ppCost)
  if (entity.listedContributions) values.push(...Object.values(entity.listedContributions))
  if (entity.requirements) values.push(entity.requirements)
  if (entity.grants) values.push(entity.grants)
  return values
}

function ppUnitKnowledge(ppCost: Knowledge<number>): QueryValue {
  return ppCost.state === 'notApplicable'
    ? { state: 'notApplicable', reason: ppCost.reason }
    : { state: 'known', value: 'PP' }
}

export function encodeReferenceEntityKey(parts: ReferenceEntityKey): string {
  return JSON.stringify([parts.catalogId, parts.catalogRevisionId, parts.entityId])
}

export function decodeReferenceEntityKey(value: string): ReferenceEntityKey | undefined {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed.some((part) => typeof part !== 'string' || part.length === 0)) return undefined
    const [catalogId, catalogRevisionId, entityId] = parsed as [string, string, string]
    return { catalogId, catalogRevisionId, entityId }
  } catch {
    return undefined
  }
}

function catalogSearchText(entity: CatalogEntity, categories: readonly string[], fields: Record<ReferenceFacetKey, QueryValue>, display: CatalogSearchDisplay, guidance: ReturnType<typeof referenceGuidance>) {
  // Include the displayed mode suffix so a name copied from quick search still matches in Reference
  return searchText([display.title, ...display.aliases, referenceDescription(entity), ...guidance.map(record => record.text), entity.rawDescription, display.context, display.keywords, ...definitionSearchLabels(entity, categories, fields)].filter(Boolean).join('\n'))
}

// Game Setup associations can replace the native "Base game" fallback. Rebuild the search terms
// with the effective association without changing the immutable source projection shared by other profiles
export function withRequiredMod(item: ReferenceSearchItem, requiredMod: string): ReferenceSearchItem {
  const { mods } = referenceFieldFacets(item.entity, item.claims, requiredMod)
  const projection = { ...item.projection, mods }
  const text = catalogSearchText(item.entity, item.categories, projection, item, referenceGuidance(item.catalog, item.entity))
  return { ...item, projection: { ...projection, text: { state: 'known', value: text } } }
}

export function projectReferenceEntity(
  catalog: CatalogSnapshot,
  entity: CatalogEntity,
  suppliedClaims?: readonly CatalogClaim[],
): ReferenceSearchItem {
  const claims = suppliedClaims ?? catalog.claims.filter((claim) => claim.entityId === entity.id)
  const projectedEntity = entity
  const guidance = referenceGuidance(catalog, projectedEntity)
  const nativeFacts = nativeFieldFacts(catalog, projectedEntity)
  const equipment = nativeEquipmentFacts(catalog, projectedEntity)
  const fields = new Map([...Object.entries(projectedEntity.fields), ...nativeFacts.map(fact => [fact.field, fact.value] as const), ...equipment?.facts.map(fact => [fact.field, fact.value] as const) ?? []])
  for (const [field] of equipment?.archivedFields ?? []) if (!equipment?.facts.some(fact => fact.field === field)) fields.delete(field)
  const factEntity = nativeFacts.length || equipment ? { ...projectedEntity, fields: Object.fromEntries(fields) } : projectedEntity
  const categoryKnowledge = referenceCategoryKnowledge(projectedEntity, claims)
  const categories = Array.from(new Set(categoryKnowledge.flatMap(facetStringValues))).sort(compareText)
  const sources = Array.from(new Set([
    catalog.id,
    ...projectedEntity.sources.map((source) => source.sourceId),
    ...guidance.flatMap(record => record.sources.map(source => source.sourceId)),
    ...claims.flatMap((claim) => claim.sources.map((source) => source.sourceId)),
  ].filter(Boolean))).sort(compareText)
  const ppCost = ppCostKnowledge(projectedEntity)
  const facets = referenceFieldFacets(factEntity, claims, undefined, catalog)
  const display = catalogSearchDisplay(catalog, projectedEntity)
  const keyParts = { catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: projectedEntity.id }
  return {
    key: encodeReferenceEntityKey(keyParts),
    keyParts,
    entity: projectedEntity,
    catalog,
    claims,
    categories,
    sources,
    ...display,
    ppCost,
    weaponRule: skillWeaponRule(projectedEntity),
    knowledgeCounts: countKnowledge(entityKnowledge(factEntity, claims)),
    audience: referenceAudience(projectedEntity, catalog.id),
    projection: {
      text: { state: 'known', value: catalogSearchText(projectedEntity, categories, facets, display, guidance) },
      kind: { state: 'known', value: projectedEntity.kind },
      category: combineFacetKnowledge(categoryKnowledge),
      ...facets,
      source: { state: 'known', value: sources },
      ppCost,
      ppCostUnit: ppUnitKnowledge(ppCost),
    },
  }
}

export function findReferenceSearchItem(catalogs: readonly CatalogSnapshot[], ref: ReferenceEntityKey): ReferenceSearchItem | undefined {
  const catalog = catalogs.find(snapshot => snapshot.id === ref.catalogId && snapshot.revisionId === ref.catalogRevisionId)
  const entity = catalog && Object.hasOwn(catalog.entities, ref.entityId) ? catalog.entities[ref.entityId] : undefined
  return catalog && entity ? projectReferenceEntity(catalog, entity) : undefined
}

const immutableCatalogSearchItems = new WeakMap<CatalogSnapshot, readonly ReferenceSearchItem[]>()

function catalogSearchItems(catalog: CatalogSnapshot): readonly ReferenceSearchItem[] {
  const immutable = isImmutableCatalogSnapshot(catalog)
  const cached = immutable ? immutableCatalogSearchItems.get(catalog) : undefined
  if (cached) return cached
  const claimsByEntity = new Map<string, CatalogClaim[]>()
  for (const claim of catalog.claims) {
    const claims = claimsByEntity.get(claim.entityId) ?? []
    claims.push(claim)
    claimsByEntity.set(claim.entityId, claims)
  }
  const items = Object.values(catalog.entities).map(entity => projectReferenceEntity(catalog, entity, claimsByEntity.get(entity.id) ?? []))
  if (immutable) {
    // These projections depend only on this exact admitted catalog, not personal records or Game Setup
    // Freeze new projection records, but reuse deep immutability established by catalog admission
    // A caller's shallow Object.freeze is not enough to skip its descendants
    const seen = new WeakSet<object>([catalog])
    const freeze = (value: unknown): void => {
      if (!value || typeof value !== 'object' || seen.has(value) || isImmutableCatalogRecord(value)) return
      seen.add(value)
      for (const child of Object.values(value)) freeze(child)
      Object.freeze(value)
    }
    freeze(items)
    // Weak keys release private projections with their catalog when its owning workspace is no longer retained
    immutableCatalogSearchItems.set(catalog, items)
  }
  return items
}

export function buildReferenceSearchItems(catalogs: readonly CatalogSnapshot[]): readonly ReferenceSearchItem[] {
  return catalogs.flatMap(catalogSearchItems)
    .sort((left, right) => (
      compareText(left.trade?.result.name ?? left.entity.name, right.trade?.result.name ?? right.entity.name) ||
      compareText(left.entity.kind, right.entity.kind) ||
      Number(nativeIdentity(right.entity)?.mode === 'base') - Number(nativeIdentity(left.entity)?.mode === 'base') ||
      compareText(left.catalog.id, right.catalog.id) ||
      compareText(left.catalog.revisionId, right.catalog.revisionId) ||
      compareText(left.entity.id, right.entity.id)
    ))
}

function facetNode(field: string, values: readonly string[]): QueryNode | undefined {
  const unique = Array.from(new Set(values.filter(Boolean)))
  if (unique.length === 0) return undefined
  return { kind: 'or', children: unique.map((value) => ({ kind: 'predicate', field, operator: 'eq', value })) }
}

export function buildNumericBoundNodes(field: string, bound: NumericBound, expectedUnit: string): readonly QueryNode[] {
  const unit = bound.unit || expectedUnit
  const nodes: QueryNode[] = [{ kind: 'predicate', field: `${field}Unit`, operator: 'eq', value: unit }]
  if (Number.isFinite(bound.min)) nodes.push({ kind: 'predicate', field, operator: 'gte', value: bound.min })
  if (Number.isFinite(bound.max)) nodes.push({ kind: 'predicate', field, operator: 'lte', value: bound.max })
  return nodes
}

const FILTER_FIELDS = ['kind', 'category', 'source', ...REFERENCE_FACETS.map(facet => facet.key)] as const
type FilterField = typeof FILTER_FIELDS[number]

function selectedFacets(filters: ReferenceFilters) {
  const selection = { ...filters, kind: filters.kinds, category: filters.categories, source: filters.sources }
  return FILTER_FIELDS.flatMap(field => {
    const node = facetNode(field, selection[field] ?? [])
    return node ? [{ field, node }] : []
  })
}

function sharedPredicates(filters: ReferenceFilters) {
  const children: QueryNode[] = []
  for (const token of searchTerms(filters.query).tokens) {
    children.push({ kind: 'predicate', field: 'text', operator: 'contains', value: token })
  }
  if (filters.pp && (filters.pp.min !== undefined || filters.pp.max !== undefined)) {
    children.push(...buildNumericBoundNodes('ppCost', filters.pp, 'PP'))
  }
  if (filters.weapon) children.push({ kind: 'predicate', field: 'weaponCompatible', operator: 'eq', value: true })
  return children
}

export function buildReferenceQuery(filters: ReferenceFilters): QueryNode {
  return { kind: 'and', children: [...sharedPredicates(filters), ...selectedFacets(filters).map(facet => facet.node)] }
}

function catalogProjection(item: ReferenceSearchItem, filters: ReferenceFilters): QueryRecord {
  return filters.weapon ? { ...item.projection, weaponCompatible: skillAcceptsWeapon(item.weaponRule, filters.weapon, filters.unrestrictedWeaponSkills) } : item.projection
}

export function partitionReferenceItems(
  items: readonly ReferenceSearchItem[],
  filters: ReferenceFilters,
): ReferenceSearchPartition {
  const query = buildReferenceQuery(filters)
  return { ...partitionQuery(items, query, item => catalogProjection(item, filters)), query }
}

export function personalDefinitionCategoryValues(option: PersonalDefinitionSearchOption): readonly string[] {
  return Array.from(new Set(personalDefinitionCategoryKnowledge(option).flatMap(facetStringValues))).sort(compareText)
}

export function personalDefinitionCategoryKnowledge(option: PersonalDefinitionSearchOption): readonly Knowledge<JsonValue>[] {
  return [...(option.record ? referenceCategoryKnowledge(option.record) : []), ...(option.category ? [referenceCategoryKeys(option.category)] : [])]
}

export function personalDefinitionFacetValues(option: PersonalDefinitionSearchOption, field: ReferenceFacetKey): readonly string[] {
  return [...new Set(facetStringValues(referenceFieldFacets(option.record ?? { kind: option.kind, name: option.name, fields: {} }, [], option.modAvailability?.requiredMod)[field]))]
}

function personalProjection(option: PersonalDefinitionSearchOption, filters: ReferenceFilters): QueryRecord {
  const ppCost = personalPpCost(option)
  const record = option.record ?? { kind: option.kind, name: option.name, fields: {} }
  const facets = referenceFieldFacets(record, [], option.modAvailability?.requiredMod)
  const category = combineFacetKnowledge(personalDefinitionCategoryKnowledge(option))
  return {
    text: { state: 'known', value: searchText([option.name, ...option.aliases, option.description, option.sourceLabel, ...definitionSearchLabels(record, facetStringValues(category), facets)].filter(Boolean).join('\n')) },
    kind: { state: 'known', value: option.kind },
    category,
    ...facets,
    source: { state: 'known', value: [PERSONAL_SOURCE] },
    ppCost,
    ppCostUnit: ppUnitKnowledge(ppCost),
    ...(filters.weapon ? { weaponCompatible: skillAcceptsWeapon(skillWeaponRule(record), filters.weapon, filters.unrestrictedWeaponSkills) } : {}),
  }
}

export function partitionPersonalDefinitionOptions<Option extends PersonalDefinitionSearchOption>(
  options: readonly Option[],
  filters: ReferenceFilters,
) {
  const query = buildReferenceQuery(filters)
  return { ...partitionQuery(options, query, option => personalProjection(option, filters)), query }
}

export function referenceFilterOptions(items: readonly ReferenceSearchItem[], personal: readonly PersonalDefinitionSearchOption[], filters: ReferenceFilters) {
  const selected = selectedFacets(filters)
  const shared = sharedPredicates(filters)
  const counts = new Map(FILTER_FIELDS.map(field => [field, new Map<string, number>()]))
  const kindsByCategory = new Map<string, Set<CatalogEntityKind>>()

  // Exact citations remain queryable through saved links. List each imported catalog only once
  const libraryLabels = new Map<string, string>()
  if (personal.length) libraryLabels.set(PERSONAL_SOURCE, 'Custom definitions')
  for (const catalog of new Set(items.map(item => item.catalog))) {
    const label = importedCatalogLabel(catalog)
    if (label) libraryLabels.set(catalog.id, label)
  }

  let hasTrades = false
  let hasRecipes = false
  let hasOtherRecipeCategories = false
  function add(record: QueryRecord, kind: CatalogEntityKind, trade = false) {
    if (trade) hasTrades = true
    else if (kind === 'recipe') hasRecipes = true
    // Count a choice against the other filters only. A failed class must not erase other classes
    // Unknown and conflicting facts remain searchable, but never inflate a confirmed count
    const eligible = shared.every(node => evaluateQuery(node, record) === 'true')
    const failed = eligible ? selected.filter(facet => evaluateQuery(facet.node, record) !== 'true') : []
    const inType = !filters.kinds.length || filters.kinds.includes(kind)
    for (const [field, options] of counts) {
      if (field === 'source' && !libraryLabels.size) continue
      if (!inType && field !== 'kind' && field !== 'source') continue
      const fact = record[field]
      if (!fact) continue
      const confirmed = eligible && fact.state === 'known' && (failed.length === 0 || (failed.length === 1 && failed[0]!.field === field))
      for (const value of new Set(facetStringValues(fact))) {
        if (field === 'source' && !libraryLabels.has(value)) continue
        options.set(value, (options.get(value) ?? 0) + Number(confirmed))
        if (field === 'category') {
          if (value === RECIPE_CATEGORY && !trade) hasOtherRecipeCategories = true
          const kinds = kindsByCategory.get(value) ?? new Set()
          kinds.add(kind)
          kindsByCategory.set(value, kinds)
        }
      }
    }
  }
  for (const item of items) add(catalogProjection(item, filters), item.entity.kind, Boolean(item.trade))
  for (const option of personal) add(personalProjection(option, filters), option.kind)

  // Keep the route's original kind and category keys. A mixed library must still explain
  // that the same filter includes unverified imported or personal recipes
  const label = (mixed: boolean) => hasTrades ? mixed ? 'NPC trades & recipes' : `${NPC_TRADE_LABEL}s` : DEFINITION_KIND_LABELS.recipe
  const recipeLabel = label(hasRecipes)
  const categoryLabel = (key: string) => key === RECIPE_CATEGORY ? label(hasOtherRecipeCategories) : referenceCategoryLabel(key)
  const options = (field: FilterField) => [...counts.get(field)!].map(([value, count]) => ({ value, count }))
    .sort((a, b) => Number(!a.count) - Number(!b.count) || compareText(field === 'category' ? categoryLabel(a.value) : a.value, field === 'category' ? categoryLabel(b.value) : b.value))
  const libraries = options('source').map(option => ({ ...option, label: libraryLabels.get(option.value)! }))
  const duplicate = duplicateSearchLabels(libraries, option => option.label)
  const libraryOptions = libraries.map(option => duplicate(option) && option.value !== PERSONAL_SOURCE
    ? { ...option, label: `${option.label} · ${option.value.slice(-IMPORT_ID_SUFFIX_LENGTH)}` }
    : option).sort((a, b) => Number(!a.count) - Number(!b.count) || compareText(a.label, b.label))
  const fieldFacetOptions = Object.fromEntries(REFERENCE_FACETS.map(({ key }) => [key, options(key)])) as Record<ReferenceFacetKey, FacetOption[]>
  fieldFacetOptions.mods.sort((a, b) => Number(b.value === BASE_GAME_MOD) - Number(a.value === BASE_GAME_MOD))
  return {
    recipeLabel, categoryLabel,
    kindOptions: options('kind'),
    categoryOptions: options('category'),
    categoryGroups: new Map([...kindsByCategory].map(([value, kinds]) => [value, referenceCategoryGroup(value, [...kinds])])),
    libraryOptions,
    fieldFacetOptions,
  }
}

export function buildFacetOptions(items: readonly ReferenceSearchItem[], field: 'kind' | 'category' | 'source' | ReferenceFacetKey): readonly FacetOption[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const values = field === 'kind' ? [item.entity.kind] : field === 'category' ? item.categories : field === 'source' ? item.sources : facetStringValues(item.projection[field] ?? { state: 'unknown' })
    for (const value of new Set(values)) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return Array.from(counts, ([value, count]) => ({ value, count })).sort((left, right) => compareText(field === 'category' ? referenceCategoryLabel(left.value) : left.value, field === 'category' ? referenceCategoryLabel(right.value) : right.value))
}

export function aggregateKnowledgeCounts(items: readonly ReferenceSearchItem[]): KnowledgeCounts {
  return items.reduce<KnowledgeCounts>((total, item) => ({
    known: total.known + item.knowledgeCounts.known,
    unknown: total.unknown + item.knowledgeCounts.unknown,
    conflicting: total.conflicting + item.knowledgeCounts.conflicting,
    notApplicable: total.notApplicable + item.knowledgeCounts.notApplicable,
  }), { known: 0, unknown: 0, conflicting: 0, notApplicable: 0 })
}
