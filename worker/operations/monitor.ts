import { launchSampleSchema, signupCountLimit, signupWindowMinutes, type LaunchSample } from '../alerts/launch'
import { recoveryPolicySchema, serviceBackupRetentionMs } from '../jobs/recovery-limits'
import { packedCaptureSteps, snapshotReservation } from '../jobs/recovery-sizing'
import { mailSummaryDays, mailPeriod } from '../email/budget'
import { adminLimits } from '../../src/account/admin-protocol'

const dayMs = 86_400_000
const minuteMs = 60_000
const retentionDays = serviceBackupRetentionMs / dayMs
const cleanupGraceMs = 2 * 5 * minuteMs
const audits = ['service_audit', 'admin_audit', 'admin_security_audit', 'email_audit'] as const

export interface MonitorEnv {
  DB: D1Database
  STORAGE_CAP_BYTES: string
  SERVICE_BACKUP_POLICY: string
  BACKUP_V2_DAILY_STEPS: string
  ALERTS: { observeLaunch(sample: LaunchSample): Promise<{ status: string }> }
}

// The two indexed counts saturate above escalation. Use the maintained projection totals
// instead of scanning workspace history, and never return a player or mailbox identifier
const sampleSql = `
  SELECT s.project_capacity_bytes, q.accounted_bytes, q.edges, totals.*,
    (SELECT COUNT(*) FROM (SELECT 1 FROM pending_registrations WHERE created_at>?1 AND created_at<=?2 LIMIT ${signupCountLimit})) AS starts,
    (SELECT COUNT(*) FROM (SELECT 1 FROM accounts WHERE created_at>?1 AND created_at<=?2 LIMIT ${signupCountLimit})) AS activations,
    (SELECT COALESCE(SUM(reserve),0) FROM (
      SELECT reserve FROM service_snapshots WHERE state<>'expired' AND created_at>?3 AND created_at<=?2
      ORDER BY created_at DESC LIMIT ${retentionDays}
    )) AS existing,
    EXISTS(SELECT 1 FROM email_attempt_days WHERE day<?5) AS old_summary,
    (${audits.map(table => 'EXISTS(SELECT 1 FROM ' + table + ' WHERE created_at<?4)').join(' OR ')}) AS overdue
  FROM recovery_control r JOIN service_settings s ON s.id='service'
    JOIN quota_counters q ON q.scope='global' CROSS JOIN (
      SELECT SUM(rows) AS rows,SUM(bytes) AS bytes,MAX(max_row_bytes) AS largest,
        MAX(CASE WHEN name='upload_chunks' THEN rows END) AS chunks FROM recovery_source_stats
    ) totals
  WHERE r.id=1 AND r.state='open'`

export async function readLaunchMetrics(db: D1Database, sampledAt: number) {
  const row = await db.prepare(sampleSql).bind(sampledAt - signupWindowMinutes * minuteMs, sampledAt,
    sampledAt - serviceBackupRetentionMs, sampledAt - adminLimits.retentionMs - cleanupGraceMs,
    mailPeriod(sampledAt - cleanupGraceMs).day - mailSummaryDays).first<Record<string, number>>()
  if (!row || row.chunks === null || row.existing > row.accounted_bytes) return null
  const shape = { rows: row.rows, bytes: row.bytes, chunks: row.chunks }
  const reserve = snapshotReservation(shape)
  // Already charged reservations must not be counted twice. Preserve at least the next
  // capture's space in case physical expiry lags, and leave all other liabilities charged
  const projected = row.accounted_bytes + Math.max(reserve, retentionDays * reserve - row.existing)
  return { row, shape, reserve, projected }
}

export async function readLaunch(env: MonitorEnv, sampledAt: number) {
  const limits = recoveryPolicySchema.parse(JSON.parse(env.SERVICE_BACKUP_POLICY))
  const metrics = await readLaunchMetrics(env.DB, sampledAt)
  if (!metrics) throw new Error('LAUNCH_MEASUREMENT_UNAVAILABLE')
  const { row, shape, reserve, projected } = metrics
  const capacity = Number(env.STORAGE_CAP_BYTES)
  const daily = Number(env.BACKUP_V2_DAILY_STEPS)
  if (!Number.isSafeInteger(capacity) || capacity <= 0 || !Number.isSafeInteger(daily) || daily <= 0) throw new Error('INVALID_MONITOR_LIMITS')
  const measured = (used: number, maximum: number) => ({ used, maximum })
  const sample = launchSampleSchema.parse({
    sampledAt, starts: row.starts, activations: row.activations, overdueAudit: row.overdue === 1, overdueSummary: row.old_summary === 1,
    capture: {
      rows: measured(row.rows, limits.maxRows), bytes: measured(row.bytes, limits.maxBytes),
      largestRow: measured(row.largest, limits.maxRowBytes), edges: measured(row.edges, limits.maxEdges),
      work: measured(row.rows + row.edges, limits.maxWork), temporaryBytes: measured(reserve, limits.maxTemporaryBytes),
      dailySteps: measured(packedCaptureSteps(shape), daily),
    },
    projectedStorage: measured(projected, Math.min(capacity, row.project_capacity_bytes ?? capacity)),
  })
  return { sample, usedBytes: row.accounted_bytes }
}

export async function monitorLaunch(env: MonitorEnv) {
  const started = Date.now()
  const requestId = crypto.randomUUID()
  let stage = 'measurement'
  try {
    const { sample } = await readLaunch(env, started)
    stage = 'owner-alert'
    const { status } = await env.ALERTS.observeLaunch(sample)
    if (status !== 'accepted' && status !== 'grouped') throw new Error('MISSING_RECEIPT')
    console.log(JSON.stringify({ operation: 'launch', requestId, status, elapsedMs: Date.now() - started }))
  } catch {
    // Raw D1 and binding errors can carry SQL or private configuration
    console.error(JSON.stringify({ operation: 'launch', requestId, stage, code: 'LAUNCH_CHECK_FAILED', elapsedMs: Date.now() - started }))
    throw new Error('LAUNCH_CHECK_FAILED')
  }
}
