import { readFile } from 'node:fs/promises'
import { unstable_splitSqlQuery } from 'wrangler'
import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceContext, type ServiceContext } from '../context'
import { runGuardedBatch } from '../db/guarded-batch'
import { createServiceFixture, mailAdmissionMigrations, type ServiceFixture } from '../testing/service-fixture'
import { dispatchEmailJobs, emailRetentionQueries, emailInvalidationStatement, enqueueServiceEmail, getEmailJob, prepareServiceEmailEnqueue, resendServiceEmail, retryEmailJob } from './jobs'
import { dispatchStreams, dueEmailIds } from './dispatch'
import { mailDayMs, oldestQueuedEmail, readMailBudgetSample } from './budget'
import { EmailSendFailure, nativeEmailTransport } from './native'
import { renderServiceEmail } from './templates'
import type { EmailTransport, ServiceEmail } from './types'

const fixtures: ServiceFixture[] = []
const now = 1_800_000_000_000
const capability = randomBytes(32).toString('base64url')
const id = () => randomBytes(16).toString('base64url')
const message = (kind: ServiceEmail['kind'] = 'verify-account'): ServiceEmail => ({ kind, recipient: 'synthetic@example.org', correlationId: 'synthetic-request', ...(kind === 'security-notice' ? {} : { capability, expiresAt: now + 3_600_000 }) })
async function setup(transport: EmailTransport = { async send() { return { messageId: 'synthetic-accepted' } } }) {
  const fixture = await createServiceFixture({ now })
  fixtures.push(fixture)
  let clock = now
  const events: unknown[] = []
  const context = createServiceContext(new Request('http://127.0.0.1'), {
    DB: fixture.db, SERVICE_ORIGIN: 'http://127.0.0.1', ACCOUNTS_ACTIVE: 'true',
    EMAIL_STATE_SECRET: randomBytes(32).toString('base64url'), EMAIL_SENDING_ACTIVE: 'true', EMAIL_HEADROOM: 'available',
  }, { now: () => clock, emit: event => { events.push(event) }, emailTransport: transport })
  return { fixture, context, events, advance: (ms: number) => { clock += ms } }
}
afterEach(async () => { await Promise.all(fixtures.splice(0).map(fixture => fixture.dispose())) })

// Real D1 persists each boundary; only the external provider is controlled locally
// Removing the lease guard, preserving plaintext, or retrying ambiguous sends breaks these cases
describe('durable transactional email', () => {
  it('cancels queued verification to a newly disallowed mailbox while retaining security notices for its owner', async () => {
    const delivered: ServiceEmail['kind'][] = []
    const { context, events } = await setup({ async send(email) { delivered.push(email.kind); return { messageId: 'synthetic-delivery' } } })
    const recipient = 'former+tag@example.org'
    const verifyId = id(), changeId = id(), noticeId = id()
    await enqueueServiceEmail({ ...message(), recipient }, verifyId, context)
    await enqueueServiceEmail({ ...message('verify-email'), recipient }, changeId, context)
    await enqueueServiceEmail({ ...message('security-notice'), recipient }, noticeId, context)
    await dispatchEmailJobs(context, 10)
    expect(delivered).toEqual(['security-notice'])
    for (const jobId of [verifyId, changeId]) {
      expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'failed', delivery: 'cancelled', code: 'EMAIL_NOT_ALLOWED' })
    }
    expect(JSON.stringify(events)).not.toContain(recipient)
  })
  it('shares one durable attempt allowance across roots, resends and concurrent dispatchers, with protected security delivery', async ({ annotate }) => {
    const delivered: string[] = []
    const { context, fixture, advance } = await setup({ async send(email) { delivered.push(email.kind); return { messageId: 'synthetic-delivery' } } })
    const limited = { ...context, env: { ...context.env, EMAIL_DAILY_ATTEMPT_BUDGET: '3', EMAIL_MONTHLY_ATTEMPT_BUDGET: '4' } }
    const root = id()
    await enqueueServiceEmail(message(), root, limited)
    await dispatchEmailJobs(limited, 1)
    advance(60_000)
    const resend = await resendServiceEmail(root, id(), limited)
    await Promise.all([dispatchEmailJobs(limited, 1), dispatchEmailJobs(limited, 1)])
    expect(await getEmailJob(resend.jobId, limited)).toMatchObject({ delivery: 'accepted' })
    const waiting = Array.from({ length: 4 }, id)
    for (const job of waiting) await enqueueServiceEmail(message(), job, limited)
    advance(60_000)
    expect(await readMailBudgetSample(limited)).toMatchObject({ dailyRemaining: 1, dailyGeneralRemaining: 0, monthlyRemaining: 2, oldestQueuedAgeMs: 60_000 })
    const security = [id(), id()]
    for (const job of security) await enqueueServiceEmail(message('security-notice'), job, limited)
    await Promise.all([dispatchEmailJobs(limited, 4), dispatchEmailJobs(limited, 4)])
    expect(delivered).toEqual(['verify-account','verify-account','security-notice'])
    for (const job of waiting) expect(await getEmailJob(job, limited)).toMatchObject({ state: 'queued', attempts: 0 })
    expect(await readMailBudgetSample(limited)).toMatchObject({ dailyRemaining: 0, monthlyRemaining: 1, monthlyGeneralRemaining: 0 })
    advance(mailDayMs)
    const newSecurity = id()
    await enqueueServiceEmail(message('security-notice'), newSecurity, limited)
    await dispatchEmailJobs(limited, 10)
    expect(await getEmailJob(newSecurity, limited)).toMatchObject({ delivery: 'accepted' })
    const fresh = id()
    await enqueueServiceEmail(message('security-notice'), fresh, limited)
    await dispatchEmailJobs(limited, 10)
    expect(await getEmailJob(fresh, limited)).toMatchObject({ attempts: 0 })
    expect(await readMailBudgetSample(limited)).toMatchObject({ monthlyRemaining: 0, dailyRemaining: 2 })
    advance(32 * mailDayMs)
    const afterReset = id()
    await enqueueServiceEmail(message('security-notice'), afterReset, limited)
    await dispatchEmailJobs(limited, 10)
    expect(await getEmailJob(afterReset, limited)).toMatchObject({ delivery: 'accepted' })
    expect(fixture.emailCaptureStats().outboundNetworkMessages).toBe(0)
    await annotate(JSON.stringify({ daily: 3, monthly: 4, delivered, localTransport: true }), 'D1 mail admission')
  })

  it('backfills legacy reservations under a closed migration and prioritizes an older-format security notice', async () => {
    const fixture = await createServiceFixture({ now, migrationThrough: '0026-mailbox-admission.sql' })
    fixtures.push(fixture)
    const sent: string[] = []
    const context = createServiceContext(new Request('http://127.0.0.1'), { DB: fixture.db, ACCOUNTS_ACTIVE: 'true', EMAIL_STATE_SECRET: fixture.env.EMAIL_STATE_SECRET, EMAIL_SENDING_ACTIVE: 'true', EMAIL_HEADROOM: 'available' },
      { now: () => now, emit() {}, emailTransport: { async send(email) { sent.push(email.kind); return { messageId: 'synthetic-accepted' } } } })
    const older = id(), security = id(), account = id()
    await enqueueServiceEmail(message(), older, context)
    await enqueueServiceEmail(message('security-notice'), security, context)
    // Rolling out code to an unmigrated database must stop before a lease or external call
    await expect(dispatchEmailJobs(context, 1)).rejects.toThrow('email_attempt_days')
    expect(await getEmailJob(older, context)).toMatchObject({ state: 'queued', attempts: 0 })
    expect(sent).toEqual([])
    const db = fixture.db
    await db.batch([
      db.prepare("UPDATE email_jobs SET created_at=? WHERE id=?").bind(now - 60_000, older),
      db.prepare("UPDATE email_audit SET code=NULL WHERE job_id=? AND stage='queued'").bind(security),
      db.prepare("INSERT INTO accounts(id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at) VALUES (?,'owner@example.org','owner@example.org','owner',?,100000,?)").bind(account, now, now),
      db.prepare('INSERT INTO account_security_notices VALUES (?,?,?,?)').bind(id(),account,security,now),
      db.prepare("INSERT INTO email_audit VALUES (?,?,'leased',1,NULL,?)").bind(id(), older, now),
      db.prepare("UPDATE recovery_control SET state='closed' WHERE id=1"),
    ])
    for (const name of mailAdmissionMigrations) {
      const migration = await readFile(`worker/migrations/${name}`, 'utf8')
      await db.batch(unstable_splitSqlQuery(migration).map(sql => db.prepare(sql)))
    }
    expect(await db.prepare('SELECT state FROM recovery_control WHERE id=1').first('state')).toBe('closed')
    expect(await readMailBudgetSample(context)).toMatchObject({ dailyRemaining: 99, monthlyRemaining: 1999 })
    await db.prepare("UPDATE recovery_control SET state='open' WHERE id=1").run()
    await dispatchEmailJobs(context, 1)
    expect(sent).toEqual(['security-notice'])
    expect(await getEmailJob(older, context)).toMatchObject({ attempts: 0 })
  })

  it('bounds dispatcher and oldest-age reads across a backlog and reserves one security position ahead of safety work', async ({ annotate }) => {
    const { fixture,context } = await setup()
    const db = fixture.db, limit = 5, backlog = 2048
    await db.prepare(`WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<?)
      INSERT INTO email_jobs(id,request_digest,request_id,state,delivery,eligible,next_attempt_at,created_at,updated_at,expires_at,lease_until)
      SELECT printf('%022d',n),'digest','request',CASE WHEN n%6=0 THEN 'running' ELSE 'waiting' END,
        CASE WHEN n%6=1 THEN 'paused' ELSE 'pending' END,n%6!=2,?,?,?,CASE WHEN n%6=3 THEN ? ELSE ? END,? FROM sequence`)
      .bind(backlog,now,now-60_000,now,now-1,now+60_000,now-1).run()
    const security = id()
    await enqueueServiceEmail(message('security-notice'), security, context)
    const reads: Record<string,number> = {}
    for (const [name,sql] of Object.entries({ ...dispatchStreams, oldest: oldestQueuedEmail })) {
      const args = name === 'invalid' ? [limit] : name === 'oldest' ? [] : [now,limit]
      const statement = (query: string) => args.length ? db.prepare(query).bind(...args) : db.prepare(query)
      const plan = await statement('EXPLAIN QUERY PLAN ' + sql).all<{detail:string}>()
      expect(plan.results.map(row=>row.detail).join(' ')).toMatch(/USING (?:COVERING )?INDEX email_/)
      expect(plan.results.map(row=>row.detail).join(' ')).not.toMatch(/TEMP B-TREE/)
      const rows = await statement(sql).all()
      reads[name] = rows.meta.rows_read
      expect(rows.meta.rows_read).toBeLessThanOrEqual(limit + 1)
    }
    expect((await dueEmailIds(db,now,limit,true,true,true))[0]).toBe(security)
    await dispatchEmailJobs(context,1)
    expect(await getEmailJob(security,context)).toMatchObject({ delivery:'accepted' })
    if (process.env.CRYKIT_MAIL_MEASUREMENTS === '1') console.info({ backlog,limit,reads })
    await annotate(JSON.stringify({ backlog,limit,reads }), 'Indexed D1 dispatch streams')
  })

  it('checks retention with indexed reads when active mail and retained attempts fill the database', async ({ annotate }) => {
    const { fixture } = await setup()
    const db = fixture.db, backlog = 2048
    await db.batch([
      db.prepare(`WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<?)
        INSERT INTO email_jobs(id,request_digest,request_id,state,delivery,payload,attempts,next_attempt_at,created_at,updated_at,expires_at)
        SELECT printf('%022d',n),'digest','request',CASE WHEN n%2=0 THEN 'waiting' ELSE 'complete' END,
          CASE WHEN n%2=0 THEN 'unsent' ELSE 'accepted' END,'sealed',1,?,?,?,? FROM sequence`).bind(backlog,now,now,now,now+60_000),
      db.prepare("INSERT INTO email_attempts(job_id,attempt,lease_token,delivery,started_at) SELECT id,1,'lease','unsent',created_at FROM email_jobs"),
      db.prepare("INSERT INTO email_audit(id,job_id,stage,attempt,created_at) SELECT id,id,'leased',1,created_at FROM email_jobs"),
    ])
    const reads: number[] = []
    for (const { sql,bindings } of emailRetentionQueries(now)) {
      const plan = await db.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...bindings).all<{detail:string}>()
      const details = plan.results.map(row=>row.detail).join(' ')
      expect(details).not.toMatch(/SCAN (?:email_|j\b|a\b)|TEMP B-TREE/)
      const outcome = await db.prepare(sql).bind(...bindings).run()
      reads.push(outcome.meta.rows_read)
      expect(outcome.meta.rows_written).toBe(0)
    }
    if (process.env.CRYKIT_MAIL_MEASUREMENTS === '1') console.info({ backlog,retentionReads: reads })
    expect(Math.max(...reads)).toBeLessThanOrEqual(8)
    await annotate(JSON.stringify({ backlog,reads }), 'Indexed email retention')
  })

  it('charges normal verification, change confirmation, security notice and invitation once each', async () => {
    const { context, fixture } = await setup()
    const recipients = { 'verify-account': 'owner@example.org', 'verify-email': 'new@example.org', 'security-notice': 'owner@example.org', 'admin-invite': 'operator@example.org' } as const
    for (const kind of ['verify-account','verify-email','security-notice','admin-invite'] as const) await enqueueServiceEmail({ ...message(kind), recipient: recipients[kind] }, id(), context)
    await dispatchEmailJobs(context, 4)
    expect(await readMailBudgetSample(context)).toMatchObject({ dailyRemaining: 96, monthlyRemaining: 1996, oldestQueuedAgeMs: null })
    const charged = await fixture.db.prepare('SELECT SUM(attempts) AS total FROM email_attempt_days').first<number>('total')
    expect(charged).toBe(4)
  })

  it('spaces signup, explicit resend and address-change mail to the same canonical recipient while security and other recipients proceed', async () => {
    const delivered: { kind: string; recipient: string }[] = []
    const { context, fixture, advance } = await setup({ async send(email) { delivered.push({kind: email.kind,recipient: email.recipient}); return {messageId: 'local-capture'} } })
    const first = id(), change = id(), suffix = randomBytes(8).toString('hex')
    await enqueueServiceEmail({ ...message(), recipient: `Syn.Thetic${suffix}@gmail.com` }, first, context)
    await dispatchEmailJobs(context,1)
    const resend = await resendServiceEmail(first, id(), context)
    await enqueueServiceEmail({ ...message('verify-email'), recipient: `synthetic${suffix}@googlemail.com` }, change, context)
    await Promise.all([dispatchEmailJobs(context,5), dispatchEmailJobs(context,5)])
    expect(delivered).toHaveLength(1)
    for (const job of [resend.jobId,change]) {
      expect(await getEmailJob(job, context)).toMatchObject({ state:'waiting', attempts:0, nextAttemptAt:now+60_000 })
    }
    const notice = id(), unrelated = id()
    await enqueueServiceEmail({ ...message('security-notice'), recipient: `synthetic${suffix}@gmail.com` }, notice, context)
    await enqueueServiceEmail({ ...message('verify-email'), recipient:'other@example.org' }, unrelated, context)
    await dispatchEmailJobs(context,2)
    expect(delivered.slice(1).map(mail=>mail.kind)).toEqual(['security-notice','verify-email'])
    advance(60_000)
    await Promise.all([dispatchEmailJobs(context,3), dispatchEmailJobs(context,3)])
    expect(delivered).toHaveLength(4)
    advance(60_000)
    await dispatchEmailJobs(context,3)
    expect(delivered).toHaveLength(5)
    expect(await getEmailJob(change,context)).toMatchObject({ delivery:'accepted' })
    expect(await getEmailJob(resend.jobId,context)).toMatchObject({ delivery:'accepted' })
    expect(fixture.emailCaptureStats().outboundNetworkMessages).toBe(0)
  })

  it('applies recipient admission to pre-migration encrypted jobs and expires a waiting capability without another attempt', async () => {
    const fixture = await createServiceFixture({ now, migrationThrough: '0027-email-attempt-budgets.sql' })
    fixtures.push(fixture)
    let clock = now, delivered = 0
    const context = createServiceContext(new Request('http://127.0.0.1'), { DB: fixture.db, ACCOUNTS_ACTIVE: 'true', EMAIL_STATE_SECRET: fixture.env.EMAIL_STATE_SECRET, EMAIL_SENDING_ACTIVE: 'true', EMAIL_HEADROOM: 'available' },
      { now: () => clock, emit() {}, emailTransport: { async send() { delivered++; return {messageId:'local-capture'} } } })
    const original = id(), expiring = id()
    await enqueueServiceEmail(message(), original, context)
    clock++
    await enqueueServiceEmail({ ...message('verify-email'), expiresAt:now+5_000 }, expiring, context)
    await expect(dispatchEmailJobs(context,2)).rejects.toMatchObject({ code:'SERVICE_UNAVAILABLE' })
    expect(await getEmailJob(original,context)).toMatchObject({ attempts:0, state:'queued' })
    expect(delivered).toBe(0)
    const migration = await readFile('worker/migrations/0028-mail-recipient-cooldown.sql','utf8')
    await fixture.db.batch(unstable_splitSqlQuery(migration).map(sql => fixture.db.prepare(sql)))
    await dispatchEmailJobs(context,2)
    expect(await getEmailJob(expiring,context)).toMatchObject({ attempts:0, nextAttemptAt:now+5_000, code:'RECIPIENT_COOLDOWN' })
    clock = now+5_000
    await dispatchEmailJobs(context,2)
    expect(await getEmailJob(expiring,context)).toMatchObject({ attempts:0, state:'failed', delivery:'expired' })
    expect(delivered).toBe(1)
  })

  it('retains the full recipient interval from send-start on an uncertain outcome without storing the address', async () => {
    const { context, fixture, advance } = await setup({ async send() { throw new Error('Lost local transport response') } })
    const recipient = 'Shared@example.org', root = id()
    await enqueueServiceEmail({ ...message(), recipient }, root, context)
    await dispatchEmailJobs({ ...context, checkpoint(stage) { if (stage === 'email.before-send') advance(30_000) } },1)
    expect(await getEmailJob(root,context)).toMatchObject({ delivery:'uncertain' })
    await expect(retryEmailJob(root,context)).rejects.toMatchObject({ code:'INVALID_REQUEST' })
    const resend = await resendServiceEmail(root,id(),context)
    advance(30_001)
    await dispatchEmailJobs(context,1)
    expect(await getEmailJob(resend.jobId,context)).toMatchObject({ attempts:0, nextAttemptAt:now+90_000 })
    const cooldown = await fixture.db.prepare('SELECT * FROM email_recipient_cooldowns').first()
    expect(cooldown).toMatchObject({ mailbox_key:expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), job_id:root, expires_at:now+90_000 })
    expect(JSON.stringify(cooldown)).not.toContain('example.org')
    expect(await readMailBudgetSample(context)).toMatchObject({ dailyRemaining:99 })
    advance(29_999)
    await dispatchEmailJobs(context,1)
    expect(await getEmailJob(resend.jobId,context)).toMatchObject({ attempts:1, delivery:'uncertain' })
    advance(60_000)
    await dispatchEmailJobs(context,1)
    expect(await fixture.db.prepare('SELECT COUNT(*) AS n FROM email_recipient_cooldowns').first('n')).toBe(0)
  })
  it('keeps a known-unsent retry behind a newer recipient owner and lets other due jobs progress', async () => {
    let firstFailure = true
    const { context, advance } = await setup({ async send() {
      if (firstFailure) { firstFailure = false; throw new EmailSendFailure('SENDER_UNAVAILABLE','permanent') }
      return { messageId:'local-capture' }
    } })
    const root = id()
    await enqueueServiceEmail(message(),root,context)
    await dispatchEmailJobs(context,1)
    expect(await getEmailJob(root,context)).toMatchObject({ attempts:1, delivery:'unsent' })
    advance(60_000)
    const change = id()
    await enqueueServiceEmail(message('verify-email'),change,context)
    await dispatchEmailJobs(context,1)
    await retryEmailJob(root,context)
    const duplicate = id(), other = id()
    await enqueueServiceEmail(message(),duplicate,context)
    advance(1)
    await enqueueServiceEmail({ ...message(),recipient:'second@example.org' },other,context)
    for (let batch = 0; batch < 3; batch++) await dispatchEmailJobs(context,1)
    expect(await getEmailJob(root,context)).toMatchObject({ attempts:1, nextAttemptAt:now+120_000 })
    expect(await getEmailJob(duplicate,context)).toMatchObject({ attempts:0, nextAttemptAt:now+120_000 })
    expect(await getEmailJob(other,context)).toMatchObject({ attempts:1, delivery:'accepted' })
  })

  it('cleans expired recipient records in bounded idle batches and keeps live reservations', async () => {
    const { context, fixture } = await setup()
    await fixture.db.prepare(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<=60)
      INSERT INTO email_recipient_cooldowns(mailbox_key,job_id,expires_at) SELECT printf('%03d',n),'synthetic-owner',CASE WHEN n=1 THEN ? ELSE ? END FROM ids`)
      .bind(now+1,now).run()
    await dispatchEmailJobs(context,1)
    expect(await fixture.db.prepare('SELECT COUNT(*) AS n FROM email_recipient_cooldowns').first('n')).toBe(11)
    await dispatchEmailJobs(context,1)
    expect((await fixture.db.prepare('SELECT mailbox_key FROM email_recipient_cooldowns').all()).results).toEqual([{mailbox_key:'001'}])
  })

  it('leasesSendOncePerAttemptAndBoundsAutomaticRetries', async ({ annotate }) => {
    let sends = 0
    const { context, fixture, advance } = await setup({ async send() { sends++; throw new EmailSendFailure('RATE_LIMITED', 'retryable', 2) } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await Promise.all([dispatchEmailJobs(context, 10), dispatchEmailJobs(context, 10)])
    expect(sends).toBe(1)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'waiting', delivery: 'unsent', attempts: 1, nextAttemptAt: now + 2000 })
    await dispatchEmailJobs(context, 10)
    expect(sends).toBe(1)
    for (let i = 0; i < 4; i++) { advance(120_000); await dispatchEmailJobs(context, 10) }
    expect(sends).toBe(3)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'failed', attempts: 3, delivery: 'unsent' })
    await expect(retryEmailJob(jobId, context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    const attempts = (await fixture.db.prepare('SELECT attempt, delivery FROM email_attempts ORDER BY attempt').all()).results
    expect(attempts).toEqual([{ attempt: 1, delivery: 'unsent' }, { attempt: 2, delivery: 'unsent' }, { attempt: 3, delivery: 'unsent' }])
    expect((await fixture.db.prepare('SELECT * FROM transaction_guards').all()).results).toEqual([])
    await annotate(JSON.stringify({ concurrentLeaseWinners: 1, automaticAttempts: sends, attempts }), 'D1 observation')
  })

  it('acceptedIsNotDelivered', async () => {
    const { context, fixture, events } = await setup()
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    const retained = JSON.stringify((await fixture.db.prepare('SELECT * FROM email_jobs').all()).results)
    expect(retained).not.toContain(capability)
    expect(retained).not.toContain('synthetic@example.org')
    await dispatchEmailJobs(context, 1)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'complete', delivery: 'accepted', attempts: 1 })
    expect(JSON.stringify(events)).not.toContain(capability)
    expect(JSON.stringify(events)).not.toContain('synthetic@example.org')
    expect(JSON.stringify(events)).not.toContain('synthetic-accepted')
  })

  it('uncertainSuppressedPausedAndExpiredJobsStayHonest', async () => {
    let sends = 0
    const { context, advance } = await setup({ async send() { sends++; throw new Error(`Lost response ${capability} synthetic@example.org`) } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'uncertain', state: 'failed', attempts: 1 })
    await expect(retryEmailJob(jobId, context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    advance(120_000)
    await dispatchEmailJobs(context, 10)
    expect(sends).toBe(1)
    const expired = id()
    await enqueueServiceEmail({ ...message(), expiresAt: now }, expired, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(expired, context)).toMatchObject({ delivery: 'expired', state: 'failed', attempts: 0 })
    expect(sends).toBe(1)
    await expect(resendServiceEmail(expired, id(), context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('coalescesConcurrentEnqueueAndRejectsMismatchedRequests', async () => {
    const { context, fixture } = await setup()
    const jobId = id()
    const receipts = await Promise.all([enqueueServiceEmail(message(), jobId, context), enqueueServiceEmail({ ...message(), correlationId: 'another-request' }, jobId, context)])
    expect(receipts[0]).toEqual(receipts[1])
    expect((await fixture.db.prepare('SELECT id FROM email_jobs').all()).results).toHaveLength(1)
    await expect(enqueueServiceEmail({ ...message(), recipient: 'other@example.net' }, jobId, context)).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' })
  })

  it('coalescesOneExplicitResendWithoutErasingUncertaintyOrPermittingChains', async () => {
    const { context, fixture } = await setup({ async send() { throw new Error('Lost native response') } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs(context, 10)
    const receipts = await Promise.all([resendServiceEmail(jobId, id(), context), resendServiceEmail(jobId, id(), context)])
    expect(receipts[0].jobId).toBe(receipts[1].jobId)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'uncertain', attempts: 1 })
    await dispatchEmailJobs(context, 10)
    await expect(resendServiceEmail(receipts[0].jobId, id(), context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await fixture.db.prepare('SELECT id FROM email_jobs').all()).results).toHaveLength(2)
  })

  it('retriesOnlyKnownUnsentFailuresAndKeepsCumulativeHistory', async () => {
    const { context } = await setup({ async send() { throw new EmailSendFailure('SENDER_UNAVAILABLE', 'permanent') } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ attempts: 1, delivery: 'unsent', state: 'failed' })
    await retryEmailJob(jobId, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ attempts: 2, delivery: 'unsent', state: 'failed' })
  })

  it('stopsSuppressionAndNeverAutomaticallyRestartsIt', async () => {
    const { context } = await setup({ async send() { throw new EmailSendFailure('RECIPIENT_SUPPRESSED', 'suppressed') } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs(context, 10)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'failed', delivery: 'suppressed', attempts: 1 })
    await expect(retryEmailJob(jobId, context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(resendServiceEmail(jobId, id(), context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it.each(['paused', 'unknown-headroom', 'binding-unavailable'])('keeps %s waiting without spending an attempt', async boundary => {
    let sends = 0
    const { context } = await setup({ async send() { sends++; return { messageId: 'synthetic-accepted' } } })
    const blocked: ServiceContext = { ...context, env: { ...context.env, ...(boundary === 'paused' ? { EMAIL_SENDING_ACTIVE: 'false' } : boundary === 'unknown-headroom' ? { EMAIL_HEADROOM: 'unknown' } : {}) }, ...(boundary === 'binding-unavailable' ? { emailTransport: undefined } : {}) }
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, blocked)
    await dispatchEmailJobs(blocked, 10)
    expect(await getEmailJob(jobId, blocked)).toMatchObject({ state: 'waiting', delivery: 'paused', attempts: 0 })
    expect(sends).toBe(0)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'accepted', attempts: 1 })
  })

  it('drainsLaterSafetyWorkAndPendingPausesBehindAnOversizedPausedBacklog', async () => {
    let sends = 0
    const { context, fixture, advance } = await setup({ async send() { sends++; return { messageId: 'synthetic-accepted' } } })
    const paused: ServiceContext = { ...context, env: { ...context.env, EMAIL_HEADROOM: 'unknown' } }
    const older = Array.from({ length: 5 }, id)
    for (const jobId of older) await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs(paused, 2)
    advance(1)
    const inFlight = id(), expired = id(), invalidated = id(), laterPending = id()
    await enqueueServiceEmail(message(), inFlight, context)
    // Real D1 records the external-effect boundary before the process disappears
    await fixture.db.batch([
      fixture.db.prepare("UPDATE email_jobs SET state = 'running', attempts = 1, lease_token = 'lost-lease', lease_until = ? WHERE id = ?").bind(now + 60_000, inFlight),
      fixture.db.prepare("INSERT INTO email_attempts (job_id, attempt, lease_token, delivery, started_at) VALUES (?, 1, 'lost-lease', 'sending', ?)").bind(inFlight, now),
    ])
    await enqueueServiceEmail({ ...message(), expiresAt: now + 2 }, expired, context)
    await enqueueServiceEmail(message(), invalidated, context)
    await emailInvalidationStatement(fixture.db, invalidated).run()
    await enqueueServiceEmail(message(), laterPending, context)
    advance(120_000)
    await dispatchEmailJobs(paused, 2)
    // Safety transitions take the bounded batch before ordinary sender work
    expect(await fixture.db.prepare("SELECT COUNT(*) AS count FROM email_jobs WHERE state = 'failed'").first('count')).toBe(2)
    await dispatchEmailJobs(paused, 2)
    expect(await getEmailJob(inFlight, context)).toMatchObject({ state: 'failed', delivery: 'uncertain', attempts: 1 })
    expect(await getEmailJob(expired, context)).toMatchObject({ state: 'failed', delivery: 'expired', attempts: 0 })
    expect(await getEmailJob(invalidated, context)).toMatchObject({ state: 'failed', delivery: 'cancelled', attempts: 0 })
    for (let pass = 0; pass < 5; pass++) await dispatchEmailJobs(paused, 2)
    for (const jobId of [...older, laterPending]) expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'waiting', delivery: 'paused', attempts: 0 })
    expect(sends).toBe(0)
    expect(await fixture.db.prepare('SELECT delivery FROM email_attempts WHERE job_id = ?').bind(inFlight).first('delivery')).toBe('uncertain')
    const auditBefore = await fixture.db.prepare('SELECT COUNT(*) AS count FROM email_audit').first('count')
    await dispatchEmailJobs(paused, 2)
    expect(await fixture.db.prepare('SELECT COUNT(*) AS count FROM email_audit').first('count')).toBe(auditBefore)
  })

  it('rollsBackEnqueueAndClaimWhenDurableAuditFails', async () => {
    let sends = 0
    const { context, fixture } = await setup({ async send() { sends++; return { messageId: 'synthetic-accepted' } } })
    const jobId = id()
    await fixture.db.exec("CREATE TRIGGER fail_email_audit BEFORE INSERT ON email_audit BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;")
    await expect(enqueueServiceEmail(message(), jobId, context)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect((await fixture.db.prepare('SELECT * FROM email_jobs').all()).results).toEqual([])
    await fixture.db.exec('DROP TRIGGER fail_email_audit')
    await enqueueServiceEmail(message(), jobId, context)
    await fixture.db.exec("CREATE TRIGGER fail_email_audit BEFORE INSERT ON email_audit BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;")
    await expect(dispatchEmailJobs(context, 10)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(sends).toBe(0)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'queued', attempts: 0 })
    expect((await fixture.db.prepare('SELECT * FROM email_attempts').all()).results).toEqual([])
  })

  it('keepsAcceptedButUnpersistedResultUncertainAfterLeaseRecovery', async ({ annotate }) => {
    let sends = 0
    const { context, fixture, advance } = await setup({ async send() {
      sends++
      await fixture.db.exec("CREATE TRIGGER fail_email_result BEFORE UPDATE ON email_jobs WHEN NEW.delivery = 'accepted' BEGIN SELECT RAISE(ABORT, 'synthetic result failure'); END;")
      return { messageId: 'synthetic-accepted' }
    } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await expect(dispatchEmailJobs(context, 10)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'running', attempts: 1 })
    await fixture.db.exec('DROP TRIGGER fail_email_result')
    await emailInvalidationStatement(fixture.db, jobId).run()
    advance(3_600_000)
    await dispatchEmailJobs(context, 10)
    const status = await getEmailJob(jobId, context)
    expect(status).toMatchObject({ state: 'failed', delivery: 'uncertain', attempts: 1 })
    expect(sends).toBe(1)
    await annotate(JSON.stringify({ sends, status, attempts: (await fixture.db.prepare('SELECT delivery FROM email_attempts').all()).results }), 'D1 recovery observation')
  })

  it('rejectsMissingSeparateServiceSecretAndTamperedCiphertextWithoutSending', async () => {
    const { context, fixture } = await setup()
    await expect(enqueueServiceEmail(message(), id(), { ...context, env: { ...context.env, EMAIL_STATE_SECRET: undefined } })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(enqueueServiceEmail(message(), id(), { ...context, env: { ...context.env, SESSION_SECRET: context.env.EMAIL_STATE_SECRET } })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(enqueueServiceEmail(message(), id(), { ...context, env: { ...context.env, DUMMY_IDENTITY_SECRET: context.env.EMAIL_STATE_SECRET } })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await fixture.db.prepare("UPDATE email_jobs SET payload = 'corrupt' WHERE id = ?").bind(jobId).run()
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'failed', delivery: 'unsent', code: 'PAYLOAD_UNAVAILABLE' })
  })

  it('invalidatesKnownUnsentRootAndResendLineageAcrossRealD1Boundaries', async () => {
    let sends = 0
    const { context, fixture } = await setup({ async send() { sends++; return { messageId: 'synthetic-accepted' } } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await emailInvalidationStatement(fixture.db, jobId).run()
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'cancelled', attempts: 0 })
    expect(sends).toBe(0)
    const acceptedId = id()
    await enqueueServiceEmail(message(), acceptedId, context)
    await dispatchEmailJobs(context, 10)
    const resent = await resendServiceEmail(acceptedId, id(), context)
    await emailInvalidationStatement(fixture.db, acceptedId).run()
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(acceptedId, context)).toMatchObject({ delivery: 'accepted', attempts: 1 })
    expect(await getEmailJob(resent.jobId, context)).toMatchObject({ delivery: 'cancelled', attempts: 0 })
    await expect(retryEmailJob(resent.jobId, context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(sends).toBe(1)
  })

  it('checksEligibilityAgainBeforeSendStartAndPreservesAlreadyStartedAcceptance', async () => {
    let sends = 0
    const { context, fixture } = await setup({ async send() { sends++; await emailInvalidationStatement(fixture.db, startedId).run(); return { messageId: 'synthetic-accepted' } } })
    const cancelledId = id()
    await enqueueServiceEmail(message(), cancelledId, context)
    await fixture.db.exec("CREATE TRIGGER invalidate_after_lease AFTER INSERT ON email_attempts BEGIN UPDATE email_jobs SET eligible = 0 WHERE id = NEW.job_id; END;")
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(cancelledId, context)).toMatchObject({ delivery: 'cancelled', attempts: 1 })
    expect(sends).toBe(0)
    await fixture.db.exec('DROP TRIGGER invalidate_after_lease')
    const startedId = id()
    await enqueueServiceEmail({ ...message(), recipient: 'other@example.org' }, startedId, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(startedId, context)).toMatchObject({ delivery: 'accepted', attempts: 1 })
    expect(sends).toBe(1)
  })

  it('serializesConcurrentResendAndRootInvalidationWithoutAnEligibleEscapedChild', async () => {
    let sends = 0
    const { context, fixture } = await setup({ async send() { sends++; return { messageId: 'synthetic-accepted' } } })
    const root = id()
    await enqueueServiceEmail(message(), root, context)
    await dispatchEmailJobs(context, 10)
    const outcomes = await Promise.allSettled([resendServiceEmail(root, id(), context), emailInvalidationStatement(fixture.db, root).run()])
    expect(outcomes[1].status).toBe('fulfilled')
    await dispatchEmailJobs(context, 10)
    expect(sends).toBe(1)
    const children = (await fixture.db.prepare('SELECT delivery, eligible FROM email_jobs WHERE resend_of = ?').bind(root).all()).results
    expect(children.every(child => child.delivery === 'cancelled' && child.eligible === 0)).toBe(true)
    await expect(resendServiceEmail(root, id(), context)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('treatsExpiredUnstartedLeaseAsKnownUnsentAndNeverAsCancellation', async () => {
    let sends = 0
    const { context, advance } = await setup({ async send() { sends++; return { messageId: 'synthetic-accepted' } } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs({ ...context, checkpoint(stage) { if (stage === 'email.before-send') advance(120_000) } }, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'unsent', state: 'waiting', attempts: 1 })
    expect(sends).toBe(0)
  })

  it('rechecksObservedAttemptStageInsideLeaseRecoveryTransaction', async () => {
    const { context, fixture, advance } = await setup()
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    // An actual persisted lease simulates the process dying before send-start
    await fixture.db.batch([
      fixture.db.prepare("UPDATE email_jobs SET state = 'running', attempts = 1, lease_token = 'synthetic-lease', lease_until = ? WHERE id = ?").bind(now + 60_000, jobId),
      fixture.db.prepare("INSERT INTO email_attempts (job_id, attempt, lease_token, delivery, started_at) VALUES (?, 1, 'synthetic-lease', 'leased', ?)").bind(jobId, now),
    ])
    advance(120_000)
    let interleaved = false
    // Keep real D1 reads/writes; interleave a competing send-start after the
    // recovery snapshot so only the transaction's stage predicate can protect it
    const db = new Proxy(fixture.db, { get(target, key) {
      if (key !== 'prepare') { const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value }
      return (sql: string) => {
        const statement = target.prepare(sql)
        if (sql !== 'SELECT delivery FROM email_attempts WHERE job_id = ? AND attempt = ?') return statement
        return new Proxy(statement, { get(prepared, member) {
          if (member === 'bind') return (...bindings: unknown[]) => {
            const bound = prepared.bind(...bindings)
            return new Proxy(bound, { get(actual, field) {
              if (field === 'first') return async () => {
                const observed = await actual.first()
                if (!interleaved) { interleaved = true; await fixture.db.prepare("UPDATE email_attempts SET delivery = 'sending' WHERE job_id = ? AND attempt = 1").bind(jobId).run() }
                return observed
              }
              const value = Reflect.get(actual, field); return typeof value === 'function' ? value.bind(actual) : value
            } })
          }
          const value = Reflect.get(prepared, member); return typeof value === 'function' ? value.bind(prepared) : value
        } })
      }
    } })
    await dispatchEmailJobs({ ...context, env: { ...context.env, DB: db } }, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'running', attempts: 1 })
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'failed', delivery: 'uncertain', attempts: 1 })
  })

  it('doesNotEmitAcceptanceWhenAConcurrentLeaseRecoveryWins', async () => {
    const { context, events, advance } = await setup({ async send() {
      advance(120_000)
      await dispatchEmailJobs(context, 10)
      return { messageId: 'late-accepted' }
    } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'uncertain', state: 'failed' })
    expect(events).not.toContainEqual(expect.objectContaining({ stage: 'accepted' }))
  })

  it('pausesDeactivatedAccountsServiceAndRejectsMalformedTransportAcceptance', async () => {
    const { context } = await setup({ async send() { return { messageId: '' } } })
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    await dispatchEmailJobs({ ...context, env: { ...context.env, ACCOUNTS_ACTIVE: 'false' } }, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'waiting', delivery: 'paused', attempts: 0 })
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'failed', delivery: 'uncertain', attempts: 1 })
  })

  it('honorsCapturedHttpRetryAfterAndQuotaWithoutOutboundNetworkMessages', async () => {
    const fixture = await createServiceFixture({ now, emailResponses: [{ status: 429, retryAfter: '120' }, { status: 429, code: 'QUOTA_LIMITED', retryAfter: new Date(now + 3_600_000).toUTCString() }] })
    fixtures.push(fixture)
    const jobId = id()
    const post = (path: string, body: unknown) => fixture.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await post('/__accounts/email/enqueue', { jobId, message: message() })).status).toBe(200)
    await fixture.runJobs()
    expect(await (await post('/__accounts/email/status', { jobId })).json()).toMatchObject({ state: 'waiting', attempts: 1, nextAttemptAt: now + 120_000, code: 'RATE_LIMITED' })
    fixture.advance(119_999)
    await fixture.runJobs()
    expect(await fixture.emails()).toHaveLength(0)
    fixture.advance(1)
    await fixture.runJobs()
    expect(await (await post('/__accounts/email/status', { jobId })).json()).toMatchObject({ state: 'waiting', attempts: 2, nextAttemptAt: now + 3_600_000, code: 'QUOTA_LIMITED' })
    fixture.advance(3_480_000)
    await fixture.runJobs()
    // Capability expiry wins over a quota delay becoming due
    expect(await (await post('/__accounts/email/status', { jobId })).json()).toMatchObject({ delivery: 'expired', attempts: 2 })
    expect(await fixture.emails()).toHaveLength(0)
    expect(fixture.emailCaptureStats().outboundNetworkMessages).toBe(0)
  })

  it('erasesExpiredPayloadAndPrunesEmailAuditAtItsRetentionHorizon', async () => {
    const { context, fixture, advance } = await setup()
    const root = id()
    await enqueueServiceEmail(message(), root, context)
    await dispatchEmailJobs(context, 10)
    const child = await resendServiceEmail(root, id(), context)
    await dispatchEmailJobs(context, 10)
    advance(3_600_000)
    await dispatchEmailJobs(context, 10)
    expect((await fixture.db.prepare('SELECT payload FROM email_jobs').all()).results).toEqual([{ payload: null }, { payload: null }])
    expect((await fixture.db.prepare('SELECT * FROM email_audit').all()).results.length).toBeGreaterThan(0)
    advance(91 * 24 * 60 * 60 * 1000)
    await dispatchEmailJobs(context, 10)
    expect((await fixture.db.prepare('SELECT * FROM email_audit').all()).results).toEqual([])
    expect((await fixture.db.prepare('SELECT * FROM email_attempts').all()).results).toEqual([])
    expect((await fixture.db.prepare('SELECT id FROM email_jobs WHERE id IN (?, ?)').bind(root, child.jobId).all()).results).toEqual([])
  })

  it('preservesTheRootImplicitSecurityNoticeExpiryOnExplicitResend', async () => {
    const { context, advance } = await setup()
    const root = id()
    await enqueueServiceEmail(message('security-notice'), root, context)
    await dispatchEmailJobs(context, 10)
    advance(12 * 60 * 60 * 1000)
    const child = await resendServiceEmail(root, id(), context)
    advance(12 * 60 * 60 * 1000)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(child.jobId, context)).toMatchObject({ delivery: 'expired', attempts: 0 })
  })

  it('neverUsesAnotherLeaseGenerationLoadedAfterItsOwnClaim', async () => {
    const { context, fixture } = await setup()
    const jobId = id()
    await enqueueServiceEmail(message(), jobId, context)
    // A real SQL interleave replaces the owned generation before its reload
    // A failed decrypt must not settle this other generation's in-flight send
    await fixture.db.exec("CREATE TRIGGER replace_claimed_generation AFTER INSERT ON email_attempts WHEN NEW.attempt = 1 BEGIN UPDATE email_jobs SET attempts = 2, lease_token = 'competing-lease', payload = 'corrupt' WHERE id = NEW.job_id; INSERT INTO email_attempts (job_id, attempt, lease_token, delivery, started_at) VALUES (NEW.job_id, 2, 'competing-lease', 'sending', NEW.started_at); END;")
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ state: 'running', attempts: 2 })
    expect(await fixture.db.prepare('SELECT delivery FROM email_attempts WHERE job_id = ? AND attempt = 2').bind(jobId).first('delivery')).toBe('sending')
  })

  it('doesNotShortenRetryAfterWhenTheProviderDelayExceedsTheFallbackWindow', async () => {
    const day = 24 * 60 * 60 * 1000
    let sends = 0
    const { context, advance } = await setup({ async send() { sends++; throw new EmailSendFailure('RATE_LIMITED', 'retryable', 8 * 24 * 3600) } })
    const jobId = id()
    await enqueueServiceEmail({ ...message(), expiresAt: now + 10 * day }, jobId, context)
    await dispatchEmailJobs(context, 10)
    expect(await getEmailJob(jobId, context)).toMatchObject({ nextAttemptAt: now + 8 * day })
    advance(7 * day)
    await dispatchEmailJobs(context, 10)
    expect(sends).toBe(1)
  })

  it('atomicallyComposesAuthorityAndPreparedOutboxAndPreservesExactRetry', async () => {
    const { context, fixture } = await setup()
    await fixture.db.exec('CREATE TABLE email_authority_probe (job_id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)')
    const jobId = id()
    const execute = async () => {
      const prepared = await prepareServiceEmailEnqueue(message(), jobId, context)
      await runGuardedBatch(fixture.db, {
        sql: `SELECT (${prepared.guard.sql}) AND NOT EXISTS (SELECT 1 FROM email_authority_probe WHERE job_id = ? AND value != 'synthetic-authority')`,
        bindings: [...prepared.guard.bindings, jobId],
      }, [fixture.db.prepare('INSERT INTO email_authority_probe VALUES (?, ?) ON CONFLICT(job_id) DO NOTHING').bind(jobId, 'synthetic-authority'), ...prepared.statements])
    }
    await execute()
    await dispatchEmailJobs(context, 10)
    const before = (await fixture.db.batch(['email_jobs', 'email_attempts', 'email_audit', 'email_authority_probe'].map(table => fixture.db.prepare(`SELECT * FROM ${table} ORDER BY 1`)))).map(result => result.results)
    await execute()
    const after = (await fixture.db.batch(['email_jobs', 'email_attempts', 'email_audit', 'email_authority_probe'].map(table => fixture.db.prepare(`SELECT * FROM ${table} ORDER BY 1`)))).map(result => result.results)
    expect(after).toEqual(before)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'accepted', attempts: 1 })
    const mismatch = await prepareServiceEmailEnqueue({ ...message(), recipient: 'different@example.net' }, jobId, context)
    await expect(runGuardedBatch(fixture.db, mismatch.guard, mismatch.statements)).rejects.toThrow(/CHECK constraint failed/)
    expect(await getEmailJob(jobId, context)).toMatchObject({ delivery: 'accepted', attempts: 1 })
  })

  it.each(['authority', 'outbox', 'audit'])('rollsBackBothAuthorityAndPreparedOutboxWhen %s Fails', async boundary => {
    const { context, fixture } = await setup()
    await fixture.db.exec('CREATE TABLE email_authority_probe (job_id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)')
    const jobId = id()
    const prepared = await prepareServiceEmailEnqueue(message(), jobId, context)
    if (boundary !== 'authority') await fixture.db.exec(`CREATE TRIGGER fail_outbox_probe BEFORE INSERT ON ${boundary === 'outbox' ? 'email_jobs' : 'email_audit'} BEGIN SELECT RAISE(ABORT, 'synthetic outbox failure'); END;`)
    await expect(runGuardedBatch(fixture.db, prepared.guard, [fixture.db.prepare('INSERT INTO email_authority_probe VALUES (?, ?)').bind(jobId, boundary === 'authority' ? null : 'synthetic-authority'), ...prepared.statements])).rejects.toThrow()
    for (const table of ['email_jobs', 'email_audit', 'email_authority_probe', 'transaction_guards']) expect((await fixture.db.prepare(`SELECT * FROM ${table}`).all()).results).toEqual([])
  })

  it('keepsProductionEmailCaptureUnavailableWithoutDisablingExistingAccountService', async () => {
    // The production Worker uses wall time; its shared admission ledger rejects stale UTC windows
    const fixture = await createServiceFixture({ now: Date.now(), runtimeProbes: true })
    fixtures.push(fixture)
    expect(await (await fixture.request('/api/v1/service')).json()).toMatchObject({ accountsAvailable: true, signupAvailable: true })
    expect(await (await fixture.request('/__accounts/production/service')).json()).toMatchObject({ accountsAvailable: true, signupAvailable: false })
    expect((await fixture.request('/__accounts/production/email', { method: 'POST' })).status).toBe(404)
    expect(fixture.emailCaptureStats().outboundNetworkMessages).toBe(0)
  })

  it('rejectsRecipientsOutsideTheExactCaptureAllowlist', async () => {
    const fixture = await createServiceFixture({ now })
    fixtures.push(fixture)
    const jobId = id()
    const response = await fixture.request('/__accounts/email/enqueue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId, message: { ...message(), recipient: 'synthetic@' + ['sub', 'example', 'org'].join('.') } }) })
    expect(response.status).toBe(200)
    await fixture.runJobs()
    const status = await fixture.request('/__accounts/email/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId }) })
    expect(await status.json()).toMatchObject({ state: 'failed', delivery: 'unsent', code: 'RECIPIENT_NOT_ALLOWED' })
    expect(await fixture.emails()).toHaveLength(0)
    expect(fixture.emailCaptureStats().outboundNetworkMessages).toBe(0)
  })

  it('capturesEveryFixedKindLocallyAndDoesNotConsumeLinksOnGet', async () => {
    const fixture = await createServiceFixture({ now, runtimeProbes: true })
    fixtures.push(fixture)
    for (const kind of ['verify-account', 'verify-email', 'security-notice', 'admin-invite'] as const) {
      const response = await fixture.request('/__accounts/email/enqueue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: id(), message: message(kind) }) })
      expect(response.status).toBe(200)
      await fixture.runJobs()
      fixture.advance(60_000)
    }
    const emails = await fixture.emails()
    expect(fixture.emailCaptureStats().outboundNetworkMessages).toBe(0)
    expect(emails.map(email => email.kind).sort()).toEqual(['admin-invite', 'security-notice', 'verify-account', 'verify-email'])
    const account = renderServiceEmail(message(), 'http://127.0.0.1')
    const email = renderServiceEmail(message('verify-email'), 'http://127.0.0.1')
    const invite = renderServiceEmail(message('admin-invite'), 'http://127.0.0.1')
    expect(account.text).toContain(`http://127.0.0.1/#/account/verify/${capability}`)
    expect(email.text).toContain(`http://127.0.0.1/#/account/confirm-email/${capability}`)
    expect(invite.text).toContain(`http://127.0.0.1/admin/accept-invitation/#${capability}`)
    await fixture.request(`/#/account/verify/${capability}`)
    expect(await fixture.emails()).toHaveLength(4)
    expect((await fixture.db.prepare('SELECT delivery FROM email_jobs').all()).results.every(row => row.delivery === 'accepted')).toBe(true)
    const events = JSON.stringify(await fixture.events())
    expect(events).not.toContain(capability)
    expect(events).not.toContain('synthetic@example.org')
    expect((await fixture.request('/__accounts/production/email', { method: 'POST' })).status).toBe(404)
  })
})

describe('pinned structured native binding boundary', () => {
  it('rejectsInvalidConfiguredSenderBeforeCallingNativeBinding', async () => {
    let called = false
    const transport = nativeEmailTransport({ async send() { called = true; return { messageId: 'synthetic' } } }, 'sender@example.com\r\nBcc: other@example.org', 'https://example.org')
    await expect(transport.send(message())).rejects.toMatchObject({ code: 'SENDER_UNAVAILABLE', disposition: 'permanent' })
    expect(called).toBe(false)
  })

  it('usesFixedSenderTemplateAndOnlyTreatsMessageIdAsAcceptance', async () => {
    const payloads: unknown[] = []
    const transport = nativeEmailTransport({ async send(payload) { payloads.push(payload); return { messageId: 'native-accepted' } } }, 'sender@example.com', 'https://example.org')
    expect(await transport.send(message())).toEqual({ messageId: 'native-accepted' })
    expect(payloads).toEqual([{ from: 'sender@example.com', to: 'synthetic@example.org', subject: 'Verify your Crystal Kit account', text: expect.stringContaining(`https://example.org/#/account/verify/${capability}`) }])
  })

  it.each([
    ['E_RECIPIENT_SUPPRESSED', 'suppressed', 'RECIPIENT_SUPPRESSED'],
    ['E_RATE_LIMIT_EXCEEDED', 'retryable', 'RATE_LIMITED'],
    ['E_DAILY_LIMIT_EXCEEDED', 'retryable', 'QUOTA_LIMITED'],
    ['E_SENDER_NOT_VERIFIED', 'permanent', 'SENDER_UNAVAILABLE'],
    ['E_RECIPIENT_NOT_ALLOWED', 'permanent', 'RECIPIENT_NOT_ALLOWED'],
    ['E_INTERNAL_SERVER_ERROR', 'uncertain', 'TRANSPORT_UNCERTAIN'],
  ])('classifies %s without retaining raw provider errors', async (code, disposition, safeCode) => {
    const transport = nativeEmailTransport({ async send() { throw Object.assign(new Error(`synthetic@example.org ${capability}`), { code }) } }, 'sender@example.com', 'https://example.org')
    try { await transport.send(message()); expect.unreachable() } catch (error) {
      expect(error).toMatchObject({ disposition, code: safeCode })
      expect(String(error)).not.toContain(capability)
    }
  })
})
