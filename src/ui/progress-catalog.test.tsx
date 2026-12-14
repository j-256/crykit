import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CURRENT_CATALOG } from '../catalog/bundled'
import { VANILLA_CLASS_SEAL_PAIRS } from '../catalog/class-seals'
import type { PackedJson } from '../catalog/packed-json'
import { SUMMONS } from '../catalog/summons'
import { TRAVEL_UNLOCK_GROUPS } from '../catalog/travel-unlock-groups'
import { createPlaythroughWithSetup } from '../domain/game-setups'
import { requirePlaythrough, setAcquisitionProgress } from '../domain'
import { modCatalogRevision } from '../domain/mod-layers'
import { createTestLocalData } from '../domain/test-helpers'
import type { CatalogSnapshot, LocalData } from '../domain/types'
import { immutablePackedCatalogSnapshot } from '../interchange/native'
import { NavigationProvider, useNavigationController } from './navigation'
import { progressCatalog } from './progress-catalog'
import { ProgressView } from './ProgressView'
import { summonEntries } from './SummonsView'
import { travelUnlockEntries } from './TravelUnlocksView'

const archived = import.meta.glob<PackedJson>('../catalog/vanilla-archive/v3.*.packed.json', { eager: true, import: 'default' })
const retained = immutablePackedCatalogSnapshot(Object.values(archived)[0]!)
const noop = async () => undefined

function Seals({ localData, catalogs }: { localData: LocalData; catalogs: readonly CatalogSnapshot[] }) {
  const controller = useNavigationController()
  return <NavigationProvider controller={controller}><ProgressView localData={localData} catalogs={catalogs} onAdd={noop} onAdvance={noop} onSetAcquired={noop} onSetStage={noop} onToggleSummon={noop} onUpdate={noop} saveBlocked={false}/></NavigationProvider>
}

describe('Progress after a bundled catalog upgrade', () => {
  const original = createTestLocalData()
  const data = createPlaythroughWithSetup(original, { label: 'Retained', catalogLock: { [retained.id]: retained.revisionId } })

  it('builds every board from the retained vanilla body without the new package in the workspace', () => {
    const catalogs = [retained]
    const markup = renderToStaticMarkup(<Seals localData={data} catalogs={catalogs}/>)
    expect(markup.match(/class="class-seal-tile"/g)).toHaveLength(VANILLA_CLASS_SEAL_PAIRS.length)
    const travel = travelUnlockEntries(data, catalogs)
    expect(travel.map(entry => entry.subject)).toEqual(TRAVEL_UNLOCK_GROUPS.flatMap(group => group.entityIds).map(entityId => ({
      kind: 'catalog', catalogId: retained.id, catalogRevisionId: retained.revisionId, entityId,
    })))
    const summons = summonEntries(data, catalogs)
    expect(summons.map(entry => entry.summon.id)).toEqual(SUMMONS.map(summon => summon.id))
    for (const entry of summons) {
      expect(entry.subject).toMatchObject({ catalogRevisionId: retained.revisionId, entityId: entry.summon.id })
      expect(entry.deityRef).toMatchObject({ catalogRevisionId: retained.revisionId, entityId: entry.summon.monsterId })
    }
  })

  it('keeps marks and new references on the selected Playthrough baseline when both revisions are present', () => {
    const subject = { kind: 'catalog' as const, catalogId: retained.id, catalogRevisionId: retained.revisionId, entityId: retained.entities['base:item:196']!.id }
    const saved = setAcquisitionProgress(data, { subject, displayName: 'Treasure Finder', acquired: true })
    const catalogs = [CURRENT_CATALOG, retained]
    expect(travelUnlockEntries(saved, catalogs).find(entry => entry.name === 'Treasure Finder')).toMatchObject({
      subject, record: { subject }, state: { state: 'known', value: true },
    })
    const current = createPlaythroughWithSetup(saved, { label: 'New', catalogLock: { [CURRENT_CATALOG.id]: CURRENT_CATALOG.revisionId } })
    expect(travelUnlockEntries(current, catalogs).find(entry => entry.name === 'Treasure Finder')).toMatchObject({
      subject: { catalogRevisionId: CURRENT_CATALOG.revisionId }, state: { state: 'known', value: false },
    })
    expect(requirePlaythrough(current).progress).toEqual({})
  })

  it('uses the vanilla baseline behind a modded setup independently of the planning setup', () => {
    const id = requirePlaythrough(data).currentGameSetupRevisionId!
    const baseline = { catalogId: retained.id, catalogRevisionId: retained.revisionId }
    const setup = { ...data.gameSetups[id]!, catalogLock: { [retained.id]: modCatalogRevision(id) }, modComposition: { baseline, layers: [], links: [] } }
    const modded = { ...data, gameSetups: { ...data.gameSetups, [id]: setup }, planningGameSetupRevisionId: original.planningGameSetupRevisionId }
    expect(progressCatalog(modded, [CURRENT_CATALOG, retained])).toBe(retained)
  })

  it('uses an available default only when the Playthrough has no vanilla pin', () => {
    const unpinned = createTestLocalData()
    expect(progressCatalog(unpinned, [retained])).toBe(retained)
    expect(progressCatalog(unpinned, [retained, CURRENT_CATALOG])).toBe(CURRENT_CATALOG)
    expect(progressCatalog(unpinned, [])).toBeUndefined()
  })

  it('does not substitute a different revision for a missing pin', () => {
    expect(summonEntries(data, [CURRENT_CATALOG])).toEqual([])
    expect(travelUnlockEntries(data, [{ ...retained, checksum: 'wrong' }])).toEqual([])
  })
})
