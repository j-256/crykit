import { cleanupExpiredRecoveries } from '../sync/recovery'
import { cleanupAdminCommands } from '../admin/audit'
import { cleanupAdminSessions } from '../admin/session'
import type { ServiceContext } from '../context'
import { reconcileExpiredPublicationWork } from '../sync/commit'
import { cleanupExpiredUploads } from '../sync/storage'
import { expireDueServiceSnapshot } from './service-backup'
import { advanceJob, jobBatch, type ServiceJob, serviceBatchLimit } from './types'

export const expiredRateCounterBatchSize = 2048
const auditRetentionMs = 90 * 24 * 60 * 60 * 1000
// Bound both parent rows and their verification lineages so a large resend history spans ticks
const expiredRegistrations = 'SELECT id FROM pending_registrations WHERE expires_at<=?1 ORDER BY expires_at,rowid LIMIT ?2'

async function expireRegistrations(job: ServiceJob, context: ServiceContext) {
  const db = context.env.DB!, now = context.now()
  const bindings = [now, serviceBatchLimit]
  const candidates = await db.prepare(`SELECT v.token_hash FROM (${expiredRegistrations}) p
    CROSS JOIN verification_capabilities v ON v.pending_id=p.id LIMIT ?2`).bind(...bindings).all<{ token_hash: string }>()
  const tokens = JSON.stringify(candidates.results.map(row => row.token_hash))
  // Recheck expiry inside the lease transaction and use the same bounded identities for mail and capability retirement
  const expiring = `SELECT v.token_hash,v.root_job_id FROM json_each(?1) j
    JOIN verification_capabilities v ON v.token_hash=j.value JOIN pending_registrations p ON p.id=v.pending_id WHERE p.expires_at<=?2`
  // The resend lineage and its transport material must be invalidated before removing the last link to it
  // Exact signup replays read the independent auth transaction receipt, even after the pending row expires
  await jobBatch(job, [
    db.prepare(`WITH caps AS MATERIALIZED (${expiring})
      UPDATE email_jobs SET eligible=0,payload=NULL
      WHERE id IN (SELECT root_job_id FROM caps) OR resend_of IN (SELECT root_job_id FROM caps)`).bind(tokens, now),
    db.prepare(`DELETE FROM verification_capabilities WHERE token_hash IN (SELECT token_hash FROM (${expiring}))`).bind(tokens, now),
    db.prepare(`DELETE FROM pending_registrations WHERE id IN (${expiredRegistrations})
      AND NOT EXISTS (SELECT 1 FROM verification_capabilities v WHERE v.pending_id=pending_registrations.id)`).bind(...bindings),
  ], context)
}

export async function runCleanup(job: ServiceJob, context: ServiceContext): Promise<void> {
  // Accepted pins and unfinished commits remain authority; age alone never retires history
  await reconcileExpiredPublicationWork(context)
  await expireRegistrations(job, context)
  await cleanupExpiredRecoveries(context)
  await cleanupExpiredUploads(context)
  await context.env.DB!.prepare('DELETE FROM service_audit WHERE rowid IN (SELECT rowid FROM service_audit WHERE created_at < ? LIMIT ?)').bind(context.now() - auditRetentionMs, serviceBatchLimit).run()
  await cleanupAdminSessions(context)
  await cleanupAdminCommands(context)
  await expireDueServiceSnapshot(context)
  // UTC rollovers can expire an entire class of meters at once. Only the leased cleanup tick reclaims unrelated rows
  const db = context.env.DB!
  await advanceJob(job, 'complete', context, [
    db.prepare('DELETE FROM rate_counters WHERE rowid IN (SELECT rowid FROM rate_counters WHERE expires_at<=? ORDER BY expires_at,rowid LIMIT ?)').bind(context.now(), expiredRateCounterBatchSize),
    db.prepare("UPDATE service_jobs SET outcome = 'complete' WHERE id = ?").bind(job.id),
  ])
}
