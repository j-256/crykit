import { WorkerEntrypoint } from 'cloudflare:workers'
import { z } from 'zod'
import type { CapacitySample } from '../capacity/measurement'
import { validEmailMessageId } from '../email/native'
import { capacitySampleSchema, claimCapacityAlert, type CapacityAlertReceipt } from './capacity'
import { capacityMessage, capacityReference } from './capacity-message'
import { alertCooldownMs, claimAlert, dailyAlertLimits } from './policy'
import { notificationResultSchema, notificationStatus, observationSchema, ownerStateName, report, type AlertEnv } from './tail'

export { default, alertObservations } from './tail'
const mailbox = z.email().max(254).regex(/^[\x21-\x7e]+$/)
const stateKey = 'notification-policy-v1'
const capacityStateKey = 'capacity-notification-policy-v1'
const capacityPath = '/capacity'
const capacityReply = notificationResultSchema.strict()
const sourceWorker = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
function configured(env: AlertEnv): boolean {
  try { return env.ALERTS_ENABLED === 'true' && !!env.NATIVE_EMAIL && !!env.ALERT_SOURCE_WORKER && sourceWorker.test(env.ALERT_SOURCE_WORKER) && mailbox.safeParse(env.ALERT_EMAIL_TO).success && mailbox.safeParse(env.EMAIL_FROM).success && new URL(env.SERVICE_ORIGIN!).origin === env.SERVICE_ORIGIN && env.SERVICE_ORIGIN!.startsWith('https://') } catch { return false }
}

// Only a service binding selecting this entrypoint can submit measurements; the default fetch always returns 404
export class CapacityAlerts extends WorkerEntrypoint<AlertEnv> {
  async observe(sample: CapacitySample): Promise<CapacityAlertReceipt> {
    if (this.env.ALERTS_ENABLED !== 'true') return { status: 'disabled' }
    if (!configured(this.env)) { report('capacity-configuration', 'ALERT_UNAVAILABLE'); return { status: 'unavailable' } }
    const parsed = capacitySampleSchema.safeParse(sample)
    if (!parsed.success) { report('capacity-validation', 'INVALID_SAMPLE'); return { status: 'invalid' } }
    const reference = capacityReference(parsed.data)
    try {
      const response = await this.env.ALERTS.getByName(ownerStateName).fetch(`https://alerts.invalid${capacityPath}`, { method: 'POST', body: JSON.stringify(parsed.data) })
      if (response.ok) {
        const result = capacityReply.safeParse(await response.json())
        if (result.success) {
          if (result.data.status === notificationStatus.accepted) report('capacity-acknowledgment', 'ACCEPTED', reference)
          return result.data
        }
      }
    } catch { /* A missing receipt cannot establish acceptance or authorize another send */ }
    report('capacity-dispatch', 'ALERT_UNAVAILABLE', reference)
    return { status: 'unavailable' }
  }
}

export class OwnerAlertState {
  constructor(private readonly context: DurableObjectState, private readonly env: AlertEnv) {}
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    if (request.method !== 'POST' || (path !== '/notice' && path !== capacityPath)) return new Response(null, { status: 404 })
    if (!configured(this.env)) { report('configuration', 'ALERT_UNAVAILABLE'); return new Response(null, { status: 503 }) }
    if (path === capacityPath) return this.capacity(request)
    const parsed = observationSchema.safeParse(await request.json())
    if (!parsed.success) return new Response(null, { status: 400 })
    const notice = parsed.data
    try {
      const decision = await this.context.storage.transaction(async transaction => {
        const next = claimAlert(await transaction.get(stateKey), notice.code, Date.now(), notice.observations)
        // Commit the allowance before external delivery; restart or an uncertain send cannot duplicate a notice
        await transaction.put(stateKey, next.state)
        return next
      })
      if (!decision.send) return Response.json({ status: notificationStatus.grouped })
      const text = [
        `${notice.code === 'RATE_LIMITED' ? 'Traffic protection tripped' : 'Customer cloud operations paused'} on ${this.env.ALERT_SOURCE_WORKER}.`,
        `Category: ${notice.stage}`, `Observed at: ${new Date(notice.occurredAt).toISOString()}`,
        `Affected route: ${notice.method ?? 'unknown method'} ${notice.route ?? 'unavailable'}`,
        `Blocking policy: ${notice.limiter ?? 'unavailable'}; scope: ${notice.scope ?? 'unavailable'}`,
        `Allowance: ${notice.limit === undefined || notice.windowMs === undefined ? 'not reported by this limiter' : `${notice.limit} ${notice.counter === 'work-units' ? 'work units' : 'requests'} per ${notice.windowMs / 1000} seconds`}`,
        `Observed counter: ${notice.observedCount === undefined ? (notice.counter === 'unavailable' ? 'unavailable; native admission counters are approximate' : 'unavailable for this sample') : `${notice.observedCount} ${notice.counter === 'work-units' ? 'charged work units' : 'admitted requests'} in the blocking window; denied attempts are excluded`}`,
        `Retry guidance: ${notice.retryAfterSeconds === undefined ? 'unavailable' : `${notice.retryAfterSeconds} seconds`}`,
        ...(notice.requestId ? [`Support reference: ${notice.requestId}`] : []),
        `Observed alert samples since the previous notice: ${decision.observations}. Samples are grouped and are not an exact request count.`,
        `Open admin panel: ${this.env.SERVICE_ORIGIN}/admin (management link, not the affected route)`,
        "Find this reference in the private diagnostic Worker's Logs by filtering requestId. Retained diagnostics are rate-limited samples, not a complete traffic history.",
        `Repeat notices have a ${alertCooldownMs / 60_000}-minute cooldown. Daily limits: ${dailyAlertLimits.RATE_LIMITED} traffic notices and ${dailyAlertLimits.SERVICE_PAUSED} service-pause notices, with separate reserved allowances.`,
      ].join('\n\n')
      return await this.deliver({ subject: `CryKit ${notice.code === 'RATE_LIMITED' ? 'traffic protection' : 'cloud pause'}: ${this.env.ALERT_SOURCE_WORKER}`, text }, 'delivery', notice.requestId)
    } catch {
      // Native sending has no idempotency key; an ambiguous outcome retains its allowance and is never blindly resent
      report('delivery', 'ALERT_UNAVAILABLE', notice.requestId)
      return new Response(null, { status: 503 })
    }
  }

  private async capacity(request: Request): Promise<Response> {
    const parsed = capacitySampleSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return new Response(null, { status: 400 })
    const sample = parsed.data
    const reference = capacityReference(sample)
    try {
      const decision = await this.context.storage.transaction(async transaction => {
        const next = claimCapacityAlert(await transaction.get(capacityStateKey), sample, Date.now())
        // Store only ordering, incident and allowance state; contributor identities belong solely in the private mail
        if (next.changed) await transaction.put(capacityStateKey, next.state)
        return next.notice
      })
      if (!decision) return Response.json({ status: notificationStatus.grouped })
      const message = capacityMessage(sample, decision, this.env.ALERT_SOURCE_WORKER!, this.env.SERVICE_ORIGIN!)
      return await this.deliver(message, 'capacity-delivery', reference)
    } catch {
      report('capacity-delivery', 'ALERT_UNAVAILABLE', reference)
      return new Response(null, { status: 503 })
    }
  }

  private async deliver(message: { subject: string; text: string }, stage: string, reference?: string): Promise<Response> {
    const result = await this.env.NATIVE_EMAIL!.send({ from: this.env.EMAIL_FROM!, to: this.env.ALERT_EMAIL_TO!, ...message })
    if (!result || !validEmailMessageId(result.messageId)) { report(stage, 'TRANSPORT_UNCERTAIN', reference); return new Response(null, { status: 503 }) }
    report(stage, 'ACCEPTED', reference)
    return Response.json({ status: notificationStatus.accepted })
  }
}
