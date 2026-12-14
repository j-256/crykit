import worldJson from './world-acquisition-v1.json' with { type: 'json' }
import conditionJson from './acquisition-condition-facts.json' with { type: 'json' }
import routeFactJson from './acquisition-route-facts.json' with { type: 'json' }
import { bundledCatalogForSnapshot, CURRENT_CATALOG } from './bundled'
import { VANILLA_CLASS_SEAL_PAIRS } from './class-seals'
import { sameValue } from '../domain/definition-values'
import { sameCatalogLegacy } from '../interchange/native'
import { itemAcquisition, matchesAcquisitionWorld, npcTradeOffers, type AcquisitionConditionFacts, type AcquisitionRoute, type ItemAcquisition, type WorldAcquisitionSnapshot } from '../domain/item-acquisition'
import { nativeCatalogTarget, nativeIdentity, nativeRelationships, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'

const WORLD = worldJson as WorldAcquisitionSnapshot
const CONDITIONS = conditionJson as AcquisitionConditionFacts
const NATIVE_SCOPE_FIELDS = ['Game platform', 'Game version', 'Mode data', 'Native source record'] as const
const ROUTE_FACTS = routeFactJson as unknown as { readonly source: typeof routeFactJson.source; readonly prices: readonly { readonly entityId: string; readonly expectedRoute: AcquisitionRoute; readonly price: number; readonly evidence: readonly string[] }[] }
const ROUTE_SOURCE_MATCHES = ROUTE_FACTS.source.worldContentDigest === WORLD.contentDigest && ROUTE_FACTS.source.worldSha256 === WORLD.source.world.sha256 && ROUTE_FACTS.source.gameExecutableSha256 === WORLD.source.gameExecutableSha256 && ROUTE_FACTS.source.nativeContentDigest === WORLD.source.nativeContentDigest && ROUTE_FACTS.source.platform === WORLD.source.platform && ROUTE_FACTS.source.gameVersion === WORLD.source.gameVersion
function reviewedNativeEntity(catalog: CatalogSnapshot, entity: CatalogEntity): boolean {
  const snapshot = bundledCatalogForSnapshot(catalog)
  const baseline = snapshot?.entities[entity.id]
  return Boolean(snapshot && baseline && entity.kind === baseline.kind && sameValue(entity.sources, baseline.sources) && sameValue(nativeIdentity(baseline), nativeIdentity(entity)) && sameValue(nativeSourceRecord(baseline), nativeSourceRecord(entity)) && NATIVE_SCOPE_FIELDS.every(field => sameValue(entity.fields[field], baseline.fields[field])))
}

export function nativeItemAcquisition(catalog: CatalogSnapshot, entity: CatalogEntity, mode = nativeIdentity(entity)?.mode ?? 'base'): ItemAcquisition {
  const acquisition = itemAcquisition(catalog, entity, WORLD, mode, CONDITIONS)
  if (mode !== 'base' || !acquisition.worldMatched || !ROUTE_SOURCE_MATCHES || !reviewedNativeEntity(catalog, entity)) return acquisition
  const routes = acquisition.routes.map(route => {
    const fact = ROUTE_FACTS.prices.find(entry => entry.entityId === entity.id && sameValue(entry.expectedRoute, route))
    return fact ? { ...route, price: fact.price, evidence: `${route.evidence}; ${fact.evidence.join('; ')}` } : route
  })
  return { ...acquisition, routes }
}

export const NPC_TRADE_LABEL = 'NPC trade'

export interface NpcTrade {
  readonly result: CatalogEntity
  readonly offers: readonly [AcquisitionRoute, ...AcquisitionRoute[]]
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

function indexNpcTrades() {
  const trades = new Map<string, NpcTrade>()
  for (const offer of npcTradeOffers(CURRENT_CATALOG, WORLD, CONDITIONS)) {
    if (!offer.ref || !offer.ingredients.length || offer.ingredients.some(input => !input.ref || input.count <= 0)) continue
    const record = CURRENT_CATALOG.entities[offer.ref.entityId]
    const ingredients = record && nativeSourceRecord(record)?.Ingredients
    if (!record || !Array.isArray(ingredients) || ingredients.length !== offer.ingredients.length) continue
    // A shop record can be named after the item it consumes. Only the top-level loot
    // relationship identifies what the player receives, even for a same-named input
    const output = nativeRelationships(CURRENT_CATALOG, record).find(link => link.label === '/LootID')
    const result = output?.targetId && CURRENT_CATALOG.entities[output.targetId]
    if (!result || result.kind !== 'item') continue
    const existing = trades.get(record.id)
    trades.set(record.id, { result, offers: existing ? [...existing.offers, offer] : [offer] })
  }
  return trades
}

const sealClasses = new Map(VANILLA_CLASS_SEAL_PAIRS.map(pair => [pair.sealEntityId, pair.classEntityId]))
let trades: ReturnType<typeof indexNpcTrades> | undefined

function matchesBundledRecord(catalog: CatalogSnapshot, entity: CatalogEntity): boolean {
  const baseline = CURRENT_CATALOG.entities[entity.id]
  return Boolean(baseline && catalog.entities[entity.id] === entity && bundledCatalogForSnapshot(catalog) === CURRENT_CATALOG &&
    sameCatalogLegacy(catalog, CURRENT_CATALOG) && (entity === baseline || sameValue(entity, baseline)))
}

export function nativeNpcTrade(catalog: CatalogSnapshot, entity: CatalogEntity): NpcTrade | undefined {
  if (entity.kind !== 'recipe' || !matchesBundledRecord(catalog, entity)) return undefined
  // Cache only the immutable bundled join. An imported snapshot can reuse an ID while changing either side
  trades ??= indexNpcTrades()
  const trade = trades.get(entity.id)
  if (!trade || catalog === CURRENT_CATALOG) return trade
  const targets = [trade.result.id, ...trade.offers[0].ingredients.map(input => input.ref?.entityId)]
  return targets.every(id => {
    const target = id && catalog.entities[id]
    return target && matchesBundledRecord(catalog, target)
  }) ? trade : undefined
}

export function nativeClassSealReward(catalog: CatalogSnapshot, entity: CatalogEntity) {
  const jobId = sealClasses.get(entity.id)
  if (!jobId || !matchesBundledRecord(catalog, entity) || !matchesAcquisitionWorld(catalog, WORLD)) return undefined
  const job = catalog.entities[jobId]
  if (!job || !matchesBundledRecord(catalog, job)) return undefined
  const sealId = nativeIdentity(entity)?.databaseId
  const classId = nativeIdentity(job)?.databaseId
  const reward = WORLD.entries.find(entry => entry.family === 'equipment' && entry.targetID === sealId &&
    entry.kind === 'reward' && !entry.costs?.length && entry.conditions.some(condition =>
      condition.type === 'IsJobMastered' && !condition.negated && condition.data.Number === classId))
  if (!reward) return undefined
  const location = reward.biomeID === undefined ? undefined : nativeCatalogTarget(CURRENT_CATALOG, 'biome', reward.biomeID, 'base')?.name
  return { job, master: reward.label, location, npcId: reward.entityID }
}

export function nativeEquipmentLoan(catalog: CatalogSnapshot, entity: CatalogEntity) {
  if (entity.kind !== 'item' || !ROUTE_SOURCE_MATCHES) return undefined
  const identity = nativeIdentity(entity)
  if (identity?.database !== 'equipment' || identity.mode !== 'base') return undefined
  // The acquisition index captures grants, but only a reviewed return branch proves a loan
  const loan = routeFactJson.loans.find(entry => entry.equipmentID === identity.databaseId)
  if (!loan || !matchesBundledRecord(catalog, entity) || !matchesAcquisitionWorld(catalog, WORLD)) return undefined
  const alternative = nativeCatalogTarget(catalog, 'equipment', loan.alternativeID, 'base')
  const grant = WORLD.entries.find(entry => entry.entityID === loan.npcID && entry.kind === 'reward' &&
    entry.family === 'equipment' && entry.targetID === loan.equipmentID && !entry.costs?.length)
  if (!grant || !alternative || !matchesBundledRecord(catalog, alternative)) return undefined
  const location = grant.biomeID === undefined ? undefined : nativeCatalogTarget(CURRENT_CATALOG, 'biome', grant.biomeID, 'base')?.name
  return { lender: grant.label, location, alternative, npcId: loan.npcID }
}
