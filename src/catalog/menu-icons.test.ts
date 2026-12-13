import { describe, expect, it } from 'vitest'
import { CLASS_FIELDS, CRYSTAL_EDIT_FIELDS } from '../domain/crystal-edit'
import { DEFAULT_CATALOG } from './bundled'
import { classTreeSkill } from './class-learn-tree'
import { exportedTree, LEARN_NODE_TYPES } from '../domain/crystal-edit'
import { nativeIdentity } from '../domain/native-game'
import { menuIcon } from './sprites'
import { definitionIconKey, fieldIconKey } from './menu-icons'

describe('native permission icon identity', () => {
  it('uses the same known taxonomy for native and imported permission names', () => {
    for (const field of [CLASS_FIELDS.equipment, CRYSTAL_EDIT_FIELDS.equipment]) {
      expect(fieldIconKey(field, 'Sword')).toBe('equipment:swords')
      expect(fieldIconKey(field, 'Shield')).toBe('equipment:shields')
      expect(fieldIconKey(field, 'Heavy Head')).toBe('equipment:heavy helmets')
      expect(fieldIconKey(field, 'Light Body')).toBe('equipment:light armor')
      expect(fieldIconKey(field, 'Accessory')).toBe('equipment:accessories')
      expect(fieldIconKey(field, 'Swords')).toBeUndefined()
      expect(fieldIconKey(field, 'Synthetic future type')).toBeUndefined()
    }
  })

  it('uses the native accessory cell for both category labels', () => {
    for (const label of ['Accessory', 'Accessories']) expect(fieldIconKey('Category', label)).toBe('equipment:accessories')
    expect(menuIcon('equipment:accessories')?.binding.region).toEqual({ x: 138, y: 206, width: 32, height: 32 })
  })

  it('preserves legacy names without interpreting unrelated source fields as permissions', () => {
    expect(fieldIconKey('Weapons', 'Unarmed')).toBe('skill:unarmed skill')
    expect(fieldIconKey('Type', 'Unarmed Skill')).toBe('skill:unarmed skill')
    expect(fieldIconKey(CLASS_FIELDS.equipment, 'Unarmed')).toBeUndefined()
    expect(fieldIconKey('Weapons', 'Swords')).toBe('equipment:swords')
    expect(fieldIconKey('Armor', 'Heavy helmets')).toBe('equipment:heavy helmets')
    expect(fieldIconKey('Accessories', 'Shields')).toBe('equipment:shields')
    expect(fieldIconKey('Location', 'Sword')).toBeUndefined()
    expect(fieldIconKey('Synthetic Class equipment types', 'Sword')).toBeUndefined()
  })
})

describe('native learn tree icons', () => {
  it('follows game category precedence, including weapon skills that consume items', () => {
    const expected = {
      2: 'skill:weapon skill', 5: 'skill:black magic', 7: 'skill:white magic',
      37: 'skill:ability', 38: 'skill:dagger/rapier skill', 43: 'skill:dagger skill',
      52: 'skill:magic stance', 61: 'skill:green magic', 112: 'skill:stance',
      166: 'skill:axe/dagger skill', 223: 'skill:summon magic', 236: 'consumed-item:0',
      364: 'skill:monster magic', 470: 'skill:scroll',
    }
    for (const [id, icon] of Object.entries(expected)) {
      const ability = DEFAULT_CATALOG.entities[`base:ability:${id}`]!
      expect(definitionIconKey(ability), ability.name).toBe(icon)
    }
    expect(menuIcon('consumed-item:0')!.binding.sources[0]!.locator).toContain('Database/item.dat/0')
    expect(menuIcon('skill:summon magic')!.binding.sources[0]!.locator).toContain('SangAbilityCategory.SummonMagic')
    const backstab = DEFAULT_CATALOG.entities['base:ability:38']!
    expect(definitionIconKey({ ...backstab, fields: { ...backstab.fields, Type: { state: 'known', value: 'White Magic' } } })).toBe('skill:white magic')
  })

  it('resolves a native glyph for each bundled class and mode skill', () => {
    const jobs = Object.values(DEFAULT_CATALOG.entities).filter(entity => nativeIdentity(entity)?.database === 'job')
    expect(jobs.length).toBeGreaterThan(0)
    for (const job of jobs) {
      for (const node of exportedTree(job)) {
        if (node.nodeType !== LEARN_NODE_TYPES.ability && node.nodeType !== LEARN_NODE_TYPES.passive) continue
        const { definition } = classTreeSkill(job, node, DEFAULT_CATALOG)
        expect(definition, job.name).toBeDefined()
        const key = definitionIconKey(definition!)
        expect(menuIcon(key ?? '')?.provenance, definition!.name).toBe('installed-game')
      }
    }
  })
})
