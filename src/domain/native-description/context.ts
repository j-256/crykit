import { nativeRecord, type NativeGameSnapshot, type NativeRecord } from '../native-game'
import type { JsonValue } from '../types'
import { REVIEWED_DESCRIPTION_VERSIONS, MAX_TEXT_LENGTH, MAX_REFERENCE_DEPTH, PERCENT, type NativeDescription, type AppliedStatus, type BattleStartStatus } from './model.ts'
import { nativeDescriptionRecord } from './records.ts'
import { nativeVocabularyText } from './templates.ts'

export function createNativeDescriptionContext(snapshot: NativeGameSnapshot, mode: string, depth: number, describeChild: (family: string, record: NativeRecord, depth: number, isItem: boolean) => NativeDescription) {
  const lines: (string | AppliedStatus)[] = []
  const equipmentDisplayLines = new Map<number, string | BattleStartStatus>()
  const unresolved: string[] = []
  const system = snapshot.databases.system
  const vocabulary = nativeRecord(system) && nativeRecord(system.Vocab) ? system.Vocab : {}
  const general = nativeRecord(vocabulary.General) ? vocabulary.General : {}
  const battle = nativeRecord(system) && nativeRecord(system.BattleConfig) ? system.BattleConfig : {}
  const staticKeys = ['StrWhileUnarmedBonusFlat', 'HealMultiWithPenaltyRate', 'PerfectHitAtChanceOrHigher', 'PDmgIncreasesMaxHPAbsorbRate', 'PDmgIncreasesMaxHPDecayRate', 'PerfectDodgeAtChanceOrLower', 'TargetSingleWithBonusRate']
  const specials: Record<string, string> = Object.fromEntries(staticKeys.flatMap(key => typeof battle[key] === 'number' && Number.isSafeInteger(battle[key]) ? [[key, String(battle[key])]] : []))
  // StringInterpreter.AppendSpecial uses a fixed defense cap and omits the suffix for 1:1 conversion
  if (REVIEWED_DESCRIPTION_VERSIONS.includes(snapshot.source.gameVersion)) Object.assign(specials, { PDefMax: '9999', MDefMax: '9999', ConvertMpToApRatio: '', ConvertApToMpRatio: '' })
  // AppendSpecial displays the AP cost factor as a multiplier, omitting a neutral factor
  const rate = battle.DamageBonusFromAPCostRate
  if (REVIEWED_DESCRIPTION_VERSIONS.includes(snapshot.source.gameVersion) && typeof rate === 'number' && Number.isSafeInteger(rate) &&
    typeof general.WinAbilityMod_Times_p1 === 'string' && typeof general.WinAbilityMod_Times_p2 === 'string' && typeof general.Decimal === 'string') {
    const factor = String(rate / PERCENT).replace('.', general.Decimal)
    specials.DamageBonusFromAPCostRate = rate === PERCENT ? '' : general.WinAbilityMod_Times_p1 + factor + general.WinAbilityMod_Times_p2
  }
  if (typeof battle.DualWieldPAtkRate === 'number') specials.DualWieldPAtkPenalty = String(PERCENT - battle.DualWieldPAtkRate)
  if (typeof battle.TwoHandedPAtkFlat === 'number' && typeof battle.TwoHandedPAtkRate === 'number') specials.TwoHandedPAtkBonus = [battle.TwoHandedPAtkFlat ? String(battle.TwoHandedPAtkFlat) : '', battle.TwoHandedPAtkRate ? `${battle.TwoHandedPAtkRate}%` : ''].filter(Boolean).join(' & ')
  const sourceText = (text: string): string | undefined => {
    // Only reviewed reference and static-setting tokens expand; source text never executes
    if (text.length > MAX_TEXT_LENGTH) return undefined
    let expanded = text.replace(/@([AIEJMS])(\d+)\.(Name|Command)/g, (token, type: string, id: string, property: string) => {
      const family = ({ A: 'ability', I: 'item', E: 'equipment', J: 'job', M: 'monster', S: 'status' } as const)[type as 'A']
      const target = nativeDescriptionRecord(snapshot, family, Number(id), mode)
      const value = target?.[property === 'Command' && type === 'J' ? 'AbilitiesName' : property]
      return typeof value === 'string' ? value : token
    })
    for (const key of Object.keys(specials).sort((left, right) => right.length - left.length)) expanded = expanded.replaceAll(`@X.${key}`, specials[key]!)
    return nativeVocabularyText(expanded, general, false)
  }
  const add = (text: string | undefined, reason?: string) => {
    if (text?.trim()) lines.push(text.trim())
    else if (reason) unresolved.push(reason)
  }
  const vocab = (key: string) => typeof general[key] === 'string' ? nativeVocabularyText(general[key] as string, general, false) : undefined
  const join = (...parts: (string | number | undefined)[]) => parts.some(part => part === undefined) ? undefined : parts.join('')
  const name = (database: string, id: JsonValue | undefined, key = 'Name'): string | undefined => {
    const target = typeof id === 'number' ? nativeDescriptionRecord(snapshot, database, id, mode) : undefined
    return target && typeof target[key] === 'string' ? target[key] as string : undefined
  }
  const enumName = (type: string, id: JsonValue | undefined) => typeof id === 'number' ? snapshot.enums[type]?.[String(id)] : undefined
  const listName = (key: string, id: JsonValue | undefined) => {
    const values = vocabulary[key]
    return Array.isArray(values) && typeof id === 'number' && typeof values[id] === 'string' ? nativeVocabularyText(values[id] as string, general) : undefined
  }
  const child = (database: string, id: JsonValue | undefined, item = false) => {
    const target = typeof id === 'number' ? nativeDescriptionRecord(snapshot, database, id, mode) : undefined
    // Each nested family inherits the depth budget, including cycles through item abilities and statuses
    if (!target || depth >= MAX_REFERENCE_DEPTH) { unresolved.push(`Unresolved ${database} description`); return undefined }
    const result = describeChild(database, target, depth + 1, item)
    // Callers can group child lines with their trigger, but child diagnostics must still mark the parent incomplete
    unresolved.push(...result.unresolved)
    return result
  }
  const appendAbility = (id: number, item = false) => {
    const ability = child('ability', id, item)
    // Triggered abilities carry the status identity through the passive or item that invokes them
    if (ability) lines.push(...(ability.statusLines ?? ability.lines))
  }
  return { snapshot, mode, depth, lines, equipmentDisplayLines, unresolved, vocabulary, general, sourceText, add, vocab, join, name, enumName, listName, child, appendAbility }
}

export type NativeDescriptionContext = ReturnType<typeof createNativeDescriptionContext>
