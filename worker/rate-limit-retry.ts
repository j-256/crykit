import type { ServiceContext } from './context'
import { guarded } from './auth/identity'
import { ApiFailure } from './http'
import type { LimitDiagnostic } from '../src/account/protocol'

interface RateCounter extends LimitDiagnostic { readonly id: string; readonly max: number; readonly challengeAfter?: number; readonly windowMs: number }
export async function claimRateCounters(context: ServiceContext, counters: readonly RateCounter[], now: number): Promise<void> {
  const db = context.env.DB!
  // These windows begin with the first admitted attempt, so an active counter retains its original expiry
  // A counter ending beyond the proposed window was opened by a later request and must survive a delayed claim
  const predicates = counters.map(() => 'NOT EXISTS (SELECT 1 FROM rate_counters WHERE id=? AND expires_at>? AND (expires_at>? OR attempts<0 OR attempts>=?))')
  try {
    await guarded(context, {
      sql: `SELECT ${predicates.join(' AND ')}`,
      bindings: counters.flatMap(counter => [counter.id, now, now + counter.windowMs, Math.min(counter.max, counter.challengeAfter ?? Infinity)]),
    }, counters.map(counter => db.prepare(`INSERT INTO rate_counters(id,attempts,expires_at) VALUES (?,1,?)
      ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN rate_counters.expires_at<=?3 THEN 1 ELSE rate_counters.attempts+1 END,
      expires_at=CASE WHEN rate_counters.expires_at<=?3 THEN excluded.expires_at ELSE rate_counters.expires_at END`)
      .bind(counter.id, now + counter.windowMs, now)), 'RATE_LIMITED')
  } catch (error) {
    if (!(error instanceof ApiFailure) || error.code !== 'RATE_LIMITED') throw error
    // Admission has already rolled back; inspect only this request's counter identities to recover the blocking deadline
    // This extra query belongs to denied actions, never the successful request path
    try {
      const rows = await db.prepare(`SELECT id,attempts,expires_at FROM rate_counters WHERE id IN (${counters.map(() => '?').join(',')}) AND expires_at>?`).bind(...counters.map(counter => counter.id), now).all<{ id: string; attempts: number; expires_at: number }>()
      if (rows.results.some(row => row.attempts < 0 || row.expires_at > now + counters.find(counter => counter.id === row.id)!.windowMs)) throw new ApiFailure('SERVICE_UNAVAILABLE')
      const blocked = rows.results.filter(row => row.attempts >= counters.find(counter => counter.id === row.id)!.max)
      for (const row of blocked) {
        const counter = counters.find(counter => counter.id === row.id)!
        context.emit({ operation: 'limiter', stage: 'route', code: 'RATE_LIMITED', limiter: counter.limiter, scope: counter.scope, limit: counter.max, windowMs: counter.windowMs, observedCount: row.attempts, counter: 'admitted', retryAfterSeconds: Math.max(1, Math.ceil((row.expires_at - now) / 1000)) })
      }
      // Test the lower threshold in the same transaction as the increment so parallel
      // requests cannot all pass an earlier read. A hard limit always takes precedence
      if (!blocked.length && rows.results.some(row => row.attempts >= (counters.find(counter => counter.id === row.id)!.challengeAfter ?? Infinity))) throw new ApiFailure('CHALLENGE_REQUIRED')
      if (blocked.length) throw new ApiFailure('RATE_LIMITED', Math.max(1, Math.ceil((Math.max(...blocked.map(row => row.expires_at)) - now) / 1000)))
    } catch (failure) {
      if (failure instanceof ApiFailure) throw failure
      // A diagnostic read failure must not turn a denied action into an admitted one or invent a reset time
    }
    throw error
  }
}
