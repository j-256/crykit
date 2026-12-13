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
  expect(fire.rows).toContainEqual(['Usable outside of combat', 'No'])
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(109))!.rows).toContainEqual(['Usable outside of combat', 'Yes'])
  const sneakAttack = nativeAbilitySummary(CURRENT_CATALOG, ability(9))!
  expect(sneakAttack.rows).toContainEqual(['Weapon', 'Dagger / Rapier'])
  expect(sneakAttack.rows).toContainEqual(['Scales with', 'Attack, Dexterity'])
  expect(sneakAttack.scalingHelp).toContain('Scaling uses 100% of Dexterity')
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(23))?.rows.some(([label]) => label === 'Scales with')).toBe(false)
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(113))?.effects).toEqual([])
  expect(nativeAbilitySummary(CURRENT_CATALOG, { ...ability(296), name: 'Imported ability' })).toBeUndefined()
})

it('distinguishes one side from both sides and keeps targeting restrictions visible', () => {
  const summary = (id: number) => nativeAbilitySummary(CURRENT_CATALOG, CURRENT_CATALOG.entities[`base:ability:${id}`]!)!
  const breeze = summary(109)
  expect(breeze.rows).toContainEqual(['Targets', 'All targets on one side'])
  expect(breeze.defaultTarget).toBe(true)
  expect(summary(138).rows).toContainEqual(['Targets', 'All targets on both sides'])
  expect(summary(28).rows).toContainEqual(['Target restriction', 'Enemy'])
  expect(summary(20).rows).toContainEqual(['Target restriction', 'Another ally'])
  expect(summary(36).rows).toContainEqual(['Target restriction', 'Fallen target'])
  expect(summary(297).rows.some(([label]) => label === 'Targets')).toBe(false)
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

it('shows the initial heal with native rounding and keeps Regen separate', () => {
  const breeze = nativeAbilitySummary(CURRENT_CATALOG, CURRENT_CATALOG.entities['base:ability:109']!)!
  expect(breeze.rows).toContainEqual(['Initial heal', '≈ 100 + 0.55x Vitality + 0.55x Spirit'])
  expect(breeze.powerHelp).toContain('With 199 Vitality and 199 Spirit, initial heal is 316 HP')
  expect(breeze.powerHelp).toContain('Calculator.CalculateBaseAttack')
})
