import { maxTurnstileLength, turnstileAction, turnstileHeader, turnstileHosts, type TurnstileAction } from '../../src/account/turnstile-policy'
import type { ServiceContext } from '../context'
import { ApiFailure } from '../http'
import { keyedHash } from './identity'
import { assertOrigin } from './session'

const siteverify = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const verificationDeadlineMs = 8_000
const tokenLifetimeMs = 5 * 60_000
const invalidTokenCodes = new Set(['invalid-input-response', 'timeout-or-duplicate'])

export function turnstileEnabled(context: ServiceContext) {
  const { TURNSTILE_ACTIVE, TURNSTILE_SECRET } = context.env
  // Unprovisioned environments stay compatible, but an orphan secret cannot silently disable checks
  return TURNSTILE_ACTIVE !== undefined || TURNSTILE_SECRET !== undefined
}

export async function verifyTurnstile(request: Request, context: ServiceContext, action: TurnstileAction) {
  const started = performance.now()
  const report = (code: string) => context.emit({ operation: 'turnstile', stage: action, code, durationMs: Math.round(performance.now() - started) })
  const { SERVICE_ORIGIN, TURNSTILE_ACTIVE, TURNSTILE_SECRET } = context.env
  const host = turnstileHosts.find(pair => pair.account === SERVICE_ORIGIN)
  if (!host || TURNSTILE_ACTIVE !== 'true' || !TURNSTILE_SECRET?.trim()) {
    report('CONFIGURATION_ERROR')
    throw new ApiFailure('CHALLENGE_UNAVAILABLE')
  }
  assertOrigin(request, context)
  const token = request.headers.get(turnstileHeader)
  if (token === null) throw new ApiFailure('CHALLENGE_REQUIRED')
  if (!token || token.length > maxTurnstileLength || /[^!-~]|,/.test(token)) throw new ApiFailure('CHALLENGE_FAILED')
  let result: { success?: unknown; hostname?: unknown; action?: unknown; 'error-codes'?: unknown }
  try {
    // Keep player identifiers, request bodies, cookies and IP addresses out of Siteverify
    const response = await fetch(siteverify, {
      // The Worker runtime rejects redirect: error. Manual mode keeps secrets off redirects
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(verificationDeadlineMs),
      body: new URLSearchParams({ secret: TURNSTILE_SECRET, response: token }),
    })
    if (!response.ok) throw new Error()
    result = await response.json()
    const codes = result?.['error-codes']
    const rejected = result?.success === false && Array.isArray(codes) && codes.length > 0 && codes.every(code => invalidTokenCodes.has(code))
    if (result?.success !== true && !rejected) throw new Error()
  } catch {
    report('PROVIDER_UNAVAILABLE')
    throw new ApiFailure('CHALLENGE_UNAVAILABLE')
  }
  if (result.success !== true || result.hostname !== new URL(host.widget).hostname || result.action !== action) {
    report('TOKEN_REJECTED')
    throw new ApiFailure('CHALLENGE_FAILED')
  }
  // Siteverify redemption can race across locations. A unique expiring counter admits one
  // winner even when both validations succeed, without storing a reusable proof
  const id = await keyedHash(context.env.SESSION_SECRET, 'turnstile', token)
  report('VERIFIED')
  return { id, expiresAt: context.now() + tokenLifetimeMs }
}

export type TurnstileProof = Awaited<ReturnType<typeof verifyTurnstile>>

export async function challengeBeforeAdmission(request: Request, path: string, context: ServiceContext) {
  if (!turnstileEnabled(context) || request.method !== 'POST' || !path.startsWith('/api/v1/')) return
  const action = turnstileAction(path.slice('/api/v1/'.length))
  if (action === 'signup' || action === 'resend' || action === 'device') return verifyTurnstile(request, context, action)
}
