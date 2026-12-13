import type { CatalogEntity } from '../domain/types'

export const NATIVE_GAME_SOURCE_ID = /^native-game:(windows|macos):(\d+\.\d+\.\d+(?:\.\d+)?)$/

export function starterSourceLabel(sourceId: string): string | undefined {
  const mod = /^bundled-mod:([a-z0-9-]+):(.+)$/.exec(sourceId)
  if (mod) return `${mod[1]!.split('-').map(word => word[0]!.toUpperCase() + word.slice(1)).join(' ')} ${mod[2]} export`
  const native = NATIVE_GAME_SOURCE_ID.exec(sourceId)
  if (native) return `${native[1] === 'macos' ? 'macOS' : 'Windows'} ${native[2]} game files`
  try {
    const url = new URL(sourceId)
    if (url.hostname !== 'crystal-project.fandom.com') return undefined
    const page = url.pathname.split('/wiki/')[1]
    return page ? `Community wiki · ${decodeURIComponent(page).replaceAll('_', ' ')}` : 'Community wiki'
  } catch {
    return undefined
  }
}

export function starterEntitySourceLabel(entity: Pick<CatalogEntity, 'sources'>): string | undefined {
  const labels = Array.from(new Set(entity.sources
    .map((source) => starterSourceLabel(source.sourceId))
    .filter((label): label is string => label !== undefined)))
  return labels.length > 0 ? labels.join(' · ') : undefined
}
