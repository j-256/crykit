import { bundledCatalogForSnapshot } from './bundled'
import { nativeDescription } from './native-description'
import { NATIVE_GAME_DATA } from './native-game'
import { nativeIdentity, nativeRecord, nativeSourceRecord, type NativeIdentity } from '../domain/native-game'
import { sameValue } from '../domain/definition-values'
import type { CombatValue } from '../domain/combat-expression'
import { calculateCombat } from '../domain/combat-calculations'
import { ABILITY_COSTS } from '../domain/ability-estimates'
import { skillWeaponLabel, skillWeaponRule } from '../domain/skill-weapons'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'
import { sameCatalogLegacy } from '../interchange/native'

const SCALING_EXAMPLE_POINTS = 10
const PERCENT = 100

const TARGET_SCOPES: Readonly<Record<string, string>> = { Single: 'One target', Multiple: 'All targets on one side', Everything: 'All targets on both sides' }
const TARGETS: Readonly<Record<string, string>> = { Enemy: 'Enemy', Ally: 'Ally', SelfOnly: 'Self', OtherOnly: 'Another combatant', DeadAlly: 'Fallen target', DeadOrAlive: 'Living or fallen target', DeadSelfOnly: 'Self while fallen' }
// With ScopeLocked, non-enemy target types are confined to the user's side
const LOCKED_TARGETS: Readonly<Record<string, string>> = { ...TARGETS, OtherOnly: 'Another ally', DeadAlly: 'Fallen ally', DeadOrAlive: 'Living or fallen ally' }
export const ABILITY_STAT_RATES = { StrRate: 'Strength', VitRate: 'Vitality', DexRate: 'Dexterity', AgiRate: 'Agility', MndRate: 'Mind', SpiRate: 'Spirit', SpdRate: 'Speed', LckRate: 'Luck' }

function monsterUsers(catalog: CatalogSnapshot, snapshot: CatalogSnapshot, identity: NativeIdentity) {
  const monsters = new Map<number, CatalogEntity>()
  // A mode-specific monster replaces its base action list, even when it drops the ability
  for (const monster of Object.values(snapshot.entities)) {
    const origin = nativeIdentity(monster)
    if (origin?.database !== 'monster' || origin.mode !== 'base' && origin.mode !== identity.mode) continue
    if (origin.mode === identity.mode || !monsters.has(origin.databaseId)) monsters.set(origin.databaseId, monster)
  }
  return [...monsters.values()].filter(monster => {
    const actions = nativeSourceRecord(monster)?.Actions
    return Array.isArray(actions) && actions.some(action => nativeRecord(action) && action.AbilityID === identity.databaseId)
      && sameValue(monster, catalog.entities[monster.id])
  }).sort((left, right) => left.name.localeCompare(right.name))
}

export function nativeAbilitySummary(catalog: CatalogSnapshot, entity: CatalogEntity) {
  const identity = nativeIdentity(entity)
  const record = nativeSourceRecord(entity)
  const snapshot = bundledCatalogForSnapshot(catalog)
  // The description decoder verifies the complete definition and native record before we interpret flags
  if (identity?.database !== 'ability' || !record || !snapshot || !sameCatalogLegacy(catalog, snapshot) || !nativeDescription(entity)) return undefined
  const rows: [string, string][] = []
  const technical = new Set(['Category', 'Scope Locked', 'PDef As PAtk'])
  if (entity.fields.Type?.state === 'known' && entity.fields.Type.value === 'Ability') technical.add('Type')
  const name = (type: string, code: unknown) => typeof code === 'number' ? NATIVE_GAME_DATA.enums[type]?.[code] : undefined
  const targetType = name('SangAbilityTarget', record.Target)
  const target = (record.ScopeLocked ? LOCKED_TARGETS : TARGETS)[targetType ?? '']
  const defaultTarget = record.ScopeLocked === false && (targetType === 'Enemy' || targetType === 'Ally')
  const scope = name('SangAbilityScope', record.Scope)
  // Scope selects one battler, one side, or both sides before battle modifiers. Target controls eligibility
  const scopeLabel = TARGET_SCOPES[scope ?? '']
  if (scopeLabel) {
    technical.add('Scope')
    if (record.HideScopeFromDescription === false) rows.push(['Targets', scopeLabel])
  }
  if (target) {
    if (!defaultTarget) rows.push(['Target restriction', target])
    technical.add('Target')
  }
  const attribute = name('SangAbilityAttribute', record.Attribute)
  if (attribute && ['HP', 'MP', 'AP'].includes(attribute)) {
    rows.push(['Affected resource', attribute])
    technical.add('Attribute')
  }
  const element = name('ElementType', record.Element)
  if (element) rows.push(['Element', element])
  // An unset base element can still be affected by battle rules and equipment
  if (record.Element === null || element) technical.add('Element')
  if (typeof record.BattleDisabled === 'boolean' && typeof record.FieldEnabled === 'boolean') {
    if (record.BattleDisabled || record.FieldEnabled) rows.push(['Where to use', record.BattleDisabled ? (record.FieldEnabled ? 'Outside battle' : 'Unavailable') : 'In and out of battle'])
    technical.add('Battle Disabled')
    technical.add('Field Enabled')
  }
  const weapons = skillWeaponRule(entity)
  if (weapons.state === 'known') {
    if (weapons.value.kind === 'weaponSkill') rows.push(['Weapon', skillWeaponLabel(weapons)])
    technical.add('Enabled Weapon Types')
    technical.add('Enabled Unarmed')
  }
  // Null scaling terms inherit their base terms in the power formula
  const scalingAttack = record.ScalingPAtkRate ?? record.BasePAtkRate
  const rates = Object.entries(ABILITY_STAT_RATES).filter(([rate]) => typeof record[rate] === 'number' && record[rate] !== 0)
  const stats = rates.map(([, stat]) => stat)
  const scales = Boolean((record.ScalingPower ?? record.BasePower) || scalingAttack)
  const inputs = scales ? [...stats] : []
  if (record.BasePAtkRate || stats.length && scalingAttack) inputs.unshift(record.PDefAsPAtk ? 'Defense' : 'Attack')
  const scalingPower = record.ScalingPower ?? record.BasePower
  const singleRate = rates.length === 1 ? rates[0] : undefined
  if (record.HideDamageFromDescription === false && typeof record.BasePower === 'number' && record.BasePower > 0) rows.push(['Base power', String(record.BasePower)])
  // With one full-weight stat and no attack term, ten points add exactly one tenth of scaling power
  const extraPower = typeof scalingPower === 'number' ? SCALING_EXAMPLE_POINTS * scalingPower / PERCENT : 0
  let scalingHelp: string | undefined
  if (inputs.length) {
    rows.push(['Scales with', inputs.join(', ')])
    if (record.HideDamageFromDescription === false && singleRate && record[singleRate[0]] === PERCENT && record.BasePAtkRate === 0 && scalingAttack === 0 && extraPower > 0 && Number.isInteger(extraPower)) {
      scalingHelp = `Every ${SCALING_EXAMPLE_POINTS} ${singleRate[1]} adds ${extraPower} power before battle modifiers. Fractional power rounds toward zero.`
    } else if (record.HideDamageFromDescription === false) {
      const attack = record.PDefAsPAtk ? 'Defense' : 'Attack'
      const terms: string[] = []
      if (record.BasePAtkRate) terms.push(`Base power includes ${record.BasePAtkRate}% of ${attack}.`)
      if (scales && rates.length) {
        terms.push(`Scaling uses ${rates.map(([rate, stat]) => `${record[rate]}% of ${stat}`).join(', ')}.`)
        if (typeof scalingPower === 'number') terms.push(`Multiply each weighted stat by ${scalingAttack ? `(${scalingPower} + ${scalingAttack}% of ${attack})` : scalingPower}, then divide by 100. Fractions round toward zero at each step.`)
      }
      scalingHelp = terms.join(' ')
    }
  }
  // Replace only the matching generated cost line. Exceptional signed costs keep their original facts
  let costLine: string | undefined
  if (ABILITY_COSTS.every(cost => typeof record[`${cost}Cost`] === 'number' && Number(record[`${cost}Cost`]) >= 0)) {
    const positive = ABILITY_COSTS.filter(cost => Number(record[`${cost}Cost`]) > 0)
    const amount = (cost: string) => `${record[`${cost}Cost`]}${cost === 'HP' ? '%' : ''} ${cost}`
    costLine = `Cost: ${positive.map(amount).join(', ')}.`
    const resources = positive.filter(cost => cost !== 'CT' && cost !== 'CD')
    if (resources.length) rows.push(['Cost', resources.map(amount).join(', ')])
    if (positive.includes('CT')) rows.push(['Charge time', amount('CT')])
    if (positive.includes('CD')) rows.push(['Cooldown', `${record.CDCost} ${record.CDCost === 1 ? 'turn' : 'turns'}`])
    technical.add('Cost')
    for (const cost of ABILITY_COSTS) technical.add(`${cost} cost`)
  }
  if (record.JP === 0) technical.add('Learning cost')
  const effects: string[] = []
  let scopeLine: string | undefined
  if (record.HideModsFromDescription === false && Array.isArray(record.AbilityMods)) {
    for (const mod of record.AbilityMods.filter(nativeRecord)) {
      const tag = name('SangAbilityModTag', mod.Tag)
      const resource = name('SangAbilityAttribute', mod.Value1)
      if (!resource || !['HP', 'MP', 'AP'].includes(resource) || typeof mod.Value2 !== 'number' || mod.Value2 >= 0) continue
      // damageReturn uses damage before the target's remaining resource cap only for the overflow tag
      if ((tag === 'DamageReturnRateOverflow_100' || tag === 'DamageReturnRateNoOverflow_100') && !calculateCombat('heals', [record as CombatValue])) {
        if (resource === 'HP' && attribute === 'HP' && scope === 'Single' && !record.HideScopeFromDescription && !record.HideDamageFromDescription && mod.Value2 === -100 && tag === 'DamageReturnRateOverflow_100') {
          effects.push("Damages one target and heals the user by the same amount. Damage beyond the target's remaining HP still counts toward healing.")
          scopeLine = 'Single target ability.'
          continue
        }
        const basis = tag === 'DamageReturnRateOverflow_100' ? 'damage dealt, including excess damage' : 'damage actually taken by the target'
        effects.push(`Recover ${resource} equal to ${Math.abs(mod.Value2)}% of the ${basis}.`)
      }
    }
  }
  return { rows: rows.filter(([label]) => !scopeLine || label !== 'Affected resource'), effects, costLine, scopeLine, scalingHelp, defaultTarget, technical, monsters: monsterUsers(catalog, snapshot, identity) }
}
