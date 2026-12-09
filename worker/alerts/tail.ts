import { z } from 'zod'
import type { SendEmail } from '@cloudflare/workers-types/experimental'
import { diagnosticEvents, limitDiagnosticSchema, type DiagnosticEvent } from '../diagnostics'

export interface AlertEnv {
  readonly ALERTS: DurableObjectNamespace
  readonly ALERT_PROCESSING_LIMITER: RateLimit
  readonly NATIVE_EMAIL?: SendEmail
  readonly ALERTS_ENABLED?: string
  readonly DIAGNOSTICS_ENABLED?: string
  readonly ALERT_EMAIL_TO?: string
  readonly EMAIL_FROM?: string
  readonly SERVICE_ORIGIN?: string
  readonly ALERT_SOURCE_WORKER?: string
}
export const observationSchema = z.strictObject({
  ...limitDiagnosticSchema.shape,
  code: z.enum(['RATE_LIMITED', 'SERVICE_PAUSED', 'BUDGET_WARNING']),
  stage: z.enum(['ingress', 'account', 'cloud-budget', 'cloud-work-budget', 'object-budget', 'route', 'unspecified']),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  occurredAt: z.number().int().min(0).max(8_640_000_000_000_000),
  observations: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
})
type Observation = z.infer<typeof observationSchema>
export const ownerStateName = 'owner'
export const notificationStatus = Object.freeze({ accepted: 'accepted', grouped: 'grouped' })
export const notificationResultSchema = z.object({ status: z.enum([notificationStatus.accepted, notificationStatus.grouped]) })
export function report(stage: string, code: string, requestId?: string): void { console.log(JSON.stringify({ operation: 'operator-alert', stage, code, ...(requestId ? { requestId } : {}) })) }

export function alertObservations(events: readonly TraceItem[], source: string): Observation[] {
  const found = new Map<Observation['code'], Observation>()
  for (const event of events) {
    const perInvocation = new Map<Observation['code'], Observation>()
    for (const row of diagnosticEvents([event], source)) {
      if (!['admission', 'request', 'auth', 'shares', 'sync', 'limiter'].includes(row.operation)) continue
      const { operation: _operation, sourceWorker: _worker, sourceVersionId: _version, durationMs: _duration, attempt: _attempt, bytes: _bytes, rowsRead: _read, rowsWritten: _written, jobId: _job, mutationId: _mutation, ...notice } = row
      const parsed = observationSchema.safeParse({ ...notice, observations: 1 })
      if (!parsed.success) continue
      const previous = perInvocation.get(parsed.data.code)
      // A route catch reports the same denial later; retain the blocking policy rather than replacing it
      if (!previous || (!previous.limiter && parsed.data.limiter)) perInvocation.set(parsed.data.code, parsed.data)
    }
    for (const [code, observation] of perInvocation) {
      const previous = found.get(code)
      found.set(code, previous ? { ...previous, observations: Math.min(Number.MAX_SAFE_INTEGER, previous.observations + observation.observations) } : observation)
    }
  }
  return [...found.values()]
}

export default {
  fetch() { return new Response(null, { status: 404 }) },
  async tail(events: TraceItem[], env: AlertEnv): Promise<void> {
    if (env.ALERTS_ENABLED === 'true' && env.ALERT_SOURCE_WORKER) {
      for (const observation of alertObservations(events, env.ALERT_SOURCE_WORKER)) {
        try {
          // Reserve notification admission before optional diagnostic processing can consume the CPU budget
          if (!(await env.ALERT_PROCESSING_LIMITER.limit({ key: observation.code })).success) continue
          const response = await env.ALERTS.getByName(ownerStateName).fetch('https://alerts.invalid/notice', { method: 'POST', body: JSON.stringify(observation) })
          if (!response.ok) { report('dispatch', 'ALERT_UNAVAILABLE', observation.requestId); continue }
          const result = notificationResultSchema.safeParse(await response.json())
          if (!result.success) { report('dispatch', 'ALERT_UNAVAILABLE', observation.requestId); continue }
          // Hosted DO receipts can be absent from stored logs; keep a second receipt in the Tail invocation
          // Grouped replies add no log, so acknowledgments follow the globally reserved sends
          if (result.data.status === notificationStatus.accepted) report('acknowledgment', 'ACCEPTED', observation.requestId)
        } catch { report('dispatch', 'ALERT_UNAVAILABLE', observation.requestId) }
      }
    }
    if (env.DIAGNOSTICS_ENABLED === 'true' && env.ALERT_SOURCE_WORKER) {
      for (const diagnostic of diagnosticEvents(events, env.ALERT_SOURCE_WORKER)) {
        try {
          // Persist sanitized Tail output, never the producer's request-enriched log envelope
          // Reuse the native limiter with separate bounded keys so logs cannot spend email admission
          const key = diagnosticKey(diagnostic)
          if ((await env.ALERT_PROCESSING_LIMITER.limit({ key })).success) console.log(JSON.stringify(diagnostic))
        } catch { /* Diagnostics must not interrupt the independent notification path */ }
      }
    }
  },
} satisfies ExportedHandler<AlertEnv>

function diagnosticKey(event: DiagnosticEvent): string {
  return `diagnostic:${event.operation}:${event.stage ?? 'none'}:${event.code ?? 'none'}:${event.limiter ?? 'none'}`
}
