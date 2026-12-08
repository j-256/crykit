import { expect, it } from 'vitest'
import { CURRENT_CATALOG } from './bundled'
import { nativeAbilitySummary } from './native-ability-summary'

it('decodes base elements, weapon alternatives, and resource costs on the matching ability', () => {
  const ability = (id: number) => CURRENT_CATALOG.entities[`base:ability:${id}`]!
  const luckyDice = nativeAbilitySummary(CURRENT_CATALOG, ability(70))!
  expect(luckyDice.rows).toContainEqual(['Scales with', 'Luck'])
  expect(luckyDice.scalingHelp).toContain('Every 10 Luck adds 28 power')
  const fire = nativeAbilitySummary(CURRENT_CATALOG, ability(5))!
  expect(fire.rows).toContainEqual(['Element', 'Fire'])
  expect(fire.rows).toContainEqual(['Cost', '6 MP'])
  const sneakAttack = nativeAbilitySummary(CURRENT_CATALOG, ability(9))!
  expect(sneakAttack.rows).toContainEqual(['Weapon', 'Dagger / Rapier'])
  expect(sneakAttack.rows).toContainEqual(['Scales with', 'Attack, Dexterity'])
  expect(sneakAttack.scalingHelp).toContain('Scaling uses 100% of Dexterity')
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(23))?.rows.some(([label]) => label === 'Scales with')).toBe(false)
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(113))?.effects).toEqual([])
  expect(nativeAbilitySummary(CURRENT_CATALOG, { ...ability(296), name: 'Imported ability' })).toBeUndefined()
})

it('only links monsters whose recorded actions match the exact catalog definition', () => {
  const ability = CURRENT_CATALOG.entities['base:ability:296']!
  const parasite = CURRENT_CATALOG.entities['base:monster:38']!
  const catalog = { ...CURRENT_CATALOG, entities: { ...CURRENT_CATALOG.entities, [parasite.id]: { ...parasite, name: 'Imported monster' } } }
  const summary = nativeAbilitySummary(catalog, ability)!
  expect(summary.monsters.map(monster => monster.name)).toEqual(['Fungers', 'Parasite X', 'Watchman'])
  expect(summary.rows).toContainEqual(['Base power', '60'])
  expect(summary.rows).toContainEqual(['Scales with', 'Mind'])
  expect(summary.scalingHelp).toContain('Every 10 Mind adds 12 power')
})
