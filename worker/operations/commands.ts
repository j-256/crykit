import { z } from 'zod'
import { AdminReceiptSchema, adminLimits } from '../../src/account/admin-protocol'
import { base64urlSchema, OpaqueIdSchema } from '../../src/account/protocol'
import { launchPressure } from '../alerts/launch'
import { claimMailAlert } from '../alerts/mail'
import { randomId } from '../auth/identity'
import { runGuardedBatch } from '../db/guarded-batch'
import { readMailBudgetSample } from '../email/budget'
import { freshnessSql, observationState, type Observations } from '../freshness-policy'
import { serviceBackupRetentionMs } from '../jobs/recovery-limits'
import { decode, digest } from '../sync/storage'
import { envelopeSchema, payloadSchema, service, type Change } from './contract'
import { readLaunch, type MonitorEnv } from './monitor'

export interface OperationsEnv extends MonitorEnv {
  CLIENT_ENABLED?: string
  CLIENT_ID?: string
  CLIENT_PUBLIC_KEY?: string
  CLIENT_EXPIRES_AT?: string
  OWNER_ID?: string
  OWNER_REVISION?: string
  RECOVERY_GENERATION?: string
  EMAIL_DAILY_ATTEMPT_BUDGET?: string
  EMAIL_MONTHLY_ATTEMPT_BUDGET?: string
}

const positive = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().positive())
const authoritySchema = z.object({
  CLIENT_ENABLED: z.literal('true'), CLIENT_ID: OpaqueIdSchema, CLIENT_PUBLIC_KEY: base64urlSchema(32),
  CLIENT_EXPIRES_AT: positive.optional(), OWNER_ID: OpaqueIdSchema, OWNER_REVISION: positive,
  RECOVERY_GENERATION: z.string().min(1).max(128),
})
type Authority = z.infer<typeof authoritySchema>
type Operation = z.infer<typeof payloadSchema>['operation']
const encoder = new TextEncoder()
const requestLifetime = 60_000
const maxClockSkew = 5_000
const launchCapacity = 32 * 2 ** 30
const initialCapacity = 2 * 2 ** 30

class Denied extends Error {}
function requireCondition(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Denied(code)
}

async function authenticate(env: OperationsEnv, input: unknown, now: number) {
  try {
    const key = authoritySchema.parse(env)
    if (key.CLIENT_ID === key.OWNER_ID || now >= (key.CLIENT_EXPIRES_AT ?? Infinity)) return null
    const envelope = envelopeSchema.parse(input)
    const publicKey = await crypto.subtle.importKey('raw', decode(key.CLIENT_PUBLIC_KEY), 'Ed25519', false, ['verify'])
    if (!await crypto.subtle.verify('Ed25519', publicKey, decode(envelope.signature), encoder.encode(envelope.payload))) return null
    const { keyId, issuedAt, operation } = payloadSchema.parse(JSON.parse(envelope.payload))
    if (keyId !== key.CLIENT_ID || issuedAt > now + maxClockSkew || now >= issuedAt + requestLifetime) return null
    return { key, operation, deadline: Math.min(key.CLIENT_EXPIRES_AT ?? Infinity, issuedAt + requestLifetime) }
  } catch { return null }
}

// Pin the delegation to this owner revision and recovery generation. A restore must
// never resurrect a client or preview, and browser sessions are never minted here
const liveAuthority = `FROM operators o JOIN recovery_control r ON r.id=1
  JOIN service_settings s ON s.id='service' JOIN customer_access_control c ON c.id=1
  WHERE o.id=? AND o.revision=? AND o.role='owner' AND o.state='active'
    AND r.generation=? AND r.state='open' AND NOT EXISTS(SELECT 1 FROM operators WHERE id=?)`
function authorityBindings(key: Authority) {
  return [key.OWNER_ID, key.OWNER_REVISION, key.RECOVERY_GENERATION, key.CLIENT_ID]
}

async function settings(env: OperationsEnv, key: Authority) {
  const row = await env.DB.prepare(`SELECT s.revision, s.registration_paused, s.email_paused, s.sharing_paused,
    s.uploads_paused, c.login_sync_paused, s.project_capacity_bytes, s.max_account_bytes ${liveAuthority}`)
    .bind(...authorityBindings(key)).first<Record<string, number | null>>()
  requireCondition(row?.revision, 'AUTHORITY_UNAVAILABLE')
  return {
    revision: row.revision, registrationPaused: !!row.registration_paused, loginSyncPaused: !!row.login_sync_paused,
    uploadsPaused: !!row.uploads_paused, sharingPaused: !!row.sharing_paused, emailPaused: !!row.email_paused,
    projectCapacityBytes: row.project_capacity_bytes, maxAccountBytes: row.max_account_bytes,
  }
}

async function health(env: OperationsEnv, now: number) {
  const { sample, usedBytes } = await readLaunch(env, now)
  const observed = await env.DB.prepare(freshnessSql).bind(now - serviceBackupRetentionMs).first<Observations>()
  const mail = await readMailBudgetSample({ env, now: () => now })
  const pressure = { ...launchPressure(sample), mail: claimMailAlert(undefined, mail, now).state?.severity ?? 3 }
  const backup = observationState('backup', observed?.backup ?? null, now)
  const capacity = observationState('capacity', observed?.capacity ?? null, now)
  return { sample, usedBytes, mail, observed, backup, capacity, pressure }
}

// Only literal columns from this table can enter SQL. Pausing one service cannot
// clear another pause, relax an account limit, or affect an unrelated setting
const changes = {
  'capacity-32-gib': ['projectCapacityBytes', 'project_capacity_bytes', launchCapacity],
  'open-registration': ['registrationPaused', 'registration_paused', false],
  'pause-registration': ['registrationPaused', 'registration_paused', true],
  'pause-login-sync': ['loginSyncPaused', 'login_sync_paused', true],
  'pause-uploads': ['uploadsPaused', 'uploads_paused', true],
  'pause-email': ['emailPaused', 'email_paused', true],
  'pause-sharing': ['sharingPaused', 'sharing_paused', true],
} as const satisfies Record<Change, readonly [keyof Awaited<ReturnType<typeof settings>>, string, boolean | number]>

async function execute(env: OperationsEnv, key: Authority, operation: Operation, deadline: number, requestId: string) {
  const db = env.DB
  const current = await settings(env, key)
  const now = Date.now()
  if (operation.verb === 'status') return { settings: current, expiresAt: key.CLIENT_EXPIRES_AT ?? null, ...await health(env, now) }
  const { change } = operation
  const [field, column, next] = changes[change]
  const { actionId, revision } = operation.verb === 'preview' ? { actionId: operation.actionId, revision: current.revision } : operation.approval
  const hash = await digest(encoder.encode(JSON.stringify([1, service, ...authorityBindings(key), key.CLIENT_PUBLIC_KEY,
    actionId, revision, change, field, next])))
  const prior = async () => {
    const row = await db.prepare(`SELECT receipt FROM admin_actions WHERE id=? AND actor_id=? AND action='service.settings'
      AND target_kind='service' AND target_id='service' AND digest=?`).bind(actionId, key.CLIENT_ID, hash).first<string>('receipt')
    return row ? AdminReceiptSchema.parse(JSON.parse(row)) : null
  }
  if (operation.verb === 'apply') {
    requireCondition(hash === operation.approval.digest, 'PREVIEW_MISMATCH')
    const receipt = await prior()
    if (receipt) return { receipt }
  }
  requireCondition(revision === current.revision && current[field] !== next, 'SETTINGS_CHANGED')
  if (change === 'capacity-32-gib') {
    requireCondition(current.registrationPaused && current.projectCapacityBytes === initialCapacity &&
      Number(env.STORAGE_CAP_BYTES) === launchCapacity, 'CAPACITY_PRECONDITION')
  }
  if (change === 'open-registration') {
    const check = await health(env, now)
    requireCondition(!current.uploadsPaused && !current.emailPaused && !current.loginSyncPaused && !current.sharingPaused &&
      current.projectCapacityBytes === launchCapacity && Number(env.STORAGE_CAP_BYTES) === launchCapacity &&
      check.backup === 'fresh' && check.capacity === 'fresh' && Object.values(check.pressure).every(level => level === 0), 'LAUNCH_NOT_READY')
  }
  const before = { [field]: current[field] }
  const after = { [field]: next }
  const guard = `SELECT 1 ${liveAuthority} AND s.revision=? AND c.login_sync_paused=? AND unixepoch('subsec')*1000<?
    AND NOT EXISTS(SELECT 1 FROM admin_actions WHERE id=?)`
  const bindings = [...authorityBindings(key), revision, Number(current.loginSyncPaused), deadline, actionId]
  if (operation.verb === 'preview') {
    // Replaying a signed preview cannot extend its expiry or allocate a second row
    const expiresAt = Math.min(now + adminLimits.previewMs, key.CLIENT_EXPIRES_AT ?? Infinity)
    await runGuardedBatch(db, { sql: guard, bindings }, [
      db.prepare('INSERT INTO admin_previews(id,actor_id,session_id,digest,settings_revision,expires_at) VALUES(?,?,?,?,?,?)')
        .bind(actionId, key.CLIENT_ID, key.CLIENT_ID, hash, revision, expiresAt),
    ])
    return { change, before, after, expiresAt, approval: { actionId, revision, digest: hash } }
  }
  const receipt = AdminReceiptSchema.parse({ version: 1, actionId, targetRevision: revision + 1, state: 'complete', requestId })
  const updates = change === 'pause-login-sync'
    ? [db.prepare('UPDATE customer_access_control SET login_sync_paused=1 WHERE id=1'),
      db.prepare("UPDATE service_settings SET revision=revision+1 WHERE id='service'")]
    : [db.prepare(`UPDATE service_settings SET revision=revision+1,${column}=? WHERE id='service'`).bind(Number(next))]
  try {
    // The setting, receipt, and audit must survive or roll back together, including
    // a concurrent owner revocation, competing apply, or failure to write the audit
    await runGuardedBatch(db, {
      sql: guard + ` AND EXISTS(SELECT 1 FROM admin_previews WHERE id=? AND actor_id=? AND session_id=?
        AND digest=? AND settings_revision=s.revision AND expires_at>unixepoch('subsec')*1000)`,
      bindings: [...bindings, actionId, key.CLIENT_ID, key.CLIENT_ID, hash],
    }, [
      ...updates,
      db.prepare(`INSERT INTO admin_actions(id,actor_id,action,digest,target_kind,target_id,receipt,created_at)
        VALUES(?,?,'service.settings',?,'service','service',?,?)`).bind(actionId, key.CLIENT_ID, hash, JSON.stringify(receipt), now),
      db.prepare(`INSERT INTO admin_audit(id,actor_id,action,target_kind,target_id,action_id,reason,outcome,policy_before,policy_after,request_id,created_at)
        VALUES(?,?,'service.settings','service','service',?,'operations','complete',?,?,?,?)`)
        .bind(randomId(), key.CLIENT_ID, actionId, JSON.stringify(before), JSON.stringify(after), requestId, now),
      db.prepare('DELETE FROM admin_previews WHERE id=?').bind(actionId),
    ])
    return { receipt }
  } catch {
    const committed = await prior()
    requireCondition(committed, 'APPLY_UNCONFIRMED')
    return { receipt: committed }
  }
}

export async function runOperation(env: OperationsEnv, input: unknown) {
  const requestId = crypto.randomUUID()
  const started = Date.now()
  const authorized = await authenticate(env, input, started)
  const verb = authorized?.operation.verb ?? 'unknown'
  try {
    requireCondition(authorized, 'DENIED')
    const result = await execute(env, authorized.key, authorized.operation, authorized.deadline, requestId)
    return { ok: true as const, requestId, result }
  } catch (error) {
    const code = error instanceof Denied ? error.message : 'OPERATIONS_UNAVAILABLE'
    console.error(JSON.stringify({ operation: 'operations', verb, requestId, code, elapsedMs: Date.now() - started }))
    return { ok: false as const, requestId, code }
  }
}
