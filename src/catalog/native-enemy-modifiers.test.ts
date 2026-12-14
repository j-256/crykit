import { describe, expect, it } from 'vitest'
import { ATTRIBUTE_LABELS, COMBAT_LABELS, enemyDetailFacts } from '../domain/enemy-details'
import { previewEnemyDifficulty, referenceEnemyDifficulties } from '../domain/enemy-difficulty'
import { nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, Knowledge } from '../domain/types'
import { CURRENT_CATALOG as catalog } from './bundled'
import { enemyModifiers } from './native-enemy-modifiers'

const ordinary = catalog.entities['base:monster:259']!
const proof = catalog.entities['base:monster:305']!
const monsters = Object.values(catalog.entities).filter(entity => nativeIdentity(entity)?.database === 'monster')

describe('extra monster details', () => {
  it('accounts for every modifier and separates immunities from other effects', () => {
    for (const entity of monsters) {
      const modifiers = enemyModifiers(catalog, entity)!
      const raw = nativeSourceRecord(entity)!.StatMods
      expect(modifiers.effects.length + modifiers.immunities.length, entity.id).toBe(Array.isArray(raw) ? raw.length : -1)
      expect(modifiers.effects.join(' ')).not.toMatch(/undefined|Modifier unresolved/)
    }
    const names = (entity: CatalogEntity) => enemyModifiers(catalog, entity)?.immunities.map(status => status.name)
    expect(names(ordinary)).toEqual(['Instant Kill'])
    expect(names(proof)).toEqual(['Instant Kill', 'Sleep', 'Paralyze', 'Stop'])
    expect(enemyModifiers(catalog, proof)?.effects).toEqual(['Takes 94% less percentage-based HP damage.', 'Abilities cost 100% less MP.'])
  })

  it('keeps unverified durations and source boundaries explicit', () => {
    const knight = monsters.find(entity => entity.name === 'Knight' && enemyModifiers(catalog, entity)?.effects.some(effect => effect.includes('En Guarde!')))!
    expect(enemyModifiers(catalog, knight)?.effects).toContain('En Guarde! at battle start (duration unknown).')
    expect(enemyModifiers({ ...catalog, checksum: 'unknown' }, proof)).toBeUndefined()
    const renamed = { ...proof, name: 'Personal copy' }
    expect(enemyModifiers({ ...catalog, entities: { ...catalog.entities, [proof.id]: renamed } }, renamed)).toBeUndefined()
  })

  it('retains only individual inputs changed by the selected preview on every monster and difficulty', () => {
    for (const entity of monsters) {
      const fields = Object.entries(entity.fields)
      for (const difficulty of referenceEnemyDifficulties(entity)) {
        const preview = previewEnemyDifficulty(entity, difficulty)
        const { inputs, setup, source } = enemyDetailFacts(entity, fields, preview)
        const expected: Record<string, unknown> = {}
        for (const [name, shown, labels] of [
          ['HP', preview.hp, undefined], ['MP', preview.mp, undefined],
          ['Raw attributes', preview.attributes, ATTRIBUTE_LABELS], ['Raw combat inputs', preview.combatInputs, COMBAT_LABELS],
        ] as const) {
          const raw = entity.fields[name]
          if (raw?.state !== 'known' || shown.state !== 'known') throw new Error(`Missing ${name} for ${entity.id}`)
          if (labels && nativeRecord(raw.value) && nativeRecord(shown.value)) {
            for (const [key, value] of Object.entries(raw.value)) {
              if (value !== shown.value[key]) expected[labels[key] ?? key] = value
            }
          } else if (raw.value !== shown.value) expected[name] = raw.value
        }
        const actual = Object.fromEntries(inputs.map(([field, value]) => [field, value.state === 'known' ? value.value : value.state]))
        expect(actual, `${entity.id} / ${difficulty.name}`).toEqual(expected)
        expect(setup.some(([field]) => ['Level', 'Boss', 'HP', 'MP', 'Category', 'Learning cost', 'Experience', 'JP reward', 'Money (copper)', 'Raw attributes', 'Raw combat inputs'].includes(field))).toBe(false)
        expect(source.find(([field]) => field === 'Money (copper)')?.[1]).toBe(entity.fields['Money (copper)'])
      }
    }
  })

  it('preserves conflicting, independently sourced and edited facts without inventing a preview', () => {
    const synthetic: Knowledge<unknown> = { state: 'conflicting', claims: [{ value: 20, sources: [] }, { value: 40, sources: [] }] }
    const edited = { state: 'known', value: 0.25, sources: [{ sourceId: 'synthetic' }] } as const
    const known = { state: 'known', value: 20 } as const
    const facts = [['HP', synthetic], ['Learning cost', edited], ['Boss', synthetic], ['Custom field', known]] as const
    const { inputs, setup } = enemyDetailFacts(proof, facts, { hp: { state: 'unknown' }, mp: known, combatInputs: known, attributes: known })
    expect(inputs).toEqual([['HP', synthetic]])
    expect(setup).toEqual(facts.slice(1))
    expect(enemyDetailFacts(proof, [['HP', known]]).inputs).toEqual([])
    expect(enemyDetailFacts(proof, []).setup).toEqual([])
  })
})
