import { nativeInteger } from './native-number.ts'

export const LEVEL_REQUIREMENTS_EDITOR_VERSION = 36
export const LEVEL_REQUIREMENTS_PC_VERSION = '1.7.1.3'

// PC 1.7.1.3 checks character level independently of learning cost and job rank
export const LEVEL_REQUIRED_TAG = 33
type RecordData = Readonly<Record<string, unknown>>
type Requirement = number | null | undefined

// Absence permits use, while an unreadable threshold must stay unresolved
function threshold(value: unknown): Requirement {
  return nativeInteger(value) ? value : null
}

export function equipmentLevel(record?: RecordData): Requirement {
  if (record?.IsLevelRequired === undefined || record.IsLevelRequired === false) return undefined
  return record.IsLevelRequired === true ? threshold(record.Level) : null
}

export function abilityLevel(record?: RecordData): Requirement {
  // HAbility.GetTagValue1 takes the first matching modifier, even when tags repeat
  if (!Array.isArray(record?.AbilityMods)) return undefined
  const first = record.AbilityMods.find(mod => mod?.Tag === LEVEL_REQUIRED_TAG)
  return first ? threshold(first.Value1) : undefined
}

export function levelIssue(required: Requirement, level?: number | null) {
  if (required === undefined) return undefined
  if (required === null) return { status: 'undetermined', reason: 'Minimum character level is unknown' } as const
  if (level == null) return { status: 'undetermined', reason: `Requires level ${required}. Character level is unknown` } as const
  if (level < required) return { status: 'invalid', reason: `Requires level ${required} (character level ${level})` } as const
  return undefined
}
