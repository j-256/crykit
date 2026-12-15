import type { Character, ScenarioId } from '../domain/types'

export interface TeamAdoptionVisit {
  readonly scope: string
  readonly previewId: ScenarioId
  readonly ids: readonly string[]
  readonly undo?: readonly string[]
  readonly readinessOpen: boolean
}

type RosterEntry = Pick<Character, 'id' | 'name' | 'appearanceLabel'>

const exactName = (name?: string) => name?.trim().normalize('NFC') ?? ''

export function rosterChoices(characters: readonly RosterEntry[]) {
  const roster = new Map<string, RosterEntry[]>()
  for (const character of characters) {
    const name = exactName(character.name)
    const group = roster.get(name) ?? []
    group.push(character)
    roster.set(name, group)
  }

  const occurrences = new Map<string, number>()
  const options = characters.map(character => {
    const name = exactName(character.name)
    const total = roster.get(name)!.length
    if (total === 1) return { id: character.id, label: character.name }
    const number = (occurrences.get(name) ?? 0) + 1
    occurrences.set(name, number)
    return { id: character.id, label: [character.name, `${number} of ${total}`, character.appearanceLabel?.trim()].filter(Boolean).join(' · ') }
  })

  return { roster, options }
}

export function teamMatchOptions(names: readonly (string | undefined)[], characters: readonly RosterEntry[], assigned: readonly string[]) {
  const slots = names.map(exactName)
  const { roster, options } = rosterChoices(characters)
  // A manual choice never resolves an ambiguous name for another slot. Check both complete lists
  const next = assigned.map((chosen, index) => {
    const name = slots[index]
    if (chosen || !name || slots.indexOf(name) !== slots.lastIndexOf(name)) return chosen
    const group = roster.get(name)
    if (group?.length !== 1 || assigned.includes(group[0]!.id)) return chosen
    return group[0]!.id
  })
  return { options, suggestion: next.some((id, index) => id !== assigned[index]) ? next : undefined }
}
