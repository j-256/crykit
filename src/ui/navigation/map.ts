import { parseCatalogSourceId, parseSourceRevision } from '../../domain/source-identity'
import type { RouteQuery } from './types'

const LOCATION = /^(?:base|region|mod\/[^/]+|imported\/[^/]+)\/(?:0|[1-9]\d*)$/

export function mapLocation(segments: readonly string[]) {
  const kind = segments[1]
  const consumed = kind === 'mod' || kind === 'imported' ? 4 : 3
  const path = segments.slice(1, consumed).join('/')
  if (!LOCATION.test(path)) return undefined
  const id = segments[consumed - 1]
  if (kind === 'region') return { marker: `region:${id}`, consumed }
  if (kind === 'base') return { marker: `base:entity:${id}`, consumed }
  const source = `crystal-project/${kind}/${segments[2]}`
  return parseCatalogSourceId(source) ? { marker: `${source}:entity:${id}`, consumed } : undefined
}

function markerPath(marker: string): string | undefined {
  const path = marker.replace(/^crystal-project\//, '').replace(':entity:', '/').replace(/^region:/, 'region/')
  const parsed = mapLocation(['map', ...path.split('/')])
  return parsed?.marker === marker ? '/' + path : undefined
}

// Catalog keys are scoped by origin. An imported fingerprint and a bundled slug may look identical
function pinName(value: string): string | undefined {
  try {
    const pair: unknown = JSON.parse(value)
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(part => typeof part === 'string')) return undefined
    const [catalog, revision] = pair
    const source = parseCatalogSourceId(catalog)
    if (!source || (source.origin !== 'mod' && source.origin !== 'imported') || !parseSourceRevision(source.origin, revision)) return undefined
    return `${source.origin === 'imported' ? 'imported:' : ''}${source.key}@${revision}`
  } catch {
    return undefined
  }
}

function pinValue(name: string): string | undefined {
  const parts = name.split('@')
  if (parts.length !== 2) return undefined
  const source = name.startsWith('imported:') ? 'imported/' + parts[0].slice('imported:'.length) : 'mod/' + parts[0]
  const pair = JSON.stringify(['crystal-project/' + source, parts[1]])
  return pinName(pair) === name ? pair : undefined
}

export function readMapQuery(query: RouteQuery, location?: string): RouteQuery | undefined {
  if (location && query.marker || query.layer && query.layer.length !== 1 || query.marker && query.marker.length !== 1) return undefined
  if (query.gameSetup && query.gameSetup.length !== 1) return undefined
  if (query.mods?.includes('none') && query.mods.length !== 1) return undefined
  const { mod } = query
  const rest = { ...query }
  delete rest.mod
  if (location) rest.marker = [location]
  if (mod) {
    if (rest.mods || rest.gameSetup) return undefined
    const pins = mod.map(pinValue)
    if (!pins.every(pin => pin !== undefined)) return undefined
    rest.mods = pins
  }
  return rest
}

export function formatMapQuery(query: RouteQuery) {
  const params = { ...query }
  const path = query.marker?.length === 1 ? markerPath(query.marker[0]) : undefined
  if (path) delete params.marker
  // Keep a legacy list together if one pin cannot be expressed in the compact grammar
  const names = query.mods?.map(pinName)
  if (!params.gameSetup && names?.length && names.every(name => name !== undefined)) {
    delete params.mods
    return { path, params: { mod: names, ...params } }
  }
  return { path, params }
}
