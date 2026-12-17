import { adoptionDays, utcDayMs, type AdminDashboard, type Adoption, type BudgetPeriod, type BudgetReport } from '../../src/account/admin-dashboard'
import { starterAccountCapacityBytes } from '../../src/account/protocol'
import { budgetWindows } from '../admission'
import { signupCountLimit, signupPressure, signupWindowMinutes } from '../alerts/launch'
import { signupAccessConfigured, signupRestricted } from '../auth/preview-signup'
import type { ServiceContext } from '../context'
import { mailLimits, readMailUsage } from '../email/budget'
import { serviceEmailAvailable } from '../email/native'
import { freshnessSql, observationState, type Observations, type Signal } from '../freshness-policy'
import { ApiFailure } from '../http'
import { serviceBackupRetentionMs } from '../jobs/recovery-limits'
import { readLaunchMetrics } from '../operations/monitor'
import { objectBudgetPolicy, objectWindows } from '../sync/object-admission'

// A refresh has a fixed scan budget per population. One lookahead row distinguishes
// a complete total from a truncated one, even when the database grows past the bound
export const adoptionReadLimit = 10_000
const adoptionSql = `
  WITH population AS MATERIALIZED (
    SELECT a.created_at, a.storage_tier, a.capacity_bytes, COALESCE(q.accounted_bytes,0) AS used,
      EXISTS(SELECT 1 FROM sync_documents d WHERE d.account_id=a.id) AS synced
    FROM accounts a LEFT JOIN quota_counters q ON q.scope=a.id
    LIMIT ${adoptionReadLimit + 1}
  ), pending AS MATERIALIZED (
    SELECT transaction_id IS NULL AND registration_record IS NULL AS unfinished, registration_record IS NOT NULL AS awaiting
    FROM pending_registrations WHERE expires_at>?1 AND created_at<=?1
    LIMIT ${adoptionReadLimit + 1}
  ), sessions AS MATERIALIZED (
    SELECT account_id, device_id, revoked_at, idle_expires_at
    FROM customer_sessions WHERE absolute_expires_at>?1 LIMIT ${adoptionReadLimit + 1}
  ), active AS MATERIALIZED (
    SELECT account_id FROM shares WHERE state='active' LIMIT ${adoptionReadLimit + 1}
  )
  SELECT COUNT(*) AS total, TOTAL(synced) AS synced,
    TOTAL(storage_tier='starter') AS starter, TOTAL(storage_tier='standard') AS standard,
    TOTAL(storage_tier='established') AS established,
    TOTAL(used>=capacity_bytes) AS full, TOTAL(used<capacity_bytes AND used*5>=capacity_bytes*4) AS near,
    (SELECT json_group_object(day,count) FROM (
      SELECT CAST(created_at/${utcDayMs} AS INTEGER) AS day, COUNT(*) AS count FROM population
      WHERE created_at BETWEEN ?2 AND ?1 GROUP BY day
    )) AS daily,
    (SELECT COUNT(*) FROM pending) AS pending,
    (SELECT TOTAL(unfinished) FROM pending) AS unfinished, (SELECT TOTAL(awaiting) FROM pending) AS awaiting,
    (SELECT COUNT(*) FROM sessions) AS sessions,
    (SELECT COUNT(DISTINCT s.account_id) FROM sessions s
      JOIN accounts a ON a.id=s.account_id JOIN devices d ON d.id=s.device_id AND d.account_id=a.id
      WHERE s.revoked_at IS NULL AND d.revoked_at IS NULL AND s.idle_expires_at>?1
        AND a.access IN ('active','read-only')) AS signedInAccounts,
    (SELECT COUNT(*) FROM active) AS active, (SELECT COUNT(DISTINCT account_id) FROM active) AS owners,
    (SELECT rows FROM recovery_source_stats WHERE name='sync_documents') AS documents,
    (SELECT rows FROM recovery_source_stats WHERE name='sync_revisions') AS revisions
  FROM population`

async function readAdoption(db: D1Database, now: number): Promise<Adoption> {
  // Signup inserts the account on verification. Stored accounts alone can support
  // a trend because completed pending rows and deleted accounts are not permanent
  const firstDay = Math.floor(now / utcDayMs) - adoptionDays + 1
  const row = await db.prepare(adoptionSql).bind(now, firstDay * utcDayMs).first<{
    total: number; synced: number; starter: number; standard: number; established: number
    full: number; near: number; daily: string; pending: number; unfinished: number; awaiting: number
    sessions: number; signedInAccounts: number; active: number; owners: number; documents: number | null; revisions: number | null
  }>()
  if (!row) throw new ApiFailure('SERVICE_UNAVAILABLE')
  const daily: Record<string, number> = JSON.parse(row.daily)
  return {
    accounts: row.total > adoptionReadLimit ? null : {
      activations: Array.from({ length: adoptionDays }, (_, i) => ({
        dayStart: (firstDay + i) * utcDayMs, count: daily[firstDay + i] ?? 0,
      })),
      tiers: { starter: row.starter, standard: row.standard, established: row.established },
      withSync: row.synced, atQuota: row.full, nearQuota: row.near,
    },
    // Verification clears the encrypted registration record but retains the transaction for replay defense
    pending: row.pending > adoptionReadLimit ? null : { unfinished: row.unfinished, awaitingVerification: row.awaiting },
    // Follow liveSessionSql, counting each account once regardless of sessions or devices
    signedInAccounts: row.sessions > adoptionReadLimit ? null : row.signedInAccounts,
    sharing: row.active > adoptionReadLimit ? null : { active: row.active, owners: row.owners },
    documents: row.documents, revisions: row.revisions,
  }
}

function transferPolicy(context: ServiceContext) {
  try { return objectBudgetPolicy(context.env.CLOUD_OBJECT_BUDGETS) }
  catch (error) {
    // A malformed transfer override closes that path. Keep the other limits inspectable
    if (error instanceof ApiFailure) return null
    throw error
  }
}

async function readBudgets(context: ServiceContext, now: number) {
  const { env } = context
  const [requests, work, mail] = await Promise.all([
    budgetWindows(context, 'request', 0, 'all', now),
    budgetWindows(context, 'work', 0, 'all', now),
    readMailUsage(env, now),
  ])
  const policy = transferPolicy(context)
  const transfers = policy ? objectWindows(policy, now, null, 0, 0) : []
  const traffic = [...requests, ...work]
  const keys = [...traffic, ...transfers].map(window => window.id)
  const { results } = await env.DB!.prepare('SELECT id,attempts,expires_at FROM rate_counters WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(keys)).all<{ id: string; attempts: number; expires_at: number }>()
  const counters = new Map(results.map(row => [row.id, row]))
  // Keep keyed counter names inside the Worker. Mirror the two admission paths' distinct
  // rollover guards, and never treat a newer window or invalid charge as free capacity
  function usage(window: { id: string; end: number }, transfer: boolean) {
    const row = counters.get(window.id)
    if (!row || (transfer ? row.expires_at < window.end : row.expires_at <= now)) return 0
    if (row.expires_at > window.end || row.attempts < 0 || !Number.isSafeInteger(row.attempts)) return null
    return row.attempts
  }
  const limits = mailLimits(env)
  function report(period: BudgetPeriod): BudgetReport {
    const current = traffic.filter(window => window.period === period)
    const mailUsed = mail.future ? null : mail[period]
    const suffix = period === 'daily' ? 'Daily' : 'Monthly'
    return {
      resetsAt: current[0].end,
      readings: [
        ...current.map(window => ({
          resource: window.kind, classification: window.classification, used: usage(window, false), maximum: window.maximum,
        })),
        ...transfers.filter(window => window.period === period).map(window => ({
          resource: window.metric, used: usage(window, true), maximum: window.maximum,
        })),
        { resource: 'mail', used: mailUsed, maximum: limits[period] },
        { resource: 'generalMail', used: mailUsed, maximum: limits[`${period}General`] },
      ],
      perAccount: policy && { operations: policy[`account${suffix}Operations`], bytes: policy[`account${suffix}Bytes`] },
    }
  }
  return { budgets: { daily: report('daily'), monthly: report('monthly') }, oldestQueuedAt: mail.oldest }
}

export interface StoragePolicyRow {
  starter_used: number | null
  starter_limit: number
  public_limit: number
}

export async function readDashboard(context: ServiceContext, now: number, policy: StoragePolicyRow,
  settings: { projectCapacityBytes: number; maxAccountBytes: number; registrationPaused: boolean }): Promise<AdminDashboard> {
  const db = context.env.DB!
  const [adoption, budgets, observed, metrics] = await Promise.all([
    readAdoption(db, now), readBudgets(context, now),
    db.prepare(freshnessSql).bind(now - serviceBackupRetentionMs).first<Observations>(),
    readLaunchMetrics(db, now),
  ])
  const signal = (name: Signal): AdminDashboard['backup'] => {
    const at = observed?.[name] ?? null
    return { at, state: observationState(name, at, now) }
  }
  const emailEnabled = serviceEmailAvailable(context)
  return {
    adoption, ...budgets, emailEnabled,
    registration: settings.registrationPaused ? 'paused'
      : context.env.SIGNUP_ACTIVE !== 'true' || !signupAccessConfigured(context) || !emailEnabled ? 'disabled'
      : signupRestricted(context) ? 'restricted' : 'public',
    storage: {
      starterUsed: policy.starter_used, starterLimit: policy.starter_limit, publicWriteLimit: policy.public_limit,
      newAccountLimit: Math.min(starterAccountCapacityBytes, settings.maxAccountBytes, settings.projectCapacityBytes),
    },
    backup: signal('backup'), capacity: signal('capacity'),
    launch: metrics && {
      starts: metrics.row.starts, activations: metrics.row.activations, countLimit: signupCountLimit, windowMinutes: signupWindowMinutes,
      signupPressure: signupPressure({ starts: metrics.row.starts, activations: metrics.row.activations }),
      projectedBytes: metrics.projected, projectLimit: Math.min(Number(context.env.STORAGE_CAP_BYTES), metrics.row.project_capacity_bytes ?? Infinity),
      retentionDays: serviceBackupRetentionMs / utcDayMs, reservationBytes: metrics.reserve,
      overdueAudit: !!metrics.row.overdue, overdueSummary: !!metrics.row.old_summary,
    },
  }
}
