import sourceEntityIds from './bundled-source-entity-ids.json' with { type: 'json' }
import vanillaReceipt from './vanilla-current.json' with { type: 'json' }
import vanillaPacked from './vanilla-current.packed.json' with { type: 'json' }
import { immutablePackedCatalogSnapshot, sameCatalogLegacy } from '../interchange/native'
import { sameValue } from '../domain/definition-values'
import type { CatalogEntity, CatalogSnapshot, EntityId } from '../domain/types'

export const CURRENT_CATALOG = immutablePackedCatalogSnapshot(vanillaPacked)
if (CURRENT_CATALOG.checksum !== vanillaReceipt.checksum) throw new Error('The generated vanilla catalog does not match its checksum receipt')
// Stable immutable membership lets native validation reuse this exact catalog lookup
export const BUNDLED_CATALOGS = Object.freeze([CURRENT_CATALOG])
export const DEFAULT_CATALOG = CURRENT_CATALOG
export const BUNDLED_CATALOG = CURRENT_CATALOG

export function preferredStarterCatalog(catalogs: readonly CatalogSnapshot[]): CatalogSnapshot | undefined {
  // New defaults choose the packaged revision explicitly; saved references resolve their own exact pins
  return catalogs.find(catalog => catalog.id === CURRENT_CATALOG.id && catalog.revisionId === CURRENT_CATALOG.revisionId)
}

export const BUNDLED_SOURCE_ENTITY_IDS: ReadonlyMap<string, EntityId> = new Map(Object.entries(sourceEntityIds) as [string, EntityId][])

export function compileBundledSourceId(sourceId: string): EntityId {
  const id = BUNDLED_SOURCE_ENTITY_IDS.get(sourceId)
  if (!id) throw new Error(`Missing bundled source definition: ${sourceId}`)
  return id
}

export function compileBundledSourceBindings<T>(bindings: Readonly<Record<string, T>>): Readonly<Record<string, T>> {
  return Object.fromEntries(Object.entries(bindings).flatMap(([sourceId, binding]) => BUNDLED_SOURCE_ENTITY_IDS.has(sourceId) ? [[compileBundledSourceId(sourceId), binding]] : []))
}

export function bundledCatalogForSnapshot(catalog: CatalogSnapshot): CatalogSnapshot | undefined {
  return BUNDLED_CATALOGS.find(snapshot => snapshot.id === catalog.id && snapshot.revisionId === catalog.revisionId && snapshot.checksum === catalog.checksum)
}

// Saved copies can match the bundle by value. Reusing a record ID alone cannot qualify an override
export function matchesBundledRecord(catalog: CatalogSnapshot, entity: CatalogEntity): boolean {
  const baseline = CURRENT_CATALOG.entities[entity.id]
  return Boolean(baseline && catalog.entities[entity.id] === entity && bundledCatalogForSnapshot(catalog) === CURRENT_CATALOG &&
    sameCatalogLegacy(catalog, CURRENT_CATALOG) && (entity === baseline || sameValue(entity, baseline)))
}
