import { DomainError, entityDefinitionKey, selectedPlaythrough } from './core'
import { resolveDefinition, sameLogicalEntity } from './definitions'
import { observeInventory, type ObserveInventoryInput } from './inventory'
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

export function recordItemStock(localData: LocalData, catalogs: readonly CatalogSnapshot[], target: StockTarget, values: StockFields): LocalData {
  // Recheck after queued writes. An absent position at form open is a create intent, never permission to replace a later observation
  const current = stockTarget(localData, catalogs, target.ref)
  const position = current?.position
  if (!current || current.playthroughId !== target.playthroughId || position?.id !== target.position?.id ||
      position?.revision !== target.position?.revision || (position && target.position && entityDefinitionKey(position.ref) !== entityDefinitionKey(target.position.ref))) {
    throw new DomainError('REVISION_CONFLICT', 'The Playthrough, item or stock changed. Reopen the observation to review the latest record.')
  }
  // An older checkpoint can refer to the same item as a newer observation. Keep the observation's pin, label and provenance
  return observeInventory(localData, {
    playthroughId: current.playthroughId,
    positionId: position?.id,
    ref: position?.ref ?? target.ref,
    possession: values.possession,
    quantity: values.quantity,
    favorite: values.favorite,
    wishlist: values.wishlist,
    protectedQuantity: values.protectedQuantity,
    observedAt: values.observedAt,
    note: values.note,
    expectedRevision: localData.revision,
  })
}
