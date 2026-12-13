// Extend only after reviewing StringInterpreter special values, reaction triggers and ability icon precedence
export const REVIEWED_DESCRIPTION_VERSIONS: readonly string[] = ['1.7.0.1', '1.7.1.3']

export interface BattleStartStatus {
  readonly statusId: number
  readonly name: string
  readonly durationAndChance: string
  readonly effects: readonly string[]
}

export interface AppliedStatus {
  readonly statusId: number
  readonly name: string
  readonly label: string
  readonly qualifier: string
  readonly text: string
  readonly effects: readonly string[]
}

export interface NativeDescription {
  readonly statusLines?: readonly (string | AppliedStatus)[]
  readonly abilityIcon?: string
  readonly effectLines?: readonly string[]
  readonly power?: { readonly label: string; readonly expression: string }
  readonly equipmentLines?: readonly (string | BattleStartStatus)[]
  readonly lines: readonly string[]
  readonly complete: boolean
  readonly unresolved: readonly string[]
}

export const MAX_TEXT_LENGTH = 16_384

export const MAX_REFERENCE_DEPTH = 4

export const PERCENT = 100

export const ATTRIBUTES = Object.freeze({ HP: 'HP', MP: 'MP', AP: 'AP' })
