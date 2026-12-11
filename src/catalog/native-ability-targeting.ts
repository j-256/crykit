import { NATIVE_GAME_DATA } from './native-game'
import type { NativeRecord } from '../domain/native-game'

const TARGET_SCOPES: Readonly<Record<string, string>> = { Single: 'One target', Multiple: 'All targets on one side', Everything: 'All targets on both sides' }
const TARGETS: Readonly<Record<string, string>> = { Enemy: 'Enemy', Ally: 'Ally', SelfOnly: 'Self', OtherOnly: 'Another combatant', DeadAlly: 'Fallen target', DeadOrAlive: 'Living or fallen target', DeadSelfOnly: 'Self while fallen' }
// With ScopeLocked, non-enemy target types are confined to the user's side
const LOCKED_TARGETS: Readonly<Record<string, string>> = { ...TARGETS, OtherOnly: 'Another ally', DeadAlly: 'Fallen ally', DeadOrAlive: 'Living or fallen ally' }

export function nativeAbilityTargeting(record: NativeRecord) {
  const name = (type: string, code: unknown) => typeof code === 'number' ? NATIVE_GAME_DATA.enums[type]?.[code] : undefined
  const scope = name('SangAbilityScope', record.Scope)
  const targetType = name('SangAbilityTarget', record.Target)
  // Scope counts combatants; an unlocked Ally or Enemy only selects the initial cursor side
  const defaultTarget = record.ScopeLocked === false && (targetType === 'Enemy' || targetType === 'Ally')
  const target = typeof record.ScopeLocked === 'boolean' && targetType ? (record.ScopeLocked ? LOCKED_TARGETS : TARGETS)[targetType] : undefined
  return { scope, scopeLabel: scope && TARGET_SCOPES[scope], target, restriction: defaultTarget ? undefined : target, defaultTarget }
}
