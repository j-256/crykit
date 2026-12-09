import { z } from 'zod'
import { mailDayMs, type MailBudgetSample } from '../email/budget'

const integer = z.int().nonnegative()
export const mailSampleSchema = z.strictObject({
  sampledAt: integer.max(8_640_000_000_000_000), daily: integer, monthly: integer,
  dailyRemaining: integer, monthlyRemaining: integer, dailyGeneralRemaining: integer, monthlyGeneralRemaining: integer,
  oldestQueuedAgeMs: integer.nullable(),
}).refine(sample => sample.dailyRemaining <= sample.daily && sample.monthlyRemaining <= sample.monthly
  && sample.dailyGeneralRemaining <= sample.dailyRemaining && sample.monthlyGeneralRemaining <= sample.monthlyRemaining)
const mailStateSchema = z.strictObject({ day: integer, severity: z.int().min(0).max(3), sampledAt: integer })
const warningQueueAgeMs = 10 * 60_000
const criticalQueueAgeMs = 30 * 60_000

export function claimMailAlert(previous: unknown, sample: MailBudgetSample, now: number) {
  const prior = previous === undefined ? null : mailStateSchema.parse(previous)
  const day = Math.floor(now / mailDayMs)
  if (prior && (prior.day > day || prior.sampledAt >= sample.sampledAt)) return { send: false, state: null }
  const age = sample.oldestQueuedAgeMs ?? 0
  let severity = 0
  if (sample.dailyRemaining === 0 || sample.monthlyRemaining === 0) severity = 3
  else if (!sample.dailyGeneralRemaining || !sample.monthlyGeneralRemaining || age >= criticalQueueAgeMs) severity = 2
  else if (sample.dailyRemaining <= sample.daily * 0.2 || sample.monthlyRemaining <= sample.monthly * 0.2 || age >= warningQueueAgeMs) severity = 1
  // Reserve each escalating level at most once per helper UTC day, including ambiguous delivery
  const high = prior?.day === day ? prior.severity : 0
  return { send: severity > high, state: { day, severity: Math.max(high, severity), sampledAt: sample.sampledAt } }
}

export function mailMessage(sample: MailBudgetSample, source: string, origin: string) {
  const allowance = (remaining: number, maximum: number, general: number) =>
    `${remaining} of ${maximum} attempt slots remain, including ${general} available for ordinary mail and ${remaining - general} protected for security notices.`
  const age = sample.oldestQueuedAgeMs === null ? 'No messages are waiting.' : `The oldest queued message has waited ${Math.floor(sample.oldestQueuedAgeMs / 1000)} seconds.`
  return { subject: `CryKit transactional mail warning on ${source}`, text: [
    `Transactional mail on ${source} at ${new Date(sample.sampledAt).toISOString()}.`,
    `UTC day: ${allowance(sample.dailyRemaining, sample.daily, sample.dailyGeneralRemaining)}`,
    `UTC month: ${allowance(sample.monthlyRemaining, sample.monthly, sample.monthlyGeneralRemaining)}`,
    age, 'Check queued mail, sender readiness and account-wide provider headroom before adjusting attempt limits.',
    `Open the admin panel at ${origin}/admin`,
  ].join('\n\n') }
}
