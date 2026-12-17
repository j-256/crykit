import type { ServiceContext, ServiceEnv } from '../context'
import { ApiFailure } from '../http'

export const mailDayMs = 86_400_000
// Retain each closed UTC day for 30 days. The oldest day of a 31-day month is
// still needed until midnight closes that month and releases its attempt budget
export const mailSummaryDays = 30
const defaults = Object.freeze({ daily: 100, monthly: 2_000 })
const reserveDivisor = 10
const limit = (value: string | undefined, fallback: number) =>
  value === undefined ? fallback : /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0

export function mailLimits(env: ServiceEnv) {
  const daily = limit(env.EMAIL_DAILY_ATTEMPT_BUDGET, defaults.daily)
  const monthly = limit(env.EMAIL_MONTHLY_ATTEMPT_BUDGET, defaults.monthly)
  // Round up so even a deliberately tiny deployment retains a security attempt
  return { daily, monthly, dailyGeneral: daily - Math.ceil(daily / reserveDivisor), monthlyGeneral: monthly - Math.ceil(monthly / reserveDivisor) }
}
export function mailPeriod(now: number) {
  const day = Math.floor(now / mailDayMs)
  const date = new Date(now)
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / mailDayMs
  return { day, month, nextDay: (day + 1) * mailDayMs }
}

// The daily table is derived from the retained lease audit in the same transaction
// A UTC clock rollback must not reopen a day after reservations were issued for a later one
export const mailBudgetGuard = `NOT EXISTS (SELECT 1 FROM email_attempt_days WHERE day>?)
  AND COALESCE((SELECT attempts FROM email_attempt_days WHERE day=?),0) < ?
  AND COALESCE((SELECT SUM(attempts) FROM email_attempt_days WHERE day>=?),0) < ?`

// Include expired rows until dispatch settles them; filtering individual expiries would scan a stalled queue
export const oldestQueuedEmail = "SELECT created_at FROM email_jobs INDEXED BY email_jobs_waiting_age WHERE state IN ('queued','waiting') AND eligible=1 ORDER BY created_at LIMIT 1"

export interface MailBudgetSample {
  sampledAt: number
  daily: number
  monthly: number
  dailyRemaining: number
  monthlyRemaining: number
  dailyGeneralRemaining: number
  monthlyGeneralRemaining: number
  oldestQueuedAgeMs: number | null
}

export async function readMailUsage(env: ServiceEnv, now: number) {
  const db = env.DB
  if (!db) throw new ApiFailure('SERVICE_UNAVAILABLE')
  const { day, month } = mailPeriod(now)
  const usage = await db.prepare(`SELECT
    EXISTS (SELECT 1 FROM email_attempt_days WHERE day>?) AS future,
    COALESCE((SELECT attempts FROM email_attempt_days WHERE day=?),0) AS daily,
    COALESCE((SELECT SUM(attempts) FROM email_attempt_days WHERE day>=?),0) AS monthly,
    (${oldestQueuedEmail}) AS oldest`)
    .bind(day, day, month).first<{ future: number; daily: number; monthly: number; oldest: number | null }>()
  if (!usage) throw new ApiFailure('SERVICE_UNAVAILABLE')
  return usage
}

export async function readMailBudgetSample(context: Pick<ServiceContext, 'env' | 'now'>): Promise<MailBudgetSample> {
  const now = context.now()
  const limits = mailLimits(context.env)
  const usage = await readMailUsage(context.env, now)
  const remaining = (maximum: number, used: number) => usage.future ? 0 : Math.max(0, maximum - used)
  return {
    sampledAt: now, daily: limits.daily, monthly: limits.monthly,
    dailyRemaining: remaining(limits.daily, usage.daily), monthlyRemaining: remaining(limits.monthly, usage.monthly),
    dailyGeneralRemaining: remaining(limits.dailyGeneral, usage.daily), monthlyGeneralRemaining: remaining(limits.monthlyGeneral, usage.monthly),
    oldestQueuedAgeMs: usage.oldest === null ? null : Math.max(0, now - usage.oldest),
  }
}
