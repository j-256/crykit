import { sameValue } from './definition-values'
import type { EnemyDifficultyPreview } from './enemy-difficulty'
import { JP_PER_LP } from './game-record-facts'
import { nativeIdentity, nativeRecord, nativeSourceRecord } from './native-game'
import type { CatalogEntity, Knowledge } from './types'

export const ATTRIBUTE_LABELS: Readonly<Record<string, string>> = Object.freeze({ Str: 'Strength', Vit: 'Vitality', Dex: 'Dexterity', Agi: 'Agility', Mnd: 'Mind', Spi: 'Spirit', Spd: 'Speed', Lck: 'Luck' })
export const COMBAT_LABELS: Readonly<Record<string, string>> = Object.freeze({ 'Physical attack input': 'Attack', 'Physical defense input': 'Defense', 'Magical defense input': 'Magic defense', 'Physical accuracy rating input': 'Accuracy rating', 'Physical critical chance input': 'Critical chance', 'Physical evasion rating input': 'Evasion rating', 'Physical critical damage input': 'Critical damage', 'Physical variance input': 'Attack variance', 'Physical penetration input': 'Physical penetration', 'Magical penetration input': 'Magical penetration' })

type Fact = readonly [string, Knowledge<unknown>]
const OVERVIEW = new Set(['Level', 'Experience', 'JP reward', 'Money (copper)', 'Boss'])
const SOURCE_FIELDS = new Set(['Avg Pop', 'Pvp Texture Type', 'Uses player-style enemy setup'])
const SPRITE_FLAGS = new Set(['Has Shadow', 'Has Breathing'])
const ADJUSTED = new Map<string, keyof EnemyDifficultyPreview>([
  ['HP', 'hp'], ['MP', 'mp'], ['Raw attributes', 'attributes'], ['Raw combat inputs', 'combatInputs'],
])

function beforeAdjustment(original: Knowledge<unknown>, displayed: Knowledge<unknown>): Knowledge<unknown> | undefined {
  if (original.state !== 'known' || displayed.state !== 'known') return sameValue(original, displayed) ? undefined : original
  const preview = displayed.value
  if (!nativeRecord(original.value) || !nativeRecord(preview)) return sameValue(original.value, preview) ? undefined : original
  // Difficulty scales individual inputs. Keep the source attribution on the changed subset
  const changed = Object.entries(original.value).filter(([key, raw]) => !sameValue(raw, preview[key]))
  return changed.length ? { ...original, value: Object.fromEntries(changed) } : undefined
}

export function enemyDetailFacts(entity: CatalogEntity, facts: readonly Fact[], preview?: EnemyDifficultyPreview) {
  const setup: Fact[] = []
  const inputs: Fact[] = []
  const source: Fact[] = []
  const record = nativeSourceRecord(entity)
  const mode = nativeIdentity(entity)?.mode
  const reward = entity.fields['JP reward']
  for (const [field, value] of facts) {
    const key = ADJUSTED.get(field)
    if (key) {
      const original = preview && beforeAdjustment(value, preview[key])
      if (original?.state === 'known' && nativeRecord(original.value)) {
        const labels = key === 'attributes' ? ATTRIBUTE_LABELS : COMBAT_LABELS
        for (const [name, raw] of Object.entries(original.value)) inputs.push([labels[name] ?? name, { ...original, value: raw }])
      } else if (original) inputs.push([field, original])
      continue
    }
    if (value.state === 'known') {
      // Character sprites use their own shadow and movement. The monster sprite flags are inactive
      const sourceOnly = SOURCE_FIELDS.has(field) || (record?.IsPvp === true && SPRITE_FLAGS.has(field))
      if (field === 'Money (copper)' || field === 'Native category code' || sourceOnly) source.push([field, value])
      if (OVERVIEW.has(field) || sourceOnly) continue
      if (field === 'Category' && Array.isArray(value.value) && value.value.every(label => label === 'Monsters' || label === `${mode} mode overrides`)) continue
      if (field === 'Description' && (value.value === '' || value.value === entity.rawDescription || value.value === record?.Description)) continue
      if (field === 'Flavor' && value.value === '') continue
      // Shared catalog projection also converted the monster's JP reward to a learning
      // cost. Only suppress that derived duplicate, preserving separate edited claims
      if (field === 'Learning cost' && typeof record?.JP === 'number' && value.value === record.JP / JP_PER_LP &&
        reward?.state === 'known' && value.sources?.length && sameValue(value.sources, reward.sources)) continue
      if (field === 'Stat modifiers' && Array.isArray(value.value) && !value.value.length) continue
    }
    if (value.state !== 'notApplicable') setup.push([field, value])
  }
  const vital = ([field]: Fact) => field === 'HP' || field === 'MP'
  inputs.sort((left, right) => Number(vital(right)) - Number(vital(left)))
  return { setup, inputs, source }
}
