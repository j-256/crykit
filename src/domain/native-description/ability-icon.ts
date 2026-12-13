import type { NativeRecord } from '../native-game'
import type { NativeDescriptionContext } from './context.ts'
import { REVIEWED_DESCRIPTION_VERSIONS } from './model.ts'
import { nativeDescriptionRecord } from './records.ts'

const SCHOLAR_JOB = 13
const SUMMONER_JOB = 21
const SCROLL_ITEM = 263

// HAbility.GetCategory compares weapon pairs in database order, even when the menu label reverses them
const WEAPON_ICONS: Readonly<Record<string, string>> = {
  Dagger: 'dagger', Katana: 'katana', Scythe: 'scythe', Bow: 'bow', Unarmed: 'unarmed',
  'Sword/Rapier': 'rapier/sword', 'Sword/Spear': 'spear/sword', 'Axe/Dagger': 'axe/dagger',
  'Axe/Unarmed': 'axe/unarmed', 'Dagger/Rapier': 'dagger/rapier', 'Spear/Staff': 'staff/spear', 'Staff/Unarmed': 'unarmed/staff',
}

export function abilityIcon(context: NativeDescriptionContext, record: NativeRecord, modifiers: readonly NativeRecord[], hasStance: boolean, heals: boolean): string | undefined {
  const { snapshot, mode, enumName } = context
  // WindowHelper.DrawAbilityIcon uses explicit artwork before the standard job rules
  if (!REVIEWED_DESCRIPTION_VERSIONS.includes(snapshot.source.gameVersion) || record.TexturePath || record.IsBasic) return undefined
  if (hasStance) return record.IsMAbil ? 'skill:magic stance' : 'skill:stance'
  if (record.IsPAbil) {
    if (!Array.isArray(record.EnabledWeaponTypes)) return undefined
    const weapons = record.EnabledWeaponTypes.map(id => enumName('EquipmentType', id))
    if (weapons.length < 2 && record.EnabledUnarmed) weapons.push('Unarmed')
    if (!weapons.length || weapons.length > 2) return 'skill:weapon skill'
    const key = WEAPON_ICONS[weapons.join('/')]
    return key ? `skill:${key} skill` : undefined
  }
  if (record.IsMAbil) {
    const inCommand = (job: number) => {
      const ids = nativeDescriptionRecord(snapshot, 'job', job, mode)?.AbilityIDs
      return Array.isArray(ids) && ids.includes(record.ID)
    }
    if (inCommand(SCHOLAR_JOB)) return 'skill:monster magic'
    if (inCommand(SUMMONER_JOB)) return 'skill:summon magic'
    if (enumName('SangAbilityAttribute', record.Attribute) === 'HP') {
      // Damages checks target rates only and takes precedence over Heals for mixed effects
      const damages = [record.BasePower, record.BasePAtkRate, record.ScalingPower, record.ScalingPAtkRate].some(value => typeof value === 'number' && value > 0)
        || modifiers.some(mod => /^DamageRate(Current|Missing|Max)_100$/.test(enumName('SangAbilityModTag', mod.Tag) ?? '') && typeof mod.Value1 === 'number' && mod.Value1 > 0)
      if (damages) return 'skill:black magic'
      if (heals) return 'skill:white magic'
    }
    return 'skill:green magic'
  }
  // Only ordinary skills inherit consumed artwork. Elemental seals retain their weapon icon
  const item = modifiers.find(mod => enumName('SangAbilityModTag', mod.Tag) === 'ConsumeItem')?.Value1
  if (typeof item === 'number') return item === SCROLL_ITEM ? 'skill:scroll' : `consumed-item:${item}`
  return 'skill:ability'
}
