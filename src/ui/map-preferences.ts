import { parseCatalogSourceId, parseSourceRevision } from '../domain/source-identity'
import type { ModCatalogPin } from '../domain/types'
import { readSelectionPreference, writeSelectionPreference } from '../workspace/profile-selection'

// Separate versions by storage key so a downgrade cannot overwrite a newer format
const MAP_PREFERENCES = 'crykit-map-preview-v1'
export const PREVIEW_SETUP = 'preview'
export interface MapPreferences {
  readonly setupId: string
  readonly previewKeys: readonly string[]
}

export function parseMapPin(key: string): ModCatalogPin | undefined {
  try {
    const pair: unknown = JSON.parse(key)
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(part => typeof part === 'string')) return
    const [catalogId, catalogRevisionId] = pair
    const source = parseCatalogSourceId(catalogId)
    if (!source || (source.origin !== 'mod' && source.origin !== 'imported') || !parseSourceRevision(source.origin, catalogRevisionId)) return
    return { catalogId, catalogRevisionId } as ModCatalogPin
  } catch { return undefined }
}

export function readMapPreferences(): MapPreferences | undefined {
  try {
    const raw = readSelectionPreference(MAP_PREFERENCES, 'device')
    if (!raw) return
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || !('setupId' in value) || typeof value.setupId !== 'string' || !value.setupId) return
    if (!('previewKeys' in value) || !Array.isArray(value.previewKeys)) return
    // Never apply a partial load order from a damaged preference
    const sources = new Set<string>()
    for (const key of value.previewKeys) {
      const pin = typeof key === 'string' && parseMapPin(key)
      if (!pin || sources.has(pin.catalogId)) return
      sources.add(pin.catalogId)
    }
    return { setupId: value.setupId, previewKeys: value.previewKeys }
  } catch { return undefined }
}

export function saveMapPreferences(value: MapPreferences): boolean {
  try {
    writeSelectionPreference(MAP_PREFERENCES, JSON.stringify(value), 'device')
    return true
  } catch { return false }
}
