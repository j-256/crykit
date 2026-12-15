import { DomainError, entityDefinitionKey, nowTimestamp, requirePlaythrough, selectedPlaythrough, updatePlaythrough } from './core'
import { logicalEntityKey, resolveDefinition, sameLogicalEntity } from './definitions'
import { observeInventory, prepareInventoryObservation, type ObserveInventoryInput } from './inventory'
import type { CatalogSnapshot, EntityRef, InventoryPosition, LocalData, PlaythroughId } from './types'

export interface StockTarget {
  readonly playthroughId: PlaythroughId
  readonly ref: EntityRef
  readonly position?: InventoryPosition
}

export function itemStock(localData: LocalData, ref: EntityRef) {
  const playthrough = selectedPlaythrough(localData)
  return playthrough && Object.values(playthrough.inventory).find(position => sameLogicalEntity(localData, position.ref, ref))
}

export function stockTarget(localData: LocalData, catalogs: readonly CatalogSnapshot[], ref: EntityRef): StockTarget | undefined {
  const playthrough = selectedPlaythrough(localData)
  // A route, display receipt or temporary library preview alone cannot supply a durable item definition
  if (!playthrough || resolveDefinition(localData, catalogs, ref)?.kind !== 'item') return undefined
  return { playthroughId: playthrough.id, ref, position: itemStock(localData, ref) }
}

type StockFields = Pick<ObserveInventoryInput, 'possession' | 'quantity' | 'protectedQuantity' | 'favorite' | 'wishlist' | 'note' | 'observedAt'>

function stockIdentity(localData: LocalData, catalogs: readonly CatalogSnapshot[], target: StockTarget) {
  // Recheck after queued writes. An absent position at form open is a create intent, never permission to replace a later observation
  const current = stockTarget(localData, catalogs, target.ref)
  const position = current?.position
  if (!current || current.playthroughId !== target.playthroughId || position?.id !== target.position?.id ||
      position?.revision !== target.position?.revision || (position && target.position && entityDefinitionKey(position.ref) !== entityDefinitionKey(target.position.ref))) {
    throw new DomainError('REVISION_CONFLICT', 'The Playthrough, item or stock changed. Reopen the observation to review the latest record.')
  }
  // An older checkpoint can refer to the same item as a newer observation. Keep the observation's pin, label and provenance
  return {
    playthroughId: current.playthroughId,
    positionId: position?.id,
    ref: position?.ref ?? target.ref,
    expectedRevision: localData.revision,
  }
}

export function recordItemStock(localData: LocalData, catalogs: readonly CatalogSnapshot[], target: StockTarget, values: StockFields): LocalData {
  return observeInventory(localData, {
    ...stockIdentity(localData, catalogs, target),
    possession: values.possession,
    quantity: values.quantity,
    favorite: values.favorite,
    wishlist: values.wishlist,
    protectedQuantity: values.protectedQuantity,
    observedAt: values.observedAt,
    note: values.note,
  })
}

export interface ItemCount {
  readonly target: StockTarget
  readonly count: number
}

export function recordItemCounts(localData: LocalData, catalogs: readonly CatalogSnapshot[], counts: readonly ItemCount[]): LocalData {
  if (!counts.length) return localData
  const playthrough = requirePlaythrough(localData)
  const now = nowTimestamp()
  const seen = new Set<string>()
  const changes: InventoryPosition[] = []
  for (const { target, count } of counts) {
    const identity = stockIdentity(localData, catalogs, target)
    const key = logicalEntityKey(localData, identity.ref)
    if (seen.has(key)) throw new DomainError('DUPLICATE_REFERENCE', 'Count each inventory item only once.')
    seen.add(key)
    const { current, position } = prepareInventoryObservation(localData, {
      ...identity, possession: count === 0 ? 'notOwned' : 'owned', quantity: { kind: 'exact', value: count }, now,
    })
    // Confirming an equal minimum still adds information. An unchanged exact
    // count must keep its old revision, date and place in history
    if (current?.quantity.kind !== 'exact' || current.quantity.value !== count) changes.push(position)
  }
  if (!changes.length) return localData
  const inventory = { ...playthrough.inventory, ...Object.fromEntries(changes.map(position => [position.id, position])) }
  return updatePlaythrough(localData, playthrough.id, { inventory }, 'inventory.count', changes.map(position => `inventory.${position.id}`), now)
}
