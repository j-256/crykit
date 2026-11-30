import { z } from 'zod'
import { randomId } from './auth/identity'
import { createServiceContext, type ServiceEnv, type ServiceRuntime } from './context'
import { ApiFailure } from './http'
import {
  backupSourceReadySql,
  capturePolicy,
  captureServiceSnapshot,
  expireDueServiceSnapshot,
  expireServiceSnapshot,
} from './jobs/service-backup'
import { recoveryFragmentBytes, recoveryIndexGroupSize, secretIdentity, type RecoveryFormat } from './jobs/recovery-codec'
import { estimatePackedMetadataPages } from './jobs/recovery-packed-page'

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
const fixedCaptureSteps = 8
const captureStepStatements = 40
// Cover each of 16 fences (including a concurrent-winner reread), selection, reservation, and unlink
const expiryStepStatements = 112
// Leave D1's Paid 1,000-query limit room for lease work and the one larger atomic capture admission
const invocationStepStatements = 960
const perTickBounds = z.number().int().min(1).max(maxStepsPerTick)
const dailyBounds = z.number().int().min(1).max(maxStepsPerTick * minutesPerDay)
const scheduleShape = {
  generation: z.string().regex(/^(?:[a-f0-9]{32}|[A-Za-z0-9_-]{22})$/),
  stepsPerTick: perTickBounds,
  maxDailySteps: dailyBounds,
}
const scheduleSchema = z.discriminatedUnion('version', [
  z.strictObject({ ...scheduleShape, version: z.literal(1) }),
  z.strictObject({
    ...scheduleShape,
    version: z.literal(2),
    expiryStepsPerTick: perTickBounds,
    maxDailyExpirySteps: dailyBounds,
  }),
]).refine(schedule =>
  schedule.maxDailySteps <= schedule.stepsPerTick * minutesPerDay &&
  (schedule.version === 1 || (
    schedule.maxDailyExpirySteps <= schedule.expiryStepsPerTick * minutesPerDay &&
    schedule.stepsPerTick * captureStepStatements + schedule.expiryStepsPerTick * expiryStepStatements <= invocationStepStatements
  )),
)

interface ScheduleRow {
  capture_day: number
  snapshot_id: string | null
  capture_format: RecoveryFormat
  discarding: 0 | 1
  work_day: number
  steps: number
  expiry_work_day: number
  expiry_steps: number
}
const scheduleColumns = 'capture_day,snapshot_id,capture_format,discarding,work_day,steps,expiry_work_day,expiry_steps'
const openGeneration = "EXISTS(SELECT 1 FROM recovery_control WHERE id=1 AND state='open' AND generation=?)"

function scheduleConfig(value: string) {
  try {
    return scheduleSchema.parse(JSON.parse(value))
  } catch {
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  }
}

async function estimatedCaptureSteps(db: NonNullable<ServiceEnv['DB']>, format: RecoveryFormat) {
  const shape = await db.prepare(
    `SELECT SUM(rows) AS rows,SUM(bytes) AS bytes,
       MAX(CASE WHEN name='upload_chunks' THEN rows ELSE 0 END) AS chunks,
       (${backupSourceReadySql}) AS ready FROM recovery_source_stats`,
  ).first<{ rows: number; bytes: number; chunks: number; ready: number }>()
  if (!shape?.ready) return null
  if (format === 1) {
    // A fragment or ciphertext item takes a write, an index link, and a verification step
    return 3 * (shape.rows + Math.ceil(shape.bytes / recoveryFragmentBytes) + shape.chunks) + fixedCaptureSteps
  }
  const items = estimatePackedMetadataPages(shape.rows, shape.bytes) + shape.chunks
  // Charge one write and one verification step per item even when a grouped scan can verify more
  return 2 * items + Math.ceil(items / recoveryIndexGroupSize) + fixedCaptureSteps
}

export async function runServiceBackupSchedule(env: BackupWorkerEnv, runtime?: ServiceRuntime): Promise<void> {
  if (env.SERVICE_BACKUP_SCHEDULE === undefined) return
  const config = scheduleConfig(env.SERVICE_BACKUP_SCHEDULE)
  const { DB, STORAGE_CAP_BYTES: capacity } = env
  if (!DB || !env.OBJECTS || !env.LEDGER_BACKUPS || !env.REVOCATION_LEDGER ||
      !capturePolicy(env.SERVICE_BACKUP_POLICY).success || !/^\d+$/.test(capacity ?? '') ||
      !Number.isSafeInteger(Number(capacity)) || Number(capacity) <= 0)
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  const db = DB
  const context = createServiceContext(new Request('https://service.invalid'), env, runtime)
  await secretIdentity(context)
  const started = context.now()
  const today = Math.floor(started / dayMs)
  const lease = randomId()
  const deadline = started + leaseMs
  const ownership = `lease_token=? AND lease_until>? AND ${openGeneration}`
  const acquired = await db.prepare(
    `UPDATE service_backup_schedule SET lease_token=?,lease_until=?
     WHERE id=1 AND lease_until<=? AND work_day<=? AND (?=1 OR expiry_work_day<=?) AND ${openGeneration}
     RETURNING ${scheduleColumns}`,
  ).bind(lease, deadline, started, today, config.version, today, config.generation).first<ScheduleRow>()
  if (!acquired) return
  let row: ScheduleRow = acquired
  const timer = performance.now()

  function timeForStep() {
    const now = context.now()
    return Math.floor(now / dayMs) === today && performance.now() - timer < tickBudgetMs ? now : null
  }

  async function captureStep(discarding: boolean) {
    let now = timeForStep()
    if (now === null) return false
    const used = row.work_day === today ? row.steps : 0
    if (used >= config.maxDailySteps) return false
    let admission: { observedCount: number; limit: number } | undefined
    if (!row.snapshot_id) {
      if (row.capture_day >= today) return false
      const estimated = await estimatedCaptureSteps(db, config.version)
      now = timeForStep()
      if (estimated === null || now === null) return false
      const remainingTicks = 1 + Math.floor(((today + 1) * dayMs - 1 - now) / minuteMs)
      const limit = Math.min(config.maxDailySteps - used, remainingTicks * config.stepsPerTick)
      if (estimated > limit) return false
      admission = { observedCount: estimated, limit }
    }

    const snapshotId = row.snapshot_id ?? randomId()
    // Freeze the format with the ID before capture can fail between reservation and the creating transaction
    const claimed = await db.prepare(
      `UPDATE service_backup_schedule
       SET capture_day=CASE WHEN snapshot_id IS NULL THEN ? ELSE capture_day END,
           capture_format=CASE WHEN snapshot_id IS NULL THEN ? ELSE capture_format END,
           snapshot_id=?,discarding=?,steps=CASE WHEN work_day=? THEN steps+1 ELSE 1 END,work_day=?
       WHERE id=1 AND ${ownership}
       RETURNING ${scheduleColumns}`,
    ).bind(today, config.version, snapshotId, Number(discarding), today, today, lease, now, config.generation).first<ScheduleRow>()
    if (!claimed) return false
    row = claimed
    if (admission && config.version === 2) {
      context.emit({
        operation: 'service-backup',
        stage: 'schedule-admission',
        jobId: snapshotId,
        code: 'CAPTURE_ADMITTED',
        counter: 'work-units',
        ...admission,
      })
    }
    let finished: boolean
    if (discarding) {
      const state = await db.prepare('SELECT state FROM service_snapshots WHERE id=?').bind(snapshotId).first<string>('state')
      // A lost completion response must never turn a verified point into an abandoned capture
      finished = state === null || state === 'complete' || state === 'reverifying' ||
        await expireServiceSnapshot(context, snapshotId)
    } else {
      const receipt = await captureServiceSnapshot(context, snapshotId, row.capture_format)
      finished = receipt.state === 'complete'
      if (receipt.state === 'waiting') {
        await db.prepare(`UPDATE service_backup_schedule SET discarding=1 WHERE id=1 AND ${ownership}`)
          .bind(lease, context.now(), config.generation).run()
        return false
      }
    }
    if (finished) {
      await db.prepare(`UPDATE service_backup_schedule SET snapshot_id=NULL,discarding=0 WHERE id=1 AND ${ownership}`)
        .bind(lease, context.now(), config.generation).run()
      context.emit({ operation: 'service-backup', stage: 'schedule', jobId: snapshotId, code: discarding ? 'PROGRESSED' : 'COMPLETE', durationMs: performance.now() - timer })
    }
    return !finished
  }

  function expiryStep(maxDailySteps: number) {
    if (row.expiry_work_day === today && row.expiry_steps >= maxDailySteps) return false
    return expireDueServiceSnapshot(context, async () => {
      const now = timeForStep()
      if (now === null) return false
      // An empty due scan spends no physical budget, and every dispatched step is charged before its effects
      const claimed = await db.prepare(
        `UPDATE service_backup_schedule
         SET expiry_steps=CASE WHEN expiry_work_day=? THEN expiry_steps+1 ELSE 1 END,expiry_work_day=?
         WHERE id=1 AND ${ownership} AND (expiry_work_day<? OR expiry_steps<?)
         RETURNING ${scheduleColumns}`,
      ).bind(today, today, lease, now, config.generation, today, maxDailySteps).first<ScheduleRow>()
      if (!claimed) return false
      row = claimed
      return true
    }, row.snapshot_id ?? undefined)
  }

  let captureRemaining = config.stepsPerTick
  let expiryRemaining = config.version === 2 ? config.expiryStepsPerTick : 0
  let statementsRemaining = invocationStepStatements
  let failed = false
  try {
    // Both lanes get a turn within the same unchanged invocation deadline, with capture starting first
    while ((captureRemaining || expiryRemaining) && timeForStep() !== null) {
      const discarding = row.discarding === 1 || (row.snapshot_id !== null && row.capture_day < today)
      // Bound batched discard work even for legacy configurations and writer rollback
      const packedCapture = config.version === 2 || (row.snapshot_id !== null && row.capture_format === 2)
      const normalStatements = packedCapture ? captureStepStatements : 0
      const captureStatements = discarding ? expiryStepStatements : normalStatements
      if (captureRemaining > 0 && statementsRemaining >= captureStatements) {
        captureRemaining--
        statementsRemaining -= captureStatements
        try {
          if (!await captureStep(discarding)) captureRemaining = 0
        } catch {
          captureRemaining = 0
          failed = true
          context.emit({ operation: 'service-backup', stage: 'schedule', jobId: row.snapshot_id ?? undefined, code: 'RETRY_PENDING' })
        }
      } else captureRemaining = 0
      if (config.version === 2 && expiryRemaining > 0 && statementsRemaining >= expiryStepStatements && timeForStep() !== null) {
        expiryRemaining--
        statementsRemaining -= expiryStepStatements
        try {
          if (!await expiryStep(config.maxDailyExpirySteps)) expiryRemaining = 0
        } catch {
          expiryRemaining = 0
          failed = true
          context.emit({ operation: 'service-backup', stage: 'schedule-expiry', code: 'RETRY_PENDING' })
        }
      } else expiryRemaining = 0
    }
    if (failed) throw new ApiFailure('SERVICE_UNAVAILABLE')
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
