import { nativeRecord, type NativeFamily, type NativeGameSnapshot, type NativeRecord } from './native-game'
import type { JsonValue } from './types'

export type EnemyRule =
  | { readonly kind: 'test'; readonly text: string }
  | { readonly kind: 'all' | 'any'; readonly rules: readonly EnemyRule[] }
  | { readonly kind: 'wait'; readonly turns: number }
  | { readonly kind: 'uses'; readonly steps: readonly UseThreshold[] }
  | { readonly kind: 'unknown' }

interface UseThreshold { readonly hp: number; readonly defeated: number }

export interface EnemyRuleContext {
  readonly enums: NativeGameSnapshot['enums']
  readonly lookup: (family: NativeFamily, id: number) => { name: string; record: NativeRecord } | undefined
  readonly roster?: readonly number[]
}

interface Test {
  readonly variable: string
  readonly comparison: string
  readonly amount: number
  readonly operand: number
  readonly negate: boolean
}

type Condition = { readonly kind: 'test'; readonly test: Test } | { readonly kind: 'all' | 'any'; readonly children: readonly Condition[] }
const COMPARISONS: Readonly<Record<string, string>> = { Equal: '=', Less: '<', LessEqual: '\u2264', Greater: '>', GreaterEqual: '\u2265' }
const MAX_GROUP_DEPTH = 8

// The outer list is an implicit AND. Group records also contain unused test fields
// and those placeholders must never become extra requirements
function decode(values: JsonValue | undefined, enums: EnemyRuleContext['enums'], depth = 0): Condition[] | undefined {
  if (!Array.isArray(values) || depth > MAX_GROUP_DEPTH) return
  const output: Condition[] = []
  for (const entry of values) {
    if (!nativeRecord(entry) || typeof entry.CondGroup !== 'number') return
    const group = enums.ActionConditionGroup[entry.CondGroup]
    if (group === 'Or' || group === 'And') {
      const children = decode(entry.SubConds, enums, depth + 1)
      if (!children?.length) return
      output.push({ kind: group === 'And' ? 'all' : 'any', children })
      continue
    }
    if (group !== 'None' || typeof entry.CondVar !== 'number' || typeof entry.CondEval !== 'number' ||
      typeof entry.Value !== 'number' || typeof entry.Data1 !== 'number' || typeof entry.Not !== 'boolean') return
    const variable = enums.ActionConditionVar[entry.CondVar]
    const comparison = enums.ActionConditionEval[entry.CondEval]
    if (!variable || !Object.hasOwn(COMPARISONS, comparison)) return
    output.push({ kind: 'test', test: { variable, comparison, amount: entry.Value, operand: entry.Data1, negate: entry.Not } })
  }
  return output
}

function threshold(condition: Condition, variable: string, comparison: string) {
  if (condition.kind === 'test' && condition.test.variable === variable && condition.test.comparison === comparison && !condition.test.negate) return condition.test.amount
}

// Banish uses overlapping upper bounds on previous uses. Only collapse them when
// each later branch implies the earlier HP or defeated-ally test. Otherwise a
// later branch could independently unlock an earlier use
function useThresholds(branches: readonly Condition[]): UseThreshold[] | undefined {
  if (branches.length < 2) return
  const steps: UseThreshold[] = []
  for (const branch of branches) {
    if (branch.kind !== 'all' || branch.children.length !== 2) return
    const [limit, triggers] = branch.children
    if (threshold(limit, 'SelfTimesAbilityUsed', 'LessEqual') !== steps.length || triggers.kind !== 'any' || triggers.children.length !== 2) return
    const hp = threshold(triggers.children[0], 'SelfHPPercent', 'LessEqual')
    const defeated = threshold(triggers.children[1], 'AllyDeadCount', 'GreaterEqual')
    const previous = steps.at(-1)
    if (hp === undefined || defeated === undefined || (previous && (hp > previous.hp || defeated < previous.defeated))) return
    steps.push({ hp, defeated })
  }
  return steps
}

function count(amount: number, singular: string, plural = `${singular}s`) {
  return `${amount} ${amount === 1 ? singular : plural}`
}

function statusNames(context: EnemyRuleContext, ability: NativeRecord | undefined, includeUser: boolean) {
  const fields = includeUser ? ['TargetStatuses', 'UserStatuses'] : ['TargetStatuses']
  if (!ability || fields.some(key => !Array.isArray(ability[key]))) return
  const names: string[] = []
  for (const field of fields) {
    for (const entry of ability[field] as readonly JsonValue[]) {
      if (!nativeRecord(entry) || typeof entry.StatusID !== 'number') return
      const status = context.lookup('status', entry.StatusID)
      if (!status) return
      names.push(status.name)
    }
  }
  return names.join(' + ')
}

function describeTest(test: Test, context: EnemyRuleContext, ability: NativeRecord | undefined, ally: string | undefined): string | undefined {
  const { variable, comparison, amount, operand, negate } = test
  const operator = COMPARISONS[comparison]
  const value = `${operator} ${amount}`
  const named = (family: NativeFamily) => context.lookup(family, operand)?.name ?? `${family} #${operand}`
  const oneAlly = ally ?? 'A living ally'
  const partyMember = 'A living party member'
  const target = 'Threat target'
  const none = ((comparison === 'Equal' || comparison === 'LessEqual') && amount === 0) || (comparison === 'Less' && amount === 1)
  const atLeast = comparison === 'GreaterEqual'
  switch (variable) {
    case 'SelfHPPercent': return `Own HP ${value}%`
    case 'SelfAPValue': return `Own AP ${value}`
    case 'ThreatHPPercent': return `${target} HP ${value}%`
    case 'ThreatHPValue': return `${target} HP ${value}`
    case 'ThreatMPPercent': return `${target} MP ${value}%`
    case 'ThreatMPValue': return `${target} MP ${value}`
    case 'OneAllyHPPercent': return `${oneAlly} has HP ${value}%`
    case 'OneAllyHPValue': return `${oneAlly} has HP ${value}`
    case 'OneEnemyMPPercent': return `${partyMember} has MP ${value}%`
    case 'OneEnemyMPValue': return `${partyMember} has MP ${value}`
    case 'SelfTurnsCount': return atLeast ? `From turn ${amount}` : `Turn ${value}`
    case 'SelfTimesAbilityUsed': return none ? 'Once per battle' : `Previous uses ${value}`
    case 'SelfTimesSpecificAbilityUsed': return `Previous uses of ${named('ability')} ${value}`
    case 'AllyTotalTimesAbilityUsed': return none ? 'Unused by the team' : `Total team uses ${value}`
    case 'SelfTurnsSinceSpecificAbilityUsed': return `Unavailable for ${count(amount - 1, 'regular turn')} after ${named('ability')}`
    // This boolean test ignores the comparison and value fields
    case 'SelfPreviousAbilityUsedIs': return `Previous move ${negate ? 'was not' : 'was'} ${named('ability')}`
    case 'SelfPhysicalDamageTaken': return `Physical damage taken ${value}`
    case 'SelfMagicDamageTaken': return `Magic damage taken ${value}`
    case 'DifficultyIs': return atLeast ? `${named('difficulty')} difficulty or higher` : `Difficulty below ${named('difficulty')}`
    case 'EnemyPresentCount': return atLeast ? `Requires at least ${count(amount, 'party member')} in battle, including anyone knocked out.` : `Party members still in battle ${value}`
    case 'EnemyCriticalCount': return none ? 'No party member is near death' : `Party members near death ${value}`
    case 'EnemyDeadCount': return `Defeated party members ${value}`
    case 'AllyDeadCount':
      if (ally) return `Defeated allies matching ${ally} ${value}`
      if (none) return 'No defeated allies'
      return atLeast ? `At least ${count(amount, 'defeated ally', 'defeated allies')}` : `Defeated allies ${value}`
    case 'AllyPreparingAbilityCount':
    case 'AllyPreparingSpecificAbilityCount': {
      const move = variable === 'AllyPreparingAbilityCount' ? 'this move' : named('ability')
      return none ? `No ally is preparing ${move}` : `Allies preparing ${move} ${value}`
    }
    case 'SelfTurnsWithSpecificStatusApplied': return `Turns with ${named('status')} ${value}`
    case 'SelfTurnsSinceSpecificStatusApplied': return `Turns since last having ${named('status')} ${value}`
    case 'ThreatBuffUniqueCount': return `Distinct buffs on the threat target ${value}`
    case 'ThreatDebuffUniqueCount': return `Distinct debuffs on the threat target ${value}`
    case 'SelfBuffUniqueCount': return `Own distinct buffs ${value}`
    case 'SelfDebuffUniqueCount': return `Own distinct debuffs ${value}`
    case 'OneEnemyBuffUniqueCount': return `${partyMember} has distinct buffs ${value}`
    case 'OneAllyDebuffUniqueCount': return `${oneAlly} has distinct debuffs ${value}`
    case 'CanReflectForAlly': return 'Can reflect a spell for an ally'
    case 'ThreatNotImmuneToStatus': return 'Every status from this move can affect the threat target'
    case 'EnemyNotImmuneToStatusCount': return `Party members susceptible to at least one status from this move ${value}`
  }

  const subjects: Readonly<Record<string, string>> = {
    SelfStatusCount: 'The monster', SelfSpecificStatusCount: 'The monster',
    ThreatStatusCount: target, ThreatSpecificStatusCount: target,
    OneAllyStatusCount: oneAlly,
    OneEnemyStatusCount: partyMember, OneEnemySpecificStatusCount: partyMember,
    AllyTotalStatusCount: 'Living allies', EnemyTotalStatusCount: 'Living party members', EnemyTotalSpecificStatusCount: 'Living party members',
  }
  const subject = subjects[variable]
  if (!subject) return
  const status = variable.includes('Specific') ? named('status') : statusNames(context, ability, variable === 'SelfStatusCount')
  if (status === undefined) return
  if (!status) return none ? 'Status check always passes because this move lists no statuses' : undefined
  if (none) return `${subject} ${variable.includes('Total') ? 'have' : 'has'} no ${status.replaceAll(' + ', ' or ')}`
  return `${status} stacks on ${subject.toLowerCase()} ${value}`
}

export interface EnemyActionRule {
  readonly rule: EnemyRule
  readonly effect?: string
  readonly target?: string
  readonly unavailable?: string
}

const UNKNOWN_RULE: EnemyRule = { kind: 'unknown' }

export function enemyActionRule(action: NativeRecord, context?: EnemyRuleContext): EnemyActionRule {
  const conditions = context && decode(action.Conds, context.enums)
  if (!context || !conditions || typeof action.AbilityID !== 'number') return { rule: UNKNOWN_RULE }
  const ability = context.lookup('ability', action.AbilityID)?.record
  const filter = action.ApplyMonsterIDFilterToConds && typeof action.AllyMonsterIDFilter === 'number' ? action.AllyMonsterIDFilter : undefined
  const ally = filter !== undefined ? context.lookup('monster', filter)?.name ?? `monster #${filter}` : undefined
  const describe = (condition: Condition): EnemyRule => {
    if (condition.kind === 'test') {
      const { variable, comparison, amount } = condition.test
      // Unused moves pass. The counter starts at one on selection and advances on regular turns only
      if (variable === 'SelfTurnsSinceAbilityUsed' && (comparison === 'GreaterEqual' || comparison === 'Greater')) {
        return { kind: 'wait', turns: amount - (comparison === 'GreaterEqual' ? 1 : 0) }
      }
      const text = describeTest(condition.test, context, ability, ally)
      return text ? { kind: 'test', text } : UNKNOWN_RULE
    }
    const steps = condition.kind === 'any' && !ally && useThresholds(condition.children)
    if (steps) return { kind: 'uses', steps }
    return { kind: condition.kind, rules: condition.children.map(describe) }
  }
  const rule: EnemyRule = { kind: 'all', rules: conditions.map(describe) }
  // Only a mandatory count in a reviewed fixed roster can prove impossibility
  // A same-name monster in the other encounter does not satisfy an ID filter
  if (filter !== undefined && context.roster) {
    const matches = context.roster.filter(id => id === filter).length
    for (const condition of conditions) {
      const required = threshold(condition, 'AllyDeadCount', 'GreaterEqual')
      if (required !== undefined && required > matches) {
        const limit = matches === 1 ? `Only ${ally} counts.` : matches === 0 ? `Only ${ally} from the other fight counts.` : `Only ${matches} allies qualify.`
        return { rule, unavailable: `Needs ${count(required, 'defeated ally', 'defeated allies')}. ${limit}` }
      }
    }
  }
  // Target selection has its own ally filter, independent of the condition filter
  // It only applies to single-ally moves and can distinguish repeated casts of the same ability
  const targetCode = action.TargetTypeOverride ?? ability?.Target
  const targetType = typeof targetCode === 'number' && context.enums.SangAbilityTarget[targetCode]
  const single = typeof ability?.Scope === 'number' && context.enums.SangAbilityScope[ability.Scope] === 'Single'
  const target = single && targetType && ['Ally', 'OtherOnly', 'DeadAlly', 'DeadOrAlive'].includes(targetType) &&
    action.ApplyMonsterIDFilterToTargets && typeof action.AllyMonsterIDFilter === 'number'
    ? context.lookup('monster', action.AllyMonsterIDFilter)?.name : undefined
  const removesTarget = single && targetType === 'Enemy' && Array.isArray(ability.AbilityMods) &&
    ability.AbilityMods.some(mod => nativeRecord(mod) && typeof mod.Tag === 'number' && context.enums.SangAbilityModTag[mod.Tag] === 'RemoveFromBattle')
  return { rule, target, effect: removesTarget ? 'Removes one of your party members.' : undefined }
}
