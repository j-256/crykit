import { MAX_ID_LENGTH } from '../../domain'

export const COLLECTION_ID_RESERVED_SEGMENTS = new Set(['new', 'search', 'stock', 'pick', 'definitions', 'corrections', 'correct'])

export const ENTITY_ID_RESERVED_SEGMENTS = new Set([...COLLECTION_ID_RESERVED_SEGMENTS, 'edit', 'field'])

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

export const MAX_ROUTE_LENGTH = 16_384

export const DEFAULT_PICKER_LIMIT = 100

export function boundedOpaque(value: unknown, maxLength = MAX_ID_LENGTH): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && !CONTROL_CHARACTER.test(value) ? value : undefined
}

export function decodeSegment(value: string): string | undefined {
  try {
    return boundedOpaque(decodeURIComponent(value))
  } catch {
    return undefined
  }
}

export function encodeSegment(value: string): string {
  const bounded = boundedOpaque(value)
  if (!bounded) throw new Error('Route identifier is invalid')
  return encodeURIComponent(bounded)
}

export function encodeIdentitySegment(value: string, reserved: ReadonlySet<string>): string {
  const encoded = encodeSegment(value)
  if (!reserved.has(value)) return encoded
  // Escape action words before parsing so a record ID cannot become an editor or overlay command
  const firstByte = value.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()
  return `%${firstByte}${encodeURIComponent(value.slice(1))}`
}

export function overlayStartsAt(segments: readonly string[], index: number): boolean {
  const segment = segments[index]
  return segment === undefined || segment === 'search' || segment === 'stock' || segment === 'pick' || segment === 'definitions' || segment === 'corrections' || segment === 'correct'
}

// Only canonical lowercase UUIDs can be reconstructed byte-for-byte from a compact key
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const UUID_KEY = /^[A-Za-z0-9_-]{21}[AQgw]$/

export function recordKey(id: string, prefix: string): string {
  const uuid = id.slice(prefix.length + 1)
  // A literal imported ID may itself look like a compact key or a reserved action
  if (!id.startsWith(prefix + '_') || !UUID.test(uuid)) return '~' + encodeSegment(id)
  const bytes = uuid.replaceAll('-', '').match(/../g)!.map(pair => parseInt(pair, 16))
  return btoa(String.fromCharCode(...bytes)).slice(0, -2).replaceAll('+', '-').replaceAll('/', '_')
}

export function recordId(key: string | undefined, prefix: string): string | undefined {
  if (!key) return undefined
  if (key.startsWith('~')) return decodeSegment(key.slice(1))
  // Check padding bits too so two keys cannot identify the same 16 bytes
  if (!UUID_KEY.test(key)) return undefined
  const binary = atob(key.replaceAll('-', '+').replaceAll('_', '/') + '==')
  const hex = Array.from(binary, byte => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  return prefix + '_' + [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
