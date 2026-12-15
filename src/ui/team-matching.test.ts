import { describe, expect, it } from 'vitest'
import type { CharacterId } from '../domain/types'
import { teamMatchOptions } from './team-matching'

const roster = (...names: string[]) => names.map((name, index) => ({ name, id: `person-${index}` as CharacterId }))
const empty = ['', '', '', '']

describe('Team character matches', () => {
  it('matches unique exact names in any order and preserves unmatched slots', () => {
    const characters = roster('Tavi', 'Sol', 'Mi\u0301ra', 'ROwAn', 'Rowan the Brave')
    const result = teamMatchOptions(['Rowan', ' Míra ', 'Sol', 'Tavi'], characters, empty)
    expect(result.suggestion).toEqual(['', 'person-2', 'person-1', 'person-0'])
    expect(result.options.map(option => option.label)).toEqual(characters.map(character => character.name))
    expect(empty).toEqual(['', '', '', ''])
  })

  it('never assigns a chosen character twice or overwrites a manual choice', () => {
    const names = ['Rowan', 'Mira', 'Tavi', 'Sol']
    const characters = roster(...names)
    const matched = teamMatchOptions(names, characters, ['person-2', '', '', ''])
    expect(matched.suggestion).toEqual(['person-2', 'person-1', '', 'person-3'])
    expect(teamMatchOptions(names, characters, matched.suggestion!).suggestion).toBeUndefined()
  })

  it('checks duplicates across all members even if one was already chosen', () => {
    const characters = roster('Rowan', 'Tavi', 'Sol', 'Mira')
    const names = ['Rowan', ' Rowan ', 'Tavi', 'Mira']
    expect(teamMatchOptions(names, characters, ['person-2', '', '', '']).suggestion).toEqual(['person-2', '', 'person-1', 'person-3'])
    expect(teamMatchOptions(['Rowan', 'Mira', 'Sol', 'Sol'], roster('Rowan', 'Mira', 'Mira', 'Sol'), ['person-1', '', '', '']).suggestion).toBeUndefined()
  })

  it('distinguishes duplicate roster entries in manual choices and ignores blanks', () => {
    const characters = roster('Sol', 'Sol', 'Sol', 'Rowan').map((character, index) => ({ ...character, appearanceLabel: index === 1 ? 'Blue hair' : '' }))
    const result = teamMatchOptions([undefined, ' ', 'Sol', undefined], characters, empty)
    expect(result.suggestion).toBeUndefined()
    expect(result.options.map(option => option.label)).toEqual(['Sol · 1 of 3', 'Sol · 2 of 3 · Blue hair', 'Sol · 3 of 3', 'Rowan'])
    expect(teamMatchOptions(['Sol'], [], ['']).suggestion).toBeUndefined()
  })
})
