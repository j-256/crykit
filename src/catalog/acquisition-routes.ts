import worldJson from './world-acquisition-v1.json' with { type: 'json' }
import conditionJson from './acquisition-condition-facts.json' with { type: 'json' }
import routeFactJson from './acquisition-route-facts.json' with { type: 'json' }
import { bundledCatalogForSnapshot, matchesBundledRecord } from './bundled'
import { matchesRouteSource, type NpcTrade } from './acquisition-guidance'
import { sameValue } from '../domain/definition-values'
import { itemAcquisition, type AcquisitionConditionFacts, type AcquisitionRoute, type ItemAcquisition, type WorldAcquisitionSnapshot } from '../domain/item-acquisition'
import { nativeCatalogTarget, nativeIdentity, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'

const WORLD = worldJson as WorldAcquisitionSnapshot
const CONDITIONS = conditionJson as AcquisitionConditionFacts
const NATIVE_SCOPE_FIELDS = ['Game platform', 'Game version', 'Mode data', 'Native source record'] as const
const REVIEWED_PRICES = routeFactJson.prices as unknown as readonly { readonly entityId: string; readonly expectedRoute: AcquisitionRoute; readonly price: number; readonly evidence: readonly string[] }[]
const ROUTE_SOURCE_MATCHES = matchesRouteSource(WORLD)

function reviewedNativeEntity(catalog: CatalogSnapshot, entity: CatalogEntity): boolean {
  const snapshot = bundledCatalogForSnapshot(catalog)
  const baseline = snapshot?.entities[entity.id]
  return Boolean(snapshot && baseline && entity.kind === baseline.kind && sameValue(entity.sources, baseline.sources) && sameValue(nativeIdentity(baseline), nativeIdentity(entity)) && sameValue(nativeSourceRecord(baseline), nativeSourceRecord(entity)) && NATIVE_SCOPE_FIELDS.every(field => sameValue(entity.fields[field], baseline.fields[field])))
}

export function nativeItemAcquisition(catalog: CatalogSnapshot, entity: CatalogEntity, mode = nativeIdentity(entity)?.mode ?? 'base'): ItemAcquisition {
  const acquisition = itemAcquisition(catalog, entity, WORLD, mode, CONDITIONS)
  if (mode !== 'base' || !acquisition.worldMatched || !ROUTE_SOURCE_MATCHES || !reviewedNativeEntity(catalog, entity)) return acquisition
  const routes = acquisition.routes.map(route => {
    const fact = REVIEWED_PRICES.find(entry => entry.entityId === entity.id && sameValue(entry.expectedRoute, route))
    return fact ? { ...route, price: fact.price, evidence: `${route.evidence}; ${fact.evidence.join('; ')}` } : route
  })
  return { ...acquisition, routes }
}

export function tradeForMode(catalog: CatalogSnapshot, trade: NpcTrade, mode: string, routes?: readonly AcquisitionRoute[]): NpcTrade | undefined {
  if (mode === 'base') return trade
  const original = nativeIdentity(trade.result)
  const ref = trade.offers[0].ref
  if (!original || (original.database !== 'equipment' && original.database !== 'item') || !ref) return undefined
  const result = nativeCatalogTarget(catalog, original.database, original.databaseId, mode)
  if (!result || !matchesBundledRecord(catalog, result)) return undefined
  // Equipment can have a mode override even when the shop record and its quantities are unchanged
  const [first, ...rest] = (routes ?? nativeItemAcquisition(catalog, result, mode).routes).filter(route =>
    route.kind === 'craft' && route.station && route.ref?.entityId === ref.entityId)
  if (!first || first.ingredients.length !== trade.offers[0].ingredients.length || first.ingredients.some(input => {
    const target = input.ref && catalog.entities[input.ref.entityId]
    return !target || !matchesBundledRecord(catalog, target)
  })) return undefined
  return { result, offers: [first, ...rest] }
}
