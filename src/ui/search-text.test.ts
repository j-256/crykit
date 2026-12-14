import { describe, expect, it } from 'vitest'
import { nameMatchRank, searchTerms, searchText } from './search-text'

describe('search relevance', () => {
  it('puts the requested name and aliases before partial names and incidental mentions', () => {
    const query = searchTerms('  FIRE  ')
    const ranks = [
      nameMatchRank(query, 'Fire'),
      nameMatchRank(query, 'Ember', ['Fire']),
      nameMatchRank(query, 'Fire Seal'),
      nameMatchRank(query, 'En-Fire'),
      nameMatchRank(query, 'Blackout'),
    ]
    expect(new Set(ranks).size).toBe(ranks.length)
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
  })

  it('treats both the original name and its full encounter label as exact matches', () => {
    const title = 'Rival · Final battle'
    for (const query of ['rival', 'rival · final battle']) {
      const terms = searchTerms(query)
      expect(nameMatchRank(terms, title, [], 'Rival')).toBe(nameMatchRank(terms, query))
    }
    const terms = searchTerms('rival battle')
    expect(nameMatchRank(terms, title, [], 'Rival')).toBeLessThan(nameMatchRank(terms, 'Rival'))
  })

  it('accepts reordered name fragments, typographic apostrophes and compatibility characters', () => {
    const query = searchTerms('  SHI   Ｉron ')
    expect(nameMatchRank(query, 'Iron Shield')).toBeLessThan(nameMatchRank(query, 'Shield of Flame'))
    const qualified = searchTerms('item potion')
    expect(nameMatchRank(qualified, 'Potion')).toBeLessThan(nameMatchRank(qualified, 'Large Potion'))
    expect(searchText("Cleric's Hood")).toBe(searchText('Clerics Hood'))
    expect(searchText('Cleric\u2019s Hood')).toBe(searchText("Cleric's Hood"))
    expect(searchTerms('MP +20').tokens).toEqual(['mp', '+20'])
    expect(searchTerms('  ').tokens).toEqual([])
  })
})
