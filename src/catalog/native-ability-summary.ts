import { bundledCatalogForSnapshot } from './bundled'
import { nativeDescription } from './native-description'
import { NATIVE_GAME_DATA } from './native-game'
import { nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import type { CombatValue } from '../domain/combat-expression'
import { calculateCombat } from '../domain/combat-calculations'
import { ABILITY_COSTS } from '../domain/ability-estimates'
import { skillWeaponLabel, skillWeaponRule } from '../domain/skill-weapons'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'
import { sameCatalogLegacy } from '../interchange/native'

const TARGETS: Readonly<Record<string, string>> = { Enemy: 'Enemy', Ally: 'Ally', SelfOnly: 'Self', OtherOnly: 'Another combatant', DeadAlly: 'Fallen ally', DeadOrAlive: 'Living or fallen target', DeadSelfOnly: 'Self while fallen' }
const STATS = { StrRate: 'Strength', VitRate: 'Vitality', DexRate: 'Dexterity', AgiRate: 'Agility', MndRate: 'Mind', SpiRate: 'Spirit', SpdRate: 'Speed', LckRate: 'Luck' }

export function nativeAbilitySummary(catalog: CatalogSnapshot, entity: CatalogEntity) {
  const record = nativeSourceRecord(entity)
  const snapshot = bundledCatalogForSnapshot(catalog)
  // The description decoder verifies the complete definition and native record before we interpret flags
  if (nativeIdentity(entity)?.database !== 'ability' || !record || !snapshot || !sameCatalogLegacy(catalog, snapshot) || !nativeDescription(entity)) return undefined
  const rows: [string, string][] = []
  const technical = new Set(['Category', 'Scope Locked', 'PDef As PAtk'])
  if (entity.fields.Type?.state === 'known' && entity.fields.Type.value === 'Ability') technical.add('Type')
  const name = (type: string, code: unknown) => typeof code === 'number' ? NATIVE_GAME_DATA.enums[type]?.[code] : undefined
  const target = TARGETS[name('SangAbilityTarget', record.Target) ?? '']
  if (target) {
    rows.push([record.ScopeLocked === false && (target === 'Enemy' || target === 'Ally') ? 'Default target' : 'Target', target])
    technical.add('Target')
  }
  const scope = name('SangAbilityScope', record.Scope)
  if (scope && record.HideScopeFromDescription === false && ['Single', 'Multiple', 'Everything'].includes(scope)) technical.add('Scope')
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
    rows.push(['Where to use', record.BattleDisabled ? (record.FieldEnabled ? 'Outside battle' : 'Unavailable') : record.FieldEnabled ? 'In and out of battle' : 'In battle'])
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
  const stats = Object.entries(STATS).filter(([rate]) => typeof record[rate] === 'number' && record[rate] !== 0).map(([, stat]) => stat)
  const scales = Boolean((record.ScalingPower ?? record.BasePower) || scalingAttack)
  const inputs = scales ? stats : []
  if (record.BasePAtkRate || stats.length && scalingAttack) inputs.unshift(record.PDefAsPAtk ? 'Defense' : 'Attack')
  if (inputs.length) rows.push(['Scales with', inputs.join(', ')])
  // Replace only the matching generated cost line. Exceptional signed costs keep their original facts
  let costLine: string | undefined
  if (ABILITY_COSTS.every(cost => typeof record[`${cost}Cost`] === 'number' && Number(record[`${cost}Cost`]) >= 0)) {
    const positive = ABILITY_COSTS.filter(cost => Number(record[`${cost}Cost`]) > 0)
    const amount = (cost: string) => `${record[`${cost}Cost`]}${cost === 'HP' ? '%' : ''} ${cost}`
    costLine = `Cost: ${positive.map(amount).join(', ')}.`
    const resources = positive.filter(cost => cost !== 'CT' && cost !== 'CD')
    if (resources.length) rows.push(['Cost', resources.map(amount).join(', ')])
    if (positive.includes('CT')) rows.push(['Charge time', amount('CT')])
    if (positive.includes('CD')) rows.push(['Cooldown', String(record.CDCost)])
    technical.add('Cost')
    for (const cost of ABILITY_COSTS) technical.add(`${cost} cost`)
  }
  if (record.JP === 0) technical.add('Learning cost')
  const effects: string[] = []
  if (record.HideModsFromDescription === false && Array.isArray(record.AbilityMods)) {
    for (const mod of record.AbilityMods.filter(nativeRecord)) {
      const tag = name('SangAbilityModTag', mod.Tag)
      const resource = name('SangAbilityAttribute', mod.Value1)
      if (!resource || !['HP', 'MP', 'AP'].includes(resource) || typeof mod.Value2 !== 'number' || mod.Value2 >= 0) continue
      // damageReturn uses damage before the target's remaining resource cap only for the overflow tag
      if ((tag === 'DamageReturnRateOverflow_100' || tag === 'DamageReturnRateNoOverflow_100') && !calculateCombat('heals', [record as CombatValue])) {
        const basis = tag === 'DamageReturnRateOverflow_100' ? 'damage dealt, including excess damage' : 'damage actually taken by the target'
        effects.push(`Recover ${resource} equal to ${Math.abs(mod.Value2)}% of the ${basis}.`)
      }
    }
  }
  return { rows, effects, costLine, technical }
}
