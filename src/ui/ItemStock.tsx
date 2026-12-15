import { useEffect, useRef } from 'react'
import { selectedPlaythrough } from '../domain/core'
import { stockTarget } from '../domain/item-stock'
import type { CatalogSnapshot, EntityRef, InventoryPosition, LocalData } from '../domain/types'
import { Button } from './components'
import { Icon } from './icons'
import { quantityLabel } from './model'
import { routeWithOverlay, useNavigation } from './navigation'
import './item-stock.css'

export function StockButton({ item, name, editing, disabled, onOpen }: {
  item: EntityRef
  name: string
  editing: boolean
  disabled?: boolean
  onOpen?: () => void
}) {
  const navigation = useNavigation()
  const invoker = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const open = navigation.route.overlays[0]?.kind === 'stock'
  useEffect(() => {
    // A history change unmounts the dialog before native close can return focus
    if (open || !restoreFocus.current) return
    restoreFocus.current = false
    if (document.activeElement === document.body) invoker.current?.focus({ preventScroll: true })
  }, [open])
  const label = editing ? 'Edit stock' : 'Record stock'
  return <Button aria-label={`${label} for ${name}`} disabled={disabled} icon={editing ? 'edit' : 'plus'}
    ref={invoker} type="button" tone="secondary" onClick={event => {
      event.currentTarget.focus({ preventScroll: true })
      const route = navigation.route
      restoreFocus.current = navigation.navigate(routeWithOverlay(route, route.page.page === 'reference' ? { kind: 'stock' } : { kind: 'stock', ref: item }))
      if (restoreFocus.current) onOpen?.()
    }}>{label}</Button>
}

function currentStock(position: InventoryPosition | undefined) {
  if (!position) return 'No stock recorded'
  if (position.possession === 'notOwned') return 'Not owned'
  if (position.possession === 'unknown') return 'Ownership unknown'
  return position.quantity.kind === 'unknown' ? 'Owned · Count unknown' : `${quantityLabel(position.quantity)} owned`
}

export function ItemStock({ localData, catalogs, item, name }: {
  localData: LocalData
  catalogs: readonly CatalogSnapshot[]
  item: EntityRef
  name: string
}) {
  const navigation = useNavigation()
  const playthrough = selectedPlaythrough(localData)
  const target = stockTarget(localData, catalogs, item)
  if (!playthrough || !target) return null
  const { position } = target
  const draft = !navigation.route.overlays.length && navigation.hasOpenDraft()
  return <section className="item-stock" aria-label="Current inventory">
    <Icon name="chest"/>
    <div className="item-stock__text">
      <strong>{currentStock(position)}</strong>
      <span>{playthrough.label}{position?.observedName && position.observedName !== name && ` · ${position.observedName}`}
        {position?.protectedQuantity ? ` · ${position.protectedQuantity} protected` : ''}
        {position?.wishlist && ' · Wishlist'}{position?.favorite && ' · Favorite'}</span>
      {draft && <span>Finish the open draft to edit inventory.</span>}
    </div>
    <StockButton disabled={draft} item={item} name={name} editing={Boolean(position)}/>
  </section>
}
