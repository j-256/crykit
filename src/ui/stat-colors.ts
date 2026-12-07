import { CLASS_STAT_LABELS } from '../domain/stat-ratings'
import type { GrowthStat } from '../domain/crystal-edit'

// CWindow uses different tints for the HP gauge and an HP cost. DrawRating uses the gauge tint
export const STAT_RGB = {
  HP: [105, 179, 47], MP: [32, 190, 250], STR: [255, 128, 128], VIT: [255, 255, 128],
  DEX: [192, 128, 255], AGI: [128, 255, 128], MND: [128, 255, 255], SPI: [255, 128, 192],
  SPD: [128, 128, 255], LUK: [255, 192, 128], ATK: [224, 192, 192], DEF: [192, 192, 224],
  AP: [255, 166, 0], CT: [179, 218, 219], CD: [226, 147, 243], HPCost: [255, 43, 60],
} as const

type Stat = keyof typeof STAT_RGB
const aliases = new Map<string, Stat>()
for (const key of Object.keys(STAT_RGB) as Stat[]) aliases.set(key.toLowerCase(), key)
for (const [key, name] of Object.entries(CLASS_STAT_LABELS)) aliases.set(name.toLowerCase(), key as GrowthStat)
for (const [alias, stat] of Object.entries({
  'max hp': 'HP', 'max mp': 'MP', 'max ap': 'AP', 'max. ap': 'AP', lck: 'LUK',
  attack: 'ATK', patk: 'ATK', defense: 'DEF', pdef: 'DEF', 'hp cost': 'HPCost',
  'mp cost': 'MP', 'ap cost': 'AP', 'charge time': 'CT', 'ct cost': 'CT', 'ct delay': 'CT',
  cooldown: 'CD', 'cooldown cost': 'CD', 'cd cost': 'CD',
} as const)) aliases.set(alias, stat)

export function statColorStyle(label: string) {
  const stat = aliases.get(label.trim().toLowerCase())
  return stat ? { color: `rgb(${STAT_RGB[stat].join(', ')})` } : undefined
}
