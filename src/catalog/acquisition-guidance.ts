import NPC_WORLD from './npc-world'
import conditionJson from './acquisition-condition-facts.json' with { type: 'json' }
import routeFactJson from './acquisition-route-facts.json' with { type: 'json' }
import { CURRENT_CATALOG, matchesBundledRecord } from './bundled'
import { VANILLA_CLASS_SEAL_PAIRS } from './class-seals'
import { matchesAcquisitionWorld, npcTradeOffers, type AcquisitionConditionFacts, type AcquisitionRoute, type WorldAcquisitionSnapshot } from '../domain/item-acquisition'
import { nativeCatalogTarget, nativeIdentity, nativeRelationships, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'

const CONDITIONS = conditionJson as AcquisitionConditionFacts

export function matchesRouteSource(world: WorldAcquisitionSnapshot): boolean {
  const { source } = routeFactJson
  return source.worldContentDigest === world.contentDigest && source.worldSha256 === world.source.world.sha256 && source.gameExecutableSha256 === world.source.gameExecutableSha256 && source.nativeContentDigest === world.source.nativeContentDigest && source.platform === world.source.platform && source.gameVersion === world.source.gameVersion
}

const ROUTE_SOURCE_MATCHES = matchesRouteSource(NPC_WORLD)

export const NPC_TRADE_LABEL = 'NPC trade'

export interface NpcTrade {
  readonly result: CatalogEntity
  readonly offers: readonly [AcquisitionRoute, ...AcquisitionRoute[]]
}

function indexNpcTrades() {
  const trades = new Map<string, NpcTrade>()
  for (const offer of npcTradeOffers(CURRENT_CATALOG, NPC_WORLD, CONDITIONS)) {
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
  if (!jobId || !matchesBundledRecord(catalog, entity) || !matchesAcquisitionWorld(catalog, NPC_WORLD)) return undefined
  const job = catalog.entities[jobId]
  if (!job || !matchesBundledRecord(catalog, job)) return undefined
  const sealId = nativeIdentity(entity)?.databaseId
  const classId = nativeIdentity(job)?.databaseId
  const reward = NPC_WORLD.entries.find(entry => entry.family === 'equipment' && entry.targetID === sealId &&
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
  if (!loan || !matchesBundledRecord(catalog, entity) || !matchesAcquisitionWorld(catalog, NPC_WORLD)) return undefined
  const alternative = nativeCatalogTarget(catalog, 'equipment', loan.alternativeID, 'base')
  const grant = NPC_WORLD.entries.find(entry => entry.entityID === loan.npcID && entry.kind === 'reward' &&
    entry.family === 'equipment' && entry.targetID === loan.equipmentID && !entry.costs?.length)
  if (!grant || !alternative || !matchesBundledRecord(catalog, alternative)) return undefined
  const location = grant.biomeID === undefined ? undefined : nativeCatalogTarget(CURRENT_CATALOG, 'biome', grant.biomeID, 'base')?.name
  return { lender: grant.label, location, alternative, npcId: loan.npcID }
}
