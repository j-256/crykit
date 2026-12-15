import { parseCatalogSourceId } from '../../domain/source-identity'
import type { AppRoute, RouteQuery } from './types'

const LOCATION = /^(?:base|region|mod\/[^/]+|imported\/[^/]+)\/(?:0|[1-9]\d*)$/

export function baseMarkerRoute(id: number): AppRoute {
  return { page: { page: 'map' }, overlays: [], query: { marker: [`base:entity:${id}`] } }
}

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

// A map address carries a destination only, even when an older link includes a local setup or load order
function locationQuery({ marker, x, z, layer }: RouteQuery): RouteQuery {
  return { ...(marker && { marker }), ...(x && { x }), ...(z && { z }), ...(layer && { layer }) }
}

function isCoordinate(values?: readonly string[]) {
  if (values?.length !== 1) return false
  const value = Number(values[0])
  return Number.isFinite(value) && String(value) === values[0]
}

export function readMapQuery(query: RouteQuery, location?: string): RouteQuery | undefined {
  if (location && query.marker || query.layer && query.layer.length !== 1 || query.marker && query.marker.length !== 1) return undefined
  const marker = location ?? query.marker?.[0]
  // Coordinates are a complete fallback for a source-qualified location, never a way to move a native marker
  if (query.x || query.z) {
    if (!marker?.startsWith('crystal-project/') || !markerPath(marker) || !isCoordinate(query.x) || !isCoordinate(query.z) || !query.layer || !/^(0|[1-9]\d*)$/.test(query.layer[0])) return undefined
  }
  return locationQuery({ ...query, ...(location && { marker: [location] }) })
}

export function formatMapQuery(query: RouteQuery) {
  const params = { ...locationQuery(query) }
  const path = query.marker?.length === 1 ? markerPath(query.marker[0]) : undefined
  if (path) delete params.marker
  return { path, params }
}
