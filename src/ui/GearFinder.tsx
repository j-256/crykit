import { useLayoutEffect, useRef } from 'react'
import { CURRENT_PC_GAME_VERSION } from '../domain/gameplay-compatibility'
import { FIND_ELSEWHERE, planGearPurchases, type GearOrder, type GearShop, type ShopChoice, type ShopChoices, type ShoppingItem } from '../domain/gear-shopping'
import { coinAmounts, coinLabel } from '../domain/money'
import type { GearItem } from '../domain/types'
import { GearChecklist } from './GearChecklist'
import { GearIdentity, type GearActions } from './GearIdentity'
import { Button } from './components'
import { gearSources, shoppingScope } from './gear-acquisition'
import { otherLeads, shopConditions, shopName, shoppingList } from './gear-checklist'
import { copyLabel, gearItemDetails, gearMemberLabel, type GearSource } from './gear-presentation'
import { Icon } from './icons'
import { StockButton } from './ItemStock'
import { Money } from './MoneyText'
import { baseMarkerRoute } from './navigation/map'
import { NavigationLink } from './NavigationLink'
import { Select } from './Select'
import { useStockReturnFocus } from './useStockReturnFocus'
import './gear-finder.css'

interface Props extends GearActions {
  readonly source: GearSource
  readonly items: readonly GearItem[]
  readonly partial: boolean
  readonly choices: ShopChoices
  readonly onChoose: (choices: ShopChoices) => void
  readonly onReview?: (shop: GearShop) => boolean
}

type Links = Pick<GearActions, 'returnTo' | 'onReference'>

function MapLink({ id, label, text, link, returnTo, onReference }: Links & {
  id: number; label: string; text: string; link: string
}) {
  return <NavigationLink className="acquisition-map-link" aria-label={`Show ${label} on World Map`} data-gear-return={returnTo === link || undefined}
    route={baseMarkerRoute(id)} onNavigate={route => onReference(route, link)}><Icon name="compass"/>{text}</NavigationLink>
}

function OtherSources({ entry, ...links }: Links & { entry: ShoppingItem }) {
  if (entry.reason) return <p>{entry.reason}</p>
  const leads = otherLeads(entry)
  if (!leads.length) return null
  return <ul className="gear-leads">{leads.map(({ chest, location, caption, conditional }, index) =>
    <li key={index}>
      {chest === undefined ? caption : <MapLink {...links} id={chest} link={`chest:${entry.key}:${index}`}
        label={location ? `chest in ${location}` : 'chest'} text={caption}/>}
      {conditional && ' · Conditions apply'}
    </li>
  )}</ul>
}

function offerLabel(offer: GearOrder['offer']) {
  const coins = coinLabel(coinAmounts(offer.price))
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
      {order && shopConditions(order.offer).map((condition, i) => <strong key={i}>{condition}</strong>)}
      <OtherSources entry={entry} returnTo={actions.returnTo} onReference={actions.onReference}/>
    </div>
  </li>
}

function Price({ cost }: { cost?: number }) {
  return cost === undefined ? <span>Cost unavailable</span> : <Money copper={cost} showCopperEquivalent/>
}

function ReviewShop({ name, disabled, open }: { name: string; disabled?: boolean; open: () => boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  const restoreFocus = useStockReturnFocus(button)
  return <Button type="button" tone="secondary" ref={button} disabled={disabled} aria-label={`Review purchases at ${name}`}
    onClick={event => {
      event.currentTarget.focus({ preventScroll: true })
      if (open()) restoreFocus()
    }}>Review purchases</Button>
}

export function GearFinder({ items, choices, onChoose, onReview, source, partial, ...actions }: Props) {
  const scope = shoppingScope(actions.localData, source, items)
  const baseline = scope.mode
    ? `Base game · PC ${CURRENT_PC_GAME_VERSION} · ${scope.mode.label}. ${scope.baselineOnly ? 'Platform or mods unconfirmed. ' : ''}Check access in game.`
    : scope.reason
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
      <p>{baseline}{scope.mode && ' Open an item for details.'}</p>
    </div>
    {plan.shops.map(shop => {
      const { label, location } = shop.orders[0]!.offer
      const stop = shopName(shop.orders[0]!.offer)
      return <section key={shop.id} aria-label={stop}>
        <div className="gear-shop">
          <h4>{label}</h4>
          <MapLink {...actions} id={shop.id} label={stop} text={location ?? 'World Map'} link={`shop:${shop.id}`}/>
          <Price cost={shop.cost}/>
          {onReview && <ReviewShop name={stop} disabled={actions.disabled} open={() => onReview(shop)}/>}
        </div>
        <ul>{shop.orders.map(order => <ShoppingRow {...row} key={order.key} entry={order}/>)}</ul>
      </section>
    })}
    {plan.elsewhere.length > 0 && <section aria-label="Outside the shop estimate">
      <div className="gear-shop"><h4>Outside the shop estimate</h4></div>
      <ul>{plan.elsewhere.map(entry => <ShoppingRow {...row} key={entry.key} entry={entry}/>)}</ul>
    </section>}
    <GearChecklist localData={actions.localData} catalogs={actions.catalogs} partial={partial} format={name => shoppingList(plan, name, baseline)}/>
  </section>
}
