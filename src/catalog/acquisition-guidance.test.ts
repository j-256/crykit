import { describe, expect, it } from 'vitest'
import { CURRENT_CATALOG } from './bundled'
import { nativeClassSealReward, nativeEquipmentLoan, nativeNpcTrade } from './acquisition-guidance'
import { nativeItemAcquisition, tradeForMode } from './acquisition-routes'
import { VANILLA_CLASS_SEAL_PAIRS } from './class-seals'
import conditions from './acquisition-condition-facts.json' with { type: 'json' }
import world from './world-acquisition-v1.json' with { type: 'json' }
import type { CatalogEntity } from '../domain/types'

const entity = (id: string): CatalogEntity => CURRENT_CATALOG.entities[id]!

describe('native acquisition presentation', () => {
  it('names each NPC trade by its result and links only to offers for that exact record', () => {
    const records = Object.values(CURRENT_CATALOG.entities).filter(entry => entry.kind === 'recipe')
    expect(records.length).toBeGreaterThan(0)
    for (const record of records) {
      const trade = nativeNpcTrade(CURRENT_CATALOG, record)!
      expect(trade, record.name).toBeDefined()
      const routes = nativeItemAcquisition(CURRENT_CATALOG, trade.result).routes.filter(route => route.kind === 'craft' && route.ref?.entityId === record.id)
      expect(trade.offers).toEqual(routes)
      expect(trade.offers.length).toBeGreaterThan(0)
      for (const offer of trade.offers) {
        expect(offer.station).toBeTruthy()
        expect(offer.ingredients.length).toBeGreaterThan(0)
        expect(offer.ingredients.every(input => input.ref && input.count > 0)).toBe(true)
      }
    }
    expect(nativeNpcTrade(CURRENT_CATALOG, entity('base:recipe:44'))?.result).toBe(entity('base:equipment:519'))
    expect(nativeNpcTrade(CURRENT_CATALOG, entity('base:recipe:34'))?.offers.map(offer => offer.location)).toContain('Sara Sara Bazaar')
  })

  it('follows the selected mode for trade inputs and leaves unrecognized modes unresolved', () => {
    const trade = nativeNpcTrade(CURRENT_CATALOG, entity('base:recipe:36'))!
    const input = (mode: string) => tradeForMode(CURRENT_CATALOG, trade, mode)?.offers[0].ingredients.find(entry => entry.name === 'Quintar Pelt')?.ref?.entityId
    expect(input('base')).toBe('base:equipment:493')
    expect(input('Vanilla')).toBe('base:equipment:493:mode:Vanilla')
    expect(input('Chaos')).toBe('base:equipment:493')
    expect(tradeForMode(CURRENT_CATALOG, trade, 'Other')).toBeUndefined()
  })

  it('keeps each class mastery reward distinct from an offer that takes the seal', () => {
    for (const { classEntityId, sealEntityId } of VANILLA_CLASS_SEAL_PAIRS) {
      const seal = entity(sealEntityId)
      const job = entity(classEntityId)
      expect(nativeClassSealReward(CURRENT_CATALOG, seal)).toMatchObject({ job, master: `Master ${job.name}` })
      expect(nativeNpcTrade(CURRENT_CATALOG, seal)).toBeUndefined()
      expect(nativeItemAcquisition(CURRENT_CATALOG, seal).routes).toMatchObject([{ kind: 'reward', costs: [], ingredients: [], conditions: expect.arrayContaining([`Have a party member who has mastered ${job.name}`]) }])
    }
    const trade = nativeNpcTrade(CURRENT_CATALOG, entity('base:recipe:61'))!
    expect(trade.result.name).toBe('Warrior Mail')
    expect(trade.offers).toMatchObject([{ station: 'Quizard', location: 'Jade Cavern', price: 250000, ingredients: [{ count: 1, name: 'Warrior Seal', ref: { entityId: 'base:equipment:564' } }] }])
  })

  it('recognizes both sides of the reviewed Treasury loan without reclassifying other grants', () => {
    const sword = entity('base:equipment:177')
    const shield = entity('base:equipment:178')
    for (const [gear, alternative] of [[sword, shield], [shield, sword]] as const) {
      expect(nativeEquipmentLoan(CURRENT_CATALOG, gear)).toEqual({ lender: 'Boomer Treasury', location: 'Boomer Society', alternative, npcId: 547 })
      expect(nativeNpcTrade(CURRENT_CATALOG, gear)).toBeUndefined()
      expect(nativeEquipmentLoan({ ...CURRENT_CATALOG, legacy: {} }, gear)).toBeUndefined()
    }
    expect(nativeEquipmentLoan(CURRENT_CATALOG, entity('base:equipment:564'))).toBeUndefined()
  })

  it('does not infer an exchange or mastery reward from a familiar name or borrowed ID', () => {
    const record = entity('base:recipe:61')
    const seal = entity('base:equipment:564')
    const other = { ...CURRENT_CATALOG, revisionId: 'other' as typeof CURRENT_CATALOG.revisionId }
    expect(nativeNpcTrade(other, record)).toBeUndefined()
    expect(nativeClassSealReward(other, seal)).toBeUndefined()
    expect(nativeNpcTrade(CURRENT_CATALOG, { ...record, name: 'Different offer' })).toBeUndefined()
    expect(nativeClassSealReward(CURRENT_CATALOG, { ...seal, fields: {} })).toBeUndefined()
    for (const changed of [record, seal, entity('base:equipment:533')]) {
      const altered = { ...CURRENT_CATALOG, entities: { ...CURRENT_CATALOG.entities, [changed.id]: { ...changed, name: 'Changed' } } }
      expect(nativeNpcTrade(altered, altered.entities[record.id]!)).toBeUndefined()
    }
    expect(nativeNpcTrade({ ...CURRENT_CATALOG, legacy: {} }, record)).toBeUndefined()
  })

  it('keeps drops and steals separate without historical guide claims', () => {
    const before = JSON.stringify(CURRENT_CATALOG)
    expect(nativeItemAcquisition(CURRENT_CATALOG, entity('base:equipment:227')).routes.map(route => route.kind)).toEqual(['drop', 'steal'])
    expect(nativeItemAcquisition(CURRENT_CATALOG, entity('base:equipment:589')).routes.map(route => route.kind)).toEqual(['steal'])
    expect(nativeItemAcquisition(CURRENT_CATALOG, entity('base:equipment:227')).guides).toEqual([])
    expect(JSON.stringify(CURRENT_CATALOG)).toBe(before)
  })

  it('retains native crafting ingredients, requirements, and reviewed shop prices', () => {
    const fursuit = nativeItemAcquisition(CURRENT_CATALOG, entity('base:equipment:490'))
    expect(fursuit.routes[0]).toMatchObject({ price: 2000, ingredients: [{ name: 'Woke Quintar Eye', count: 2 }, { name: 'Quintar Shedding', count: 10 }, { name: 'Quintar Pelt', count: 1 }], requirements: [{ name: 'Babel Quintar' }] })
    const ocarina = nativeItemAcquisition(CURRENT_CATALOG, entity('base:item:115'))
    expect(ocarina.routes.some(route => route.kind === 'shop' && route.price === 120000)).toBe(true)
  })

  it('binds condition descriptions to conditions retained in their pinned native world entities', () => {
    expect(conditions.worldContentDigest).toBe(world.contentDigest)
    expect(conditions.gameExecutableSha256).toBe(world.source.gameExecutableSha256)
    expect(conditions.nativeContentDigest).toBe(world.source.nativeContentDigest)
    const contains = (value: unknown, target: unknown): boolean => JSON.stringify(value) === JSON.stringify(target) || Boolean(value && typeof value === 'object' && Object.values(value).some(entry => contains(entry, target)))
    for (const fact of conditions.conditions) {
      expect(fact.evidence.length).toBeGreaterThan(0)
      expect(world.entries.some(entry => entry.entityID === fact.entityID && contains(entry.conditions, fact.condition)), fact.description).toBe(true)
    }
  })
})
