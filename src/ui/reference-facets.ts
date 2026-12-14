import { EQUIPMENT_TYPES } from '../domain/crystal-edit'
import { equipmentFitsRole, EQUIPMENT_ROLE_LABELS } from '../domain/mechanics-facts'
import { NATIVE_GAME_DATA } from '../catalog/native-game'
import { bundledCatalogForSnapshot, CURRENT_CATALOG } from '../catalog/bundled'
import { CRYSTAL_EDIT_CATALOG_SCHEMA, MOD_CATALOG_SCHEMA } from '../domain/catalog-schemas'
import { parseCatalogSourceId } from '../domain/source-identity'
import type { CatalogClaim, CatalogEntity, CatalogEntityKind, CatalogSnapshot, EquipmentRole, JsonValue, Knowledge, QueryValue } from '../domain/types'
import { normalizeImportedFieldName } from '../interchange/field-names'
import { nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import { bundledModRecord } from '../domain/bundled-mods'
import { equipmentCategory, EQUIPMENT_CATEGORY_KEY, referenceCategoryKeys, referenceCategoryLabel, referenceEquipmentCategoryGroup } from './reference-categories'

export const BASE_GAME_MOD = 'Base game'
export const PERSONAL_SOURCE = 'Personal definitions'

export const REFERENCE_FACETS = [
  { key: 'classes', label: 'Class', parameter: 'class', fields: ['class', 'associated class'], kinds: ['class', 'command', 'ability', 'passive', 'innate', 'monsterMagic'] },
  { key: 'slots', label: 'Equipment slot', parameter: 'slot', fields: ['slot', 'slot kind', 'slot kinds', 'equipment slot'], kinds: ['item'] },
  { key: 'elements', label: 'Element', parameter: 'element', fields: ['element', 'elements'], kinds: ['item', 'ability', 'monsterMagic', 'monster', 'status'] },
  { key: 'mods', label: 'Mod', parameter: 'mod', fields: ['source mod', 'required mod', 'mod'], kinds: [] },
] as const

export type ReferenceFacetKey = typeof REFERENCE_FACETS[number]['key']
export type ReferenceFacetFilters = Readonly<Partial<Record<ReferenceFacetKey, readonly string[]>>>
export type FacetRecord = Pick<CatalogEntity, 'kind' | 'fields'> & Partial<Pick<CatalogEntity, 'name' | 'slotKinds' | 'legacy'>>

export const OPTIONAL_REFERENCE_AUDIENCES = [
  { value: 'technical', label: 'Technical data', description: 'Enemy groups, overworld enemy behavior, game configuration and engine mechanics' },
  { value: 'diagnostic', label: 'Catalog diagnostics', description: 'Catalog coverage and extraction diagnostics' },
  { value: 'about', label: 'About & history', description: 'Game, developer, release, and media articles' },
  { value: 'tooling', label: 'Tools & modding', description: 'External tools and modding articles' },
  { value: 'alternatives', label: 'Mode variants', description: 'Alternate versions of definitions for other game modes' },
] as const

export type OptionalReferenceAudience = typeof OPTIONAL_REFERENCE_AUDIENCES[number]['value']
export type ReferenceAudience = 'default' | OptionalReferenceAudience

export function referenceAudience(entity: Pick<CatalogEntity, 'id' | 'fields' | 'legacy'>, catalogId: string): ReferenceAudience {
  const identity = nativeIdentity(entity)
  // Only the vanilla catalog owns these internal record families. System records have no native identity
  // Encounter patches are still technical data, even when players include alternate modes
  if (catalogId === CURRENT_CATALOG.id && (
    identity?.database === 'troop' || identity?.database === 'spark' ||
    entity.id.startsWith('base:system:') || entity.id.startsWith('mechanic:')
  )) return 'technical'
  return identity && identity.mode !== 'base' ? 'alternatives' : 'default'
}

const CATEGORY_FIELDS = new Set(['category', 'categories', 'class category', 'equipment type', 'item type', 'type'])

export function facetStringValues(value: Knowledge<JsonValue>): readonly string[] {
  if (value.state === 'conflicting') return value.claims.flatMap(claim => facetStringValues({ state: 'known', value: claim.value }))
  if (value.state !== 'known') return []
  const values = Array.isArray(value.value) ? value.value : [value.value]
  return values.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())).map(entry => entry.trim())
}

// Older reference links use the exact native display value. Unknown source labels stay distinct
const ELEMENT_LABELS = new Map(Object.entries(NATIVE_GAME_DATA.enums.ElementType ?? {}).map(([code, label]) => [`${label} (code ${code})`, label]))
export function referenceElementLabel(value: string): string {
  return ELEMENT_LABELS.get(value) ?? value
}

export function combineFacetKnowledge(values: readonly Knowledge<JsonValue>[], normalize?: (value: string) => string): QueryValue {
  const labels = (value: Knowledge<JsonValue>) => normalize ? facetStringValues(value).map(normalize) : facetStringValues(value)
  if (values.some(value => value.state === 'conflicting')) return {
    state: 'conflicting',
    claims: values.flatMap(value => value.state === 'conflicting'
      ? value.claims.map(claim => ({ ...claim, value: labels({ state: 'known', value: claim.value }) }))
      : value.state === 'known' ? [{ value: labels(value), sources: value.sources ?? [] }] : []),
  }
  const known = values.flatMap(labels)
  if (known.length) return { state: 'known', value: [...new Set(known)] }
  if (values.length && values.every(value => value.state === 'notApplicable')) return { state: 'notApplicable' }
  return { state: 'unknown', reason: 'The source does not establish this facet' }
}

function fieldEntries(entity: FacetRecord, claims: readonly CatalogClaim[]) {
  return [...Object.entries(entity.fields), ...claims.map(claim => [claim.field, claim.value] as const)]
    .map(([field, value]) => [normalizeImportedFieldName(field), value] as const)
}

export function referenceCategoryKnowledge(entity: FacetRecord, claims: readonly CatalogClaim[] = []): readonly Knowledge<JsonValue>[] {
  const record = nativeSourceRecord(entity) ?? bundledModRecord(entity)
  if (entity.kind === 'item' && record && typeof record.EquipmentType === 'number') {
    const category = equipmentCategory(record.EquipmentType)
    return [{ state: 'known', value: category ? [EQUIPMENT_CATEGORY_KEY, category.key] : [EQUIPMENT_CATEGORY_KEY] }]
  }
  return fieldEntries(entity, claims).filter(([field]) => CATEGORY_FIELDS.has(field)).map(([, value]) => referenceCategoryKeys(value))
}

const EQUIPMENT_ROLES = Object.keys(EQUIPMENT_ROLE_LABELS) as EquipmentRole[]

export function referenceSlotLabel(value: string) {
  return Object.hasOwn(EQUIPMENT_ROLE_LABELS, value) ? EQUIPMENT_ROLE_LABELS[value as EquipmentRole] : value
}

function equipmentSlots(entity: FacetRecord): Knowledge<JsonValue> | undefined {
  const code = (nativeSourceRecord(entity) ?? bundledModRecord(entity))?.EquipmentType
  const type = typeof code === 'number' && Number.isSafeInteger(code) ? EQUIPMENT_TYPES[code] : undefined
  // Slot families describe where gear fits. Actual permissions, dual wield and occupied hands depend on a Build
  if (type) return { state: 'known', value: EQUIPMENT_ROLES.filter(role => equipmentFitsRole(type, role)) }
  return nativeIdentity(entity)?.database === 'item' ? { state: 'notApplicable' } : undefined
}

export function importedCatalogLabel(catalog: CatalogSnapshot): string | undefined {
  // Crystal Edit imports already have a Mod choice. Vanilla and bundled sources are not user imports
  if (catalog.schemaVersion === CRYSTAL_EDIT_CATALOG_SCHEMA || catalog.schemaVersion === MOD_CATALOG_SCHEMA) return undefined
  const identity = parseCatalogSourceId(catalog.id)
  if (identity && identity.origin !== 'imported') return undefined
  const metadata = nativeRecord(catalog.legacy) ? catalog.legacy : undefined
  const name = metadata?.catalog_id ?? metadata?.source_namespace
  if (typeof name === 'string' && name.trim()) return name.trim()
  if (catalog.schemaVersion === 'xlsx-v2') return 'Workbook'
  if (catalog.schemaVersion === '1.1.0') return 'Research data'
  return identity ? 'Imported catalog' : catalog.id
}

export function referenceFieldFacets(entity: FacetRecord, claims: readonly CatalogClaim[] = [], requiredMod?: string, catalog?: CatalogSnapshot): Record<ReferenceFacetKey, QueryValue> {
  const entries = fieldEntries(entity, claims)
  return Object.fromEntries(REFERENCE_FACETS.map(facet => {
    const values = entries.filter(([field]) => (facet.fields as readonly string[]).includes(field)).map(([, value]) => value)
    if (facet.key === 'classes' && entity.kind === 'class' && entity.name) values.push({ state: 'known', value: entity.name })
    if (facet.key === 'slots' && entity.kind === 'item') {
      // An explicit source value, including a conflict or unknown, takes precedence over the type lookup
      const slots = entity.slotKinds ?? (values.length ? undefined : equipmentSlots(entity))
      if (slots) values.push(slots)
    }
    if (facet.key === 'mods') {
      // System records have no native identity. The exact bundled snapshot establishes their origin
      if (requiredMod) values.push({ state: 'known', value: requiredMod })
      else if (!values.length && (nativeIdentity(entity) || (catalog && bundledCatalogForSnapshot(catalog) === CURRENT_CATALOG))) values.push({ state: 'known', value: BASE_GAME_MOD })
    }
    const applicable = !facet.kinds.length || (facet.kinds as readonly CatalogEntityKind[]).includes(entity.kind)
    return [facet.key, values.length || applicable ? combineFacetKnowledge(values, facet.key === 'elements' ? referenceElementLabel : undefined) : { state: 'notApplicable' }]
  })) as Record<ReferenceFacetKey, QueryValue>
}

export const DEFINITION_KIND_GROUPS: readonly { readonly label: string; readonly kinds: readonly CatalogEntityKind[] }[] = [
  { label: 'Equipment & items', kinds: ['item', 'recipe'] },
  { label: 'Classes & skills', kinds: ['class', 'command', 'ability', 'passive', 'innate', 'monsterMagic'] },
  { label: 'World & effects', kinds: ['monster', 'location', 'status', 'other'] },
]

export const DEFINITION_KIND_LABELS: Record<CatalogEntityKind, string> = {
  item: 'Items', recipe: 'Recipes', class: 'Classes', command: 'Commands', ability: 'Abilities', passive: 'Passives', innate: 'Innates', monsterMagic: 'Monster Magic', monster: 'Monsters', location: 'Locations', status: 'Status effects', other: 'Other',
}

export const CATEGORY_GROUPS = ['Weapons', 'Armor & headgear', 'Accessories & shields', 'Items & trades', 'Classes & skills', 'Skill types & effects', 'Status effects', 'World & exploration', 'Enemies & bosses', 'Enemy locations & levels', 'Enemy drops & abilities', 'Mods & reference', 'Other categories'] as const
export type CategoryGroup = typeof CATEGORY_GROUPS[number]

export function referenceCategoryGroup(value: string, kinds: readonly CatalogEntityKind[]): CategoryGroup {
  const equipmentGroup = referenceEquipmentCategoryGroup(value)
  if (equipmentGroup) return equipmentGroup
  const name = referenceCategoryLabel(value).trim().toLocaleLowerCase()
  if (/^(?:weapons?|axes?|books?|bows?|daggers?|katanas?|rapiers?|scythes?|spears?|staves|staff|staffs|swords?|wands?|two-handed staff)$/.test(name)) return 'Weapons'
  if (/^(?:(?:heavy|medium|light) )?(?:armou?r|helmets?|headgear|hats?)$/.test(name)) return 'Armor & headgear'
  if (/^(?:accessor(?:y|ies)|shields?)$/.test(name)) return 'Accessories & shields'
  if (/^(?:mod pack|nintendo switch|catalog metadata)/.test(name)) return 'Mods & reference'
  if (/^(?:monsters found in |level \d+ enemies)/.test(name)) return 'Enemy locations & levels'
  if (/^monsters (?:that |with )/.test(name)) return 'Enemy drops & abilities'
  if (/^(?:abilities that |single |multi-|self only|everything-targeted|stance change|weapon skill)/.test(name)) return 'Skill types & effects'
  if (['buffs', 'debuffs', 'stances', 'status effects'].includes(name)) return 'Status effects'
  if (['crafting', 'consumables', 'key items', 'keys', 'maps', 'seeds', 'tools', 'pouches', 'items'].includes(name)) return 'Items & trades'
  if (kinds.some(kind => ['class', 'command', 'ability', 'passive', 'innate', 'monsterMagic'].includes(kind))) return 'Classes & skills'
  if (kinds.includes('item') || kinds.includes('recipe')) return 'Items & trades'
  if (kinds.includes('monster')) return 'Enemies & bosses'
  if (kinds.includes('status')) return 'Status effects'
  if (kinds.includes('location') || ['exploration', 'fishing', 'gameplay', 'npcs', 'quintar breeding'].includes(name)) return 'World & exploration'
  return 'Other categories'
}
