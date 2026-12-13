import type { NativeRecord } from '../native-game'
import { nativeInteger } from '../native-number.ts'
import { PERCENT } from './model.ts'

export const ABILITY_STAT_RATES = { StrRate: 'Strength', VitRate: 'Vitality', DexRate: 'Dexterity', AgiRate: 'Agility', MndRate: 'Mind', SpiRate: 'Spirit', SpdRate: 'Speed', LckRate: 'Luck' } as const

// The compact expression expands the coefficient before battle modifiers. CalculateBaseAttack
// truncates individual divisions, so fractional coefficients are only a display approximation
export function abilityPowerExpression(record: NativeRecord) {
  const { BasePower: base, BasePAtkRate: baseAttack } = record
  const scaling = record.ScalingPower === null ? base : record.ScalingPower
  const scalingAttack = record.ScalingPAtkRate === null ? baseAttack : record.ScalingPAtkRate
  if (!nativeInteger(base) || !nativeInteger(baseAttack) || !nativeInteger(scaling) || !nativeInteger(scalingAttack) || typeof record.PDefAsPAtk !== 'boolean') return undefined
  const coefficients = [base, baseAttack, scaling, scalingAttack]
  const heals = coefficients.some(value => value < 0)
  if (heals && coefficients.some(value => value > 0)) return undefined
  const terms: string[] = []
  const term = (coefficient: number, stat: string) => {
    if (coefficient) terms.push(coefficient === 1 ? stat : `${coefficient}x ${stat}`)
  }
  const attack = record.PDefAsPAtk ? 'Defense' : 'Attack'
  if (base) terms.push(String(Math.abs(base)))
  term(Math.abs(baseAttack) / PERCENT, attack)
  let approximate = baseAttack % PERCENT !== 0
  for (const [field, stat] of Object.entries(ABILITY_STAT_RATES)) {
    const rate = record[field]
    if (!nativeInteger(rate) || rate < 0) return undefined
    if (!rate || !scaling && !scalingAttack) continue
    // Attack scaling has an extra percentage division before the weighted stat is applied
    const denominator = PERCENT * PERCENT
    term(Math.abs(scalingAttack) * rate / (denominator * PERCENT), `${attack} × ${stat}`)
    term(Math.abs(scaling) * rate / denominator, stat)
    approximate ||= rate % PERCENT !== 0 || scaling % PERCENT !== 0 || scalingAttack !== 0
  }
  if (!terms.length) return undefined
  return { expression: (approximate ? '≈ ' : '') + terms.join(' + ') }
}
