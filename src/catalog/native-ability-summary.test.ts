import { expect, it } from 'vitest'
import { CURRENT_CATALOG } from './bundled'
import { nativeAbilitySummary } from './native-ability-summary'

it('decodes base elements, weapon alternatives, and resource costs on the matching ability', () => {
  const ability = (id: number) => CURRENT_CATALOG.entities[`base:ability:${id}`]!
  const fire = nativeAbilitySummary(CURRENT_CATALOG, ability(5))!
  expect(fire.rows).toContainEqual(['Element', 'Fire'])
  expect(fire.rows).toContainEqual(['Cost', '6 MP'])
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(9))?.rows).toContainEqual(['Weapon', 'Dagger / Rapier'])
  expect(nativeAbilitySummary(CURRENT_CATALOG, ability(113))?.effects).toEqual([])
  expect(nativeAbilitySummary(CURRENT_CATALOG, { ...ability(296), name: 'Imported ability' })).toBeUndefined()
})
