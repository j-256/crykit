import { z } from 'zod'
import type { LimitDiagnostic } from '../../src/account/protocol'
import { AdmissionDenied } from '../admission'
import type { CustomerPrincipal } from '../auth/session'
import { keyedHash } from '../auth/identity'
import type { ServiceContext } from '../context'
import { ApiFailure } from '../http'

const gibibyte = 1024 ** 3
const dayMs = 86_400_000
const positiveInteger = z.number().int().positive().safe()
const overrides = z.strictObject({
  accountDailyOperations: positiveInteger, accountMonthlyOperations: positiveInteger,
  serviceDailyOperations: positiveInteger, serviceMonthlyOperations: positiveInteger,
  accountDailyBytes: positiveInteger, accountMonthlyBytes: positiveInteger,
  serviceDailyBytes: positiveInteger, serviceMonthlyBytes: positiveInteger,
}).partial()
const defaults = {
  accountDailyOperations: 20_000, accountMonthlyOperations: 150_000,
  serviceDailyOperations: 75_000, serviceMonthlyOperations: 750_000,
  accountDailyBytes: 2 * gibibyte, accountMonthlyBytes: 16 * gibibyte,
  serviceDailyBytes: 8 * gibibyte, serviceMonthlyBytes: 80 * gibibyte,
}
export function objectBudgetPolicy(raw?: string): typeof defaults {
  if (raw === undefined) return defaults
  try { return { ...defaults, ...overrides.parse(JSON.parse(raw)) } }
  catch { throw new ApiFailure('SERVICE_UNAVAILABLE') }
}

interface ObjectWindow {
  period: 'daily' | 'monthly'
  metric: 'operations' | 'bytes'
  id: string
  charge: number
  maximum: number
  end: number
  diagnostic: LimitDiagnostic
}
interface CounterRow { id: string; attempts: number; expires_at: number }

export function objectWindows(policy: typeof defaults, now: number, account: string | null, operations: number, bytes: number) {
  const date = new Date(now), year = date.getUTCFullYear(), month = date.getUTCMonth()
  const day = Date.UTC(year, month, date.getUTCDate())
  const monthStart = Date.UTC(year, month, 1), monthEnd = Date.UTC(year, month + 1, 1)
  const windows: ObjectWindow[] = []
  for (const scope of ['account', 'service'] as const) {
    if (scope === 'account' && account === null) continue
    for (const period of ['Daily', 'Monthly'] as const) {
      const [start, end] = period === 'Daily' ? [day, day + dayMs] : [monthStart, monthEnd]
      for (const metric of ['Operations', 'Bytes'] as const) {
        const maximum = policy[`${scope}${period}${metric}`]
        const counter = metric === 'Operations' ? 'object-operations' : 'object-bytes'
        const limiter = `${counter}-${scope}-${period.toLowerCase()}`
        windows.push({ period: period === 'Daily' ? 'daily' : 'monthly', metric: metric === 'Operations' ? 'operations' : 'bytes',
          id: `${limiter}:${scope === 'account' ? account : 'shared'}`, charge: metric === 'Operations' ? operations : bytes,
          maximum, end, diagnostic: { limiter, counter, scope, limit: maximum, windowMs: end - start } })
      }
    }
  }
  return windows
}

export async function admitObjectTransfer(principal: CustomerPrincipal, operations: number, bytes: number, context: ServiceContext): Promise<void> {
  if (!Number.isSafeInteger(operations) || operations < 1 || !Number.isSafeInteger(bytes) || bytes < 1) throw new ApiFailure('INTEGRITY_FAILED')
  const policy = objectBudgetPolicy(context.env.CLOUD_OBJECT_BUDGETS)
  const now = context.now()
  const account = await keyedHash(context.env.SESSION_SECRET, 'private-object-meter', principal.accountId)
  const windows = objectWindows(policy, now, account, operations, bytes)
  const db = context.env.DB!
  // The uncorrelated predicate authorizes the entire INSERT from a single SQLite snapshot
  // Every window advances or none do. A delayed request must never replace a newer window
  const claims = JSON.stringify(windows.map(({ id, charge, maximum, end }) => [id, charge, maximum - charge, end]))
  const { results } = await db.prepare(`WITH claims(id,charge,remaining,deadline) AS MATERIALIZED (
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]') FROM json_each(?))
    INSERT INTO rate_counters(id,attempts,expires_at)
    SELECT id,charge,deadline FROM claims WHERE (SELECT state='open' FROM recovery_control WHERE id=1)
      AND NOT EXISTS (SELECT 1 FROM claims c LEFT JOIN rate_counters r ON r.id=c.id
        WHERE c.remaining<0 OR r.expires_at>c.deadline OR (r.expires_at=c.deadline AND (r.attempts<0 OR r.attempts>c.remaining)))
    ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN rate_counters.expires_at=excluded.expires_at
      THEN rate_counters.attempts+excluded.attempts ELSE excluded.attempts END,expires_at=excluded.expires_at
    RETURNING id,attempts,expires_at`).bind(claims).all<CounterRow>()
  if (results.length === windows.length) {
    for (const window of windows) {
      const observedCount = results.find(row => row.id === window.id)!.attempts
      const warning = Math.ceil(window.maximum * 0.8)
      if (window.maximum > 1 && observedCount >= warning && observedCount - window.charge < warning) {
        context.emit({ operation: 'admission', stage: 'object-budget', code: 'BUDGET_WARNING', ...window.diagnostic, observedCount })
      }
    }
    return
  }
  // Readback only classifies a rejected claim. A rollover or closed service cannot authorize a retry here
  const { results: counters } = await db.prepare("SELECT id,attempts,expires_at FROM rate_counters WHERE id IN (SELECT json_extract(value,'$[0]') FROM json_each(?))")
    .bind(claims).all<CounterRow>()
  const blocked = windows.flatMap(window => {
    const row = counters.find(counter => counter.id === window.id && counter.expires_at === window.end)
    const observedCount = row?.attempts ?? 0
    return observedCount < 0 || observedCount > window.maximum - window.charge
      ? [{ ...window.diagnostic, observedCount, retryAfterSeconds: Math.ceil((window.end - now) / 1000) }] : []
  })
  if (!blocked.length) throw new ApiFailure('SERVICE_UNAVAILABLE')
  const code = blocked.some(value => value.scope === 'service') ? 'SERVICE_PAUSED' : 'RATE_LIMITED'
  throw new AdmissionDenied('object-budget', code, Math.max(...blocked.map(value => value.retryAfterSeconds)), blocked)
}
