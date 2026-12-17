import { z } from 'zod'

const count = z.int().nonnegative()
const limit = z.strictObject({ used: count, maximum: count })
const pressure = z.int().min(0).max(2)
const dayMs = 86_400_000
export const signupWindowMinutes = 15
export const signupCountLimit = 100
export const launchSampleSchema = z.strictObject({
  sampledAt: count.max(8_640_000_000_000_000),
  starts: count.max(signupCountLimit), activations: count.max(signupCountLimit),
  capture: z.strictObject({
    rows: limit, bytes: limit, largestRow: limit, edges: limit, work: limit, temporaryBytes: limit, dailySteps: limit,
  }),
  projectedStorage: limit,
  overdueAudit: z.boolean(), overdueSummary: z.boolean(),
})
export type LaunchSample = z.infer<typeof launchSampleSchema>
const stored = z.strictObject({ version: z.literal(1), day: count, sampledAt: count, signup: pressure, capture: pressure, storage: pressure, audit: pressure })

// Independent high-water marks keep a burst of registrations from spending a recovery warning
function severity(values: { used: number; maximum: number }[]) {
  let level = 0
  for (const { used, maximum } of values) {
    if (used === 0) continue
    if (BigInt(used) * 100n >= BigInt(maximum) * 95n) return 2
    if (BigInt(used) * 100n >= BigInt(maximum) * 80n) level = 1
  }
  return level
}

export function signupPressure(sample: Pick<LaunchSample, 'starts' | 'activations'>) {
  return sample.starts >= 25 || sample.activations >= 10 ? 2 : sample.starts >= 10 || sample.activations >= 5 ? 1 : 0
}

export function launchPressure(sample: LaunchSample) {
  return { signup: signupPressure(sample), capture: severity(Object.values(sample.capture)), storage: severity([sample.projectedStorage]), audit: sample.overdueAudit || sample.overdueSummary ? 2 : 0 }
}

export function claimLaunchAlert(previous: unknown, sample: LaunchSample, now: number) {
  const prior = previous === undefined ? null : stored.parse(previous)
  const day = Math.floor(now / dayMs)
  if (prior && (prior.day > day || prior.sampledAt >= sample.sampledAt)) return null
  const state = prior?.day === day ? prior : { version: 1 as const, day, sampledAt: 0, signup: 0, capture: 0, storage: 0, audit: 0 }
  state.sampledAt = sample.sampledAt
  const levels = launchPressure(sample)
  const notices: string[] = []
  for (const key of ['signup', 'capture', 'storage', 'audit'] as const) {
    if (levels[key] > state[key]) {
      state[key] = levels[key]
      notices.push(key + (levels[key] === 2 ? ' critical' : ' warning'))
    }
  }
  return { state, notices }
}

export function launchMessage(sample: LaunchSample, notices: string[], source: string, origin: string) {
  const shown = (n: number) => n === signupCountLimit ? n + '+' : String(n)
  const projected = sample.projectedStorage
  return { subject: 'CryKit ' + notices.join(', ') + ' on ' + source, text: [
    'Measured at ' + new Date(sample.sampledAt).toISOString() + ' on ' + source + '.',
    'Last ' + signupWindowMinutes + ' minutes, counting retained registrations and accounts only. Starts ' + shown(sample.starts) + ', activations ' + shown(sample.activations) + '.',
    'Backup use against configured limits, including the conservative daily step estimate.',
    ...Object.entries(sample.capture).map(([name, value]) => name + ' ' + value.used + ' of ' + value.maximum),
    'Projected project usage with a full retention window of metadata reservations is ' + projected.used + ' of ' + projected.maximum + ' bytes. Future object growth and provider charges are excluded.',
    ...(sample.overdueSummary ? ['Mail counters are past the cleanup grace period. Check maintenance.'] : []),
    ...(sample.overdueAudit ? ['Audit records are past the cleanup grace period. Check maintenance.'] : []),
    'Review signup activity and backup progress. Pause registration if existing users or daily capture are at risk.',
    'Open the admin panel at ' + origin + '/admin',
  ].join('\n\n') }
}
