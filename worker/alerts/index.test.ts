import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Miniflare, convertV4MiniflareOptions, Response as LocalResponse, type V4ModuleDefinition } from 'miniflare'
import alertWorker, { alertObservations } from './tail'
import { nativeFixtureHost } from '../testing/native-loopback'

const startedAt = Date.UTC(2026, 9, 20)
const requestId = 'd679dff4-91ad-4e87-951a-d5198a772870'
const accountId = 'AQEBAQEBAQEBAQEBAQEBAQ'
const capacitySample = {
  sampledAt: startedAt, capacityBytes: 1000, usedBytes: 800, reservedBytes: 150,
  windowStart: startedAt - 3_600_000, growthBytes: 5,
  contributors: [{ accountId, growthBytes: 12 }], contributorsComplete: false, comparedAccounts: 7,
}
function trace(extra: Partial<TraceItem> = {}): TraceItem {
  return { event: null, eventTimestamp: startedAt, logs: [], exceptions: [], diagnosticsChannelEvents: [], scriptName: 'producer', outcome: 'ok', executionModel: 'stateless', truncated: false, cpuTime: 1, wallTime: 1, ...extra }
}
const observation = (code = 'RATE_LIMITED') => ({ code, stage: 'account', requestId, occurredAt: startedAt, observations: 1 })
it('extractsOnlyAuthoredSafeFieldsAndGroupsEachInvocationOnce', () => {
  const privateFields = { url: 'https://example.test/?capability=synthetic-private', password: 'synthetic-private', ciphertext: 'synthetic-private' }
  const log = { timestamp: startedAt, level: 'log', message: [JSON.stringify({ operation: 'admission', ...observation(), ...privateFields })] }
  const result = alertObservations([trace({ logs: [log, log] }), trace({ scriptName: 'unrelated', logs: [log] })], 'producer')
  expect(result).toEqual([observation()])
  expect(JSON.stringify(result)).not.toContain('synthetic-private')
})
it('observesACoalesced429WithoutCopyingItsHeadersOrUrl', () => {
  const result = alertObservations([trace({ event: { request: { url: 'https://example.test/?capability=synthetic-private', method: 'POST', headers: { authorization: 'synthetic-private' }, getUnredacted() { return this } }, response: { status: 429 } } })], 'producer')
  expect(result).toEqual([{ code: 'RATE_LIMITED', stage: 'unspecified', occurredAt: startedAt, observations: 1, route: 'unmatched', method: 'POST' }])
})

it('keepsBlockingPolicyDetailsWhenTheRouteAlsoReportsTheSameFailure', () => {
  const details = { route: '/api/public/v1/shares/:shareId', method: 'GET', limiter: 'public-share-network', scope: 'network', limit: 60, windowMs: 60_000, observedCount: 60, counter: 'admitted', retryAfterSeconds: 42 }
  const logs = [
    { timestamp: startedAt, level: 'log', message: [JSON.stringify({ operation: 'limiter', ...observation(), ...details, stage: 'route', url: 'synthetic-private', network: 'synthetic-private' })] },
    { timestamp: startedAt, level: 'log', message: [JSON.stringify({ operation: 'shares', ...observation(), stage: 'route' })] },
  ]
  expect(alertObservations([trace({ logs })], 'producer')).toEqual([{ ...observation(), stage: 'route', ...details }])
})

const runtimes: Miniflare[] = []
const directories: string[] = []
afterEach(async () => { await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose())); await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
async function fixture(persistence?: string, uncertain = false, settings: Record<string, string> = {}) {
  const manifest = JSON.parse(await readFile(resolve('.account-tests/alerts/manifest.json'), 'utf8')) as { modules: V4ModuleDefinition[] }
  const emails: { from: string; to: string; subject: string; text: string }[] = []
  const diagnostics: Record<string, unknown>[] = []
  const alertEvents: Record<string, unknown>[] = []
  let accepted!: () => void
  const receipt = new Promise<void>(resolve => { accepted = resolve })
  const options = convertV4MiniflareOptions({ resourcePersistencePath: persistence, host: nativeFixtureHost(), port: 0, workers: [
    { name: 'producer', compatibilityDate: '2026-09-28', modules: true, serviceBindings: { CHECK: { name: 'alerts', entrypoint: 'DeliveryCheck' }, CAPACITY_ALERTS: { name: 'alerts', entrypoint: 'CapacityAlerts' } }, script: `export default { async fetch(request, env) {
      if (new URL(request.url).pathname === '/__delivery-check') return Response.json(await env.CHECK.testOwnerDelivery())
      if (new URL(request.url).pathname === '/__launch-probe') return Response.json(await env.CAPACITY_ALERTS.observeLaunch(await request.json()))
      if (new URL(request.url).pathname === '/__mail-probe') return Response.json(await env.CAPACITY_ALERTS.observeMail(await request.json()))
      if (new URL(request.url).pathname === '/__capacity-probe') return Response.json(await env.CAPACITY_ALERTS.observe(await request.json()))
      const mode = new URL(request.url).searchParams.get('mode'); const code = mode === 'warning' ? 'BUDGET_WARNING' : mode === 'pause' ? 'SERVICE_PAUSED' : 'RATE_LIMITED'; console.log(JSON.stringify({operation:'admission',stage:code === 'RATE_LIMITED' ? 'account' : 'cloud-budget',code,requestId:'${requestId}',route:'/api/public/v1/shares/:shareId',method:'GET',...(code === 'BUDGET_WARNING' ? {limiter:'cloud-public-request-daily',scope:'service',limit:100,windowMs:86400000,observedCount:80,counter:'admitted'} : {limiter:'public-share-network',scope:'network',limit:60,windowMs:60000,observedCount:60,counter:'admitted',retryAfterSeconds:42}),url:request.url,password:'synthetic-private'})); return new Response(null,{status:code === 'BUDGET_WARNING' ? 200 : code === 'RATE_LIMITED' ? 429 : 503}) } }` },
    { name: 'alerts', compatibilityDate: '2026-09-28', modules: manifest.modules, modulesRoot: resolve('.account-tests/alerts'), bindings: { ALERTS_ENABLED: 'true', DIAGNOSTICS_ENABLED: 'true', ALERT_EMAIL_TO: 'owner@example.org', EMAIL_FROM: 'noreply@example.org', SERVICE_ORIGIN: 'https://example.test', ALERT_SOURCE_WORKER: 'producer', ...settings }, durableObjects: { ALERTS: { className: 'OwnerAlertState', useSQLite: true } }, ratelimits: { ALERT_PROCESSING_LIMITER: { namespace_id: '1', simple: { limit: 1, period: 60 } } }, serviceBindings: { NATIVE_EMAIL: 'email' } },
    { name: 'email', compatibilityDate: '2026-09-28', modules: true, script: `import {WorkerEntrypoint} from 'cloudflare:workers'; export default class extends WorkerEntrypoint { async send(message) { const response = await this.env.CAPTURE.fetch('https://capture.invalid',{method:'POST',body:JSON.stringify(message)}); if(!response.ok) throw new Error('Uncertain provider outcome'); return await response.json() } }`, serviceBindings: { CAPTURE: async request => { emails.push(await request.json() as typeof emails[number]); accepted(); return LocalResponse.json({ messageId: 'synthetic-accepted' }, { status: uncertain ? 503 : 200 }) } } },
  ] })
  options.handleStructuredLogs = log => {
    try {
      const row = JSON.parse(log.message) as Record<string, unknown>
      if (row.sourceWorker === 'producer') diagnostics.push(row)
      if (row.operation === 'operator-alert') alertEvents.push(row)
    } catch { /* Runtime setup messages are not application diagnostics */ }
  }
  // V4 conversion drops Tail consumers; use the pinned V5 field so this exercises real runtime tail delivery
  options.workers![0].config.tailConsumers = [{ worker: 'alerts' }]
  const runtime = new Miniflare(options)
  runtimes.push(runtime)
  const namespace = await runtime.getDurableObjectNamespace('ALERTS', 'alerts')
  const notify = (code = 'RATE_LIMITED') => namespace.getByName('owner').fetch('https://alerts.invalid/notice', { method: 'POST', body: JSON.stringify(observation(code)) })
  const observe = (sample: unknown) => namespace.getByName('owner').fetch('https://alerts.invalid/capacity', { method: 'POST', body: JSON.stringify(sample) })
  // Drive service-to-service RPC inside workerd so the Node-side capture can service native email asynchronously
  const observeRpc = async (sample: unknown) => {
    const response = await runtime.dispatchFetch('https://example.test/__capacity-probe', { method: 'POST', body: JSON.stringify(sample) })
    return response.json()
  }
  return { runtime, emails, diagnostics, alertEvents, notify, observe, observeRpc, receipt, async dispose() { runtimes.splice(runtimes.indexOf(runtime), 1); await runtime.dispose() } }
}
it('delivers remaining mail allowances and oldest queued age through the private RPC and retains ambiguous reservations', async () => {
  const sample = { sampledAt: startedAt, daily: 100, monthly: 2000, dailyRemaining: 18, monthlyRemaining: 800, dailyGeneralRemaining: 8, monthlyGeneralRemaining: 600, oldestQueuedAgeMs: 600_000 }
  for (const uncertain of [false,true]) {
    const f = await fixture(undefined, uncertain)
    const send = async (body: unknown) => (await f.runtime.dispatchFetch('https://example.test/__mail-probe', { method: 'POST', body: JSON.stringify(body) })).json()
    expect(await send({ ...sample, recipient: 'synthetic-private' })).toEqual({ status: 'invalid' })
    expect(await send(sample)).toEqual({ status: uncertain ? 'unavailable' : 'accepted' })
    expect(await send(sample)).toEqual({ status: 'grouped' })
    expect(f.emails).toHaveLength(1)
    expect(f.emails[0].text).toContain('18 of 100 attempt slots remain, including 8 available for ordinary mail and 10 protected')
    expect(f.emails[0].text).toContain('800 of 2000 attempt slots remain')
    expect(f.emails[0].text).toContain('waited 600 seconds')
  }
})
it('sends one capacity warning at 80 percent including reservations and allows immediate critical escalation', async () => {
  const f = await fixture()
  const below = await f.observe({ ...capacitySample, sampledAt: startedAt - 1, usedBytes: 799 })
  expect(below.status).toBe(200)
  expect(await below.json()).toEqual({ status: 'grouped' })
  expect(await (await f.observe(capacitySample)).json()).toEqual({ status: 'accepted' })
  expect(await (await f.observe({ ...capacitySample, sampledAt: startedAt + 1, windowStart: capacitySample.windowStart + 1, usedBytes: 950 })).json()).toEqual({ status: 'accepted' })
  expect(f.emails).toHaveLength(2)
  expect(f.emails[0]).toMatchObject({ to: 'owner@example.org', from: 'noreply@example.org', subject: expect.stringMatching(/warning.*producer/i) })
  expect(f.emails[0].text).toContain('800 of 1000 bytes')
  expect(f.emails[0].text).toContain('150 bytes of reserved metadata')
  expect(f.emails[0].text).toContain('200 bytes remain')
  expect(f.emails[0].text).toContain('https://example.test/admin')
  expect(f.emails[0].text).toContain('Partial account coverage')
  expect(f.emails[0].text).toContain('7 compared accounts')
  expect(f.emails[0].text).toContain(accountId)
  expect(f.emails[0].text).toContain('+12 bytes')
  expect(f.emails[1].subject).toMatch(/critical.*producer/i)
  expect(JSON.stringify([...f.alertEvents, ...f.diagnostics])).not.toContain(accountId)
})
it('projects exhaustion from the measured rate, including exactly 24 hours, and identifies complete contributor coverage', async () => {
  const f = await fixture()
  const high = 'AgICAgICAgICAgICAgICAg', low = 'AwMDAwMDAwMDAwMDAwMDAw'
  const sample = { ...capacitySample, usedBytes: 400, contributorsComplete: true, contributors: [
    { accountId: low, growthBytes: 1 }, { accountId, growthBytes: 12 }, { accountId: high, growthBytes: 27 },
  ] }
  for (const [index, growthBytes] of [0, -25, 24].entries()) {
    expect(await (await f.observe({ ...sample, sampledAt: startedAt - 3 + index, growthBytes })).json()).toEqual({ status: 'grouped' })
  }
  expect(await (await f.observe({ ...sample, growthBytes: 25 })).json()).toEqual({ status: 'accepted' })
  expect(f.emails[0].subject).toMatch(/projected exhaustion.*producer/i)
  expect(f.emails[0].text).toContain('+25 bytes')
  expect(f.emails[0].text).toContain('2026-10-19T23:00:00.000Z')
  expect(f.emails[0].text).toContain('24 hours')
  expect(f.emails[0].text).toContain('all 7 compared accounts')
  expect(f.emails[0].text).toContain(`${high}  +27 bytes\n${accountId}  +12 bytes\n${low}  +1 bytes`)
})
it('warns about a full starter pool while the larger project has room and keeps the forecast scoped to the project', async () => {
  const f = await fixture()
  const sample = { ...capacitySample, usedBytes: 400, starterCapacityBytes: 250, starterUsedBytes: 199 }
  expect(await f.observeRpc(sample)).toEqual({ status: 'grouped' })
  expect(await f.observeRpc({ ...sample, sampledAt: startedAt + 1, windowStart: capacitySample.windowStart + 1, starterUsedBytes: 200 })).toEqual({ status: 'accepted' })
  expect(f.emails).toHaveLength(1)
  expect(f.emails[0].subject).toMatch(/starter pool warning.*producer/i)
  expect(f.emails[0].text).toContain('200 of 250 bytes')
  expect(f.emails[0].text).toContain('50 bytes are unused in the starter pool')
  expect(f.emails[0].text).toContain('400 of 1000 bytes')
  expect(f.emails[0].text).toContain('project exhaustion at this measured rate is 120 hours')
  expect(f.emails[0].text).toContain('Project-wide account growth')
  expect(f.emails[0].text).toContain('Starter pool growth and time to exhaustion are unknown')
  expect(await f.observeRpc({ ...sample, sampledAt: startedAt + 2, windowStart: capacitySample.windowStart + 2, usedBytes: 950, starterUsedBytes: 238 })).toEqual({ status: 'accepted' })
  expect(f.emails).toHaveLength(2)
  expect(f.emails[1].subject).toMatch(/capacity critical on producer/i)
  expect(f.emails[1].text).toContain('238 of 250 bytes')
  expect(f.emails[1].text).toContain('12 bytes are unused in the starter pool')
  expect(f.emails[1].text).toContain("preserve the project's free-space reserve")
})
it('sends an advance warning for standard and starter growth with actual reserve-limited headroom', async () => {
  const f = await fixture()
  const sample = { ...capacitySample, usedBytes: 713, publicWriteCapacityBytes: 750, starterUsedBytes: 60, starterCapacityBytes: 250 }
  expect(await f.observeRpc(sample)).toEqual({ status: 'accepted' })
  expect(await f.observeRpc(sample)).toEqual({ status: 'grouped' })
  expect(f.emails).toHaveLength(1)
  expect(f.emails[0].subject).toMatch(/shared write ceiling warning.*producer/i)
  expect(f.emails[0].text).toContain('713 of 750 bytes')
  expect(f.emails[0].text).toContain('37 bytes remain before the shared write ceiling')
  expect(f.emails[0].text).toContain('starter and standard accounts')
  expect(f.emails[0].text).toContain('713 of 1000 bytes')
  expect(f.emails[0].text).toContain('190 bytes are unused in the starter pool')
})
it('delivers absolute usage from a reset baseline and groups a delayed sample with older contributors', async () => {
  const f = await fixture()
  const fresh = { ...capacitySample, sampledAt: startedAt + 300_000, usedBytes: 950, windowStart: null, growthBytes: null, contributors: [], comparedAccounts: 0, contributorsComplete: false }
  expect(await f.observeRpc(fresh)).toEqual({ status: 'accepted' })
  expect(await f.observeRpc(capacitySample)).toEqual({ status: 'grouped' })
  expect(f.emails).toHaveLength(1)
  expect(f.emails[0].text).toContain('950 of 1000 bytes')
  expect(f.emails[0].text).toContain('No comparable project measurement')
  expect(f.emails[0].text).not.toContain(accountId)
  expect(f.emails[0].text).not.toContain('950 of 750 bytes')
})
it('rejects malformed storage samples before exposing account or message fields', async () => {
  const f = await fixture()
  const invalid = [
    { to: 'synthetic-private@example.org' }, { capacityBytes: 0 }, { usedBytes: -1 }, { reservedBytes: 801 },
    { growthBytes: null }, { windowStart: startedAt - 1 }, { comparedAccounts: 0 }, { starterUsedBytes: 20 }, { starterCapacityBytes: 20 },
    { starterUsedBytes: -1, starterCapacityBytes: 20 }, { starterUsedBytes: 1, starterCapacityBytes: -1 },
    { publicWriteCapacityBytes: -1 }, { publicWriteCapacityBytes: 1001 },
    { windowStart: null, growthBytes: null }, { contributors: [{ accountId: 'synthetic-private@example.org', growthBytes: 1 }] },
    { contributors: [{ accountId, growthBytes: 0 }] }, { contributors: [{ accountId, growthBytes: 1, email: 'synthetic-private@example.org' }] },
    { contributors: [capacitySample.contributors[0], capacitySample.contributors[0]] },
    { contributors: ['AAAAAAAAAAAAAAAAAAAAAA', accountId, 'AgICAgICAgICAgICAgICAg', 'AwMDAwMDAwMDAwMDAwMDAw'].map(accountId => ({ accountId, growthBytes: 1 })) },
  ]
  for (const change of invalid) expect((await f.observe({ ...capacitySample, ...change })).status).toBe(400)
  expect(f.emails).toHaveLength(0)
  expect(JSON.stringify([...f.alertEvents, ...f.diagnostics])).not.toContain('synthetic-private')
})
it('keeps uncertain concurrent capacity attempts charged across restarts without spending the traffic or pause allowance', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'crykit-capacity-alert-'))
  directories.push(directory)
  const first = await fixture(directory, true)
  const responses = await Promise.all(Array.from({ length: 4 }, () => first.observe(capacitySample)))
  expect(responses.map(response => response.status).sort()).toEqual([200, 200, 200, 503])
  expect(first.emails).toHaveLength(1)
  await first.dispose()
  const reopened = await fixture(directory)
  expect(await (await reopened.observe({ ...capacitySample, sampledAt: startedAt - 1, usedBytes: 100, reservedBytes: 0 })).json()).toEqual({ status: 'grouped' })
  expect(await (await reopened.observe({ ...capacitySample, sampledAt: startedAt + 1, windowStart: capacitySample.windowStart + 1 })).json()).toEqual({ status: 'grouped' })
  expect(reopened.emails).toHaveLength(0)
  expect(await (await reopened.notify()).json()).toEqual({ status: 'accepted' })
  expect(await (await reopened.notify('SERVICE_PAUSED')).json()).toEqual({ status: 'accepted' })
})

it('accepts only named private RPC measurements and keeps contributor identity out of receipts and logs', async () => {
  const f = await fixture()
  const helper = await f.runtime.getWorker('alerts')
  for (const path of ['/', '/capacity', '/observe']) {
    const response = await helper.fetch(`https://alerts.invalid${path}`, { method: 'POST', body: JSON.stringify(capacitySample) })
    expect(response.status).toBe(404)
  }
  expect(await f.observeRpc({ ...capacitySample, recipient: 'synthetic-private@example.org' })).toEqual({ status: 'invalid' })
  expect(await f.observeRpc(capacitySample)).toEqual({ status: 'accepted' })
  expect(await f.observeRpc(capacitySample)).toEqual({ status: 'grouped' })
  expect(f.emails).toHaveLength(1)
  expect(f.emails[0].text).toContain(accountId)
  await expect.poll(() => f.alertEvents.filter(event => event.code === 'ACCEPTED')).toEqual([
    { operation: 'operator-alert', stage: 'capacity-delivery', code: 'ACCEPTED', requestId: `capacity-${startedAt}` },
    { operation: 'operator-alert', stage: 'capacity-acknowledgment', code: 'ACCEPTED', requestId: `capacity-${startedAt}` },
  ])
  const logs = JSON.stringify([...f.alertEvents, ...f.diagnostics])
  expect(logs).not.toContain(accountId)
  expect(logs).not.toContain('synthetic-private')
})
it.each([
  ['ALERTS_ENABLED', 'false', 'disabled'],
  ['ALERT_EMAIL_TO', '', 'unavailable'],
  ['ALERT_SOURCE_WORKER', '', 'unavailable'],
  ['SERVICE_ORIGIN', 'https://example.test/other', 'unavailable'],
])('honors private helper configuration for %s', async (key, value, status) => {
  const f = await fixture(undefined, false, { [key]: value })
  expect(await f.observeRpc(capacitySample)).toEqual({ status })
  expect(f.emails).toHaveLength(0)
})
it('reports an uncertain capacity send through RPC and groups its replay', async () => {
  const f = await fixture(undefined, true)
  expect(await f.observeRpc(capacitySample)).toEqual({ status: 'unavailable' })
  expect(await f.observeRpc(capacitySample)).toEqual({ status: 'grouped' })
  expect(f.emails).toHaveLength(1)
})
it.each(['RATE_LIMITED', 'SERVICE_PAUSED', 'BUDGET_WARNING'])('deliversReal%sTailEventsWithoutDependingOnTheCustomerDatabaseOrQueue', async code => {
  const f = await fixture()
  const response = await f.runtime.dispatchFetch(`https://example.test/?capability=synthetic-private${code === 'BUDGET_WARNING' ? '&mode=warning' : code === 'SERVICE_PAUSED' ? '&mode=pause' : ''}`, { headers: { authorization: 'synthetic-private' } })
  expect(response.status).toBe(code === 'BUDGET_WARNING' ? 200 : code === 'RATE_LIMITED' ? 429 : 503)
  let timeout: ReturnType<typeof setTimeout> | undefined
  try { await Promise.race([f.receipt, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Owner alert was not observed')), 5000) })]) } finally { clearTimeout(timeout) }
  expect(f.emails).toHaveLength(1)
  expect(f.emails[0].text).toContain(requestId)
  expect(f.emails[0].text).toContain('Open admin panel: https://example.test/admin')
  expect(f.emails[0].text).toContain("Find this reference in the private diagnostic Worker's Logs")
  expect(f.emails[0].text).not.toContain('Administration:')
  expect(f.emails[0].text).toContain('Affected route: GET /api/public/v1/shares/:shareId')
  if (code === 'BUDGET_WARNING') {
    expect(f.emails[0].subject).toContain('budget warning')
    expect(f.emails[0].text).toContain('Admission policy: cloud-public-request-daily; scope: service')
    expect(f.emails[0].text).toContain('Remaining allowance: 20 requests')
  } else {
    expect(f.emails[0].text).toContain('Blocking policy: public-share-network; scope: network')
    expect(f.emails[0].text).toContain('60 requests per 60 seconds')
    expect(f.emails[0].text).toContain('60 admitted requests')
    expect(f.emails[0].text).toContain('42 seconds')
  }
  await expect.poll(() => f.diagnostics).toHaveLength(1)
  expect(f.alertEvents.filter(event => event.stage === 'acknowledgment')).toEqual([
    { operation: 'operator-alert', stage: 'acknowledgment', code: 'ACCEPTED', requestId },
  ])
  expect(f.diagnostics[0]).toMatchObject({ requestId, sourceWorker: 'producer', code, ...(code === 'BUDGET_WARNING' ? { limiter: 'cloud-public-request-daily', limit: 100 } : { limiter: 'public-share-network', limit: 60 }) })
  expect(JSON.stringify(f.diagnostics)).not.toContain('synthetic-private')
  expect(f.diagnostics[0]).not.toHaveProperty('url')
  expect(f.diagnostics[0]).not.toHaveProperty('headers')
  expect(JSON.stringify(f.emails)).not.toContain('synthetic-private')
  const helper = await f.runtime.getWorker('alerts')
  expect((await helper.fetch('https://alerts.invalid/notice')).status).toBe(404)
})
it('reserves a separate service pause notice after a budget warning', async () => {
  const f = await fixture()
  expect(await (await f.notify('BUDGET_WARNING')).json()).toEqual({ status: 'accepted' })
  expect(await (await f.notify('BUDGET_WARNING')).json()).toEqual({ status: 'grouped' })
  expect(await (await f.notify('SERVICE_PAUSED')).json()).toEqual({ status: 'accepted' })
  expect(f.emails).toHaveLength(2)
})
it('doesNotAcknowledgeOrLogGroupedNotificationsAsAnotherAcceptedSend', async () => {
  const f = await fixture()
  expect(await (await f.notify()).json()).toEqual({ status: 'accepted' })
  expect((await f.runtime.dispatchFetch('https://example.test/')).status).toBe(429)
  await expect.poll(() => f.diagnostics).toHaveLength(1)
  expect(f.emails).toHaveLength(1)
  expect(f.alertEvents.filter(event => event.stage === 'acknowledgment')).toEqual([])
})
it('doesNotAcknowledgeUncertainSendsOrReleaseTheirReservedAllowance', async () => {
  const f = await fixture(undefined, true)
  expect((await f.runtime.dispatchFetch('https://example.test/')).status).toBe(429)
  await expect.poll(() => f.diagnostics).toHaveLength(1)
  expect(f.alertEvents).toContainEqual({ operation: 'operator-alert', stage: 'dispatch', code: 'ALERT_UNAVAILABLE', requestId })
  expect(f.alertEvents.filter(event => event.stage === 'acknowledgment')).toEqual([])
  expect(await (await f.notify()).json()).toEqual({ status: 'grouped' })
  expect(f.emails).toHaveLength(1)
})
it.each(['unknown', 'malformed'])('rejectsA%sReplyWithoutRecordingAcceptanceOrItsContents', async kind => {
  const env = {
    ALERTS_ENABLED: 'true', ALERT_SOURCE_WORKER: 'producer',
    ALERT_PROCESSING_LIMITER: { async limit() { return { success: true } } },
    ALERTS: { getByName() { return { async fetch() { return new Response(kind === 'unknown' ? JSON.stringify({ status: 'queued', detail: 'synthetic-private' }) : 'synthetic-private') } } } },
  } as unknown as Parameters<typeof alertWorker.tail>[1]
  const log = { timestamp: startedAt, level: 'log', message: [JSON.stringify({ operation: 'admission', ...observation() })] }
  const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await alertWorker.tail([trace({ logs: [log] })], env)
    expect(logs.mock.calls.map(([message]) => JSON.parse(message as string))).toEqual([
      { operation: 'operator-alert', stage: 'dispatch', code: 'ALERT_UNAVAILABLE', requestId },
    ])
  } finally { logs.mockRestore() }
})
it('atomicallyCoalescesConcurrentDeliveryAndKeepsPauseAllowanceSeparate', async () => {
  const f = await fixture()
  const results = await Promise.all(Array.from({ length: 12 }, () => f.notify()))
  expect(results.every(result => result.status === 200)).toBe(true)
  expect(f.emails).toHaveLength(1)
  expect((await f.notify('SERVICE_PAUSED')).status).toBe(200)
  expect(f.emails).toHaveLength(2)
})
it('preservesNotificationClaimsAcrossRuntimeRestarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'crykit-alert-state-'))
  directories.push(directory)
  const first = await fixture(directory)
  expect((await first.notify()).status).toBe(200)
  expect(first.emails).toHaveLength(1)
  await first.dispose()
  const reopened = await fixture(directory)
  expect(await (await reopened.notify()).json()).toEqual({ status: 'grouped' })
  expect(reopened.emails).toHaveLength(0)
})
it('retainsTheClaimWhenEmailAcceptanceIsUncertain', async () => {
  const f = await fixture(undefined, true)
  expect((await f.notify()).status).toBe(503)
  expect(await (await f.notify()).json()).toEqual({ status: 'grouped' })
  expect(f.emails).toHaveLength(1)
})

it('delivers independent launch warnings once per severity and rejects extra fields over the private RPC', async () => {
  const normal = { used: 1, maximum: 100 }
  const sample = { sampledAt: startedAt, starts: 10, activations: 0, overdueAudit: false, overdueSummary: false, projectedStorage: normal,
    capture: { rows: normal, bytes: normal, largestRow: normal, edges: normal, work: normal, temporaryBytes: normal, dailySteps: normal } }
  for (const uncertain of [false, true]) {
    const f = await fixture(undefined, uncertain)
    const send = async (body: unknown) => (await f.runtime.dispatchFetch('https://example.test/__launch-probe', { method: 'POST', body: JSON.stringify(body) })).json()
    expect(await send({ ...sample, email: 'synthetic-private' })).toEqual({ status: 'invalid' })
    expect(await send(sample)).toEqual({ status: uncertain ? 'unavailable' : 'accepted' })
    expect(await send({ ...sample, sampledAt: startedAt + 1 })).toEqual({ status: 'grouped' })
    expect(f.emails).toHaveLength(1)
    expect(f.emails[0].subject).toContain('signup warning')
    expect(f.emails[0].text).toContain('Starts 10')
    expect(JSON.stringify(f.emails)).not.toContain('synthetic-private')
  }
})

it('restricts the owner delivery check to a fixed test once per UTC day even on uncertain delivery', async () => {
  for (const uncertain of [false, true]) {
    const f = await fixture(undefined, uncertain)
    const send = async () => (await f.runtime.dispatchFetch('https://example.test/__delivery-check')).json()
    expect(await send()).toEqual({ status: uncertain ? 'unavailable' : 'accepted' })
    expect(await send()).toEqual({ status: 'grouped' })
    expect(f.emails).toHaveLength(1)
    expect(f.emails[0].subject).toContain('TEST owner alert')
  }
})
