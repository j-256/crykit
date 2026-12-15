import { useLayoutEffect, useRef } from 'react'
import { CURRENT_PC_GAME_VERSION } from '../domain/gameplay-compatibility'
import { FIND_ELSEWHERE, planGearPurchases, type GearOrder, type ShopChoice, type ShopChoices, type ShoppingItem } from '../domain/gear-shopping'
import type { AcquisitionRoute } from '../domain/item-acquisition'
import { coinAmounts } from '../domain/money'
import type { GearItem } from '../domain/types'
import { GearIdentity, type GearActions } from './GearIdentity'
import { gearSources, shoppingScope } from './gear-acquisition'
import { copyLabel, gearItemDetails, gearMemberLabel, type GearSource } from './gear-presentation'
import { Icon } from './icons'
import { StockButton } from './ItemStock'
import { Money } from './MoneyText'
import { baseMarkerRoute } from './navigation/map'
import { NavigationLink } from './NavigationLink'
import { Select } from './Select'
import './gear-finder.css'

interface Props extends GearActions {
  readonly source: GearSource
  readonly items: readonly GearItem[]
  readonly choices: ShopChoices
  readonly onChoose: (choices: ShopChoices) => void
}

type Links = Pick<GearActions, 'returnTo' | 'onReference'>

function MapLink({ id, label, text, link, returnTo, onReference }: Links & {
  id: number; label: string; text: string; link: string
}) {
  return <NavigationLink className="acquisition-map-link" aria-label={`Show ${label} on World Map`} data-gear-return={returnTo === link || undefined}
    route={baseMarkerRoute(id)} onNavigate={route => onReference(route, link)}><Icon name="compass"/>{text}</NavigationLink>
}

function routeLabel(route: AcquisitionRoute) {
  switch (route.kind) {
    case 'shop': return 'Shop'
    case 'craft': return 'Craft'
    case 'reward': return route.costs.length ? 'Trade' : route.price ? 'Paid reward' : 'Reward'
    case 'chest': return 'Chest'
    case 'drop': return 'Drop'
    case 'steal': return 'Steal'
    case 'start': return 'Starting inventory'
    case 'recovery': return 'Lost & Found'
  }
}

function OtherSources({ entry, ...links }: Links & { entry: ShoppingItem }) {
  const other = entry.routes.filter(route => route.kind !== 'shop' || !entry.offers.some(offer => offer === route))
  if (entry.reason) return <p>{entry.reason}</p>
  if (!other.length) return null
  return <ul className="gear-leads">{other.map((route, index) => {
    const chest = route.chestEntityId
    const name = route.station ?? (route.kind === 'chest' ? undefined : route.label)
    const caption = [routeLabel(route), name, route.location].filter(Boolean).join(' · ')
    return <li key={index}>
      {chest === undefined ? caption : <MapLink {...links} id={chest} link={`chest:${entry.key}:${index}`}
        label={route.location ? `chest in ${route.location}` : 'chest'} text={caption}/>}
      {(route.conditions.length > 0 || route.requirements.length > 0) && ' · Conditions apply'}
    </li>
  })}</ul>
}

function offerLabel(offer: GearOrder['offer']) {
  const coins = coinAmounts(offer.price).map(({ amount, coin }) => `${amount} ${coin}`).join(', ')
  return [offer.location, offer.label, coins, offer.conditions.length || offer.requirements.length ? 'Conditions apply' : undefined].filter(Boolean).join(' · ')
}

function ShoppingRow({ entry, choose, mode, memberName, ...actions }: GearActions & {
  entry: ShoppingItem | GearOrder; mode?: string
  choose: (key: string, choice: ShopChoice) => void
  memberName: ReturnType<typeof gearMemberLabel>
}) {
  const { item, count, offers, key } = entry
  const order = 'offer' in entry ? entry : undefined
  const details = gearItemDetails(actions.localData, actions.catalogs, item, memberName)
  const { editable } = details
  const name = editable?.entity?.name ?? 'Item unavailable'
  const conditions = order?.offer.conditions ?? []
  return <li className="gear-order">
    <GearIdentity {...actions} details={details} mode={entry.routes.length ? mode : undefined}/>
    <div className="gear-price">
      <strong>{count} missing</strong>
      {order && <span>{count > 1 && <>{count} × <Money copper={order.offer.price}/> = </>}<Money copper={order.cost}/></span>}
    </div>
    {offers.length > 0 && <Select aria-label={`Source for ${name}`} data-shop-key={key} value={order?.offer.shopEntityId ?? FIND_ELSEWHERE}
      title={order && offerLabel(order.offer)}
      onChange={event => choose(key, event.target.value === FIND_ELSEWHERE ? FIND_ELSEWHERE : Number(event.target.value))}>
      {offers.map(offer => <option key={offer.shopEntityId} value={offer.shopEntityId} data-menu-label={offerLabel(offer)}>
        {offers.length > 1 || !order ? offer.location ?? offer.label : 'Buy here'}
      </option>)}
      <option value={FIND_ELSEWHERE}>Find elsewhere</option>
    </Select>}
    {editable?.entity && <StockButton item={editable.ref} name={name} editing disabled={actions.disabled} onOpen={actions.onStock}/>}
    <div className="gear-order__notes">
      {conditions.length > 0 && <strong>{conditions.join(' · ')}</strong>}
      {order && !conditions.length && order.offer.requirements.map((requirement, i) => <strong key={i}>Requires {requirement.count} × {requirement.name}</strong>)}
      <OtherSources entry={entry} returnTo={actions.returnTo} onReference={actions.onReference}/>
    </div>
  </li>
}

function Price({ cost }: { cost?: number }) {
  return cost === undefined ? <span>Cost unavailable</span> : <Money copper={cost} showCopperEquivalent/>
}

export function GearFinder({ items, choices, onChoose, source, ...actions }: Props) {
  const scope = shoppingScope(actions.localData, source, items)
  const plan = planGearPurchases(items, item => gearSources(actions.catalogs, item, scope), choices)
  const memberName = gearMemberLabel(actions.localData, source)
  const list = useRef<HTMLElement>(null)
  const moved = useRef<string | undefined>(undefined)
  const choose = (key: string, choice: ShopChoice) => {
    moved.current = key
    onChoose({ ...choices, [key]: choice })
  }
  useLayoutEffect(() => {
    // Changing source can move the item to another shop and remount the picker
    if (!moved.current || !list.current) return
    const controls = list.current.querySelectorAll<HTMLSelectElement>('[data-shop-key]')
    Array.from(controls).find(control => control.dataset.shopKey === moved.current)?.focus()
    moved.current = undefined
  }, [choices])
  const row = { ...actions, choose, mode: scope.mode?.value, memberName }
  return <section aria-label="Find missing gear" className="gear-finder" ref={list}>
    <div className="gear-finder__summary">
      <div role="status">
        {plan.copies > 0 ? <>
          <strong>Shop estimate <Price cost={plan.cost}/></strong>
          <span>{copyLabel(plan.copies)} at {plan.shops.length} {plan.shops.length === 1 ? 'shop' : 'shops'}</span>
        </> : <strong>No purchases estimated</strong>}
      </div>
      {scope.mode ? <p>Base game · PC {CURRENT_PC_GAME_VERSION} · {scope.mode.label}. {scope.baselineOnly && 'Platform or mods unconfirmed. '}Check access in game. Open an item for details.</p> : <p>{scope.reason}</p>}
    </div>
    {plan.shops.map(shop => {
      const { label, location } = shop.orders[0]!.offer
      const stop = [label, location].filter(Boolean).join(' in ')
      return <section key={shop.id} aria-label={stop}>
        <div className="gear-shop">
          <h4>{label}</h4>
          <MapLink {...actions} id={shop.id} label={stop} text={location ?? 'World Map'} link={`shop:${shop.id}`}/>
          <Price cost={shop.cost}/>
        </div>
        <ul>{shop.orders.map(order => <ShoppingRow {...row} key={order.key} entry={order}/>)}</ul>
      </section>
    })}
    {plan.elsewhere.length > 0 && <section aria-label="Outside the shop estimate">
      <div className="gear-shop"><h4>Outside the shop estimate</h4></div>
      <ul>{plan.elsewhere.map(entry => <ShoppingRow {...row} key={entry.key} entry={entry}/>)}</ul>
    </section>}
  </section>
}
