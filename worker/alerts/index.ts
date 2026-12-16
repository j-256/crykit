import { claimLaunchAlert, launchMessage, launchSampleSchema, type LaunchSample } from './launch'
import type { MailBudgetSample } from '../email/budget'
import { claimMailAlert, mailMessage, mailSampleSchema } from './mail'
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
const budgetWarningStateKey = 'budget-warning-notification-policy-v1'
const capacityStateKey = 'capacity-notification-policy-v1'
const deliveryCheckPath = '/delivery-check'
const deliveryCheckKey = 'delivery-check-day-v1'
const launchPath = '/launch'
const launchStateKey = 'launch-notification-policy-v1'
const mailPath = '/mail'
const mailStateKey = 'mail-notification-policy-v1'
const capacityPath = '/capacity'
const capacityReply = notificationResultSchema.strict()
const sourceWorker = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
function configured(env: AlertEnv): boolean {
  try { return env.ALERTS_ENABLED === 'true' && !!env.NATIVE_EMAIL && !!env.ALERT_SOURCE_WORKER && sourceWorker.test(env.ALERT_SOURCE_WORKER) && mailbox.safeParse(env.ALERT_EMAIL_TO).success && mailbox.safeParse(env.EMAIL_FROM).success && new URL(env.SERVICE_ORIGIN!).origin === env.SERVICE_ORIGIN && env.SERVICE_ORIGIN!.startsWith('https://') } catch { return false }
}

async function submitMeasurement(env: AlertEnv, type: 'mail' | 'capacity' | 'launch', sample: MailBudgetSample | CapacitySample | LaunchSample, reference?: string): Promise<CapacityAlertReceipt> {
  try {
    const path = type === 'mail' ? mailPath : type === 'launch' ? launchPath : capacityPath
    const response = await env.ALERTS.getByName(ownerStateName).fetch(`https://alerts.invalid${path}`, { method: 'POST', body: JSON.stringify(sample) })
    if (response.ok) {
      const result = capacityReply.safeParse(await response.json())
      if (result.success) {
        if (result.data.status === notificationStatus.accepted) report(`${type}-acknowledgment`, 'ACCEPTED', reference)
        return result.data
      }
    }
  } catch { /* A missing receipt cannot establish acceptance or authorize another send */ }
  report(`${type}-dispatch`, 'ALERT_UNAVAILABLE', reference)
  return { status: 'unavailable' }
}

// Only a service binding selecting this entrypoint can submit measurements; the default fetch always returns 404
export class CapacityAlerts extends WorkerEntrypoint<AlertEnv> {
  async observeLaunch(sample: LaunchSample): Promise<CapacityAlertReceipt> {
    if (this.env.ALERTS_ENABLED !== 'true') return { status: 'disabled' }
    if (!configured(this.env)) return { status: 'unavailable' }
    const parsed = launchSampleSchema.safeParse(sample)
    if (!parsed.success) return { status: 'invalid' }
    return submitMeasurement(this.env, 'launch', parsed.data, 'launch-' + parsed.data.sampledAt)
  }

  async observeMail(sample: MailBudgetSample): Promise<CapacityAlertReceipt> {
    if (this.env.ALERTS_ENABLED !== 'true') return { status: 'disabled' }
    if (!configured(this.env)) { report('mail-configuration', 'ALERT_UNAVAILABLE'); return { status: 'unavailable' } }
    const parsed = mailSampleSchema.safeParse(sample)
    if (!parsed.success) { report('mail-validation', 'INVALID_SAMPLE'); return { status: 'invalid' } }
    return submitMeasurement(this.env, 'mail', parsed.data)
  }

  async observe(sample: CapacitySample): Promise<CapacityAlertReceipt> {
    if (this.env.ALERTS_ENABLED !== 'true') return { status: 'disabled' }
    if (!configured(this.env)) { report('capacity-configuration', 'ALERT_UNAVAILABLE'); return { status: 'unavailable' } }
    const parsed = capacitySampleSchema.safeParse(sample)
    if (!parsed.success) { report('capacity-validation', 'INVALID_SAMPLE'); return { status: 'invalid' } }
    return submitMeasurement(this.env, 'capacity', parsed.data, capacityReference(parsed.data))
  }
}

// A separate named binding keeps transport tests out of the application and operations clients
export class DeliveryCheck extends WorkerEntrypoint<AlertEnv> {
  async testOwnerDelivery(): Promise<CapacityAlertReceipt> {
    if (!configured(this.env)) return { status: 'unavailable' }
    try {
      const response = await this.env.ALERTS.getByName(ownerStateName).fetch('https://alerts.invalid' + deliveryCheckPath, { method: 'POST' })
      if (response.ok) return capacityReply.parse(await response.json())
    } catch { /* Never retry a send without a receipt */ }
    return { status: 'unavailable' }
  }
}

export class OwnerAlertState {
  constructor(private readonly context: DurableObjectState, private readonly env: AlertEnv) {}
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    if (request.method !== 'POST' || (path !== '/notice' && path !== deliveryCheckPath && path !== capacityPath && path !== mailPath && path !== launchPath)) return new Response(null, { status: 404 })
    if (!configured(this.env)) { report('configuration', 'ALERT_UNAVAILABLE'); return new Response(null, { status: 503 }) }
    if (path === deliveryCheckPath) return this.checkDelivery()
    if (path === launchPath) return this.launch(request)
    if (path === mailPath) return this.mail(request)
    if (path === capacityPath) return this.capacity(request)
    const parsed = observationSchema.safeParse(await request.json())
    if (!parsed.success) return new Response(null, { status: 400 })
    const notice = parsed.data
    const warning = notice.code === 'BUDGET_WARNING'
    const noticeKey = warning ? budgetWarningStateKey : stateKey
    const category = warning ? 'admission budget warning' : notice.code === 'RATE_LIMITED' ? 'traffic protection' : 'cloud pause'
    const units = notice.counter === 'object-operations' ? 'object operations' : notice.counter === 'object-bytes' ? 'object bytes' : notice.counter === 'work-units' ? 'work units' : 'requests'
    try {
      const decision = await this.context.storage.transaction(async transaction => {
        const next = claimAlert(await transaction.get(noticeKey), notice.code, Date.now(), notice.observations)
        // Commit the allowance before external delivery; restart or an uncertain send cannot duplicate a notice
        await transaction.put(noticeKey, next.state)
        return next
      })
      if (!decision.send) return Response.json({ status: notificationStatus.grouped })
      const text = [
        `${warning ? 'An admission allowance reached its warning threshold' : notice.code === 'RATE_LIMITED' ? 'Traffic protection tripped' : 'A cloud operation reached its admission limit'} on ${this.env.ALERT_SOURCE_WORKER}.`,
        `Category: ${notice.stage}`, `Observed at: ${new Date(notice.occurredAt).toISOString()}`,
        `Affected route: ${notice.method ?? 'unknown method'} ${notice.route ?? 'unavailable'}`,
        `${warning ? 'Admission policy' : 'Blocking policy'}: ${notice.limiter ?? 'unavailable'}; scope: ${notice.scope ?? 'unavailable'}`,
        `Allowance: ${notice.limit === undefined || notice.windowMs === undefined ? 'not reported by this limiter' : `${notice.limit} ${units} per ${notice.windowMs / 1000} seconds`}`,
        `Observed counter: ${notice.observedCount === undefined ? (notice.counter === 'unavailable' ? 'unavailable; native admission counters are approximate' : 'unavailable for this sample') : `${notice.observedCount} ${units === 'requests' ? 'admitted requests' : `charged ${units}`} in the ${warning ? 'current' : 'blocking'} window; denied attempts are excluded`}`,
        ...(warning && notice.limit !== undefined && notice.observedCount !== undefined ? [`Remaining allowance: ${Math.max(0, notice.limit - notice.observedCount)} ${units} in this window.`] : []),
        ...(warning ? ['Inspect diagnostic samples for this policy and its remaining allowance before traffic is paused.'] : [`Retry guidance: ${notice.retryAfterSeconds === undefined ? 'unavailable' : `${notice.retryAfterSeconds} seconds`}`]),
        ...(notice.requestId ? [`Support reference: ${notice.requestId}`] : []),
        `Observed alert samples since the previous notice: ${decision.observations}. Samples are grouped and are not an exact request count.`,
        `Open admin panel: ${this.env.SERVICE_ORIGIN}/admin (management link, not the affected route)`,
        "Find this reference in the private diagnostic Worker's Logs by filtering requestId. Retained diagnostics are rate-limited samples, not a complete traffic history.",
        `Repeat notices have a ${alertCooldownMs / 60_000}-minute cooldown. Daily limits: ${dailyAlertLimits.RATE_LIMITED} traffic notices, ${dailyAlertLimits.BUDGET_WARNING} budget warnings and ${dailyAlertLimits.SERVICE_PAUSED} service-pause notices, with separate reserved allowances.`,
      ].join('\n\n')
      return await this.deliver({ subject: `CryKit ${category}: ${this.env.ALERT_SOURCE_WORKER}`, text }, 'delivery', notice.requestId)
    } catch {
      // Native sending has no idempotency key; an ambiguous outcome retains its allowance and is never blindly resent
      report('delivery', 'ALERT_UNAVAILABLE', notice.requestId)
      return new Response(null, { status: 503 })
    }
  }

  private async checkDelivery(): Promise<Response> {
    const day = Math.floor(Date.now() / 86_400_000)
    const reference = 'test-' + day
    try {
      const claimed = await this.context.storage.transaction(async transaction => {
        if ((await transaction.get<number>(deliveryCheckKey) ?? -1) >= day) return false
        await transaction.put(deliveryCheckKey, day)
        return true
      })
      if (!claimed) return Response.json({ status: notificationStatus.grouped })
      return await this.deliver({
        subject: 'CryKit TEST owner alert ' + reference,
        text: 'This is a delivery test for ' + this.env.ALERT_SOURCE_WORKER + '. No incident was detected by this test. Reference ' + reference + '.',
      }, 'test-delivery', reference)
    } catch {
      report('test-delivery', 'ALERT_UNAVAILABLE', reference)
      return new Response(null, { status: 503 })
    }
  }

  private async launch(request: Request): Promise<Response> {
    const parsed = launchSampleSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return new Response(null, { status: 400 })
    const reference = 'launch-' + parsed.data.sampledAt
    try {
      const notices = await this.context.storage.transaction(async transaction => {
        const next = claimLaunchAlert(await transaction.get(launchStateKey), parsed.data, Date.now())
        // Save ordering and severity only. An uncertain send still spends its allowance
        if (next) await transaction.put(launchStateKey, next.state)
        return next?.notices
      })
      if (!notices?.length) return Response.json({ status: notificationStatus.grouped })
      const message = launchMessage(parsed.data, notices, this.env.ALERT_SOURCE_WORKER!, this.env.SERVICE_ORIGIN!)
      return await this.deliver(message, 'launch-delivery', reference)
    } catch {
      report('launch-delivery', 'ALERT_UNAVAILABLE', reference)
      return new Response(null, { status: 503 })
    }
  }

  private async mail(request: Request): Promise<Response> {
    const parsed = mailSampleSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return new Response(null, { status: 400 })
    try {
      const send = await this.context.storage.transaction(async transaction => {
        const next = claimMailAlert(await transaction.get(mailStateKey), parsed.data, Date.now())
        if (next.state) await transaction.put(mailStateKey, next.state)
        return next.send
      })
      if (!send) return Response.json({ status: notificationStatus.grouped })
      return await this.deliver(mailMessage(parsed.data, this.env.ALERT_SOURCE_WORKER!, this.env.SERVICE_ORIGIN!), 'mail-delivery')
    } catch {
      report('mail-delivery', 'ALERT_UNAVAILABLE')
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
