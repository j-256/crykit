import { definitionModAvailability } from '../catalog/mods'
import { entityDefinitionKey } from '../domain/core'
import type { CatalogSnapshot, LocalData, SlotId } from '../domain/types'
import { ACQUISITION_MODE_QUERY } from './acquisition-mode'
import { DefinitionArtwork } from './GameIcon'
import type { gearItemDetails } from './gear-presentation'
import { StockButton } from './ItemStock'
import type { AppRoute } from './navigation'
import { NavigationLink } from './NavigationLink'
import { routeForSearchTarget } from './search-navigation'

export interface GearActions {
  readonly localData: LocalData
  readonly catalogs: readonly CatalogSnapshot[]
  readonly disabled?: boolean
  readonly onShowDraftSlot?: (memberId: string, slotId: SlotId) => void
  readonly returnTo?: string
  readonly onStock: () => void
  readonly onReference: (route: AppRoute, link: string) => void
}

export function GearIdentity({ localData, catalogs, disabled, returnTo, onStock, onReference, onShowDraftSlot, details, mode }: GearActions & {
  readonly details: ReturnType<typeof gearItemDetails>
  readonly mode?: string
}) {
  const { sources, chooseSource } = details
  return <div className="gear-row__identity">
    {sources.map(({ ref, entity, uses }, index) => {
      const key = entityDefinitionKey(ref)
      const route = routeForSearchTarget({ kind: 'definition', ref })
      const { requiredMod } = definitionModAvailability(localData, ref, undefined, catalogs)
      const label = (entity?.kind === 'item' ? entity.name : 'Item unavailable') + (sources.length > 1 ? ` · Source ${index + 1}` : '')
      return <div className="gear-source" key={key}>
        <DefinitionArtwork localData={localData} catalogs={catalogs} value={ref}/>
        <div>
          {entity?.kind === 'item' && !onShowDraftSlot ? <NavigationLink data-gear-return={returnTo === key || undefined} route={mode ? { ...route, query: { [ACQUISITION_MODE_QUERY]: [mode] } } : route}
            onNavigate={route => onReference(route, key)}>{label}</NavigationLink>
            : <strong>{label}</strong>}
          {requiredMod && <span className="gear-source__mod">{requiredMod}</span>}
          <div className="gear-source__uses">{uses.map((use, i) => onShowDraftSlot
            ? <button key={i} type="button" disabled={disabled} onClick={() => onShowDraftSlot(use.memberId, use.slotId)}>Go to {use.label}</button>
            : <span key={i}>{use.label}</span>)}</div>
          {!onShowDraftSlot && chooseSource && entity?.kind === 'item' && <StockButton item={ref} name={label} editing={false} disabled={disabled} onOpen={onStock}/>}
        </div>
      </div>
    })}
  </div>
}
