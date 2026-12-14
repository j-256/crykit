import { describe, expect, it } from 'vitest'
import { enemyActionRule, type EnemyRule } from '../domain/enemy-conditions'
import { nativeEntityId, nativeIdentity, nativeRecord, nativeSourceRecord, type NativeRecord } from '../domain/native-game'
import { CURRENT_CATALOG as catalog } from './bundled'
import { enemyActionGroups, enemyRuleContext } from './native-enemy-actions'
import { NATIVE_GAME_DATA } from './native-game'

const finalBattle = catalog.entities[nativeEntityId('monster', 259)]!
const proof = catalog.entities[nativeEntityId('monster', 305)]!
const actions = nativeSourceRecord(proof)!.Actions as readonly NativeRecord[]
const banish = actions.find(action => action.AbilityID === 468)!
const context = enemyRuleContext(catalog, proof)!

function contains(rule: EnemyRule, kind: EnemyRule['kind']): boolean {
  return rule.kind === kind || ((rule.kind === 'any' || rule.kind === 'all') && rule.rules.some(child => contains(child, kind)))
}

describe('enemy action summaries', () => {
  it('covers every move exactly once, decodes all bundled tests and only rules out proven impossible moves', () => {
    const unavailable: string[] = []
    const unknown: string[] = []
    const monsters = Object.values(catalog.entities).filter(entity => nativeIdentity(entity)?.database === 'monster')
    const { monster, patch } = NATIVE_GAME_DATA.databases
    const sets = [monster, ...(Array.isArray(patch) ? patch.filter(nativeRecord).map(p => p.Monsters) : [])]
    expect(monsters).toHaveLength(sets.flatMap(set => Array.isArray(set) ? set.filter(nativeRecord) : []).length)
    for (const entity of monsters) {
      const groups = enemyActionGroups(catalog, entity)!
      const records = nativeSourceRecord(entity)!.Actions as readonly NativeRecord[]
      expect(groups.flatMap(group => group.indices).sort((a, b) => a - b), entity.id).toEqual(records.map((_, index) => index))
      for (const group of groups) {
        const ids = group.indices.map(index => `${entity.id}/${records[index].AbilityID}`)
        if (contains(group.rule, 'unknown')) unknown.push(...ids)
        if (group.unavailable) unavailable.push(...ids)
      }
    }
    expect(unknown).toEqual([])
    expect(unavailable.sort()).toEqual(['base:monster:259/76', 'base:monster:305/76'])
  })

  it('keeps equal, independent moves together and separates the two Talon filters from Chaos rules', () => {
    const standard = enemyActionGroups(catalog, finalBattle)!
    expect(standard.map(group => group.indices)).toEqual([[1, 2, 3], [0], [4]])
    expect(standard[0].rule).toEqual({ kind: 'all', rules: [{ kind: 'wait', turns: 2 }] })
    expect(standard[2].unavailable).toContain('Only Talon counts')
    expect(enemyActionGroups(catalog, proof)!.at(-1)?.unavailable).toContain('Talon from the other fight')
    const chaos = enemyActionGroups(catalog, catalog.entities[nativeEntityId('monster', 305, 'Chaos')]!)!
    expect(chaos[0].rule).toEqual({ kind: 'all', rules: [{ kind: 'test', text: 'Requires at least 2 party members in battle, including anyone knocked out.' }] })
    expect(chaos.some(group => group.unavailable)).toBe(false)
  })

  it('keeps ally targets separate from filters on the conditions', () => {
    const ratatask = catalog.entities[nativeEntityId('monster', 122)]!
    const casts = enemyActionGroups(catalog, ratatask)!.filter(group => group.target)
    expect(casts.map(group => group.target)).toEqual(['Squealitt', 'Plague Bow', 'Vermage'])
    expect(casts.every(group => group.indices.length === 1 && !JSON.stringify(group.rule).includes(group.target!))).toBe(true)
    const chaos = enemyActionGroups(catalog, catalog.entities[nativeEntityId('monster', 305, 'Chaos')]!)!
    expect(chaos.find(group => group.indices.includes(4))?.target).toBeUndefined()
  })

  it('preserves the Banish truth table for every party size, use, integer HP percentage and defeated-ally count', () => {
    const { rule, effect } = enemyActionRule(banish, context)
    expect(effect).toContain('Removes one')
    if (rule.kind !== 'all' || rule.rules[1].kind !== 'uses') throw new Error('Missing use thresholds')
    const steps = rule.rules[1].steps
    expect(steps).toEqual([{ hp: 60, defeated: 1 }, { hp: 45, defeated: 2 }, { hp: 30, defeated: 3 }])
    expect(rule.rules[0]).toEqual({ kind: 'test', text: 'Requires at least 2 party members in battle, including anyone knocked out.' })
    function matches(condition: NativeRecord, values: Readonly<Record<string, number>>): boolean {
      const children = condition.SubConds as readonly NativeRecord[]
      if (condition.CondGroup === 1) return children.every(child => matches(child, values))
      if (condition.CondGroup === 2) return children.some(child => matches(child, values))
      const left = values[context.enums.ActionConditionVar[Number(condition.CondVar)]]
      if (condition.CondEval === 1) return left <= Number(condition.Value)
      if (condition.CondEval === 3) return left >= Number(condition.Value)
      throw new Error('Unexpected Banish test')
    }
    for (let present = 0; present <= 4; present++) for (let uses = 0; uses <= 4; uses++) {
      const step = steps[uses]
      for (let hp = 0; hp <= 100; hp++) for (let down = 0; down <= 3; down++) {
        const values = { EnemyPresentCount: present, SelfTimesAbilityUsed: uses, SelfHPPercent: hp, AllyDeadCount: down }
        const original = (banish.Conds as readonly NativeRecord[]).every(condition => matches(condition, values))
        const summary = present >= 2 && Boolean(step && (hp <= step.hp || down >= step.defeated))
        if (original !== summary) throw new Error(`Banish mismatch: ${JSON.stringify(values)}`)
      }
    }
  })

  it('preserves general boolean nesting if later HP thresholds can unlock an earlier use', () => {
    const changed = JSON.parse(JSON.stringify(banish))
    changed.Conds[1].SubConds[1].SubConds[1].SubConds[0].Value = 90
    const { rule } = enemyActionRule(changed, context)
    expect(contains(rule, 'uses')).toBe(false)
    expect(contains(rule, 'any')).toBe(true)
    expect(contains(rule, 'unknown')).toBe(false)
    expect(JSON.stringify(rule)).toContain('90%')
  })

  it('does not apply bundle logic to missing tests, changed catalogs or unknown codes', () => {
    for (const Conds of [null, [null], [{ CondGroup: 923 }], [{ CondGroup: 0, CondVar: -1 }]]) {
      expect(enemyActionRule({ ...banish, Conds }, context).rule).toEqual({ kind: 'unknown' })
    }
    const groups = enemyActionGroups({ ...catalog, checksum: 'unverified' }, proof)!
    expect(groups).toHaveLength(actions.length)
    expect(groups.every(group => group.rule.kind === 'unknown' && !group.effect && !group.unavailable)).toBe(true)
  })
})
