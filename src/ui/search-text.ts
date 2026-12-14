// Fold spelling differences for discovery only. Preserve punctuation in costs and stat changes
export function searchText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/(\p{L})['\u2018\u2019](?=\p{L})/gu, '$1')
}

function searchPhrase(value: string) {
  return searchText(value).trim().replace(/\s+/g, ' ')
}

export function searchTerms(value: string) {
  const phrase = searchPhrase(value)
  return { phrase, tokens: phrase ? [...new Set(phrase.split(' '))] : [] }
}

// Avoid repeating record identifiers unless different search targets would share the same label
export function duplicateSearchLabels<T>(items: readonly T[], label: (item: T) => string) {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const item of items) {
    const text = label(item)
    if (seen.has(text)) repeated.add(text)
    seen.add(text)
  }
  return (item: T) => repeated.has(label(item))
}

const RANK = { exact: 0, alias: 1, prefix: 2, contains: 3, words: 4, qualified: 5, partial: 6, details: 7 } as const

// Score once per match before sorting. Empty searches retain the existing browse order
export function nameMatchRank({ phrase, tokens }: ReturnType<typeof searchTerms>, title: string, aliases: readonly string[] = [], primaryName?: string) {
  if (!phrase) return RANK.details
  const name = searchPhrase(title)
  // A label that distinguishes encounters must not demote the monster's name to an alias
  if (name === phrase || (primaryName && searchPhrase(primaryName) === phrase)) return RANK.exact
  const alternateNames = aliases.map(alias => searchText(alias).trim())
  if (alternateNames.includes(phrase)) return RANK.alias
  if (name.startsWith(phrase)) return RANK.prefix
  if (name.includes(phrase)) return RANK.contains
  if (tokens.every(token => name.includes(token))) return RANK.words
  if (tokens.length > 1 && ` ${phrase} `.includes(` ${name} `)) return RANK.qualified
  if (tokens.some(token => name.includes(token) || alternateNames.some(alias => alias.includes(token)))) return RANK.partial
  return RANK.details
}
