import { expect, it } from 'vitest'
import type { CapacitySample } from '../capacity/measurement'
import { capacitySampleSchema, claimCapacityAlert } from './capacity'
import { capacityMessage } from './capacity-message'
import { claimAlert, alertCooldownMs, dailyAlertLimits } from './policy'

const start = Date.UTC(2026, 9, 20)
it('groupsRepeatedObservationsUntilTheCooldownAndReservesCapacityForServicePauses', () => {
  let result = claimAlert(undefined, 'RATE_LIMITED', start)
  expect(result.send).toBe(true)
  result = claimAlert(result.state, 'RATE_LIMITED', start + 1)
  expect(result.send).toBe(false)
  result = claimAlert(result.state, 'RATE_LIMITED', start + alertCooldownMs)
  expect(result).toMatchObject({ send: true, observations: 2 })
  for (let index = 2; index < dailyAlertLimits.RATE_LIMITED; index++) result = claimAlert(result.state, 'RATE_LIMITED', start + index * alertCooldownMs)
  result = claimAlert(result.state, 'RATE_LIMITED', start + dailyAlertLimits.RATE_LIMITED * alertCooldownMs)
  expect(result.send).toBe(false)
  expect(claimAlert(result.state, 'SERVICE_PAUSED', start + dailyAlertLimits.RATE_LIMITED * alertCooldownMs).send).toBe(true)
})
it('preservesCooldownAcrossMidnightAndDoesNotResetLimitsWhenTheClockMovesBack', () => {
  const midnight = start + 86_400_000
  const first = claimAlert(undefined, 'RATE_LIMITED', midnight - 1)
  const next = claimAlert(first.state, 'RATE_LIMITED', midnight)
  expect(next.send).toBe(false)
  expect(claimAlert(next.state, 'RATE_LIMITED', midnight + alertCooldownMs).send).toBe(true)
  expect(claimAlert(next.state, 'RATE_LIMITED', start).send).toBe(false)
})
it('failsClosedOnUnknownOrCorruptOperationalState', () => {
  for (const value of [{ version: 2 }, { version: 1 }, { ...claimAlert(undefined, 'RATE_LIMITED', start).state, sentRate: -1 }]) {
    expect(() => claimAlert(value, 'RATE_LIMITED', start)).toThrow('ALERT_STATE_INVALID')
  }
})

const minute = 60_000
const hour = 60 * minute
const capacitySample = (sampledAt: number, usedBytes: number, growthBytes: number | null = null): CapacitySample => ({
  sampledAt, capacityBytes: 1000, usedBytes, reservedBytes: 0, growthBytes, windowStart: growthBytes === null ? null : sampledAt - hour,
  contributors: [], comparedAccounts: 0, contributorsComplete: false,
})
it('requires recovery and cooldown before another warning and reserves a separate critical allowance', () => {
  let state: unknown
  function observe(minutes: number, used: number) {
    const at = start + minutes * minute
    const decision = claimCapacityAlert(state, capacitySample(at, used), at)
    state = decision.state
    return decision.notice
  }
  expect(observe(0, 800)).toBe('warning')
  expect(observe(1, 750)).toBeNull()
  expect(observe(10, 800)).toBeNull()
  expect(observe(15, 800)).toBe('warning')
  expect(observe(16, 750)).toBeNull()
  expect(observe(30, 800)).toBeNull()
  expect(observe(31, 950)).toBe('critical')
  expect(observe(48, 901)).toBeNull()
  expect(observe(49, 950)).toBeNull()
  expect(observe(50, 900)).toBeNull()
  expect(observe(51, 950)).toBe('critical')
  expect(observe(52, 900)).toBeNull()
  expect(observe(70, 950)).toBeNull()
  expect(observe(24 * 60, 950)).toBe('critical')
  expect(observe(48 * 60, 950)).toBeNull()
})
it('ignores repeated and older samples, including recoveries and forecasts from an earlier date', () => {
  const first = claimCapacityAlert(undefined, capacitySample(start, 800), start)
  for (const at of [start - 1, start]) {
    expect(claimCapacityAlert(first.state, capacitySample(at, 0), start + hour)).toEqual({ state: first.state, changed: false, notice: null })
  }
  const later = claimCapacityAlert(first.state, capacitySample(start + hour, 799), start + hour)
  expect(claimCapacityAlert(later.state, capacitySample(start + 2 * hour, 800), start + 2 * hour).notice).toBeNull()
  expect(claimCapacityAlert(later.state, capacitySample(start + 3 * hour, 950), start - 1)).toEqual({ state: later.state, changed: false, notice: null })
})
it('keeps the forecast latched across missing measurements and brief fluctuations until measured recovery', () => {
  let state: unknown
  function observe(minutes: number, growth: number | null) {
    const at = start + minutes * minute
    const decision = claimCapacityAlert(state, capacitySample(at, 400, growth), at)
    state = decision.state
    return decision.notice
  }
  expect(observe(0, 25)).toBe('projection')
  expect(observe(15, null)).toBeNull()
  expect(observe(20, 20)).toBeNull()
  expect(observe(30, 25)).toBeNull()
  expect(observe(35, 16)).toBeNull()
  expect(observe(40, 25)).toBe('projection')
  expect(observe(45, -1)).toBeNull()
  expect(observe(24 * 60, 25)).toBe('projection')
})
it('uses exact thresholds for large safe counters and avoids forecasting future exhaustion after the cap is already reached', () => {
  const capacityBytes = Number.MAX_SAFE_INTEGER
  // The exact threshold ends in 0.8 bytes, but Number rounds both cross-products to the same value
  const justBelow = { ...capacitySample(start, 7_205_759_403_792_792), capacityBytes }
  expect(claimCapacityAlert(undefined, justBelow, start).notice).toBeNull()
  expect(claimCapacityAlert(undefined, { ...justBelow, usedBytes: justBelow.usedBytes + 1 }, start).notice).toBe('warning')
  const first = claimCapacityAlert(undefined, capacitySample(start, 1100), start)
  expect(first.notice).toBe('critical')
  expect(claimCapacityAlert(first.state, capacitySample(start + hour, 1200, 30), start + hour).notice).toBeNull()
})
it('rejects stale growth windows, invalid clocks and unknown persisted policy without storing private source fields', () => {
  const accountId = 'AQEBAQEBAQEBAQEBAQEBAQ'
  const sample = { ...capacitySample(start, 800, 5), contributors: [{ accountId, growthBytes: 12 }], comparedAccounts: 1 }
  expect(capacitySampleSchema.safeParse({ ...sample, windowStart: start - hour - 1 }).success).toBe(false)
  const first = claimCapacityAlert(undefined, sample, start)
  expect(JSON.stringify(first.state)).not.toContain(accountId)
  expect(first.state).not.toHaveProperty('contributors')
  for (const now of [-1, NaN, Infinity]) expect(() => claimCapacityAlert(first.state, sample, now)).toThrow('CAPACITY_ALERT_TIME_INVALID')
  for (const stored of [null, { ...first.state, version: 2 }, { ...first.state, warningAttempts: -1 }]) expect(() => claimCapacityAlert(stored, sample, start)).toThrow('CAPACITY_ALERT_STATE_INVALID')
})
it('rearms the starter and project thresholds independently, survives samples without starter counters and shares the daily warnings', () => {
  let state: unknown
  function observe(minutes: number, project: number, starter?: number) {
    const at = start + minutes * minute
    const sample = { ...capacitySample(at, project), ...(starter === undefined ? {} : { starterUsedBytes: starter, starterCapacityBytes: 250 }) }
    const decision = claimCapacityAlert(state, sample, at)
    state = decision.state
    return decision.notice
  }
  expect(observe(0, 400, 200)).toBe('starter-warning')
  expect(observe(5, 400)).toBeNull()
  expect(observe(15, 400, 200)).toBeNull()
  expect(observe(20, 800, 199)).toBe('warning')
  expect(observe(30, 800, 187)).toBeNull()
  expect(observe(40, 810, 200)).toBeNull()
  expect(observe(24 * 60, 810, 200)).toBe('starter-warning')
  expect(observe(24 * 60 + 15, 810, 201)).toBeNull()
})
it('coalesces both critical scopes, and protects immediate project escalation from the shared critical cooldown and daily cap', () => {
  const sample = (minutes: number, project: number, starter: number) => ({ ...capacitySample(start + minutes * minute, project), starterCapacityBytes: 250, starterUsedBytes: starter })
  const both = claimCapacityAlert(undefined, sample(0, 950, 238), start)
  expect(both.notice).toBe('critical')
  expect(claimCapacityAlert(both.state, sample(60, 960, 239), start + hour).notice).toBeNull()
  const starter = claimCapacityAlert(undefined, sample(0, 400, 238), start)
  expect(starter.notice).toBe('starter-critical')
  expect(claimCapacityAlert(starter.state, sample(1, 950, 239), start + minute).notice).toBe('critical')
  const recovered = claimCapacityAlert(starter.state, sample(15, 400, 225), start + 15 * minute)
  expect(recovered.notice).toBeNull()
  const limited = claimCapacityAlert(recovered.state, sample(30, 400, 238), start + 30 * minute)
  expect(limited.notice).toBeNull()
  const escalation = claimCapacityAlert(limited.state, sample(31, 950, 239), start + 31 * minute)
  expect(escalation.notice).toBe('critical')
  const lower = claimCapacityAlert(escalation.state, sample(45, 700, 170), start + 45 * minute)
  expect(claimCapacityAlert(lower.state, sample(65, 950, 238), start + 65 * minute).notice).toBeNull()
})
it('handles zero starter capacity without fabricating a percentage or forecast', () => {
  const empty = { ...capacitySample(start, 1), starterUsedBytes: 0, starterCapacityBytes: 0 }
  expect(capacitySampleSchema.safeParse(empty).success).toBe(true)
  expect(claimCapacityAlert(undefined, empty, start).notice).toBeNull()
  const exceeded = { ...empty, starterUsedBytes: 1 }
  expect(claimCapacityAlert(undefined, exceeded, start).notice).toBe('starter-critical')
  const { text } = capacityMessage(exceeded, 'starter-critical', 'producer', 'https://example.test')
  expect(text).toContain('above its zero-byte capacity')
  expect(text).not.toMatch(/NaN|Infinity/)
})
it('warns at 95 percent of the shared write ceiling, rearms at 90 percent and retains that incident across older sample formats', () => {
  let state: unknown
  function observe(minutes: number, used: number, ceiling?: number) {
    const at = start + minutes * minute
    const sample = { ...capacitySample(at, used), ...(ceiling === undefined ? {} : { publicWriteCapacityBytes: ceiling }) }
    const decision = claimCapacityAlert(state, sample, at)
    state = decision.state
    return decision.notice
  }
  expect(observe(0, 713)).toBeNull()
  expect(observe(5, 712, 750)).toBeNull()
  expect(observe(10, 713, 750)).toBe('public-write-warning')
  expect(observe(20, 200)).toBeNull()
  expect(observe(30, 676, 750)).toBeNull()
  expect(observe(40, 750, 750)).toBeNull()
  expect(observe(50, 675, 750)).toBeNull()
  expect(observe(55, 749, 750)).toBe('public-write-warning')
  expect(observe(65, 800, 750)).toBeNull()
  expect(observe(66, 950, 750)).toBe('critical')
  expect(observe(24 * 60, 950, 750)).toBeNull()
})
