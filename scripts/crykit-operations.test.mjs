import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { unstable_splitSqlQuery as split } from 'wrangler'
import { nativeFixtureHost } from '../worker/testing/native-loopback.ts'
import { main } from './crykit-operations.mjs'

const cli = (...args) => spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/crykit-operations.mjs', ...args], {
  encoding: 'utf8', env: { ...process.env, CRYKIT_OPERATIONS_CLIENT: '', NODE_NO_WARNINGS: '1' },
})

test('shows both help forms without credentials and rejects incomplete or unsupported commands', () => {
  for (const args of [['-h'], ['--help'], ['preview', '-hh', 'pause-email']]) {
    const result = cli(...args)
    assert.equal(result.status, 0)
    assert.match(result.stdout, /CRYKIT_OPERATIONS_CLIENT/)
    assert.equal(result.stderr, '')
  }
  for (const args of [[], ['--', '-h'], ['status', '--bad'], ['preview'], ['preview', 'resume-email'], ['apply', 'pause-email', 'bad']]) {
    const result = cli(...args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /--help/)
  }
  assert.equal(cli('status').status, 1)
})

test('runs the signed CLI through a real private RPC with synthetic storage and no external credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'crykit-operations-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'test-service-secrets.json')
  const env = { CRYKIT_OPERATIONS_CLIENT: path, CLOUDFLARE_API_TOKEN: 'synthetic', CLOUDFLARE_ACCOUNT_ID: 'synthetic' }
  const output = [], errors = []
  t.mock.method(console, 'log', line => output.push(JSON.parse(line)))
  t.mock.method(console, 'error', line => errors.push(line))
  assert.equal(await main(['init'], env), 0)
  const enrolled = output.pop()
  assert.deepEqual(Object.keys(enrolled).sort(), ['CLIENT_ID', 'CLIENT_PUBLIC_KEY'])
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal(await main(['init'], env), 1)
  await chmod(path, 0o644)
  assert.equal(await main(['status'], env, assert.fail), 1)
  await chmod(path, 0o600)
  const link = join(directory, 'link-service-secrets.json')
  await symlink(path, link)
  assert.equal(await main(['status'], { ...env, CRYKIT_OPERATIONS_CLIENT: link }, assert.fail), 1)

  const { outputFiles } = await build({ entryPoints: ['worker/operations/index.ts'], bundle: true, format: 'esm', target: 'es2023',
    external: ['cloudflare:workers'], write: false })
  const owner = randomBytes(16).toString('base64url')
  const binding = JSON.parse(await readFile('scripts/operations-proxy.json', 'utf8')).services[0]
  const runtime = new Miniflare(convertV4MiniflareOptions({ host: nativeFixtureHost(), port: 0, workers: [
    { name: 'proxy', compatibilityDate: '2026-09-28', modules: true,
      serviceBindings: { OPS: { name: binding.service, entrypoint: binding.entrypoint } },
      script: 'export default { async fetch(request,env) { return Response.json(await env.OPS.command(await request.json())) } }' },
    { name: 'crykit-operations', compatibilityDate: '2026-09-28', modules: true, script: outputFiles[0].text,
      d1Databases: ['DB'], bindings: { ...enrolled, CLIENT_ENABLED: 'true', OWNER_ID: owner, OWNER_REVISION: '1', RECOVERY_GENERATION: 'synthetic',
        STORAGE_CAP_BYTES: String(2 ** 35), BACKUP_V2_DAILY_STEPS: '16800',
        SERVICE_BACKUP_POLICY: JSON.stringify({ version: 1, maxRows: 75000, maxBytes: 33554432, maxRowBytes: 1900000,
          maxEdges: 100000, maxWork: 175000, maxTemporaryBytes: 268435456, maxStatements: 100 }) } },
  ] }))
  t.after(() => runtime.dispose())
  const db = await runtime.getD1Database('DB', 'crykit-operations')
  const statements = []
  for (const name of (await readdir('worker/migrations')).filter(name => name.endsWith('.sql')).sort()) {
    statements.push(...split(await readFile(join('worker/migrations', name), 'utf8')).map(sql => db.prepare(sql)))
  }
  await db.batch([...statements, db.prepare("UPDATE recovery_control SET generation='synthetic'"),
    db.prepare("INSERT INTO operators(id,issuer,subject,email,role,state,revision,created_at) VALUES (?,'issuer','private','private@example.org','owner','active',1,0)").bind(owner)])
  assert.equal((await (await runtime.getWorker('crykit-operations')).fetch('https://example.test/')).status, 404)
  let disposed = 0
  const proxy = async () => ({ dispose: () => { disposed++ }, env: { OPS: { command: async envelope =>
    (await runtime.dispatchFetch('https://example.test/', { method: 'POST', body: JSON.stringify(envelope) })).json() } } })
  assert.equal(await main(['--', 'status'], env, proxy), 0)
  assert.equal(output.pop().expiresAt, null)
  assert.equal(await main(['preview', 'pause-sharing'], env, proxy), 0)
  const { approval } = output.pop()
  assert.equal(await main(['apply', 'pause-email', approval], env, proxy), 3)
  assert.match(errors.at(-1), /PREVIEW_MISMATCH/)
  assert.equal(await main(['apply', 'pause-sharing', approval], env, proxy), 0)
  assert.equal(output.pop().receipt.state, 'complete')
  assert.equal(disposed, 4)
  assert.equal(await db.prepare('SELECT sharing_paused FROM service_settings').first('sharing_paused'), 1)
  assert.equal(JSON.stringify(errors).includes(JSON.parse(await readFile(path, 'utf8')).privateKey), false)
})
