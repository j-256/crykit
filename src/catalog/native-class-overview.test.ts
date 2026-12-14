import { describe, expect, it } from 'vitest'
import { baseGameEntityId } from '../domain/entity-identities'
import { immutablePackedCatalogSnapshot } from '../interchange/native'
import { CURRENT_CATALOG } from './bundled'
import { nativeClassOverview } from './native-class-overview'
import { referenceGuidance } from './reference-guidance'
import archived from './vanilla-archive/v3.aed1cade2cb73a31fbad7bb5e73ba557c3d10ceda3cc3df25e6adfa8a5bc291d.packed.json' with { type: 'json' }

const prior = immutablePackedCatalogSnapshot(archived)

for (const catalog of [prior, CURRENT_CATALOG]) describe(catalog.revisionId, () => {
  const overview = (id: number, mode?: string) => nativeClassOverview(catalog, catalog.entities[baseGameEntityId('job', id, mode)]!)!

  it('uses the released class record, its own linked definitions and reviewed guidance', () => {
    const rogue = overview(2)
    expect(rogue.innates.map(entry => [entry.passive.name, entry.lines])).toEqual([['Pinpoint', ['Crit. Chance:  +20%']]])
    expect(rogue.innates[0]!.passive).toBe(catalog.entities['base:passive:17'])
    expect(rogue.equipment.map(entry => entry.name)).toEqual(['Dirk', 'Leather Outfit'])
    expect(rogue.equipment[0]).toBe(catalog.entities['base:equipment:3'])
    expect(rogue.mastery).toEqual({ lp: 24, monsterLearning: false })
    expect(rogue.crystal).toBeUndefined()
    expect(referenceGuidance(catalog, catalog.entities['base:job:2']!, 'master-directions')[0]?.text).toContain('Capital Sequoia')
    expect(overview(1).crystal?.name).toBe('The Pale Grotto')
  })

  it('checks every class tree, including mode overrides, multiple innates and sight learning', () => {
    const jobs = Object.values(catalog.entities).filter(entry => entry.kind === 'class')
    const rows = jobs.map(job => nativeClassOverview(catalog, job)!)
    expect(rows.every(row => row.innates.length && row.equipment.length && (row.starter || row.crystal))).toBe(true)
    expect(rows.flatMap(row => row.innates.filter(innate => !innate.lines.length).map(innate => innate.passive.name))).toEqual([])
    expect(rows.map(row => row.mastery?.lp)).toEqual([27, 25, 24, 32, 30, 30, 31, 28, 25, 26, 28, 30, 31, 28, 30, 29, 32, 34, 29, 29, 29, 28, 22, 30, 30, 26, 30, 32, 29, 28])
    expect(overview(13).mastery?.monsterLearning).toBe(true)
    expect(overview(5).innates.map(entry => entry.passive.name)).toEqual(['Aversive', 'Brawler'])
    expect(overview(5, 'Vanilla').innates.map(entry => entry.passive.name)).toEqual(['Brawler'])
  })

  it('distinguishes real starting gear from a level-based preview', () => {
    const gear = (id: number) => overview(id).equipment.map(item => item.name)
    expect(gear(0)).toEqual(['Short Sword', 'Buckler', 'Breastplate'])
    expect(gear(3)).toEqual(['Ash Wand', 'Hemp Robe'])
    expect(gear(4)).toEqual(['Short Staff', 'Hemp Robe'])
    expect(gear(5)).toEqual(['Leather Outfit'])
    expect(gear(14)).toEqual(['Rapier', 'Buckler', 'Breastplate'])
    expect(overview(20).starter).toBe(false)
    expect(gear(20)).toEqual(['Short Sword', 'Breastplate'])
  })

  it('rejects a copied release identity with a changed linked record', () => {
    const changed = { ...catalog, entities: { ...catalog.entities, 'base:passive:17': catalog.entities['base:passive:9']! } }
    const rogue = catalog.entities['base:job:2']!
    expect(nativeClassOverview(changed, rogue)).toBeUndefined()
    expect(nativeClassOverview(catalog, { ...rogue, name: 'Custom' })).toBeUndefined()
    if (catalog === prior) expect(referenceGuidance(changed, rogue)).toEqual([])
  })
})
