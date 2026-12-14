import { enemyActionRule, type EnemyActionRule, type EnemyRuleContext } from '../domain/enemy-conditions'
import { nativeCatalogTarget, nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'
import { matchesBundledRecord } from './bundled'
import { enemyEncounter, reviewedEnemy } from './native-enemies'
import { NATIVE_GAME_DATA } from './native-game'

export interface EnemyActionGroup extends EnemyActionRule {
  readonly indices: readonly number[]
  readonly priority?: number
  readonly weight?: number
}

export function enemyRuleContext(catalog: CatalogSnapshot, entity: CatalogEntity, mode?: string): EnemyRuleContext | undefined {
  const identity = nativeIdentity(entity)
  if (identity?.database !== 'monster' || !reviewedEnemy(catalog, entity)) return
  return {
    enums: NATIVE_GAME_DATA.enums,
    roster: enemyEncounter(catalog, entity)?.members,
    lookup(family, id) {
      const target = nativeCatalogTarget(catalog, family, id, mode ?? identity.mode)
      const record = target && nativeSourceRecord(target)
      if (target && record && matchesBundledRecord(catalog, target)) return { name: target.name, record }
    },
  }
}

export function enemyActionGroups(catalog: CatalogSnapshot, entity: CatalogEntity, mode?: string): readonly EnemyActionGroup[] | undefined {
  const actions = nativeSourceRecord(entity)?.Actions
  if (!Array.isArray(actions)) return
  const context = enemyRuleContext(catalog, entity, mode)
  const groups = new Map<string, EnemyActionGroup>()
  for (const [index, entry] of actions.entries()) {
    const action = nativeRecord(entry) ? entry : {}
    const priority = typeof action.Priority === 'number' ? action.Priority : undefined
    const weight = typeof action.Weight === 'number' ? action.Weight : undefined
    const summary = enemyActionRule(action, context)
    // Each move keeps its own counters and link. Only combine equivalent tests, including
    // the effects they refer to, within one priority and weight
    const key = context && summary.rule.kind !== 'unknown'
      ? JSON.stringify([priority, weight, summary, action.Conds, action.TargetTypeOverride, action.AllyMonsterIDFilter, action.HasDialogue])
      : String(index)
    const previous = groups.get(key)
    groups.set(key, { ...summary, priority, weight, indices: [...(previous?.indices ?? []), index] })
  }
  return [...groups.values()].sort((a, b) => Number(Boolean(a.unavailable)) - Number(Boolean(b.unavailable)) || (b.priority ?? -1) - (a.priority ?? -1))
}
