import { admitCloudRequest, admitIngress } from './admission'
import { requireServiceBindings, type ServiceContext } from './context'
import { jsonResponse } from './http'
import { serviceBackupRetentionMs } from './jobs/recovery-codec'

const minuteMs = 60_000
const maximumAge = { backup: 30 * 60 * minuteMs, capacity: 15 * minuteMs }
type Signal = keyof typeof maximumAge
type Observations = Record<Signal, number | null>
const cacheMs = 30_000
// Cache only completed observations for this database, never request objects, pending I/O, or a caller-supplied key
const cached = new WeakMap<D1Database, { readAt: number; observations: Observations }>()

export async function freshnessResponse(request: Request, signal: Signal, context: ServiceContext) {
  requireServiceBindings(context.env)
  await admitIngress(request, context)
  const db = context.env.DB!
  const now = context.now()
  let entry = cached.get(db)
  if (!entry || now < entry.readAt || now - entry.readAt >= cacheMs) {
    // Health reads use public headroom even with a session cookie and remain available during a player pause
    await admitCloudRequest(context, 'public')
    // A previous generation cannot establish recovery coverage for the serving generation
    // Reverification retains the previously verified point and its original capture time
    const observations = await db.prepare(`
      SELECT (SELECT created_at FROM service_snapshots WHERE state <> 'expired'
                AND created_at > ? AND source_generation=r.generation AND state IN ('complete','reverifying')
                ORDER BY created_at DESC LIMIT 1) AS backup,
             (SELECT MAX(sampled_at) FROM capacity_samples WHERE generation=r.generation) AS capacity
        FROM recovery_control r WHERE id=1 AND state='open'
    `).bind(now - serviceBackupRetentionMs).first<Observations>()
    entry = { readAt: now, observations: observations ?? { backup: null, capacity: null } }
    cached.set(db, entry)
  }
  const observed = entry.observations[signal]
  // Evaluate the age on every hit so the cache cannot extend an observation's freshness deadline
  const at = context.now()
  const state = observed === null || !Number.isSafeInteger(observed) || observed <= 0 || observed > at
    ? 'unknown'
    : at - observed > maximumAge[signal] ? 'stale' : 'fresh'
  return jsonResponse({ signal, state })
}
