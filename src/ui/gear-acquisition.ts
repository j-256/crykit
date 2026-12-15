import { nativeItemAcquisition } from '../catalog/acquisition-routes'
import { CURRENT_CATALOG, matchesBundledRecord } from '../catalog/bundled'
import { catalogEntity } from '../domain/entity-identities'
import { gameSetupMode } from '../domain/game-rules'
import { CURRENT_PC_GAME_VERSION, isPCPlatform } from '../domain/gameplay-compatibility'
import { summarizeGear } from '../domain/gear'
import type { GearSources } from '../domain/gear-shopping'
import { nativeCatalogTarget, nativeIdentity } from '../domain/native-game'
import type { CatalogSnapshot, GameSetupRevision, GearItem, LocalData } from '../domain/types'
import { ACQUISITION_MODES } from './acquisition-mode'
import { usesOtherVersion, type GearSource } from './gear-presentation'
import { ownRecordValue } from './model'

type ShopScope =
  | { readonly mode: typeof ACQUISITION_MODES[number]; readonly baselineOnly: boolean; readonly reason?: never }
  | { readonly mode?: never; readonly reason: string; readonly baselineOnly?: never }

export function gearAcquisitionScope(setups: readonly (GameSetupRevision | undefined)[]): ShopScope {
  const modes = new Set<string | undefined>(setups.map(gameSetupMode))
  const mode = ACQUISITION_MODES.find(option => modes.size === 1 && modes.has(option.value))
  if (!mode) return { reason: 'The list needs a single known game mode to show shop estimates.' }
  let baselineOnly = false
  for (const setup of setups) {
    if (!setup || setup.publicSourceContext || setup.gameVersion.state !== 'known' || setup.gameVersion.value !== CURRENT_PC_GAME_VERSION
      || setup.platform.state !== 'unknown' && (setup.platform.state !== 'known' || !isPCPlatform(setup.platform.value))) {
      return { reason: `Shop estimates cover PC ${CURRENT_PC_GAME_VERSION}. Check the item sources for this Game Setup.` }
    }
    if (setup.mods.state === 'conflicting' || setup.mods.state === 'known' && setup.mods.value.length
      || setup.modComposition?.layers.some(layer => layer.enabled)) {
      return { reason: 'Shop estimates are unavailable for modified or conflicting Game Setups.' }
    }
    // Starter setups leave platform and mod usage open. Name the reference baseline
    // explicitly without filling in those observations for the player
    baselineOnly ||= setup.platform.state === 'unknown' || setup.mods.state === 'unknown'
  }
  return { mode, baselineOnly }
}

export function shoppingScope(localData: LocalData, source: GearSource, items: readonly GearItem[]) {
  if (source.kind === 'party') return gearAcquisitionScope([ownRecordValue(localData.gameSetups, source.scenario.gameSetupRevisionId)])
  // Legacy Teams can mix setups. Only checkpoints that need a missing item
  // contribute to this estimate, including every member sharing that stock
  const members = new Set(items.filter(item => summarizeGear([item]).missing > 0).flatMap(item => item.copies.map(copy => copy.memberId)))
  return gearAcquisitionScope([...members].map(id => {
    const slot = source.slots[Number(id)]
    const revision = slot ? ownRecordValue(localData.buildRevisions, slot) : undefined
    return revision && ownRecordValue(localData.gameSetups, revision.gameSetupRevisionId)
  }))
}

export function gearSources(catalogs: readonly CatalogSnapshot[], item: GearItem, scope: ShopScope): GearSources {
  if (!scope.mode) return { routes: [] }
  const { ref } = item
  if (usesOtherVersion(item, ref)) return { routes: [], reason: 'Several saved versions share this count. Check their sources separately.' }
  if (ref.kind !== 'catalog') return { routes: [], reason: 'Check this personal item in Reference.' }
  const catalog = catalogs.find(entry => entry.id === ref.catalogId && entry.revisionId === ref.catalogRevisionId)
  const entity = catalog && catalogEntity(catalog, ref.entityId)
  const identity = entity && nativeIdentity(entity)
  if (!catalog || !entity || !matchesBundledRecord(catalog, entity) || !identity || identity.database !== 'equipment') {
    return { routes: [], reason: 'No verified base game sources for this version of the item.' }
  }
  // The same numeric ID can represent a different item in another mode. Check
  // the exact pin first, then use the immutable bundle for all related records
  const target = nativeCatalogTarget(CURRENT_CATALOG, 'equipment', identity.databaseId, scope.mode.native)
  if (target?.id !== entity.id) return { routes: [], reason: 'This mode uses a different definition. Check the item in Reference.' }
  const version = target.fields['Game version']
  if (version?.state !== 'known' || version.value !== CURRENT_PC_GAME_VERSION) return { routes: [], reason: 'Source version unavailable.' }
  const result = nativeItemAcquisition(CURRENT_CATALOG, target, scope.mode.native)
  if (!result.worldMatched || !result.routes.length) return { routes: [], reason: 'No verified route here. Check the item in Reference for other leads.' }
  return { routes: result.routes }
}
