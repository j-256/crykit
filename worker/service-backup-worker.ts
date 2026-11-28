import { z } from 'zod'
import { randomId } from './auth/identity'
import { createServiceContext, type ServiceEnv, type ServiceRuntime } from './context'
import { ApiFailure } from './http'
import { backupSourceReadySql, capturePolicy, captureServiceSnapshot, expireServiceSnapshot } from './jobs/service-backup'
import { recoveryFragmentBytes, secretIdentity } from './jobs/recovery-codec'

interface BackupWorkerEnv extends ServiceEnv {
  SERVICE_BACKUP_SCHEDULE?: string
}

const minuteMs = 60_000
const minutesPerDay = 24 * 60
const dayMs = minutesPerDay * minuteMs
const maxStepsPerTick = 32
const tickBudgetMs = 40_000
// The lease outlasts the platform's 15-minute scheduled invocation limit
const leaseMs = 16 * minuteMs
const scheduleSchema = z.strictObject({
  version: z.literal(1),
  generation: z.string().regex(/^(?:[a-f0-9]{32}|[A-Za-z0-9_-]{22})$/),
  stepsPerTick: z.number().int().min(1).max(maxStepsPerTick),
  maxDailySteps: z.number().int().min(1).max(maxStepsPerTick * minutesPerDay),
}).refine(schedule => schedule.maxDailySteps <= schedule.stepsPerTick * minutesPerDay)

interface ScheduleRow {
  capture_day: number
  snapshot_id: string | null
  discarding: 0 | 1
  work_day: number
  steps: number
}
const openGeneration = "EXISTS(SELECT 1 FROM recovery_control WHERE id=1 AND state='open' AND generation=?)"

function scheduleConfig(value: string) {
  try {
    return scheduleSchema.parse(JSON.parse(value))
  } catch {
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  }
}

async function estimatedCaptureSteps(db: NonNullable<ServiceEnv['DB']>) {
  const shape = await db.prepare(
    `SELECT SUM(rows) AS rows,SUM(bytes) AS bytes,
       MAX(CASE WHEN name='upload_chunks' THEN rows ELSE 0 END) AS chunks,
       (${backupSourceReadySql}) AS ready FROM recovery_source_stats`,
  ).first<{ rows: number; bytes: number; chunks: number; ready: number }>()
  if (!shape?.ready) return null
  // A fragment or ciphertext item takes a write, an index link, and a verification step
  return 3 * (shape.rows + Math.ceil(shape.bytes / recoveryFragmentBytes) + shape.chunks) + 8
}

export async function runServiceBackupSchedule(env: BackupWorkerEnv, runtime?: ServiceRuntime): Promise<void> {
  if (env.SERVICE_BACKUP_SCHEDULE === undefined) return
  const config = scheduleConfig(env.SERVICE_BACKUP_SCHEDULE)
  const { DB: db, STORAGE_CAP_BYTES: capacity } = env
  if (!db || !env.OBJECTS || !env.LEDGER_BACKUPS || !env.REVOCATION_LEDGER ||
      !capturePolicy(env.SERVICE_BACKUP_POLICY).success || !/^\d+$/.test(capacity ?? '') ||
      !Number.isSafeInteger(Number(capacity)) || Number(capacity) <= 0)
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  const context = createServiceContext(new Request('https://service.invalid'), env, runtime)
  await secretIdentity(context)
  const started = context.now()
  const today = Math.floor(started / dayMs)
  const lease = randomId()
  const deadline = started + leaseMs
  const ownership = `lease_token=? AND lease_until>? AND ${openGeneration}`
  const acquired = await db.prepare(
    `UPDATE service_backup_schedule SET lease_token=?,lease_until=?
     WHERE id=1 AND lease_until<=? AND work_day<=? AND ${openGeneration}
     RETURNING capture_day,snapshot_id,discarding,work_day,steps`,
  ).bind(lease, deadline, started, today, config.generation).first<ScheduleRow>()
  if (!acquired) return
  let row: ScheduleRow = acquired
  const timer = performance.now()
  try {
    for (let i = 0; i < config.stepsPerTick && performance.now() - timer < tickBudgetMs; i++) {
      const now = context.now()
      if (Math.floor(now / dayMs) !== today) break
      const used = row.work_day === today ? row.steps : 0
      if (used >= config.maxDailySteps) break
      if (!row.snapshot_id) {
        if (row.capture_day >= today) break
        const estimated = await estimatedCaptureSteps(db)
        const remainingTicks = 1 + Math.floor(((today + 1) * dayMs - 1 - now) / minuteMs)
        if (estimated === null || estimated > Math.min(config.maxDailySteps - used, remainingTicks * config.stepsPerTick)) break
      }
      const snapshotId = row.snapshot_id ?? randomId()
      const discarding = row.discarding === 1 || (row.snapshot_id !== null && row.capture_day < today)
      // Reserve each effect before dispatch, including operations with an uncertain response
      const claimed = await db.prepare(
        `UPDATE service_backup_schedule
         SET capture_day=CASE WHEN snapshot_id IS NULL THEN ? ELSE capture_day END,
             snapshot_id=?,discarding=?,steps=CASE WHEN work_day=? THEN steps+1 ELSE 1 END,work_day=?
         WHERE id=1 AND ${ownership}
         RETURNING capture_day,snapshot_id,discarding,work_day,steps`,
      ).bind(today, snapshotId, Number(discarding), today, today, lease, context.now(), config.generation).first<ScheduleRow>()
      if (!claimed) break
      row = claimed
      let finished: boolean
      if (discarding) {
        const state = await db.prepare('SELECT state FROM service_snapshots WHERE id=?').bind(snapshotId).first<string>('state')
        // A lost completion response must never turn a verified point into an abandoned capture
        finished = state === null || state === 'complete' || state === 'reverifying' ||
          await expireServiceSnapshot(context, snapshotId)
      } else {
        const receipt = await captureServiceSnapshot(context, snapshotId)
        finished = receipt.state === 'complete'
        if (receipt.state === 'waiting') {
          await db.prepare(`UPDATE service_backup_schedule SET discarding=1 WHERE id=1 AND ${ownership}`)
            .bind(lease, context.now(), config.generation).run()
          break
        }
      }
      if (finished) {
        await db.prepare(`UPDATE service_backup_schedule SET snapshot_id=NULL,discarding=0 WHERE id=1 AND ${ownership}`)
          .bind(lease, context.now(), config.generation).run()
        context.emit({ operation: 'service-backup', stage: 'schedule', jobId: snapshotId, code: discarding ? 'PROGRESSED' : 'COMPLETE', durationMs: performance.now() - timer })
        break
      }
    }
  } catch {
    context.emit({ operation: 'service-backup', stage: 'schedule', jobId: row.snapshot_id ?? undefined, code: 'RETRY_PENDING' })
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  } finally {
    await db.prepare('UPDATE service_backup_schedule SET lease_token=NULL,lease_until=0 WHERE id=1 AND lease_token=?')
      .bind(lease).run()
  }
}

export default {
  fetch: () => new Response(null, { status: 404 }),
  async scheduled(_event: ScheduledController, env: BackupWorkerEnv) {
    try {
      await runServiceBackupSchedule(env)
    } catch {
      throw new ApiFailure('SERVICE_UNAVAILABLE')
    }
  },
}
