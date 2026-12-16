import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createServiceFixture, type ServiceFixture } from '../testing/service-fixture'
import { runOperation, type OperationsEnv } from './commands'
import { service, type Change } from './contract'

const id = () => randomBytes(16).toString('base64url')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
let f: ServiceFixture
let env: OperationsEnv
function signed(operation: unknown, issuedAt = Date.now()) {
  const payload = JSON.stringify({ version: 1, service, keyId: env.CLIENT_ID, issuedAt, operation })
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64url') }
}
const send = (operation: unknown) => runOperation(env, signed(operation))
const status = () => send({ verb: 'status' })
const preview = (change: Change) => send({ verb: 'preview', change, actionId: id() })
async function prepare(change: Change) {
  const result = await preview(change)
  if (!result.ok || !('approval' in result.result)) throw new Error(JSON.stringify(result))
  return { verb: 'apply', change, approval: result.result.approval }
}
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  f = await createServiceFixture()
  env = {
    DB: f.db, STORAGE_CAP_BYTES: String(2 ** 35), BACKUP_V2_DAILY_STEPS: '16800',
    SERVICE_BACKUP_POLICY: JSON.stringify({ version: 1, maxRows: 75000, maxBytes: 33554432, maxRowBytes: 1900000,
      maxEdges: 100000, maxWork: 175000, maxTemporaryBytes: 268435456, maxStatements: 100 }),
    ALERTS: { observeLaunch: vi.fn() }, CLIENT_ID: id(), CLIENT_ENABLED: 'true', OWNER_REVISION: '1', OWNER_ID: id(),
    CLIENT_PUBLIC_KEY: publicKey.export({ format: 'jwk' }).x,
    RECOVERY_GENERATION: (await f.db.prepare('SELECT generation FROM recovery_control').first<string>('generation'))!,
  }
  await f.db.prepare("INSERT INTO operators(id,issuer,subject,email,role,state,revision,created_at) VALUES (?,'issuer','private','private@example.org','owner','active',1,?)").bind(env.OWNER_ID, Date.now()).run()
  await f.db.prepare('UPDATE service_settings SET registration_paused=1,project_capacity_bytes=?,max_account_bytes=?,revision=2').bind(2 ** 31, 2 ** 31).run()
})
afterEach(async () => { vi.restoreAllMocks(); await f?.dispose() })

it('requires the exact signature and lifetime even for aggregate status with an unexpired delegation', async () => {
  const request = signed({ verb: 'status' })
  expect(await status()).toMatchObject({ ok: true, result: { expiresAt: null } })
  expect(JSON.stringify(await status())).not.toContain('private')
  for (const payload of [
    { ...request, payload: request.payload + ' ' }, { ...request, extra: true },
    signed({ verb: 'status' }, Date.now() - 60_000), signed({ verb: 'status' }, Date.now() + 60_000),
    signed({ verb: 'preview', change: 'resume-uploads', actionId: id() }),
    signed({ verb: 'preview', change: 'pause-email', actionId: id(), patch: {} }),
  ]) expect(await runOperation(env, payload)).toMatchObject({ ok: false, code: 'DENIED' })
  for (const override of [{ CLIENT_ENABLED: 'false' }, { CLIENT_ID: id() }, { CLIENT_PUBLIC_KEY: randomBytes(32).toString('base64url') },
    { CLIENT_EXPIRES_AT: '' }, { CLIENT_EXPIRES_AT: String(Date.now()) }]) {
    expect(await runOperation({ ...env, ...override }, request)).toMatchObject({ ok: false, code: 'DENIED' })
  }
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(request.signature)
  env.CLIENT_EXPIRES_AT = String(Date.now() + 60_000)
  expect(await preview('pause-uploads')).toMatchObject({ ok: true, result: { expiresAt: Number(env.CLIENT_EXPIRES_AT) } })
})

it('limits capacity to the closed launch transition and requires fresh coverage on both preview and apply', async () => {
  const capacity = await prepare('capacity-32-gib')
  expect(await send(capacity)).toMatchObject({ ok: true, result: { receipt: { targetRevision: 3 } } })
  expect(await status()).toMatchObject({ result: { settings: { registrationPaused: true, projectCapacityBytes: 2 ** 35, maxAccountBytes: 2 ** 31 } } })
  expect(await preview('open-registration')).toMatchObject({ code: 'LAUNCH_NOT_READY' })
  const now = Date.now()
  await f.db.prepare("INSERT INTO service_snapshots(id,source_generation,state,created_at,ledger,secrets,rows,bytes,reserve) SELECT 'b',generation,'complete',?,'{}','{}',0,0,0 FROM recovery_control").bind(now).run()
  await f.db.prepare("INSERT INTO capacity_samples(slot,sampled_at,generation,used_bytes,complete,sweep_end,counters) SELECT 0,?,generation,0,1,0,'[]' FROM recovery_control").bind(now).run()
  const open = await prepare('open-registration')
  env.BACKUP_V2_DAILY_STEPS = '1'
  expect(await send(open)).toMatchObject({ code: 'LAUNCH_NOT_READY' })
  env.BACKUP_V2_DAILY_STEPS = '16800'
  expect(await send(open)).toMatchObject({ ok: true })
  expect(await status()).toMatchObject({ result: { settings: { registrationPaused: false } } })
  env.SERVICE_BACKUP_POLICY = 'broken'
  for (const change of ['pause-registration', 'pause-uploads', 'pause-email', 'pause-sharing', 'pause-login-sync'] as const) {
    expect(await send(await prepare(change))).toMatchObject({ ok: true })
  }
  expect(await f.db.prepare('SELECT registration_paused,uploads_paused,email_paused,sharing_paused,login_sync_paused FROM service_settings,customer_access_control').first())
    .toEqual({ registration_paused: 1, uploads_paused: 1, sharing_paused: 1, email_paused: 1, login_sync_paused: 1 })
})

it('binds the signed review to the client, change, and current revision and replays the original receipt only', async () => {
  const apply = await prepare('pause-uploads')
  const stale = await prepare('pause-email')
  expect(await send({ ...apply, change: 'pause-email' })).toMatchObject({ code: 'PREVIEW_MISMATCH' })
  expect(await send({ ...apply, approval: { ...apply.approval, actionId: id() } })).toMatchObject({ code: 'PREVIEW_MISMATCH' })
  const first = await send(apply)
  expect(first).toMatchObject({ ok: true })
  if (!first.ok) throw new Error(first.code)
  expect(await send(apply)).toMatchObject({ ok: true, result: first.result })
  expect(await send(stale)).toMatchObject({ code: 'SETTINGS_CHANGED' })
  const audit = await f.db.prepare('SELECT actor_id,action,policy_before,policy_after,request_id FROM admin_audit').all()
  expect(audit.results).toEqual([{ actor_id: env.CLIENT_ID, action: 'service.settings', policy_before: '{"uploadsPaused":false}', policy_after: '{"uploadsPaused":true}', request_id: first.requestId }])
})

it('rejects expired reviews, revocation, and generation changes and rolls back on audit failure', async () => {
  const expired = await prepare('pause-uploads')
  await f.db.prepare('UPDATE admin_previews SET expires_at=0').run()
  expect(await send(expired)).toMatchObject({ code: 'APPLY_UNCONFIRMED' })
  const command = await prepare('pause-login-sync')
  await f.db.prepare("CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT,'private'); END").run()
  expect(await send(command)).toMatchObject({ code: 'APPLY_UNCONFIRMED' })
  expect(await f.db.prepare('SELECT revision,login_sync_paused,(SELECT COUNT(*) FROM admin_actions) AS receipts FROM service_settings,customer_access_control').first())
    .toEqual({ revision: 2, login_sync_paused: 0, receipts: 0 })
  await f.db.prepare('DROP TRIGGER reject_audit').run()
  expect(await runOperation({ ...env, RECOVERY_GENERATION: id() }, signed(command))).toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' })
  await f.db.prepare("UPDATE operators SET revision=revision+1,state='revoked'").run()
  expect(await send(command)).toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' })
  expect(await status()).toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' })
})
