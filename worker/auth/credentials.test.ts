import { afterEach, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { accountMetadata, clearPendingCredentialChanges, resumeCredentialChange, changePassword, changeUsername, reauthenticateAccount, loginAccount, loginWithRecovery, registerAccount, replaceRecoveryCode } from '../../src/account/auth-client'
import * as opaque from '../../src/account/crypto/opaque'
import { deriveWrappingKey, wrapSecret } from '../../src/account/crypto/envelopes'
import { credentialIdForRole } from '../../src/account/protocol'
import { parseRecoveryCode, recoveryCredentialSecret } from '../../src/account/recovery'
import { createServiceFixture, mailAdmissionMigrations, type ServiceFixture } from '../testing/service-fixture'
import { customer, post as postService } from '../sync/testing'
import { keyedHash } from './identity'

const fixtures: ServiceFixture[] = []
const password = 'original synthetic password'
const replacement = 'replacement synthetic password'
const email = 'person@example.org'
const id = () => randomBytes(16).toString('base64url')
afterEach(async () => { clearPendingCredentialChanges(); vi.unstubAllGlobals(); await Promise.all(fixtures.splice(0).map(f => f.dispose())) })
async function fixture(production = false, migrationThrough?: string) {
  const f = await createServiceFixture({ now: production ? Date.now() : 1_800_000_000_000, runtimeProbes: production, migrationThrough, additionalMigrations: mailAdmissionMigrations }); fixtures.push(f)
  let cookie = ''
  let useProduction = false
  const bodies: string[] = []
  const transport = async (path: string | URL | Request, init?: RequestInit) => {
    bodies.push(init?.body as string ?? '')
    const headers = new Headers(init?.headers); headers.set('origin', 'http://127.0.0.1'); if (cookie) headers.set('cookie', cookie)
    const route = useProduction ? String(path).replace('/api/v1/auth/', '/__accounts/production/auth/').replace('/api/v1/account/', '/__accounts/production/account/').replace(/^\/api\/v1\/account$/, '/__accounts/production/identity') : String(path)
    const response = await f.request(route, { ...init, headers })
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0]
    return response
  }
  vi.stubGlobal('fetch', transport)
  await registerAccount({ email, username: 'person', password, remember: false })
  await f.runJobs()
  expect((await transport('/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability: (await f.emails())[0].capability }) })).status).toBe(200)
  // Captured mail activates the fixture account; the real production entry has no native mail binding
  useProduction = production
  const unlocked = await loginAccount({ email, password, remember: false })
  const post = (path: string, input: object, session = unlocked) => transport(`/api/v1/account/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrf }, body: JSON.stringify(input) })
  return { f, unlocked, post, transport, bodies }
}
async function prepared(h: Awaited<ReturnType<typeof fixture>>, role: 'password' | 'recovery' = 'password', transactionId = id()) {
  const start = await opaque.startRegistration(replacement)
  const response = await h.post('credentials/start', { transactionId, role, registrationRequest: start.request })
  expect(response.status).toBe(200)
  const s = await response.json() as { credentialId: string; registrationResponse: string }
  const registered = await opaque.finishRegistration(start.state, s.registrationResponse, replacement, s.credentialId)
  return { transactionId, role, expectedCredentialRevision: 1, registrationRecord: registered.record, accountEnvelope: await wrapSecret(h.unlocked.key, await deriveWrappingKey(registered.exportKey, h.unlocked.accountId, 'password'), [1, h.unlocked.accountId]) }
}
it('interruptedCredentialChangePreservesOldAccess', async () => {
  const h = await fixture(), before = h.unlocked
  const input = await prepared(h)
  await h.f.db.exec("CREATE TRIGGER reject_credential BEFORE UPDATE ON credentials BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END")
  expect((await h.post('credentials/commit', input)).status).toBe(503)
  expect(await h.f.db.prepare('SELECT COUNT(*) FROM auth_transactions WHERE id = ?').bind(input.transactionId).first('COUNT(*)')).toBe(0)
  const after = await loginAccount({ email, password, remember: false })
  expect(after.key).toEqual(before.key)
  expect(await h.f.db.prepare('SELECT revision FROM credentials').first('revision')).toBe(1)
})
it('lostResponseReconcilesExactlyOneCredentialCommit', async () => {
  const h = await fixture(), transactionId = id()
  const ciphertext = randomBytes(128)
  await h.f.objects.put('synthetic-encrypted-body', ciphertext)
  const beforeObjects = await h.f.objects.list()
  let dropped = false
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const response = await h.transport(path, init)
    if (path.endsWith('credentials/commit') && !dropped) { dropped = true; expect(response.status).toBe(200); throw new TypeError('Synthetic lost response') }
    return response
  })
  await changePassword(h.unlocked, replacement, transactionId)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM auth_transactions WHERE id = ?').bind(transactionId).first('n')).toBe(1)
  expect(await h.f.db.prepare('SELECT revision FROM credentials').first('revision')).toBe(2)
  expect((await loginAccount({ email, password: replacement, remember: false })).key).toEqual(h.unlocked.key)
  expect(h.bodies.filter(body => body.includes('uploadId'))).toHaveLength(0)
  expect((await h.f.objects.list()).objects).toEqual(beforeObjects.objects)
  expect(new Uint8Array(await (await h.f.objects.get('synthetic-encrypted-body'))!.arrayBuffer())).toEqual(new Uint8Array(ciphertext))
})
it('recoveryAuthenticatesAndDecryptsBeforeReplacement', async () => {
  const h = await fixture()
  const code = await replaceRecoveryCode(h.unlocked, id())
  const recovered = await loginWithRecovery(email, code, false)
  expect(recovered.key).toEqual(h.unlocked.key)
  await changePassword(recovered, replacement, id())
  const newCode = await replaceRecoveryCode(recovered, id())
  await expect(loginWithRecovery(email, code, false)).rejects.toThrow('AUTH_FAILED')
  expect((await loginWithRecovery(email, newCode, false)).key).toEqual(h.unlocked.key)
  const rawSecret = recoveryCredentialSecret(await parseRecoveryCode(code))
  const dump = JSON.stringify(await h.f.db.prepare('SELECT * FROM credentials').all())
  const events = JSON.stringify(await h.f.events())
  for (const secret of [code, rawSecret, password, replacement, Buffer.from(h.unlocked.key).toString('base64url')]) {
    expect(JSON.stringify(h.bodies)).not.toContain(secret)
    expect(events).not.toContain(secret)
    expect(dump).not.toContain(secret)
  }
})
it('emailChangeKeepsAccountIdentity', async () => {
  const h = await fixture(), transactionId = id()
  const before = await h.f.db.prepare('SELECT credential_id FROM credentials').first('credential_id')
  expect((await h.post('email/start', { transactionId, expectedRevision: 1, email: 'changed@example.net' })).status).toBe(200)
  await h.f.runJobs()
  const capability = (await h.f.emails()).find(message => message.kind === 'verify-email')!.capability
  await h.f.db.exec("CREATE TRIGGER reject_notice BEFORE INSERT ON email_jobs BEGIN SELECT RAISE(ABORT, 'synthetic notice interruption'); END")
  expect((await h.post('email/confirm', { capability })).status).toBe(503)
  expect(await h.f.db.prepare('SELECT delivery_email FROM accounts').first('delivery_email')).toBe(email)
  expect(await h.f.db.prepare('SELECT consumed_at FROM pending_email_changes').first('consumed_at')).toBeNull()
  expect(await h.f.db.prepare('SELECT eligible FROM email_jobs WHERE id = (SELECT root_job_id FROM pending_email_changes)').first('eligible')).toBe(1)
  await h.f.db.exec('DROP TRIGGER reject_notice')
  expect((await h.post('email/confirm', { capability })).status).toBe(200)
  expect(await (await h.post('email/start', { transactionId, expectedRevision: 1, email: 'changed@example.net' })).json()).toEqual({ pending: true })
  await h.f.runJobs()
  expect((await h.f.emails()).map(mail => [mail.kind, mail.recipient])).toEqual([
    ['verify-account', email], ['verify-email', 'changed@example.net'], ['security-notice', email],
  ])
  expect(await h.f.db.prepare('SELECT credential_id FROM credentials').first('credential_id')).toBe(before)
  expect((await loginAccount({ email: 'changed@example.net', password, remember: false })).key).toEqual(h.unlocked.key)
})
it('reserves the same Gmail mailbox across competing customer email changes and a pending signup', async () => {
  const h = await fixture(), peer = await customer(h.f, 'peer')
  const change = (email: string) => ({ transactionId: id(), expectedRevision: 1, email })
  const { request } = await opaque.startRegistration(password)
  const signup = (email: string, username: string) => postService(h.f, 'auth/signup/start', { email, username, registrationRequest: request })
  const synthetic = randomBytes(16).toString('hex')
  const results = await Promise.all([
    h.post('email/start', change(`new.synthetic${synthetic}@gmail.com`)),
    postService(h.f, 'account/email/start', change(`newsynthetic${synthetic}@googlemail.com`), peer.headers),
  ])
  expect(results.map(response => response.status).sort()).toEqual([200, 409])
  expect((await signup(`n.ewsynthetic${synthetic}@gmail.com`, 'third')).status).toBe(400)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM pending_email_changes').first('n')).toBe(1)
  h.f.advance(60_000)
  const loser = results[0].status === 200 ? (input: object) => postService(h.f, 'account/email/start', input, peer.headers) : (input: object) => h.post('email/start', input)
  const second = `secondsynthetic${synthetic}@googlemail.com`
  const race = await Promise.all([signup(`second.synthetic${synthetic}@gmail.com`, 'another'), loser(change(second))])
  expect(race.filter(response => response.status === 200)).toHaveLength(1)
  expect(race.map(response => response.status)).toEqual(race[0].status === 200 ? [200, 409] : [400, 200])
  const reservations = await h.f.db.prepare(`SELECT (SELECT COUNT(*) FROM pending_registrations WHERE username='another')
    + (SELECT COUNT(*) FROM pending_email_changes WHERE normalized_email=?) AS n`).bind(second).first('n')
  expect(reservations).toBe(1)
  h.f.advance(30 * 60 * 1000)
  expect((await signup(`n.ewsynthetic${synthetic}@gmail.com`, 'released')).status).toBe(200)
})

it('rejects new and pending prohibited email changes while retaining legacy command receipts and the old login', async () => {
  const h = await fixture()
  const blocked = { transactionId: id(), expectedRevision: 1, email: 'changed+tag@example.org' }
  expect(await (await h.post('email/start', blocked)).json()).toMatchObject({ error: { code: 'EMAIL_NOT_ALLOWED' } })
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM pending_email_changes').first('n')).toBe(0)
  const command = { ...blocked, email: 'changed@example.org' }
  expect((await h.post('email/start', command)).status).toBe(200)
  await h.f.runJobs()
  const capability = (await h.f.emails()).at(-1)!.capability!
  // Seed a change accepted under the prior mailbox policy, including its original exact command digest
  const hash = await keyedHash(h.f.env.CAPABILITY_SECRET, 'account-command', JSON.stringify(blocked))
  await h.f.db.batch([
    h.f.db.prepare('UPDATE pending_email_changes SET normalized_email=?,delivery_email=? WHERE transaction_id=?').bind(blocked.email, blocked.email, blocked.transactionId),
    h.f.db.prepare('UPDATE auth_transactions SET request_digest=? WHERE id=?').bind(hash, blocked.transactionId),
  ])
  expect(await (await h.post('email/start', blocked)).json()).toEqual({ pending: true })
  expect(await (await h.post('email/confirm', { capability })).json()).toMatchObject({ error: { code: 'EMAIL_NOT_ALLOWED' } })
  expect(await h.f.db.prepare('SELECT consumed_at FROM pending_email_changes').first('consumed_at')).toBeNull()
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM account_security_notices').first('n')).toBe(0)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM email_jobs').first('n')).toBe(2)
  // A historical claim to an allowed provider can still conflict with a different verified inbox owner
  const suffix = randomBytes(16).toString('hex'), proposed = `new.synthetic${suffix}@gmail.com`, other = `newsynthetic${suffix}@googlemail.com`
  await h.f.db.batch([
    h.f.db.prepare('UPDATE pending_email_changes SET normalized_email=?,delivery_email=? WHERE transaction_id=?').bind(proposed, proposed, blocked.transactionId),
    h.f.db.prepare("INSERT INTO accounts(id,normalized_email,delivery_email,username,verified_at,capacity_bytes,created_at) VALUES (?,?,?,'other',1,1000000,1)").bind(id(), other, other),
  ])
  expect((await h.post('email/confirm', { capability })).status).toBe(409)
  expect(await h.f.db.prepare('SELECT consumed_at FROM pending_email_changes').first('consumed_at')).toBeNull()
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM email_jobs').first('n')).toBe(2)
  expect((await loginAccount({ email, password, remember: false })).accountId).toBe(h.unlocked.accountId)
})
it('lets a legacy tagged mailbox sign in, recover, and move to an admitted address with a security notice', async () => {
  const h = await fixture()
  const recovery = await replaceRecoveryCode(h.unlocked, id())
  const legacy = 'synthetic+old@example.org'
  await h.f.db.prepare('UPDATE accounts SET normalized_email=?,delivery_email=? WHERE id=?').bind(legacy, legacy, h.unlocked.accountId).run()
  expect((await loginAccount({ email: legacy, password, remember: false })).key).toEqual(h.unlocked.key)
  const signed = await loginWithRecovery(legacy, recovery, false)
  expect(signed.key).toEqual(h.unlocked.key)
  const current = await accountMetadata(signed)
  const proposed = 'replacement@example.org'
  expect((await h.post('email/start', { transactionId: id(), expectedRevision: current.revision, email: proposed }, signed)).status).toBe(200)
  await h.f.runJobs()
  const capability = (await h.f.emails()).at(-1)!.capability!
  expect((await h.post('email/confirm', { capability }, signed)).status).toBe(200)
  expect((await accountMetadata(signed)).email).toBe(proposed)
  await h.f.runJobs()
  expect((await h.f.emails()).at(-1)).toMatchObject({ kind: 'security-notice', recipient: legacy })
})
it('rejectsMissingEnvelopeStaleRevisionAndChangedTransactionInput', async () => {
  const h = await fixture(), input = await prepared(h)
  const { accountEnvelope: _envelope, ...missing } = input
  expect((await h.post('credentials/commit', missing)).status).toBe(400)
  expect((await h.post('credentials/commit', { ...input, password })).status).toBe(400)
  expect((await h.post('credentials/commit', { ...input, expectedCredentialRevision: 0 })).status).toBe(409)
  expect((await h.post('credentials/commit', input)).status).toBe(200)
  expect((await h.post('credentials/commit', input)).status).toBe(200)
  expect((await h.post('credentials/commit', { ...input, expectedCredentialRevision: 2 })).status).toBe(409)
})
it('credentialCommitRequiresLiveRecentAuthorityInsideBatch', async () => {
  const h = await fixture(), input = await prepared(h)
  h.f.advance(10 * 60 * 1000)
  expect((await h.post('credentials/commit', input)).status).toBe(401)
  expect(await h.f.db.prepare('SELECT revision FROM credentials').first('revision')).toBe(1)
})
it('rejectsWrongRecoveryEnvelopeAfterSuccessfulProtocolAuthentication', async () => {
  const h = await fixture()
  const code = await replaceRecoveryCode(h.unlocked, id())
  const wrong = await wrapSecret(new Uint8Array(32), new Uint8Array(32), [1, h.unlocked.accountId])
  await h.f.db.prepare("UPDATE credentials SET account_envelope = ? WHERE role = 'recovery'").bind(JSON.stringify(wrong)).run()
  await expect(loginWithRecovery(email, code, false)).rejects.toThrow('INTEGRITY_FAILED')
  expect(await h.f.db.prepare("SELECT credential_id FROM credentials WHERE role = 'recovery'").first('credential_id')).toBe(credentialIdForRole(h.unlocked.accountId, 'recovery'))
})

it('reauthenticatesSameSessionWithoutExtendingAbsoluteExpiry', async () => {
  const h = await fixture()
  const before = await accountMetadata(h.unlocked)
  expect(before.credentials).toEqual({ passwordRevision: 1, recoveryRevision: null })
  h.f.advance(10 * 60 * 1000)
  const receipt = await reauthenticateAccount(h.unlocked, { role: 'password', secret: password })
  expect(receipt.authenticatedAt).toBe(h.unlocked.authenticatedAt + 10 * 60 * 1000)
  const after = await accountMetadata(h.unlocked)
  expect(after.sessionId).toBe(before.sessionId)
  expect(after.absoluteExpiresAt).toBe(before.absoluteExpiresAt)
  await changePassword(h.unlocked, replacement, id())
})
it('revokesOtherSessionsOnlyOnSuccessfulActivationAndRejectsStalePreparedChanges', async () => {
  const h = await fixture(), first = await prepared(h), second = await prepared(h)
  await h.f.db.prepare("INSERT INTO customer_sessions (id, token_hash, account_id, device_id, authenticated_at, idle_expires_at, absolute_expires_at, remembered) SELECT ?, ?, account_id, device_id, authenticated_at, idle_expires_at, absolute_expires_at, remembered FROM customer_sessions WHERE id = ?").bind(id(), randomBytes(32).toString('base64url'), h.unlocked.sessionId).run()
  h.f.failNext('auth.credentials.before-batch')
  expect((await h.post('credentials/commit', first)).status).toBe(503)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM customer_sessions WHERE revoked_at IS NULL').first('n')).toBe(2)
  expect((await h.post('credentials/commit', first)).status).toBe(200)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM customer_sessions WHERE revoked_at IS NULL').first('n')).toBe(1)
  expect((await h.post('credentials/commit', second)).status).toBe(409)
  expect((await accountMetadata(h.unlocked)).credentials.passwordRevision).toBe(2)
})
it('usernameChangesRespectRevisionUniquenessAndModeration', async () => {
  const h = await fixture()
  await expect(changeUsername(h.unlocked, 'admin', id(), 1)).rejects.toThrow('INVALID_REQUEST')
  const transactionId = id()
  expect((await changeUsername(h.unlocked, 'person_2', transactionId, 1)).revision).toBe(2)
  expect((await changeUsername(h.unlocked, 'person_2', transactionId, 1)).revision).toBe(2)
  await expect(changeUsername(h.unlocked, 'person_3', id(), 1)).rejects.toThrow('HEAD_CONFLICT')
  await h.f.db.prepare("UPDATE accounts SET access = 'read-only'").run()
  await expect(changeUsername(h.unlocked, 'person_3', id(), 2)).rejects.toThrow('HEAD_CONFLICT')
})
it('keeps accepted receipts and signed-in reads available when the next account allocation cannot fit', async () => {
  const h = await fixture(), transactionId = id()
  const receipt = await changeUsername(h.unlocked, 'person_2', transactionId, 1)
  await h.f.db.batch([
    h.f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000000 WHERE id='service'"),
    h.f.db.prepare("UPDATE quota_counters SET payload_bytes=750000-reserved_metadata-metadata_bytes WHERE scope='global'"),
  ])
  expect(await changeUsername(h.unlocked, 'person_2', transactionId, 1)).toEqual(receipt)
  expect(await (await h.transport('/api/v1/account/transactions/' + transactionId)).json()).toEqual(receipt)
  await expect(changeUsername(h.unlocked, 'person_2', id(), 2)).rejects.toThrow('QUOTA_EXCEEDED')
  expect((await h.post('email/start', { transactionId: id(), expectedRevision: 2, email: 'changed@example.org' })).status).toBe(413)
  await expect(loginAccount({ email, password, remember: false })).rejects.toThrow('QUOTA_EXCEEDED')
  expect((await h.transport('/api/v1/account')).status).toBe(200)
  const renew = (csrf: string) => h.transport('/api/v1/auth/renew', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: '{}' })
  let csrf = h.unlocked.csrf
  for (let attempt = 0; attempt < 3; attempt++) {
    const rotated = await renew(csrf)
    expect(rotated.status).toBe(200)
    csrf = (await rotated.json() as { csrf: string }).csrf
  }
  const contested = await Promise.all([renew(csrf), renew(csrf)])
  expect(contested.map(response => response.status).sort()).toEqual([200,401])
  expect(await h.f.db.prepare("SELECT COUNT(*) n FROM auth_transactions WHERE kind='username'").first('n')).toBe(1)
  expect(await h.f.db.prepare('SELECT COUNT(*) n FROM pending_email_changes').first('n')).toBe(0)
  expect(await h.f.db.prepare('SELECT COUNT(*) n FROM devices').first('n')).toBe(1)
  expect(await h.f.db.prepare('SELECT COUNT(*) n FROM customer_sessions').first('n')).toBe(1)
})
it('keeps a prepared credential and the working password when a new immutable receipt would exceed capacity', async () => {
  const h = await fixture(), command = await prepared(h)
  const request = h.bodies.filter(Boolean).map(value => JSON.parse(value) as { registrationRequest?: string; transactionId?: string })
    .find(value => value.registrationRequest && value.transactionId === command.transactionId)
  if (!request) throw new Error('Expected a credential registration request')
  const billed = await h.f.db.prepare('SELECT accounted_bytes FROM quota_counters WHERE scope=?').bind(h.unlocked.accountId).first<number>('accounted_bytes')
  await h.f.db.prepare('UPDATE accounts SET capacity_bytes=? WHERE id=?').bind(billed,h.unlocked.accountId).run()
  expect((await h.post('credentials/start', request)).status).toBe(200)
  expect((await h.post('credentials/commit', command)).status).toBe(413)
  expect(await h.f.db.prepare("SELECT revision FROM credentials WHERE role='password'").first('revision')).toBe(1)
  expect(await h.f.db.prepare('SELECT COUNT(*) n FROM auth_transactions WHERE id=?').bind(command.transactionId).first('n')).toBe(0)
  expect(await h.f.db.prepare('SELECT COUNT(*) n FROM credential_registrations WHERE transaction_id=?').bind(command.transactionId).first('n')).toBe(1)
  await reauthenticateAccount(h.unlocked, { role: 'password', secret: password })
  await h.f.db.prepare('UPDATE accounts SET capacity_bytes=? WHERE id=?').bind(billed!+10000,h.unlocked.accountId).run()
  expect((await h.post('credentials/commit', command)).status).toBe(200)
  expect((await h.post('credentials/commit', command)).status).toBe(200)
})
it('backfills retained auth liabilities once on a closed pre-accounting database and preserves the original receipts', async () => {
  const h = await fixture(false, '0022-starter-storage.sql'), transactionId = id()
  const receipt = await changeUsername(h.unlocked, 'person_2', transactionId, 1)
  await prepared(h)
  expect((await h.post('email/start', { transactionId: id(), expectedRevision: 2, email: 'changed@example.org' })).status).toBe(200)
  const { db } = h.f
  const metadata = (owner: string) => db.prepare('SELECT metadata_bytes FROM quota_counters WHERE scope=?').bind(owner).first<number>('metadata_bytes')
  const beforeGlobal = await metadata('global'), beforeAccount = await metadata(h.unlocked.accountId) ?? 0
  await db.prepare("UPDATE recovery_control SET state='closed' WHERE id=1").run()
  const { readFile } = await import('node:fs/promises'), { unstable_splitSqlQuery } = await import('wrangler')
  const migration = await readFile('worker/migrations/0023-auth-storage.sql', 'utf8')
  await db.batch(unstable_splitSqlQuery(migration).map(sql => db.prepare(sql)))
  expect(await db.prepare('SELECT state FROM recovery_control WHERE id=1').first('state')).toBe('closed')
  await expect(db.prepare("UPDATE quota_counters SET payload_bytes=1 WHERE scope='global'").run()).rejects.toThrow('service_closed')
  await expect(db.prepare("INSERT INTO quota_counters(scope) VALUES ('closed-stage')").run()).rejects.toThrow('service_closed')
  let authBytes = 0
  for (const table of ['auth_transactions','customer_sessions','credential_registrations','pending_email_changes']) {
    authBytes += await db.prepare(`SELECT SUM(auth_charge_bytes) bytes FROM ${table}`).first<number>('bytes') ?? 0
  }
  const pendingSignupBytes = await db.prepare("SELECT auth_charge_bytes FROM auth_transactions WHERE kind='signup'").first<number>('auth_charge_bytes')
  const deviceBytes = await db.prepare('SELECT length(CAST(json_array(id,account_id,created_at,revoked_at) AS BLOB)) bytes FROM devices').first<number>('bytes')
  expect(await metadata('global')).toBe(beforeGlobal! + authBytes)
  expect(await metadata(h.unlocked.accountId)).toBe(beforeAccount + authBytes - pendingSignupBytes! + deviceBytes!)
  expect(await db.prepare('SELECT used_bytes FROM starter_storage_usage').first('used_bytes')).toBe(await metadata(h.unlocked.accountId))
  await db.prepare("UPDATE recovery_control SET state='open' WHERE id=1").run()
  expect(await changeUsername(h.unlocked, 'person_2', transactionId, 1)).toEqual(receipt)
  expect((await h.transport('/api/v1/account')).status).toBe(200)
})
it('refuses a growing email confirmation without consuming its proof or switching the account address', async () => {
  const h = await fixture(), transactionId = id()
  const input = { transactionId, expectedRevision: 1, email: 'changed@example.org' }
  expect((await h.post('email/start', input)).status).toBe(200)
  await h.f.runJobs()
  const capability = (await h.f.emails()).at(-1)!.capability!
  await h.f.db.batch([
    h.f.db.prepare("UPDATE service_settings SET project_capacity_bytes=1000000 WHERE id='service'"),
    h.f.db.prepare("UPDATE quota_counters SET payload_bytes=750000-reserved_metadata-metadata_bytes WHERE scope='global'"),
  ])
  expect((await h.post('email/confirm', { capability })).status).toBe(413)
  expect(await h.f.db.prepare('SELECT consumed_at FROM pending_email_changes').first('consumed_at')).toBeNull()
  expect(await h.f.db.prepare('SELECT normalized_email FROM accounts').first('normalized_email')).toBe(email)
  expect(await h.f.db.prepare('SELECT COUNT(*) n FROM account_security_notices').first('n')).toBe(0)
  await h.f.db.prepare("UPDATE quota_counters SET payload_bytes=0 WHERE scope='global'").run()
  expect((await h.post('email/confirm', { capability })).status).toBe(200)
})
it('emailEnqueueRollsBackAuthorityAndInvalidatesReplacedAndConsumedLineages', async () => {
  const h = await fixture(), transactionId = id()
  await h.f.db.exec("CREATE TRIGGER reject_email BEFORE INSERT ON email_jobs BEGIN SELECT RAISE(ABORT, 'synthetic email interruption'); END")
  const input = { transactionId, expectedRevision: 1, email: 'changed@example.net' }
  expect((await h.post('email/start', input)).status).toBe(503)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM pending_email_changes').first('n')).toBe(0)
  expect(await h.f.db.prepare('SELECT revision FROM accounts').first('revision')).toBe(1)
  await h.f.db.exec('DROP TRIGGER reject_email')
  h.f.advance(60_000)
  expect((await h.post('email/start', input)).status).toBe(200)
  expect((await h.post('email/start', input)).status).toBe(200)
  expect((await h.post('email/start', { ...input, email: 'different@example.net' })).status).toBe(409)
  const root = await h.f.db.prepare('SELECT root_job_id FROM pending_email_changes').first<string>('root_job_id')
  await h.f.runJobs()
  const oldCapability = (await h.f.emails()).find(message => message.kind === 'verify-email')!.capability
  const resend = await h.f.request('/__accounts/email/resend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: root, resendId: id() }) })
  expect(resend.status).toBe(200)
  h.f.advance(60_000)
  expect((await h.post('email/start', { transactionId: id(), expectedRevision: 2, email: 'latest@example.org' })).status).toBe(200)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM email_jobs WHERE (id = ? OR resend_of = ?) AND eligible != 0').bind(root, root).first('n')).toBe(0)
  expect((await h.post('email/confirm', { capability: oldCapability })).status).toBe(400)
  await h.f.runJobs()
  const capability = (await h.f.emails()).find(message => message.recipient === 'latest@example.org')!.capability
  h.f.advance(10 * 60 * 1000)
  expect((await h.post('email/confirm', { capability })).status).toBe(401)
  await reauthenticateAccount(h.unlocked, { role: 'password', secret: password })
  expect((await h.post('email/confirm', { capability })).status).toBe(200)
  expect((await h.post('email/confirm', { capability })).status).toBe(400)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM account_security_notices').first('n')).toBe(1)
  expect(await h.f.db.prepare("SELECT COUNT(*) AS n FROM email_jobs WHERE id IN (SELECT root_job_id FROM pending_email_changes) AND eligible != 0").first('n')).toBe(0)
})
it('passwordChangesDoNotDependOnEmailOutboxWritesAndUnknownTransactionsReturn404', async () => {
  const h = await fixture()
  const transactionId = id()
  await h.f.db.exec("CREATE TRIGGER reject_email BEFORE INSERT ON email_jobs BEGIN SELECT RAISE(ABORT, 'email unavailable'); END")
  await changePassword(h.unlocked, replacement, transactionId)
  expect((await h.transport(`/api/v1/account/transactions/${id()}`)).status).toBe(404)
  expect((await h.transport(`/api/v1/account/transactions/${transactionId}`)).status).toBe(200)
})

it('resumesExactRecoveryCommandAfterOutageAndRejectsWrongAccountOrChangedRequest', async () => {
  const h = await fixture(), transactionId = id()
  let down = false
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (down) throw new TypeError('Synthetic offline')
    const response = await h.transport(path, init)
    if (path.endsWith('credentials/commit')) { expect(response.status).toBe(200); down = true; throw new TypeError('Synthetic lost response') }
    return response
  })
  await expect(replaceRecoveryCode(h.unlocked, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_UNCONFIRMED')
  await expect(resumeCredentialChange({ ...h.unlocked, accountId: id() }, transactionId)).rejects.toThrow('AUTH_REQUIRED')
  await expect(changePassword(h.unlocked, replacement, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_PENDING')
  vi.stubGlobal('fetch', h.transport)
  const result = await resumeCredentialChange(h.unlocked, transactionId)
  expect(result.role).toBe('recovery')
  if (result.role !== 'recovery') throw new Error('Expected recovery result')
  expect((await loginWithRecovery(email, result.display, false)).key).toEqual(h.unlocked.key)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM auth_transactions WHERE id = ?').bind(transactionId).first('n')).toBe(1)
  await expect(resumeCredentialChange(h.unlocked, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_NOT_PENDING')
})
it('clearsPendingCommandsOnLockAndExpiresResumeAuthority', async () => {
  const h = await fixture(), transactionId = id()
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path.endsWith('credentials/commit')) throw new TypeError('Synthetic offline before activation')
    return h.transport(path, init)
  })
  await expect(changePassword(h.unlocked, replacement, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_UNCONFIRMED')
  clearPendingCredentialChanges(h.unlocked.accountId)
  await expect(resumeCredentialChange(h.unlocked, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_NOT_PENDING')
  const next = id()
  await expect(changePassword(h.unlocked, replacement, next)).rejects.toThrow('CREDENTIAL_CHANGE_UNCONFIRMED')
  const now = Date.now()
  const spy = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60 * 1000)
  try { await expect(resumeCredentialChange(h.unlocked, next)).rejects.toThrow('CREDENTIAL_CHANGE_NOT_PENDING') } finally { spy.mockRestore() }
  vi.stubGlobal('fetch', h.transport)
  expect((await loginAccount({ email, password, remember: false })).key).toEqual(h.unlocked.key)
})
it.each(['recent-auth', 'revoked', 'moderated'])('guardsCapturedAuthorityAfterSessionRead: %s', async mode => {
  const h = await fixture(), input = await prepared(h)
  const mutation = mode === 'recent-auth' ? 'UPDATE customer_sessions SET authenticated_at = authenticated_at - 600000' : mode === 'revoked' ? 'UPDATE customer_sessions SET revoked_at = 1' : "UPDATE accounts SET access = 'read-only'"
  // requireCustomer reads the principal before touching idle expiry; this trigger changes authority after that read
  await h.f.db.exec(`CREATE TRIGGER change_authority AFTER UPDATE OF idle_expires_at ON customer_sessions BEGIN ${mutation}; END`)
  expect((await h.post('credentials/commit', input)).status).toBe(409)
  expect(await h.f.db.prepare('SELECT revision FROM credentials').first('revision')).toBe(1)
  expect(await h.f.db.prepare('SELECT COUNT(*) AS n FROM auth_transactions WHERE id = ?').bind(input.transactionId).first('n')).toBe(0)
})

it('productionEntryActivatesSameKeyCredentialsAndRecoveryWithStrictPrivateRoutes', async () => {
  const h = await fixture(true)
  await changePassword(h.unlocked, replacement, id())
  const code = await replaceRecoveryCode(h.unlocked, id())
  expect((await loginWithRecovery(email, code, false)).key).toEqual(h.unlocked.key)
  expect(h.f.emailCaptureStats().outboundNetworkMessages).toBe(0)
})

it('cleanupFencesPreparationThatWasAlreadyInFlight', async () => {
  const h = await fixture(), transactionId = id()
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const response = await h.transport(path, init)
    if (path.endsWith('credentials/start')) clearPendingCredentialChanges(h.unlocked.accountId)
    return response
  })
  await expect(changePassword(h.unlocked, replacement, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_LOCAL_STATE_CLEARED')
  expect(await h.f.db.prepare('SELECT revision FROM credentials').first('revision')).toBe(1)
  await expect(resumeCredentialChange(h.unlocked, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_NOT_PENDING')
})

it('cleanupDoesNotClaimAnUnconfirmedServerCommitWasCancelled', async () => {
  const h = await fixture(), transactionId = id()
  let unavailable = false
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (unavailable) throw new TypeError('Synthetic offline')
    const response = await h.transport(path, init)
    if (path.endsWith('credentials/commit')) { expect(response.status).toBe(200); unavailable = true; throw new TypeError('Synthetic lost response') }
    return response
  })
  await expect(changePassword(h.unlocked, replacement, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_UNCONFIRMED')
  clearPendingCredentialChanges()
  await expect(resumeCredentialChange(h.unlocked, transactionId)).rejects.toThrow('CREDENTIAL_CHANGE_NOT_PENDING')
  expect(await h.f.db.prepare('SELECT revision FROM credentials').first('revision')).toBe(2)
  vi.stubGlobal('fetch', h.transport)
  expect((await loginAccount({ email, password: replacement, remember: false })).key).toEqual(h.unlocked.key)
  await expect(loginAccount({ email, password, remember: false })).rejects.toThrow('AUTH_FAILED')
})
