import type { TurnstileProof } from './auth/turnstile'
import type { ServiceContext, ServiceEnv } from './context'
import { keyedHash } from './auth/identity'
import { runGuardedBatch, type SqlGuard } from './db/guarded-batch'
import { ApiFailure } from './http'
import type { CommitRequest, LimitDiagnostic } from '../src/account/protocol'
import type { CustomerPrincipal } from './auth/session'

const minuteMs = 60_000
const dayMs = 24 * 60 * minuteMs
const retrySeconds = 60
const approvalStatusPath = '/api/v1/auth/devices/status'
const defaultBudgets = Object.freeze({ daily: 500_000, monthly: 5_000_000, dailyWork: 2_000_000, monthlyWork: 3_000_000 })
export const cloudWorkCost = Object.freeze({ uploadReservation: 1, uploadChunk: 2, finishUpload: 1, commit: 128, cleanup: 128, revisionWindow: 4, revisionWindowPart: 3 })
export function commitWorkUnits(input: CommitRequest): number {
  // Declared references add work to dense commands even when the request count is unchanged
  return cloudWorkCost.commit + input.heads.length + input.expected.length + input.revisions.reduce((total, revision) => total + revision.parents.length + revision.dependencies.length + revision.chunks.length, 0)
}
const bindingNames = ['CLOUD_NETWORK_LIMITER', 'CLOUD_ACCOUNT_LIMITER', 'CLOUD_AUTH_LIMITER', 'CLOUD_LOCATION_LIMITER'] as const
export type BudgetClass = 'public' | 'readiness' | 'sign-in' | 'authenticated' | 'maintenance'
// Shares sum to the original service ceiling; the original aggregate rows also carry pre-upgrade usage
const classShares = Object.freeze({ public: 15, readiness: 2, 'sign-in': 7, authenticated: 75, maintenance: 1 })
type AdmissionStage = 'ingress' | 'account' | 'cloud-budget' | 'cloud-work-budget' | 'object-budget'
interface BudgetWindow { readonly classification: BudgetClass | undefined; readonly period: 'daily' | 'monthly'; readonly kind: 'request' | 'work'; readonly id: string; readonly end: number; readonly maximum: number; readonly charge: number; readonly limiter: string; readonly windowMs: number }

export class AdmissionDenied extends ApiFailure {
  constructor(readonly stage: AdmissionStage, code: 'RATE_LIMITED' | 'SERVICE_PAUSED', retryAfterSeconds: number, readonly diagnostics: readonly LimitDiagnostic[] = []) {
    super(code, retryAfterSeconds)
  }
}

function requestBudget(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new ApiFailure('SERVICE_UNAVAILABLE')
  return Number(value)
}

export function requireAdmissionBindings(env: ServiceEnv): void {
  if (!bindingNames.every(name => typeof env[name]?.limit === 'function')) throw new ApiFailure('SERVICE_UNAVAILABLE')
  requestBudget(env.CLOUD_DAILY_REQUEST_BUDGET, defaultBudgets.daily)
  requestBudget(env.CLOUD_MONTHLY_REQUEST_BUDGET, defaultBudgets.monthly)
  requestBudget(env.CLOUD_DAILY_WORK_BUDGET, defaultBudgets.dailyWork)
  requestBudget(env.CLOUD_MONTHLY_WORK_BUDGET, defaultBudgets.monthlyWork)
}

async function nativeLimit(binding: RateLimit | undefined, key: string, stage: AdmissionStage, limiter: string, scope: LimitDiagnostic['scope']): Promise<void> {
  if (!binding) throw new ApiFailure('SERVICE_UNAVAILABLE')
  // Native bindings expose only success, not the configured threshold, count or exact reset
  if (!(await binding.limit({ key })).success) throw new AdmissionDenied(stage, 'RATE_LIMITED', retrySeconds, [{ limiter, scope, counter: 'unavailable', retryAfterSeconds: retrySeconds }])
}

export async function admitIngress(request: Request, context: ServiceContext): Promise<void> {
  // Location counters are approximate, so they shed load but never authorize spending
  // Reject here before recovery, session, auth or service-budget queries reach D1
  await nativeLimit(context.env.CLOUD_LOCATION_LIMITER, 'cloud-api', 'ingress', 'cloud-location', 'location')
  const network = request.headers.get('cf-connecting-ip') ?? 'unknown-network'
  const key = await keyedHash(context.env.SESSION_SECRET, 'cloud-network', `${Math.floor(context.now() / dayMs)}:${network}`)
  await nativeLimit(context.env.CLOUD_NETWORK_LIMITER, key, 'ingress', 'cloud-network', 'network')
  const path = new URL(request.url).pathname
  // Approval polling has separate D1 budgets and must not spend credential-operation admission
  const approvalPolling = request.method === 'POST' && path === approvalStatusPath
  if (path.startsWith('/api/v1/auth/') && !approvalPolling) await nativeLimit(context.env.CLOUD_AUTH_LIMITER, key, 'ingress', 'cloud-auth-network', 'network')
}

export async function admitAccount(accountId: string, context: ServiceContext): Promise<void> {
  const key = await keyedHash(context.env.SESSION_SECRET, 'cloud-account', accountId)
  await nativeLimit(context.env.CLOUD_ACCOUNT_LIMITER, key, 'account', 'cloud-account', 'account')
}

export async function budgetWindows(context: ServiceContext, kind: 'request' | 'work', charge: number, budgetClass: BudgetClass | 'all', now: number): Promise<readonly BudgetWindow[]> {
  const date = new Date(now)
  const maxima = kind === 'request'
    ? [requestBudget(context.env.CLOUD_DAILY_REQUEST_BUDGET, defaultBudgets.daily), requestBudget(context.env.CLOUD_MONTHLY_REQUEST_BUDGET, defaultBudgets.monthly)]
    : [requestBudget(context.env.CLOUD_DAILY_WORK_BUDGET, defaultBudgets.dailyWork), requestBudget(context.env.CLOUD_MONTHLY_WORK_BUDGET, defaultBudgets.monthlyWork)]
  const windows = [
    { name: 'daily', start: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()), end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1) },
    { name: 'monthly', start: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1), end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) },
  ] as const
  // Read every allocation for the operator without claiming or creating any budget rows
  const classes = budgetClass === 'all' ? Object.keys(classShares) as BudgetClass[] : [budgetClass]
  return Promise.all(windows.flatMap((window, index) => [undefined, ...classes].map(async classification => {
    const name = classification ? `${classification}-${kind}` : kind
    const maximum = maxima[index]
    // Small operator overrides retain a usable single slot; the aggregate always enforces the hard ceiling
    const share = classification ? classShares[classification] : 100
    const allocation = Math.floor(maximum / 100) * share + Math.floor((maximum % 100) * share / 100)
    return { kind, classification, period: window.name, end: window.end, maximum: classification ? Math.max(1, allocation) : maximum, charge, limiter: `cloud-${name}-${window.name}`, windowMs: window.end - window.start, id: await keyedHash(context.env.SESSION_SECRET, `cloud-${name}-budget`, window.name) }
  })))
}

async function claimBudget(context: ServiceContext, windows: readonly BudgetWindow[], now: number, checkPlayerAccess = false, sessionGuard?: SqlGuard, proof?: TurnstileProof): Promise<void> {
  const db = context.env.DB!
  const tooLarge = windows.filter(window => window.charge > window.maximum)
  const detail = (window: BudgetWindow, observedCount?: number): LimitDiagnostic => ({ limiter: window.limiter, scope: 'service', limit: window.maximum, windowMs: window.windowMs, counter: window.kind === 'work' ? 'work-units' : 'admitted', ...(observedCount === undefined ? {} : { observedCount }), retryAfterSeconds: Math.ceil((window.end - now) / 1000) })
  if (tooLarge.length) throw new AdmissionDenied('cloud-work-budget', 'SERVICE_PAUSED', Math.ceil((Math.max(...tooLarge.map(window => window.end)) - now) / 1000), tooLarge.map(window => detail(window)))
  // Reuse fixed operational counter rows instead of adding a persisted user-data format
  // One guarded transaction also replaces the ordinary recovery-open read
  // Reserve before work and retain charges on failed or repeated attempts
  // Zero-charge windows only check saturation and never allocate a counter
  const cutoff = (window: BudgetWindow) => window.maximum - Math.max(0, window.charge - 1)
  // Check the operator pause inside the same transaction that admits the request
  // Requests already admitted can finish while later requests wait for the operator to resume
  const playerOpen = "EXISTS (SELECT 1 FROM customer_access_control WHERE id=1 AND login_sync_paused=0)"
  // An invocation sampled before midnight can reach D1 after another invocation opened the next window
  // Reject stale claims so they cannot shorten, recharge or misreport that newer window
  const predicates = windows.map(() => 'NOT EXISTS (SELECT 1 FROM rate_counters WHERE id=? AND expires_at>? AND (expires_at>? OR attempts<0 OR attempts>=?))')
  if (checkPlayerAccess) predicates.push(playerOpen)
  if (sessionGuard) predicates.push(`EXISTS (${sessionGuard.sql})`)
  const charged = windows.filter(window => window.charge > 0)
  try {
    // RETURNING observes the committed reservation without a separate read or a racy threshold comparison
    const values = charged.map(() => '(?,?,?)').join(',')
    const upsert = db.prepare(`INSERT INTO rate_counters(id,attempts,expires_at) VALUES ${values} ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN rate_counters.expires_at<=? THEN excluded.attempts ELSE rate_counters.attempts+excluded.attempts END,expires_at=excluded.expires_at RETURNING id,attempts`).bind(...charged.flatMap(window => [window.id, window.charge, window.end]), now)
    // The unique proof and shared allowance must commit together. Paused or exhausted
    // services must not accumulate replay records, and races must not charge twice
    const statements = [upsert]
    if (proof) statements.push(db.prepare('INSERT INTO rate_counters(id,attempts,expires_at) VALUES (?,1,?)').bind(proof.id, proof.expiresAt))
    const [updated] = await runGuardedBatch(db, {
      sql: `SELECT (SELECT state='open' FROM recovery_control WHERE id=1) AND ${predicates.join(' AND ')}`,
      bindings: [...windows.flatMap(window => [window.id, now, window.end, cutoff(window)]), ...(sessionGuard?.bindings ?? [])],
    }, statements)
    for (const { id, attempts } of updated.results as { id: string; attempts: number }[]) {
      const window = charged.find(window => window.id === id)!
      // Preserve a warning before the final unit even when a small override rounds 80 percent up to full
      const threshold = window.maximum - Math.max(1, Math.floor(window.maximum / 5))
      if (window.maximum > 1 && attempts >= threshold && attempts - window.charge < threshold) {
        const { retryAfterSeconds: _retry, ...diagnostic } = detail(window, attempts)
        context.emit({ ...diagnostic, operation: 'admission', stage: window.kind === 'work' ? 'cloud-work-budget' : 'cloud-budget', code: 'BUDGET_WARNING' })
      }
    }
  } catch (error) {
    if (proof && String(error).includes('UNIQUE constraint failed: rate_counters.id')) throw new ApiFailure('CHALLENGE_FAILED')
    if (!String(error).includes('CHECK constraint failed: transaction_guard_passed')) throw error
    const control = await db.prepare('SELECT state FROM recovery_control WHERE id=1').first<{ state: string }>()
    if (!control) throw new ApiFailure('INTEGRITY_FAILED')
    if (control.state !== 'open') throw new ApiFailure('SERVICE_UNAVAILABLE')
    if (checkPlayerAccess && !await db.prepare('SELECT ' + playerOpen + ' AS open').first<number>('open')) throw new ApiFailure('SERVICE_PAUSED', retrySeconds)
    if (sessionGuard && !await db.prepare(sessionGuard.sql).bind(...sessionGuard.bindings).first()) throw new ApiFailure('AUTH_REQUIRED')
    const rows = await db.prepare(`SELECT id,attempts,expires_at FROM rate_counters WHERE id IN (${windows.map(() => '?').join(',')})`).bind(...windows.map(window => window.id)).all<{ id: string; attempts: number; expires_at: number }>()
    if (rows.results.some(row => row.expires_at > windows.find(window => window.id === row.id)!.end)) throw new ApiFailure('SERVICE_UNAVAILABLE')
    const blocked = rows.results.filter(row => row.expires_at > now && (row.attempts < 0 || row.attempts >= cutoff(windows.find(window => window.id === row.id)!)))
    if (!blocked.length) throw new ApiFailure('SERVICE_UNAVAILABLE')
    const stage = blocked.some(row => windows.find(window => window.id === row.id)!.kind === 'work') ? 'cloud-work-budget' : 'cloud-budget'
    throw new AdmissionDenied(stage, 'SERVICE_PAUSED', Math.ceil((Math.max(...blocked.map(row => row.expires_at)) - now) / 1000), blocked.map(row => detail(windows.find(window => window.id === row.id)!, row.attempts)))
  }
}

export async function admitCloudRequest(context: ServiceContext, budgetClass: BudgetClass, checkPlayerAccess = false, sessionGuard?: SqlGuard, proof?: TurnstileProof): Promise<void> {
  // Anonymous handlers and the bounded maintenance sweep reserve one work unit at entry
  // Customer routes reserve their variable cost after input validation, and check saturation at entry
  const workCharge = budgetClass === 'authenticated' ? 0 : 1
  const now = context.now()
  const [requests, work] = await Promise.all([budgetWindows(context, 'request', 1, budgetClass, now), budgetWindows(context, 'work', workCharge, budgetClass, now)])
  await claimBudget(context, [...requests, ...work], now, checkPlayerAccess, sessionGuard, proof)
}

export async function admitCloudWork(principal: CustomerPrincipal, units: number, context: ServiceContext): Promise<void> {
  // A captured read-only identity cannot spend mutation allowance; later live write guards still apply
  if (principal.access !== 'active') throw new ApiFailure('FORBIDDEN')
  await admitCloudReadWork(units, context)
}

export async function admitCloudReadWork(units: number, context: ServiceContext): Promise<void> {
  if (!Number.isSafeInteger(units) || units <= 0) throw new ApiFailure('SERVICE_UNAVAILABLE')
  // Weights distinguish bounded SQL-heavy work from reads; they are not a billing meter
  // Call only after customer authentication and schema validation, before database or object work
  const now = context.now()
  await claimBudget(context, await budgetWindows(context, 'work', units, 'authenticated', now), now)
}

const deniedReports = new Map<string, { startedAt: number; count: number }>()
export function reportAdmissionDenied(error: AdmissionDenied, context: ServiceContext): void {
  for (const diagnostic of error.diagnostics.length ? error.diagnostics : [{}]) {
    const key = diagnostic.limiter ?? error.stage
    const now = context.now(), previous = deniedReports.get(key)
    // Rejection must not amplify an attack into one billable log event per request
    // Summaries are per isolate and intentionally do not claim a global exact total
    if (!previous || now - previous.startedAt >= minuteMs || now < previous.startedAt) {
      context.emit({ ...diagnostic, operation: 'admission', stage: error.stage, code: error.code, attempt: (previous?.count ?? 0) + 1 })
      deniedReports.set(key, { startedAt: now, count: 0 })
    } else previous.count++
  }
}
