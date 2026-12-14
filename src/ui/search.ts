import { referenceGuidance } from '../catalog/reference-guidance'
import { skillAcceptsWeapon, skillWeaponRule, type SkillWeaponRule, type WeaponType } from '../domain/skill-weapons'
import type { ModState } from '../domain/mods'
import { nativeCatalogTarget, nativeDefinitionLabel, nativeIdentity, nativeSourceRecord } from '../domain/native-game'
import { referenceDescription } from '../catalog/native-description'
import { nativeFieldFacts } from '../catalog/native-field-facts'
import { nativeEquipmentFacts } from '../catalog/native-equipment-facts'
import { partitionQuery } from '../domain/query'
import { normalizeImportedFieldName } from '../interchange/field-names'
import { isImmutableCatalogRecord, isImmutableCatalogSnapshot } from '../interchange/native'
import { referenceCategoryKeys, referenceCategoryLabel, referenceCategorySearchText } from './reference-categories'
import { combineFacetKnowledge, DEFINITION_KIND_LABELS, facetStringValues, referenceAudience, referenceCategoryKnowledge, referenceFieldFacets, REFERENCE_FACETS, type FacetRecord, type ReferenceAudience, type ReferenceFacetFilters, type ReferenceFacetKey } from './reference-facets'
import { searchTerms, searchText } from './search-text'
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

export interface ReferenceSearchItem {
  readonly key: string
  readonly keyParts: ReferenceEntityKey
  readonly entity: CatalogEntity
  readonly catalog: CatalogSnapshot
  readonly claims: readonly CatalogClaim[]
  readonly projection: QueryRecord
  readonly categories: readonly string[]
  readonly sources: readonly string[]
  readonly ppCost: Knowledge<number>
  readonly weaponRule: Knowledge<SkillWeaponRule>
  readonly knowledgeCounts: KnowledgeCounts
  readonly audience: ReferenceAudience
  readonly context: string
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

export function monsterSearchContext(entity: FacetRecord, catalog?: CatalogSnapshot): string {
  const identity = nativeIdentity(entity)
  if (identity?.database !== 'monster') return ''
  const level = entity.fields.Level
  const biomeId = nativeSourceRecord(entity)?.LocationBiomeID
  // Same-name enemies can live in different areas. Only resolve the biome in this source and mode
  const location = catalog && typeof biomeId === 'number' && Number.isSafeInteger(biomeId) && biomeId >= 0
    ? nativeCatalogTarget(catalog, 'biome', biomeId, identity.mode)?.name : undefined
  return [level?.state === 'known' ? `Level ${level.value}` : 'Level unresolved', location].filter(Boolean).join(' · ')
}

// These terms improve text lookup without converting an incidental mention into a facet match
export function definitionSearchLabels(record: FacetRecord, categories: readonly string[], fields: Record<ReferenceFacetKey, QueryValue>) {
  const identity = nativeIdentity(record)
  return [
    record.kind, DEFINITION_KIND_LABELS[record.kind],
    ...categories.map(referenceCategorySearchText),
    ...REFERENCE_FACETS.flatMap(({ key }) => fields[key].state === 'known' ? facetStringValues(fields[key]) : []),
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
  const facets = referenceFieldFacets(factEntity, claims)
  const context = monsterSearchContext(projectedEntity, catalog)
  const keyParts = { catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: projectedEntity.id }
  return {
    key: encodeReferenceEntityKey(keyParts),
    keyParts,
    entity: projectedEntity,
    catalog,
    claims,
    categories,
    sources,
    context,
    ppCost,
    weaponRule: skillWeaponRule(projectedEntity),
    knowledgeCounts: countKnowledge(entityKnowledge(factEntity, claims)),
    audience: referenceAudience(projectedEntity, catalog.id),
    projection: {
      text: { state: 'known', value: searchText([projectedEntity.name, ...projectedEntity.aliases, referenceDescription(projectedEntity), ...guidance.map(record => record.text), projectedEntity.rawDescription, context, ...definitionSearchLabels(projectedEntity, categories, facets)].filter(Boolean).join('\n')) },
      kind: { state: 'known', value: projectedEntity.kind },
      category: combineFacetKnowledge(categoryKnowledge),
      ...facets,
      source: { state: 'known', value: sources },
      ppCost,
      ppCostUnit: ppUnitKnowledge(ppCost),
    },
  }
}

function catalogReferenceSearchItem(catalog: CatalogSnapshot, entity: CatalogEntity, claims?: readonly CatalogClaim[]): ReferenceSearchItem {
  const item = projectReferenceEntity(catalog, entity, claims)
  const native = nativeIdentity(entity)
  const alternative = native ? native.mode !== 'base' : false
  return alternative && item.audience === 'default' ? { ...item, audience: 'alternatives' } : item
}

export function findReferenceSearchItem(catalogs: readonly CatalogSnapshot[], ref: ReferenceEntityKey): ReferenceSearchItem | undefined {
  const catalog = catalogs.find(snapshot => snapshot.id === ref.catalogId && snapshot.revisionId === ref.catalogRevisionId)
  const entity = catalog && Object.hasOwn(catalog.entities, ref.entityId) ? catalog.entities[ref.entityId] : undefined
  return catalog && entity ? catalogReferenceSearchItem(catalog, entity) : undefined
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
  const items = Object.values(catalog.entities).map(entity => catalogReferenceSearchItem(catalog, entity, claimsByEntity.get(entity.id) ?? []))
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
      compareText(left.entity.name, right.entity.name) ||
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

export function buildReferenceQuery(filters: ReferenceFilters): QueryNode {
  const children: QueryNode[] = []
  for (const token of searchTerms(filters.query).tokens) {
    children.push({ kind: 'predicate', field: 'text', operator: 'contains', value: token })
  }
  for (const node of [
    facetNode('kind', filters.kinds),
    facetNode('category', filters.categories),
    facetNode('source', filters.sources),
    ...REFERENCE_FACETS.map(facet => facetNode(facet.key, filters[facet.key] ?? [])),
  ]) {
    if (node) children.push(node)
  }
  if (filters.pp && (filters.pp.min !== undefined || filters.pp.max !== undefined)) {
    children.push(...buildNumericBoundNodes('ppCost', filters.pp, 'PP'))
  }
  if (filters.weapon) children.push({ kind: 'predicate', field: 'weaponCompatible', operator: 'eq', value: true })
  return { kind: 'and', children }
}

export function partitionReferenceItems(
  items: readonly ReferenceSearchItem[],
  filters: ReferenceFilters,
): ReferenceSearchPartition {
  const query = buildReferenceQuery(filters)
  return { ...partitionQuery(items, query, (item) => filters.weapon ? { ...item.projection, weaponCompatible: skillAcceptsWeapon(item.weaponRule, filters.weapon, filters.unrestrictedWeaponSkills) } : item.projection), query }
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

export function partitionPersonalDefinitionOptions<Option extends PersonalDefinitionSearchOption>(
  options: readonly Option[],
  filters: ReferenceFilters,
) {
  const query = buildReferenceQuery(filters)
  return {
    ...partitionQuery(options, query, (option): QueryRecord => {
      const ppCost = personalPpCost(option)
      const record = option.record ?? { kind: option.kind, name: option.name, fields: {} }
      const facets = referenceFieldFacets(record, [], option.modAvailability?.requiredMod)
      const category = combineFacetKnowledge(personalDefinitionCategoryKnowledge(option))
      return {
        text: { state: 'known', value: searchText([option.name, ...option.aliases, option.description, option.sourceLabel, ...definitionSearchLabels(record, facetStringValues(category), facets)].filter(Boolean).join('\n')) },
        kind: { state: 'known', value: option.kind },
        category,
        ...facets,
        source: { state: 'known', value: ['Personal definitions'] },
        ppCost,
        ppCostUnit: ppUnitKnowledge(ppCost),
        ...(filters.weapon ? { weaponCompatible: skillAcceptsWeapon(skillWeaponRule(option.record ?? { kind: option.kind, fields: {} }), filters.weapon, filters.unrestrictedWeaponSkills) } : {}),
      }
    }),
    query,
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
