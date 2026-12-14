import { describe, expect, it } from 'vitest'
import { nativeEntityId, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import { CURRENT_CATALOG as catalog } from './bundled'
import { enemyEncounter } from './native-enemies'
import world from './world-map.json'

describe('castle battle identities', () => {
  it('matches the reviewed world event and both rosters, including mode-specific counterparts', () => {
    expect(world.source.world.sha256).toBe('deb71e5a6f553d1313527ea7104d03846f675556126ebd404116b71251c4854f')
    const castle = world.markers.find(marker => marker.id === 'base:entity:2959')!
    expect(castle.targets.filter(target => target.family === 'troop').map(target => target.id)).toEqual([321, 285])
    function roster(id: number) {
      const members = nativeSourceRecord(catalog.entities[nativeEntityId('troop', id)]!)?.Members
      if (!Array.isArray(members)) throw new Error('Missing troop members')
      return members.filter(nativeRecord).map(entry => Number(entry.MonsterID))
    }
    const ordinary = roster(285)
    const proof = roster(321)
    expect(castle.targets.filter(target => target.family === 'monster').map(target => target.id)).toEqual([...proof, ...ordinary])
    for (const mode of ['base', 'Chaos']) {
      for (const [index, id] of ordinary.entries()) {
        const first = catalog.entities[nativeEntityId('monster', id, mode)]!
        const second = catalog.entities[nativeEntityId('monster', proof[index], mode)]!
        expect(first.name).toBe(second.name)
        expect(enemyEncounter(catalog, first)).toMatchObject({ label: 'Final battle', location: castle.region, counterpart: { id: second.id } })
        expect(enemyEncounter(catalog, second)).toMatchObject({ label: 'Proof of Merit', location: castle.region, counterpart: { id: first.id } })
      }
    }
  })

  it('withholds instructions and comparison links for changed records or unverified snapshots', () => {
    const monster = catalog.entities['base:monster:259']!
    const changed = { ...monster, name: 'Another monster' }
    const altered = { ...catalog, entities: { ...catalog.entities, [monster.id]: changed } }
    expect(enemyEncounter(altered, changed)).toBeUndefined()
    expect(enemyEncounter(altered, altered.entities['base:monster:305']!)?.counterpart).toBeUndefined()
    expect(enemyEncounter({ ...catalog, checksum: 'unknown' }, monster)).toBeUndefined()
    expect(enemyEncounter(catalog, catalog.entities['base:monster:179']!)).toBeUndefined()
  })
})
