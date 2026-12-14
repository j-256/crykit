import { describe, expect, it } from 'vitest'
import { CURRENT_CATALOG, DEFAULT_CATALOG } from '../catalog/bundled'
import type { EntityId } from '../domain/types'
import { referenceAudience, referenceCategoryGroup, referenceCategoryKnowledge, referenceFieldFacets } from './reference-facets'
import { EQUIPMENT_CATEGORIES, EQUIPMENT_CATEGORY_KEY, referenceCategoryKey } from './reference-categories'

describe('reference facet organization', () => {
  it('uses native equipment codes for categories without carrying supplemental classifications', () => {
    expect(referenceCategoryKnowledge({ kind: 'item', fields: { 'Native source record': { state: 'known', value: { EquipmentType: 15 } }, 'Equipment type': { state: 'known', value: 'Light Armor' } } })).toEqual([{ state: 'known', value: [EQUIPMENT_CATEGORY_KEY, EQUIPMENT_CATEGORIES['Heavy Body'].key] }])
    expect(referenceCategoryKnowledge({ kind: 'item', fields: { 'Native source record': { state: 'known', value: { EquipmentType: 0 } } } })).toEqual([{ state: 'known', value: [EQUIPMENT_CATEGORY_KEY, EQUIPMENT_CATEGORIES.Sword.key] }])
  })
  it('uses recorded equipment types for slot families without inferring permission or filling unknown imports', () => {
    const slot = (value: number) => referenceFieldFacets({ kind: 'item', fields: { 'Native source record': { state: 'known', value: { EquipmentType: value } } } }).slots
    expect(slot(0)).toEqual({ state: 'known', value: ['mainHand', 'offHand'] })
    expect(slot(11)).toEqual({ state: 'known', value: ['offHand'] })
    expect(slot(12)).toEqual({ state: 'known', value: ['head'] })
    expect(slot(17)).toEqual({ state: 'known', value: ['body'] })
    expect(slot(18)).toEqual({ state: 'known', value: ['accessory'] })
    expect(slot(-1).state).toBe('unknown')
    expect(referenceFieldFacets(DEFAULT_CATALOG.entities['base:item:1']!).slots.state).toBe('notApplicable')
    const fields = { 'Crystal Edit source record': { state: 'known' as const, value: { EquipmentType: 11 } } }
    expect(referenceFieldFacets({ kind: 'item', fields }).slots).toEqual({ state: 'known', value: ['offHand'] })
    expect(referenceFieldFacets({ kind: 'item', fields, slotKinds: { state: 'unknown' } }).slots.state).toBe('unknown')
    expect(referenceFieldFacets({ kind: 'item', name: 'Shield', fields: {} }).slots.state).toBe('unknown')
  })

  it('groups equipment identities and source-defined category tags', () => {
    expect(referenceCategoryGroup(referenceCategoryKey('Staff'), ['item'])).toBe('Weapons')
    expect(referenceCategoryGroup(referenceCategoryKey('Staves'), ['item'])).toBe('Weapons')
    expect(referenceCategoryGroup(referenceCategoryKey('Heavy Armor'), ['item'])).toBe('Armor & headgear')
    expect(referenceCategoryGroup(referenceCategoryKey('Heavy armor'), ['item'])).toBe('Armor & headgear')
    expect(referenceCategoryGroup(referenceCategoryKey('Accessory'), ['item'])).toBe('Accessories & shields')
    expect(referenceCategoryGroup(referenceCategoryKey('Monsters found in Synthetic Valley'), ['monster'])).toBe('Enemy locations & levels')
    expect(referenceCategoryGroup(referenceCategoryKey('Monsters that use Ability Synthetic Strike'), ['monster', 'item'])).toBe('Enemy drops & abilities')
    expect(referenceCategoryGroup(referenceCategoryKey('Abilities that inflict Armor Up'), ['ability'])).toBe('Skill types & effects')
    expect(referenceCategoryGroup(referenceCategoryKey('Synthetic skill tree'), ['command', 'passive'])).toBe('Classes & skills')
    expect(referenceCategoryGroup(referenceCategoryKey('Imported custom group'), ['other'])).toBe('Other categories')
  })

  it('leaves unsupported facts unknown while respecting explicit inapplicability and conflicts', () => {
    const projected = referenceFieldFacets({ kind: 'ability', name: 'Fire Sword', fields: { Element: { state: 'notApplicable' }, 'Source mod': { state: 'conflicting', claims: [{ value: 'Pack A', sources: [] }, { value: 'Pack B', sources: [] }] } } })
    expect(projected.classes.state).toBe('unknown')
    expect(projected.elements.state).toBe('notApplicable')
    expect(projected.mods.state).toBe('conflicting')
    expect(projected.slots.state).toBe('notApplicable')
  })

  it('classifies native source origins without treating vanilla records as possible mod matches', () => {
    const entity = Object.values(DEFAULT_CATALOG.entities).find(value => value.name === 'Warrior' && value.id === 'base:job:0')!
    expect(referenceFieldFacets(entity).mods).toEqual({ state: 'known', value: ['Base game'] })
    expect(referenceFieldFacets(entity, [], 'Reviewed mod replacement').mods).toEqual({ state: 'known', value: ['Reviewed mod replacement'] })
    expect(referenceFieldFacets({ kind: 'item', name: 'Warrior', fields: {} }).mods.state).toBe('unknown')
  })

  it('retains a documented mod candidate alongside conflicting imported evidence', () => {
    const projected = referenceFieldFacets({ kind: 'item', fields: { 'Source mod': { state: 'conflicting', claims: [{ value: 'Pack A', sources: [] }, { value: 'Pack B', sources: [] }] } } }, [], 'Documented expansion')
    expect(projected.mods).toEqual({ state: 'conflicting', claims: [{ value: ['Pack A'], sources: [] }, { value: ['Pack B'], sources: [] }, { value: ['Documented expansion'], sources: [] }] })
  })

  it('keeps native internals out of player searches without guessing from names or imported IDs', () => {
    for (const id of ['mechanic:stat:467', 'mechanic:ability:2', 'mechanic:stat:83', 'mechanic:stat:526', 'mechanic:calculations', 'base:system:0', 'base:spark:73', 'base:troop:103']) {
      const definition = CURRENT_CATALOG.entities[id]!
      expect(definition).toBeDefined()
      expect(referenceAudience(definition, CURRENT_CATALOG.id)).toBe('technical')
      expect(referenceAudience(definition, 'imported:synthetic')).toBe('default')
    }
    for (const id of ['base:job:0', 'base:actor:0', 'base:difficulty:0', 'base:gender:0', 'base:monster:0']) {
      expect(referenceAudience(DEFAULT_CATALOG.entities[id]!, DEFAULT_CATALOG.id)).toBe('default')
    }
    expect(referenceAudience({ id: 'imported:other:AbilityItemConsumptionDown' as EntityId, fields: {} }, 'imported:synthetic')).toBe('default')
  })
})
