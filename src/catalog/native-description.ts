import evidence from './native-description-evidence.json' with { type: 'json' }
import { BUNDLED_CATALOGS } from './bundled'
import { NATIVE_GAME_DATA } from './native-game'
import { nativeMechanic } from './native-mechanics'
import { describeNativeRecord, nativeDescriptionRecord, type NativeDescription } from '../domain/native-description'
import { isImmutableCatalogRecord } from '../interchange/native'
import { sameValue } from '../domain/definition-values'
import { nativeRecord, nativeDisplayDescription, nativeIdentity, nativeSourceRecord, type NativeGameSnapshot } from '../domain/native-game'
import type { CatalogEntity, PersonalDefinition } from '../domain/types'

type Definition = CatalogEntity | PersonalDefinition
export const NATIVE_DESCRIPTION_EVIDENCE = evidence
const descriptions = new WeakMap<object, NativeDescription>()

export function nativeDescriptionSourceMatches(snapshot: NativeGameSnapshot): boolean {
  return snapshot.source.platform === evidence.source.platform && snapshot.source.gameVersion === evidence.source.gameVersion && snapshot.source.executable.sha256 === evidence.source.executableSha256 && snapshot.source.files.find(file => file.path === 'Database/system.dat')?.sha256 === evidence.source.systemDataSha256 && snapshot.contentDigest === evidence.source.contentDigest
}

export function nativeDescription(entity: Definition): NativeDescription | undefined {
  const identity = nativeIdentity(entity)
  if (!identity) return undefined
  const cached = descriptions.get(entity)
  // A cached description has already passed complete source corroboration
  // Admitted nested values cannot change; mutable imports must repeat those checks
  if (cached && (!('revision' in entity) && isImmutableCatalogRecord(entity) || BUNDLED_CATALOGS.some(catalog => catalog.entities[entity.id] === entity))) return cached
  const originals = BUNDLED_CATALOGS.map(catalog => catalog.entities[entity.id]).filter(original => original !== undefined)
  const baseline = originals.find(original => entity === original) ?? originals.find(original => sameValue(entity, original))
  const record = nativeSourceRecord(entity)
  const version = entity.fields['Game version']
  const expected = identity && nativeDescriptionRecord(NATIVE_GAME_DATA, identity.database, identity.databaseId, identity.mode)
  if ('revision' in entity || !nativeDescriptionSourceMatches(NATIVE_GAME_DATA) || !baseline || !identity || !record || !expected || version?.state !== 'known' || version.value !== NATIVE_GAME_DATA.source.gameVersion || !sameValue(record, expected) || entity !== baseline && !sameValue(entity, baseline)) return undefined
  if (cached) return cached
  const result = describeNativeRecord(NATIVE_GAME_DATA, identity.database, record, identity.mode)
  descriptions.set(entity, result)
  return result
}

export function playerDescriptionLines(native: NativeDescription): readonly string[] {
  // Flat source lines can place a temporary status bonus beside permanent equipment stats
  return native.equipmentLines?.map(line => {
    if (typeof line === 'string') return line
    const trigger = `At battle start, gain ${line.name}${line.durationAndChance}.`
    return line.effects.length ? `${trigger} ${line.name} effect: ${line.effects.join(' ')}` : trigger
  }) ?? native.lines
}

export function referenceDescription(entity: Definition): string | undefined {
  const minimum = entity.fields['Minimum character level']
  const source = entity.fields['Crystal Edit source record']
  if (minimum?.state === 'known' && typeof minimum.value === 'number' && source?.state === 'known' && nativeRecord(source.value) && (entity.kind === 'item' || source.value.HideModsFromDescription !== true)) {
    return [entity.rawDescription, `Requires level ${minimum.value}.`].filter(Boolean).join('\n')
  }
  const mechanic = nativeMechanic(entity)
  if (mechanic) return mechanic.description
  const native = nativeDescription(entity)
  return native?.lines.length ? playerDescriptionLines(native).join('\n') : nativeDisplayDescription(entity)
}
