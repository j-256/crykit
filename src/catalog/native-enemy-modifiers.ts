import { createNativeDescriptionContext } from '../domain/native-description/context'
import { describeStatModifiers } from '../domain/native-description/stats'
import { nativeCatalogTarget, nativeIdentity, nativeRecord, nativeSourceRecord } from '../domain/native-game'
import type { CatalogEntity, CatalogSnapshot } from '../domain/types'
import { matchesBundledRecord } from './bundled'
import { nativeDescriptionSourceMatches } from './native-description'
import { reviewedEnemy } from './native-enemies'
import { NATIVE_GAME_DATA } from './native-game'

export function enemyModifiers(catalog: CatalogSnapshot, entity: CatalogEntity, mode = nativeIdentity(entity)?.mode ?? 'base') {
  if (!reviewedEnemy(catalog, entity) || !nativeDescriptionSourceMatches(NATIVE_GAME_DATA)) return
  const modifiers = nativeSourceRecord(entity)?.StatMods
  if (!Array.isArray(modifiers)) return
  const immunities: CatalogEntity[] = []
  const effects: string[] = []
  // Keep the trigger and its status or ability name. Expanding the child here would
  // present conditional effects as permanent properties of the monster
  const context = createNativeDescriptionContext(NATIVE_GAME_DATA, mode, 0, () => ({ lines: [], complete: false, unresolved: [] }))
  for (const modifier of modifiers) {
    if (!nativeRecord(modifier)) return
    const tag = context.enumName('SangStatModTag', modifier.Tag)
    if (tag === 'StatusImmunity' && typeof modifier.Value1 === 'number') {
      const status = nativeCatalogTarget(catalog, 'status', modifier.Value1, mode)
      if (!status || !matchesBundledRecord(catalog, status)) return
      immunities.push(status)
      continue
    }
    const start = context.lines.length
    describeStatModifiers(context, 'monster', { StatMods: [modifier] })
    const lines = context.lines.slice(start)
    if (lines.length === 0 && tag === 'StatusAuto') {
      const name = context.name('status', modifier.Value1)
      if (name) {
        effects.push(`${name} at battle start (duration unknown).`)
        continue
      }
    }
    if (lines.length === 0) effects.push('Modifier unresolved. See Sources.')
    for (const line of lines) {
      const text = typeof line === 'string' ? line : line.text
      effects.push(text.replace(/^Take (\d+%) less HP% damage\.$/, 'Takes $1 less percentage-based HP damage.').replace(/\s+/g, ' '))
    }
  }
  return { immunities, effects }
}
