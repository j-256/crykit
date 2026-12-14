import { Select } from './Select'
import { referenceGuidance, type ReferenceGuidanceRecord } from '../catalog/reference-guidance'
import { GuidanceText } from './ReferenceGuidance'
import { useMemo, type ReactNode } from 'react'
import { nativeClassSealReward, nativeEquipmentLoan, nativeNpcTrade, NPC_TRADE_LABEL, type NpcTrade } from '../catalog/acquisition-guidance'
import { nativeItemAcquisition, tradeForMode } from '../catalog/acquisition-routes'
import { nativeGardening } from '../catalog/native-gardening'
import { type AcquisitionKind, type AcquisitionMaterial, type AcquisitionRoute } from '../domain/item-acquisition'
import { nativeIdentity } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot, EntityRef } from '../domain/types'
import { DefinitionLink, NavigationLink } from './NavigationLink'
import { useNavigation } from './navigation'
import { Icon } from './icons'
import { Money } from './MoneyText'
import { acquisitionMode, ACQUISITION_MODES as MODES, ACQUISITION_MODE_QUERY as MODE_QUERY } from './acquisition-mode'

const GROUPS: readonly { readonly kind: AcquisitionKind | 'trade'; readonly title: string }[] = Object.freeze([
  { kind: 'shop', title: 'Buy' }, { kind: 'chest', title: 'Find in a chest' }, { kind: 'drop', title: 'Monster drops' }, { kind: 'steal', title: 'Steal' }, { kind: 'craft', title: 'Craft' }, { kind: 'trade', title: 'Item trades' }, { kind: 'reward', title: 'Rewards' }, { kind: 'start', title: 'Starting inventory' }, { kind: 'recovery', title: 'Lost & Found recovery' },
])

// Dialogue grants can take payment even when they bypass the shop menu
function acquisitionGroup(route: AcquisitionRoute) {
  if (route.kind !== 'reward') return route.kind
  if (route.costs.length) return 'trade'
  return route.price !== undefined && route.price > 0 ? 'shop' : 'reward'
}

function AcquisitionLink({ definitionRef, onOpenDefinition, children }: { definitionRef: EntityRef; onOpenDefinition: (ref: EntityRef) => void; children: ReactNode }) {
  return <DefinitionLink preserveQuery definitionRef={definitionRef} onOpenDefinition={onOpenDefinition}>{children}</DefinitionLink>
}

function Materials({ items, onOpenDefinition }: { items: readonly AcquisitionMaterial[]; onOpenDefinition: (ref: EntityRef) => void }) {
  return <ul className="acquisition-materials">{items.map((item, index) => <li key={index}><span>{item.count} × </span>{item.ref ? <AcquisitionLink definitionRef={item.ref} onOpenDefinition={onOpenDefinition}>{item.name}</AcquisitionLink> : item.name}</li>)}</ul>
}

function Coordinates({ coord }: Pick<AcquisitionRoute, 'coord'>) {
  return coord && <details className="acquisition-coordinates"><summary>Coordinates</summary><p>X {coord.X} · Y {coord.Y} · Z {coord.Z}</p></details>
}

function AcquisitionLocation({ markerId, name, location, chest = false }: { markerId?: number; name: string; location?: string; chest?: boolean }) {
  const navigation = useNavigation()
  if (markerId === undefined) return location && <span className="acquisition-location">{location}</span>
  const label = `Show ${chest ? 'chest' : name}${location ? ` in ${location}` : ''} on World Map`
  return <NavigationLink className="acquisition-map-link" aria-label={label} route={{ page: { page: 'map' }, overlays: [], query: { marker: [`base:entity:${markerId}`] } }} onNavigate={navigation.navigate}><Icon name="compass"/>{chest ? 'Show chest on map' : location ?? 'World Map'}</NavigationLink>
}

function TradeTerms({ trade, resultRef, onOpenDefinition }: { trade: NpcTrade; resultRef?: EntityRef; onOpenDefinition: (ref: EntityRef) => void }) {
  const [first] = trade.offers
  const samePrice = trade.offers.every(offer => offer.price === first.price)
  const price = (offer: AcquisitionRoute) => offer.price === undefined ? 'Price unknown' : offer.price > 0 ? <Money copper={offer.price}/> : 'No coin cost'
  return <dl className="trade-terms">
    {resultRef && <div><dt>You get</dt><dd><AcquisitionLink definitionRef={resultRef} onOpenDefinition={onOpenDefinition}>{trade.result.name}</AcquisitionLink></dd></div>}
    <div><dt>You give</dt><dd><Materials items={first.ingredients} onOpenDefinition={onOpenDefinition}/>{samePrice && price(first)}</dd></div>
    <div><dt>Where</dt><dd>{trade.offers.map(offer => <div className="trade-location" key={offer.evidence}>
      <div className="acquisition-route__title"><strong>{offer.station}</strong><AcquisitionLocation markerId={offer.shopEntityId} name={offer.station ?? offer.label} location={offer.location}/>{!samePrice && price(offer)}</div>
      {offer.requirements.length > 0 && <div><p className="acquisition-caption">Also required</p><Materials items={offer.requirements} onOpenDefinition={onOpenDefinition}/></div>}
      {offer.conditions.map(condition => <p className="acquisition-note" key={condition}>{condition}</p>)}
      <Coordinates coord={offer.coord}/>
    </div>)}</dd></div>
  </dl>
}

function GameMode({ mode }: { mode: ReturnType<typeof acquisitionMode> }) {
  const navigation = useNavigation()
  return <label className="acquisition-mode"><span>Game mode</span><Select onChange={event => navigation.navigate({ ...navigation.route, query: { ...navigation.route.query, [MODE_QUERY]: [event.target.value] } }, { replace: true })} value={mode?.value ?? ''}>{!mode && <option value="">Choose game mode</option>}{MODES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</Select></label>
}

export function NpcTradeDetails({ catalog, trade, onOpenDefinition }: { catalog: CatalogSnapshot; trade: NpcTrade; onOpenDefinition: (ref: EntityRef) => void }) {
  const navigation = useNavigation()
  const mode = acquisitionMode(trade.result, navigation.route.query[MODE_QUERY]?.[0])
  const active = useMemo(() => mode && tradeForMode(catalog, trade, mode.native), [catalog, trade, mode])
  return <section aria-label="Trade details" className="panel item-acquisition">
    <div className="panel__header"><h3>Trade details</h3><GameMode mode={mode}/></div>
    <div className="panel__body stack">
      {active ? <>
        <TradeTerms trade={active} resultRef={{ kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: active.result.id }} onOpenDefinition={onOpenDefinition}/>
        <p>Choose <strong>Craft</strong> at the shop.</p>
      </> : <p>Trade details are unavailable for this game mode.</p>}
    </div>
  </section>
}

function Route({ route, directions, onOpenDefinition }: { route: AcquisitionRoute; directions: readonly ReferenceGuidanceRecord[]; onOpenDefinition: (ref: EntityRef) => void }) {
  const shop = acquisitionGroup(route) === 'shop'
  const chest = route.chestEntityId !== undefined
  const markerId = route.chestEntityId ?? route.shopEntityId
  return <li className="acquisition-route">
    <div className="acquisition-route__title">
      {route.ref ? <AcquisitionLink definitionRef={route.ref} onOpenDefinition={onOpenDefinition}>{route.label}</AcquisitionLink> : <strong>{chest ? route.location ?? route.label : route.label}</strong>}
      {route.station && <span>at {route.station}</span>}
      <AcquisitionLocation markerId={markerId} name={route.station ?? route.label} location={route.location} chest={chest}/>
      {shop && route.price !== undefined && <Money copper={route.price}/>}
    </div>
    {directions.map(record => <div className="acquisition-shop-directions" key={record.text}><GuidanceText record={record}/></div>)}
    <div className="acquisition-route__facts">{!shop && route.price !== undefined && <span>Price: <Money copper={route.price}/></span>}{route.quantity !== undefined && <span>Quantity: {route.quantity}</span>}{route.chance !== undefined && <span>{route.kind === 'steal' ? 'Availability' : 'Base drop chance'}: {route.chance}%</span>}{route.success !== undefined && <span>Steal success per attempt: {route.success}%</span>}</div>
    <Coordinates coord={route.coord}/>
    {route.ingredients.length > 0 && <div><p className="acquisition-caption">Ingredients</p><Materials items={route.ingredients} onOpenDefinition={onOpenDefinition}/></div>}
    {route.costs.length > 0 && <div><p className="acquisition-caption">You give</p><Materials items={route.costs} onOpenDefinition={onOpenDefinition}/></div>}
    {route.requirements.length > 0 && <div><p className="acquisition-caption">Required items</p><Materials items={route.requirements} onOpenDefinition={onOpenDefinition}/></div>}
    {route.conditions.length > 0 && <ul className="acquisition-conditions">{route.conditions.map(condition => <li key={condition}>{condition}</li>)}</ul>}
    {route.kind === 'recovery' && <p className="acquisition-note">Recovery stock may depend on earlier acquisitions or your save state.</p>}
  </li>
}

export function ItemAcquisition({ catalog, entity, onOpenDefinition }: { catalog: CatalogSnapshot; entity: CatalogEntity; onOpenDefinition: (ref: EntityRef) => void }) {
  const identity = nativeIdentity(entity)
  const navigation = useNavigation()
  const requestedMode = navigation.route.query[MODE_QUERY]?.[0]
  const mode = acquisitionMode(entity, requestedMode)
  const nativeMode = mode?.native ?? 'unresolved'
  const result = useMemo(() => nativeItemAcquisition(catalog, entity, nativeMode), [catalog, entity, nativeMode])
  const gardening = useMemo(() => nativeMode === 'base' ? nativeGardening(catalog, entity) : undefined, [catalog, entity, nativeMode])
  const directions = nativeMode === identity?.mode ? referenceGuidance(catalog, entity, 'directions') : []
  // Only purchase rows render a shop excerpt. Sharing a marker with a trade
  // must not move the purchase directions to that trade or hide their source
  const shopFor = (record: ReferenceGuidanceRecord) => record.shopEntityId === undefined ? undefined : result.routes.find(route => route.kind === 'shop' && route.shopEntityId === record.shopEntityId)
  const generalDirections = directions.filter(record => !shopFor(record))
  const loan = nativeEquipmentLoan(catalog, entity)
  const guidance = generalDirections.map(record => <GuidanceText key={record.text} record={record}/>)
  if (entity.kind !== 'item') return null
  return <section aria-label="How to obtain" className="panel item-acquisition">
    <div className="panel__header"><h3>How to obtain</h3>{identity && <GameMode mode={mode}/>}</div>
    <div className="panel__body stack">
      {result.routes.length === 0 && directions.length === 0 && <p>No source here says how to obtain this item. It may still be obtainable.</p>}
      {GROUPS.map(group => {
        const routes = result.routes.filter(route => acquisitionGroup(route) === group.kind)
        const [first] = routes
        if (!first) return null
        if (group.kind === 'craft' && first.ref && routes.every(route => route.station && route.ref?.entityId === first.ref?.entityId)) {
          const record = catalog.entities[first.ref.entityId]
          const trade = record && nativeNpcTrade(catalog, record)
          const active = trade && tradeForMode(catalog, trade, nativeMode, routes)
          if (active) return <div className="acquisition-group" key={group.kind}>
            <h4>{NPC_TRADE_LABEL}</h4>
            <TradeTerms trade={active} onOpenDefinition={onOpenDefinition}/>
            <AcquisitionLink definitionRef={first.ref} onOpenDefinition={onOpenDefinition}>View trade details</AcquisitionLink>
          </div>
        }
        if (group.kind === 'reward' && routes.length === 1) {
          const link = (target: CatalogEntity) => <AcquisitionLink definitionRef={{ kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: target.id }} onOpenDefinition={onOpenDefinition}>{target.name}</AcquisitionLink>
          const seal = nativeClassSealReward(catalog, entity)
          if (seal || loan) return <div className="acquisition-group" key={group.kind}>
            <h4>{seal ? 'Class mastery reward' : 'Equipment loan'}</h4>
            <p className="acquisition-guidance">{seal && <>Once a party member has mastered {link(seal.job)}, speak to <strong>{seal.master}</strong>{seal.location && <> in <AcquisitionLocation markerId={seal.npcId} name={seal.master} location={seal.location}/></>}.</>}{loan && <>Borrow one piece at a time from <strong>{loan.lender}</strong>{loan.location && <> in <AcquisitionLocation markerId={loan.npcId} name={loan.lender} location={loan.location}/></>}. Return it there to borrow {link(loan.alternative)}.</>}</p>
            <Coordinates coord={first.coord}/>
          </div>
        }
        return <div className="acquisition-group" key={group.kind}><h4>{group.title}</h4><ul className="acquisition-routes">{routes.map((route, index) => <Route key={`${route.evidence}:${index}`} route={route} directions={directions.filter(record => shopFor(record) === route)} onOpenDefinition={onOpenDefinition}/>)}</ul></div>
      })}
      {generalDirections.length > 0 && (loan
        ? <details className="acquisition-coordinates"><summary>Wiki directions</summary>{guidance}</details>
        : <div className="acquisition-group"><h4>Directions</h4>{guidance}</div>)}
      {gardening && <div className="acquisition-group"><h4>Growing this seed</h4><p>Sprouts after {gardening.minutes} {gardening.minutes === 1 ? 'minute' : 'minutes'} of play time. {gardening.wateringReductionMinutes > 0 ? `Watering once moves the sprout time earlier by ${gardening.wateringReductionMinutes} minutes.` : 'Watering does not shorten this seed\'s growth time.'}</p><p>Harvesting starts a battle with {gardening.encounters.map((encounter, index) => <span key={encounter.ref.entityId}>{index > 0 && ', '}<AcquisitionLink definitionRef={encounter.ref} onOpenDefinition={onOpenDefinition}>{encounter.name}</AcquisitionLink></span>)}.</p></div>}
      {result.unresolved.map(note => <p className="acquisition-note" key={note}>{note}</p>)}
    </div>
  </section>
}
