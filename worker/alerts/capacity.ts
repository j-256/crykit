import { z } from 'zod'
import { OpaqueIdSchema } from '../../src/account/protocol'
import { capacityMaximumContributors, capacityMaximumWindowMs, capacitySampleIntervalMs } from '../capacity/limits'
import type { CapacitySample } from '../capacity/measurement'
import { alertCooldownMs } from './policy'

const minuteMs = 60_000
const hourMs = 60 * minuteMs
const dayMs = 24 * hourMs
const maxTimestamp = 8_640_000_000_000_000
const timestamp = z.int().min(0).max(maxTimestamp)
const bytes = z.int().nonnegative()
const contributor = z.strictObject({ accountId: OpaqueIdSchema, growthBytes: z.int().positive() })
export const capacitySampleSchema = z.strictObject({
  sampledAt: timestamp, capacityBytes: z.int().positive(), usedBytes: bytes, reservedBytes: bytes,
  starterUsedBytes: bytes.optional(), starterCapacityBytes: bytes.optional(), publicWriteCapacityBytes: bytes.optional(),
  windowStart: timestamp.nullable(), growthBytes: z.int().nullable(),
  contributors: z.array(contributor).max(capacityMaximumContributors), contributorsComplete: z.boolean(), comparedAccounts: z.int().nonnegative(),
}).refine(sample => {
  if (sample.reservedBytes > sample.usedBytes || sample.contributors.length > sample.comparedAccounts) return false
  if ((sample.starterUsedBytes === undefined) !== (sample.starterCapacityBytes === undefined)) return false
  if (sample.publicWriteCapacityBytes !== undefined && sample.publicWriteCapacityBytes > sample.capacityBytes) return false
  if (sample.windowStart === null || sample.growthBytes === null) {
    return sample.windowStart === null && sample.growthBytes === null && !sample.contributorsComplete && sample.comparedAccounts === 0
  }
  const windowMs = sample.sampledAt - sample.windowStart
  return windowMs >= capacitySampleIntervalMs && windowMs <= capacityMaximumWindowMs && new Set(sample.contributors.map(row => row.accountId)).size === sample.contributors.length
}) satisfies z.ZodType<CapacitySample>

export const capacityThresholds = Object.freeze({ warning: 80n, critical: 95n, rearmWarning: 75n, rearmCritical: 90n })
const percentScale = 100n
const forecastLimitMs = BigInt(dayMs)
const forecastRearmMs = BigInt(36 * hourMs)
const dailyAttemptsPerTier = 2
const pressure = Object.freeze({ normal: 0, warning: 1, critical: 2 } as const)
const pressureValue = z.union([z.literal(pressure.normal), z.literal(pressure.warning), z.literal(pressure.critical)])
type Pressure = z.infer<typeof pressureValue>
const attemptCount = z.int().min(0).max(dailyAttemptsPerTier)
const storedPolicy = z.strictObject({
  version: z.literal(1), day: z.int().nonnegative(), lastSampleAt: timestamp.nullable(),
  projectPressure: pressureValue, starterPressure: pressureValue, publicWriteWarning: z.boolean(),
  projected: z.boolean(), warningAttempts: attemptCount, criticalAttempts: attemptCount,
  lastWarningAt: timestamp.nullable(), lastCriticalAt: timestamp.nullable(), lastProjectCriticalAt: timestamp.nullable(),
})
type CapacityPolicy = z.infer<typeof storedPolicy>
export type CapacityNotice = 'warning' | 'critical' | 'starter-warning' | 'starter-critical' | 'public-write-warning' | 'projection'
export interface CapacityAlertReceipt { readonly status: 'accepted' | 'grouped' | 'disabled' | 'invalid' | 'unavailable' }

function previousPolicy(value: unknown, day: number): CapacityPolicy {
  if (value === undefined) return { version: 1, day, lastSampleAt: null, projectPressure: pressure.normal, starterPressure: pressure.normal, publicWriteWarning: false, projected: false, warningAttempts: 0, criticalAttempts: 0, lastWarningAt: null, lastCriticalAt: null, lastProjectCriticalAt: null }
  // Unknown policy state may contain a spent reservation; only absence initializes a fresh allowance
  const parsed = storedPolicy.safeParse(value)
  if (!parsed.success) throw new Error('CAPACITY_ALERT_STATE_INVALID')
  return parsed.data
}

export function remainingBytes(capacity: number, used: number): number {
  return Math.max(0, capacity - used)
}

export function projectedProjectMs(sample: CapacitySample): bigint | null {
  if (sample.windowStart === null || sample.growthBytes === null || sample.growthBytes <= 0) return null
  // Integer products preserve the exact 24-hour boundary even when multiplied safe counters exceed Number precision
  const growth = BigInt(sample.growthBytes)
  const byteTime = BigInt(remainingBytes(sample.capacityBytes, sample.usedBytes)) * BigInt(sample.sampledAt - sample.windowStart)
  return (byteTime + growth - 1n) / growth
}

interface Occupancy { latched: Pressure; crossed: Pressure }
function occupancy(usedBytes: number | undefined, capacityBytes: number | undefined, latched: Pressure): Occupancy {
  // Missing counters and an empty zero-byte pool establish neither a crossing nor recovery
  if (usedBytes === undefined || capacityBytes === undefined || (capacityBytes === 0 && usedBytes === 0)) return { latched, crossed: pressure.normal }
  const used = BigInt(usedBytes) * percentScale
  const capacity = BigInt(capacityBytes)
  const level = used >= capacityThresholds.critical * capacity ? pressure.critical : used >= capacityThresholds.warning * capacity ? pressure.warning : pressure.normal
  if (used <= capacityThresholds.rearmWarning * capacity) latched = pressure.normal
  else if (latched === pressure.critical && used <= capacityThresholds.rearmCritical * capacity) latched = pressure.warning
  return { latched, crossed: level > latched ? level : pressure.normal }
}

function cooldownElapsed(now: number, last: number | null): boolean { return last === null || now - last >= alertCooldownMs }
interface Crossings { project: Pressure; starter: Pressure; publicWrite: boolean; projected: boolean }
function eligibleNotice(state: CapacityPolicy, crossings: Crossings, now: number): CapacityNotice | null {
  if (state.criticalAttempts < dailyAttemptsPerTier) {
    // A starter-only incident can neither delay a project escalation nor take the project's last critical attempt
    if (crossings.project === pressure.critical && cooldownElapsed(now, state.lastProjectCriticalAt)) return 'critical'
    const projectSentToday = state.lastProjectCriticalAt !== null && Math.floor(state.lastProjectCriticalAt / dayMs) === state.day
    if (crossings.starter === pressure.critical && (projectSentToday || state.criticalAttempts < dailyAttemptsPerTier - 1) && cooldownElapsed(now, state.lastCriticalAt)) return 'starter-critical'
  }
  if (state.warningAttempts >= dailyAttemptsPerTier || !cooldownElapsed(now, state.lastWarningAt)) return null
  if (crossings.project === pressure.warning) return 'warning'
  if (crossings.publicWrite) return 'public-write-warning'
  if (crossings.starter === pressure.warning) return 'starter-warning'
  return crossings.projected ? 'projection' : null
}

function reportedPressure(scope: Occupancy, criticalAttempt: boolean): Pressure {
  if (scope.crossed === pressure.normal) return scope.latched
  // A warning-tier message can include current usage while a separate critical attempt is still owed
  return scope.crossed === pressure.critical && !criticalAttempt ? pressure.warning : scope.crossed
}

export function claimCapacityAlert(previous: unknown, sample: CapacitySample, now: number): { state: CapacityPolicy; changed: boolean; notice: CapacityNotice | null } {
  if (!Number.isSafeInteger(now) || now < 0 || now > maxTimestamp) throw new Error('CAPACITY_ALERT_TIME_INVALID')
  const day = Math.floor(now / dayMs)
  let state = previousPolicy(previous, day)
  // The sample orders incidents; only the helper's clock can renew daily allowances or cooldowns
  if (day < state.day || (state.lastSampleAt !== null && sample.sampledAt <= state.lastSampleAt)) return { state, changed: false, notice: null }
  if (day !== state.day) state = { ...state, day, warningAttempts: 0, criticalAttempts: 0 }
  // The project already charges reserved metadata within usedBytes; both scopes use the admission totals directly
  const project = occupancy(sample.usedBytes, sample.capacityBytes, state.projectPressure)
  const starter = occupancy(sample.starterUsedBytes, sample.starterCapacityBytes, state.starterPressure)
  // This earlier admission boundary uses the 95/90 band but spends only an ordinary warning attempt
  const publicWrite = occupancy(sample.usedBytes, sample.publicWriteCapacityBytes, state.publicWriteWarning ? pressure.critical : pressure.normal)
  const forecast = projectedProjectMs(sample)
  // Already exhausted storage triggers the critical threshold and has no future runway to forecast
  const imminent = forecast !== null && forecast > 0n && forecast <= forecastLimitMs

  // An unknown trend cannot clear a forecast incident; a measured flat or falling trend can
  if ((sample.growthBytes !== null && sample.growthBytes <= 0) || (forecast !== null && forecast >= forecastRearmMs)) state = { ...state, projected: false }
  state = { ...state, lastSampleAt: sample.sampledAt, projectPressure: project.latched, starterPressure: starter.latched, publicWriteWarning: publicWrite.latched === pressure.critical }
  const crossings = { project: project.crossed, starter: starter.crossed, publicWrite: publicWrite.crossed === pressure.critical, projected: imminent && !state.projected }
  const notice = eligibleNotice(state, crossings, now)
  if (!notice) return { state, changed: true, notice: null }
  const critical = notice === 'critical' || notice === 'starter-critical'
  // A reservation covers every condition reported together and survives an ambiguous external send
  state = { ...state, projectPressure: reportedPressure(project, critical), starterPressure: reportedPressure(starter, critical), publicWriteWarning: state.publicWriteWarning || crossings.publicWrite, projected: state.projected || imminent }
  state = critical
    ? { ...state, criticalAttempts: state.criticalAttempts + 1, lastCriticalAt: now, lastProjectCriticalAt: notice === 'critical' ? now : state.lastProjectCriticalAt }
    : { ...state, warningAttempts: state.warningAttempts + 1, lastWarningAt: now }
  return { state, changed: true, notice }
}
