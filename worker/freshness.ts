import { freshnessSql, observationState, type Signal, type Observations } from './freshness-policy'
import { admitCloudRequest, admitIngress } from './admission'
import { requireServiceBindings, type ServiceContext } from './context'
import { jsonResponse } from './http'
import { serviceBackupRetentionMs } from './jobs/recovery-codec'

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
    const observations = await db.prepare(freshnessSql).bind(now - serviceBackupRetentionMs).first<Observations>()
    entry = { readAt: now, observations: observations ?? { backup: null, capacity: null } }
    cached.set(db, entry)
  }
  const observed = entry.observations[signal]
  // Evaluate the age on every hit so the cache cannot extend an observation's freshness deadline
  const at = context.now()
  const state = observationState(signal, observed, at)
  return jsonResponse({ signal, state })
}
