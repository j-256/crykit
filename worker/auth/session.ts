import { base64urlSchema, digestBytes, type ApiErrorCode } from '../../src/account/protocol'
import type { ServiceContext } from '../context'
import type { SqlGuard } from '../db/guarded-batch'
import { withStorageAllocationCheck } from '../db/storage-allocation'
import { ApiFailure, jsonResponse } from '../http'
import { admitAccount } from '../admission'
import { guarded, keyedHash, randomId, randomToken } from './identity'

export const customerCookieName = '__Host-crykit-session'
const hour = 60 * 60 * 1000
const day = 24 * hour
export const recentAuthenticationMs = 10 * 60 * 1000
export const sessionPolicy = Object.freeze({ ordinary: { idleMs: 8 * hour, absoluteMs: day }, remembered: { idleMs: 7 * day, absoluteMs: 30 * day } })
export interface CustomerPrincipal {
  readonly accountId: string; readonly sessionId: string; readonly deviceId: string
  readonly authenticatedAt: number; readonly absoluteExpiresAt: number; readonly access: 'active' | 'read-only'
}
export interface SessionRow {
  id: string; token_hash: string; account_id: string; device_id: string; authenticated_at: number
  idle_expires_at: number; absolute_expires_at: number; remembered: number; revoked_at: number | null
}
// Reuse this complete predicate inside every later data mutation's guarded batch
// A principal is a captured identity, not durable authority after revocation
export const liveSessionSql = `SELECT 1 FROM customer_sessions s JOIN accounts a ON a.id = s.account_id JOIN devices d ON d.id = s.device_id AND d.account_id = a.id WHERE s.id = ? AND s.account_id = ? AND s.revoked_at IS NULL AND d.revoked_at IS NULL AND s.idle_expires_at > ? AND s.absolute_expires_at > ? AND a.access IN ('active', 'read-only')`
export function guardedAccountAllocation(accountId: string, context: ServiceContext, guard: SqlGuard, statements: readonly D1PreparedStatement[], denied: ApiErrorCode = 'INVALID_REQUEST') {
  return guarded(context, guard, withStorageAllocationCheck(accountId, statements, context), denied)
}
export function assertOrigin(request: Request, context: ServiceContext): void {
  const origin = request.headers.get('origin')
  if (origin !== context.env.SERVICE_ORIGIN) throw new ApiFailure('CSRF_FAILED')
}
export async function incomingSessionHash(request: Request, context: ServiceContext): Promise<string | null> {
  const values = (request.headers.get('cookie') ?? '').split(';').map(c => c.trim()).filter(c => c.startsWith(`${customerCookieName}=`))
  if (values.length !== 1) return null
  const token = values[0].slice(customerCookieName.length + 1)
  if (!base64urlSchema(digestBytes).safeParse(token).success) return null
  return keyedHash(context.env.SESSION_SECRET, 'customer-session', token)
}
export async function sessionCsrf(sessionId: string, context: ServiceContext): Promise<string> { return keyedHash(context.env.SESSION_SECRET, 'customer-csrf', sessionId) }
type SessionAccess = SessionRow & { access: 'active' | 'read-only' }
type SessionCheck = { row: SessionAccess } | { error: 'AUTH_REQUIRED' | 'ACCOUNT_RESTRICTED' | 'CSRF_FAILED'; missingHash?: string }
const admittedSessions = new WeakMap<ServiceContext, SessionCheck>()

async function checkSession(request: Request, context: ServiceContext): Promise<SessionCheck> {
  const hash = await incomingSessionHash(request, context)
  if (!hash) return { error: 'AUTH_REQUIRED' }
  const now = context.now()
  const row = await context.env.DB!.prepare(`SELECT s.*, a.access FROM customer_sessions s JOIN accounts a ON a.id = s.account_id JOIN devices d ON d.id = s.device_id AND d.account_id = a.id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND d.revoked_at IS NULL AND s.idle_expires_at > ? AND s.absolute_expires_at > ?`).bind(hash, now, now).first<SessionRow & { access: string }>()
  if (!row) return { error: 'AUTH_REQUIRED', missingHash: hash }
  if (row.access !== 'active' && row.access !== 'read-only') return { error: 'ACCOUNT_RESTRICTED' }
  if (!['GET', 'HEAD'].includes(request.method)) {
    if (request.headers.get('origin') !== context.env.SERVICE_ORIGIN || request.headers.get('x-csrf-token') !== await sessionCsrf(row.id, context)) return { error: 'CSRF_FAILED' }
  } else if (request.headers.has('origin') && request.headers.get('origin') !== context.env.SERVICE_ORIGIN) return { error: 'CSRF_FAILED' }
  return { row: { ...row, access: row.access } }
}

export async function sessionAdmissionGuard(request: Request, context: ServiceContext): Promise<SqlGuard | undefined> {
  const checked = await checkSession(request, context)
  // The context belongs to one invocation; reusing this lookup avoids reading the token index twice
  admittedSessions.set(context, checked)
  if (!('row' in checked)) return
  await admitAccount(checked.row.account_id, context)
  const now = context.now()
  return { sql: liveSessionSql, bindings: [checked.row.id, checked.row.account_id, now, now] }
}

export async function requireCustomer(request: Request, context: ServiceContext): Promise<CustomerPrincipal> {
  const admission = admittedSessions.get(context)
  const checked = admission ?? await checkSession(request, context)
  if (!('row' in checked)) {
    // Only an admitted route may probe whether a retained revoked cookie belongs to a deleting account
    if (checked.missingHash && await context.env.DB!.prepare("SELECT 1 FROM customer_sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND a.access = 'deleting'").bind(checked.missingHash).first()) throw new ApiFailure('ACCOUNT_RESTRICTED')
    throw new ApiFailure(checked.error)
  }
  const { row } = checked
  if (!admission) await admitAccount(row.account_id, context)
  const now = context.now()
  const policy = row.remembered ? sessionPolicy.remembered : sessionPolicy.ordinary
  await guarded(context, { sql: liveSessionSql, bindings: [row.id, row.account_id, now, now] }, [
    context.env.DB!.prepare('UPDATE customer_sessions SET idle_expires_at = MIN(?, absolute_expires_at) WHERE id = ?').bind(now + policy.idleMs, row.id),
  ], 'AUTH_REQUIRED')
  return { accountId: row.account_id, sessionId: row.id, deviceId: row.device_id, authenticatedAt: row.authenticated_at, absoluteExpiresAt: row.absolute_expires_at, access: row.access }
}
export function requireRecent(principal: CustomerPrincipal, now: number): void {
  if (now < principal.authenticatedAt || now - principal.authenticatedAt >= recentAuthenticationMs) throw new ApiFailure('AUTH_REQUIRED')
}
export async function assertCustomerWrite(principal: CustomerPrincipal, operation: 'upload' | 'commit' | 'publish', context: ServiceContext): Promise<void> {
  if (!['upload', 'commit', 'publish'].includes(operation)) throw new ApiFailure('FORBIDDEN')
  const now = context.now()
  const allowed = await context.env.DB!.prepare(`${liveSessionSql} AND a.access = 'active' AND a.verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM service_settings WHERE id='service' AND ${operation === 'publish' ? 'sharing_paused' : 'uploads_paused'}=0)`).bind(principal.sessionId, principal.accountId, now, now).first()
  if (!allowed) throw new ApiFailure('FORBIDDEN')
}
export async function newSession(accountId: string, deviceId: string, remembered: boolean, context: ServiceContext, previous?: SessionRow) {
  const policy = remembered ? sessionPolicy.remembered : sessionPolicy.ordinary
  const now = context.now()
  const token = randomToken()
  const session: SessionRow = { id: randomId(), token_hash: await keyedHash(context.env.SESSION_SECRET, 'customer-session', token), account_id: accountId, device_id: deviceId, authenticated_at: previous?.authenticated_at ?? now, idle_expires_at: Math.min(now + policy.idleMs, previous?.absolute_expires_at ?? now + policy.absoluteMs), absolute_expires_at: previous?.absolute_expires_at ?? now + policy.absoluteMs, remembered: remembered ? 1 : 0, revoked_at: null }
  return { session, token, statement: context.env.DB!.prepare('INSERT INTO customer_sessions (id, token_hash, account_id, device_id, authenticated_at, idle_expires_at, absolute_expires_at, remembered) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(session.id, session.token_hash, accountId, deviceId, session.authenticated_at, session.idle_expires_at, session.absolute_expires_at, session.remembered) }
}
export function retireReplacedSession(previous: SessionRow, context: ServiceContext) {
  // Reuse a retired rotation slot from this device, preferring an older slot to preserve the latest history
  // A pending credential or approval keeps its original revoked authority until its owner releases it
  // Probe at most one older slot and the newly replaced row, even for a long-lived device
  return context.env.DB!.prepare(`WITH older AS MATERIALIZED (
      SELECT id FROM customer_sessions WHERE account_id=?1 AND device_id=?2 AND revoked_at IS NOT NULL AND id<>?3
      ORDER BY revoked_at,id LIMIT 1
    ), candidates AS (SELECT id,0 priority FROM older UNION ALL SELECT ?3,1)
    DELETE FROM customer_sessions WHERE id=(SELECT c.id FROM candidates c
      WHERE NOT EXISTS(SELECT 1 FROM credential_registrations WHERE session_id=c.id)
        AND NOT EXISTS(SELECT 1 FROM device_approvals WHERE approver_session_id=c.id)
      ORDER BY c.priority LIMIT 1) AND account_id=?1 AND device_id=?2 AND revoked_at IS NOT NULL`)
    .bind(previous.account_id, previous.device_id, previous.id)
}
export async function sessionResponse(row: SessionRow, token: string, context: ServiceContext, accountEnvelope?: unknown): Promise<Response> {
  const account = await context.env.DB!.prepare('SELECT username FROM accounts WHERE id = ?').bind(row.account_id).first<{ username: string }>()
  const response = jsonResponse({ accountId: row.account_id, username: account!.username, sessionId: row.id, deviceId: row.device_id, csrf: await sessionCsrf(row.id, context), authenticatedAt: row.authenticated_at, ...(accountEnvelope ? { accountEnvelope } : {}) })
  const lifetime = row.remembered ? `; Max-Age=${Math.max(0, Math.floor((row.absolute_expires_at - context.now()) / 1000))}` : ''
  response.headers.set('set-cookie', `${customerCookieName}=${token}; Secure; HttpOnly; SameSite=Lax; Path=/${lifetime}`)
  return response
}
