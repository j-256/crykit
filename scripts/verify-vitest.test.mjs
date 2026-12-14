import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyVitest } from './vitest-verification.mjs'
import { createCheckpointSession } from './verification-checkpoints.mjs'
import { runLocalVitest } from './verification-plan.mjs'
import { nativeFixtureHost } from '../worker/testing/native-loopback.ts'

const PROJECTS = ['unit', 'dom', 'persistence', 'worker', 'persistence-service']
const turn = () => new Promise(resolve => setImmediate(resolve))
const scriptPath = name => fileURLToPath(new URL(name, import.meta.url))
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'crykit-vitest-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { ...process.env }
  delete env.CI
  delete env.CRYKIT_NATIVE_TEST_CONCURRENCY
  return { cwd, env, readProjects: async () => PROJECTS }
}
function lane(args) { return args.includes('--project=worker') ? 'native' : args.some(arg => arg.startsWith('--merge-reports=')) ? 'merge' : 'node' }
function blob(args) {
  const path = args.find(arg => arg.startsWith('--outputFile.blob='))?.slice('--outputFile.blob='.length)
  if (path) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'synthetic blob') }
}

test('prepared Node work finishes before native pairs and merging waits for every shard', async t => {
  const f = fixture(t), node = Promise.withResolvers(), native = Array.from({ length: 4 }, () => Promise.withResolvers())
  f.env.CRYKIT_NATIVE_TEST_LOOPBACK = 'invalid-inherited-value'
  const calls = []
  const pending = verifyVitest({ ...f, run: async (args, options) => {
    const name = lane(args); calls.push({ name, args, env: options.env }); blob(args)
    if (name === 'node') await node.promise
    if (name === 'native') await native[Number(args.find(arg => arg.startsWith('--shard=')).split('=')[1].split('/')[0]) - 1].promise
  } })
  try {
    await turn()
    assert.deepEqual(calls.map(call => call.name), ['node'])
    node.resolve(); await turn()
    assert.deepEqual(calls.map(call => call.name), ['node', 'native', 'native'])
    native[0].resolve(); await turn()
    assert.equal(calls.length, 3)
    native[1].resolve(); await turn()
    assert.deepEqual(calls.map(call => call.name), ['node', 'native', 'native', 'native', 'native'])
    assert.deepEqual(calls.slice(1).map(call => call.args.find(arg => arg.startsWith('--shard='))), ['--shard=1/4', '--shard=2/4', '--shard=3/4', '--shard=4/4'])
    assert.ok(calls.slice(1).every(call => call.args.includes('--maxWorkers=1') && call.args.includes('--bail=1')))
    assert.ok(calls.slice(1).every(call => call.env.CRYKIT_NATIVE_TEST_PARTITION === 'balanced'))
    assert.deepEqual(calls.slice(1).map(call => call.env.CRYKIT_NATIVE_TEST_LOOPBACK), ['ipv4', 'ipv6', 'ipv4', 'ipv6'])
    assert.equal(calls[0].env.CRYKIT_NATIVE_TEST_LOOPBACK, '')
    assert.equal(calls[0].env.CRYKIT_NATIVE_TEST_PARTITION, '')
    assert.equal(calls[0].args.some(arg => arg.startsWith('--bail=')), false)
    assert.deepEqual([...new Set(calls.flatMap(call => call.args.filter(arg => arg.startsWith('--project=')).map(arg => arg.slice('--project='.length))))].sort(), [...PROJECTS].sort())
    native[2].resolve(); await turn()
    assert.equal(calls.length, 5)
  } finally { node.resolve(); for (const release of native) release.resolve(); await pending }
  assert.deepEqual(calls.map(call => call.name), ['node', 'native', 'native', 'native', 'native', 'merge'])
})

for (const concurrency of ['1', '2']) test(`explicit native concurrency ${concurrency} preserves every lane and records its configuration`, async t => {
  const f = fixture(t), releases = Array.from({ length: 4 }, () => Promise.withResolvers())
  f.env.CRYKIT_NATIVE_TEST_CONCURRENCY = concurrency
  const calls = [], messages = []
  let active = 0, maximum = 0
  const pending = verifyVitest({ ...f, report: message => messages.push(message), run: async (args, options) => {
    calls.push({ args, env: options.env }); blob(args)
    if (lane(args) !== 'native') return
    active++; maximum = Math.max(maximum, active)
    const index = Number(args.find(arg => arg.startsWith('--shard=')).split('=')[1].split('/')[0]) - 1
    try { await releases[index].promise } finally { active-- }
  } })
  try {
    await turn()
    assert.equal(calls.length, 1 + Number(concurrency))
    for (let index = 0; index < releases.length; index++) {
      releases[index].resolve(); await turn()
      assert.ok(active <= Number(concurrency))
    }
  } finally { for (const release of releases) release.resolve(); await pending }
  assert.equal(maximum, Number(concurrency))
  const natives = calls.filter(call => lane(call.args) === 'native')
  assert.deepEqual(natives.map(call => call.args.find(arg => arg.startsWith('--shard='))), ['--shard=1/4', '--shard=2/4', '--shard=3/4', '--shard=4/4'])
  for (const call of natives) {
    assert.deepEqual(call.args.filter(arg => arg.startsWith('--project=')), ['--project=worker', '--project=persistence-service'])
    assert.ok(call.args.includes('--maxWorkers=1') && call.args.includes('--bail=1'))
    assert.equal(call.args.some(arg => /timeout|testNamePattern|exclude/.test(arg)), false)
  }
  assert.deepEqual(natives.map(call => call.env.CRYKIT_NATIVE_TEST_LOOPBACK), ['ipv4', 'ipv6', 'ipv4', 'ipv6'])
  assert.deepEqual(calls.map(call => lane(call.args)), ['node', 'native', 'native', 'native', 'native', 'merge'])
  assert.ok(messages.some(message => message.includes(`native concurrency=${concurrency}`)))
  const attempts = readdirSync(join(f.cwd, '.account-tests')).filter(name => name.startsWith('vitest-lanes-'))
  assert.equal(attempts.length, 1)
  const configuration = JSON.parse(readFileSync(join(f.cwd, '.account-tests', attempts[0], 'execution.json'), 'utf8'))
  assert.equal(configuration.mode, 'local')
  assert.equal(configuration.nativeConcurrency, Number(concurrency))
  assert.deepEqual(configuration.lanes.map(value => value.name), ['node', 'native-1', 'native-2', 'native-3', 'native-4'])
})

test('serial native failure completes cleanup and runs remaining shards before reporting failure', async t => {
  const f = fixture(t), cleanup = Promise.withResolvers(), calls = []
  f.env.CRYKIT_NATIVE_TEST_CONCURRENCY = '1'
  let cleaned = false
  const pending = verifyVitest({ ...f, report: () => {}, run: async args => {
    calls.push(args); blob(args)
    if (args.includes('--shard=1/4')) {
      await cleanup.promise; cleaned = true; throw new Error('Synthetic serial failure')
    }
    if (lane(args) === 'native') assert.equal(cleaned, true)
  } })
  const outcome = pending.catch(error => error)
  try { await turn(); assert.equal(calls.length, 2) }
  finally { cleanup.resolve() }
  assert.match((await outcome).message, /Synthetic serial failure/)
  assert.deepEqual(calls.map(lane), ['node', 'native', 'native', 'native', 'native', 'merge'])
})

test('invalid or meaningless native concurrency fails before discovery, reports, or child startup', async t => {
  for (const value of ['', '0', '3', '-1', '01', '1.0', ' 1', '2 ', 'auto']) {
    const f = fixture(t)
    await assert.rejects(verifyVitest({ ...f, env: { ...f.env, CRYKIT_NATIVE_TEST_CONCURRENCY: value },
      readProjects: async () => { assert.fail('discovery must not start') }, run: async () => { assert.fail('child must not start') } }),
    error => error.exitCode === 2 && /CRYKIT_NATIVE_TEST_CONCURRENCY/.test(error.message))
    assert.equal(existsSync(join(f.cwd, '.account-tests')), false)
  }
  for (const value of ['1', '2']) {
    const f = fixture(t)
    await assert.rejects(verifyVitest({ ...f, env: { ...f.env, CI: '1', CRYKIT_NATIVE_TEST_CONCURRENCY: value },
      run: async () => { assert.fail('hosted child must not start') } }), error => error.exitCode === 2 && /CI/.test(error.message))
    assert.equal(existsSync(join(f.cwd, '.account-tests')), false)
  }
})

test('a native failure drains every remaining native peer before merging reports', async t => {
  const f = fixture(t), second = Promise.withResolvers(), third = Promise.withResolvers(), fourth = Promise.withResolvers()
  const cleaned = [], calls = []
  let settled = false
  const pending = verifyVitest({ ...f, run: async args => {
    calls.push(lane(args)); blob(args)
    if (args.includes('--shard=1/4')) throw new Error('Synthetic first-shard failure')
    if (args.includes('--shard=2/4')) { await second.promise; cleaned.push('second') }
    if (args.includes('--shard=3/4')) { await third.promise; cleaned.push('third') }
    if (args.includes('--shard=4/4')) { await fourth.promise; cleaned.push('fourth') }
  } })
  const outcome = pending.then(() => { settled = true; return undefined }, error => { settled = true; return error })
  try {
    await turn(); assert.equal(settled, false)
    second.resolve(); await turn()
    assert.deepEqual(cleaned, ['second'])
    assert.equal(settled, false)
    assert.equal(calls.includes('merge'), false)
  } finally { second.resolve(); third.resolve(); fourth.resolve() }
  assert.match((await outcome)?.message ?? '', /Synthetic first-shard failure/)
  assert.deepEqual(cleaned, ['second', 'third', 'fourth'])
  assert.equal(calls.at(-1), 'merge')
})

test('a failed Node lane finishes cleanup without starting native processes', async t => {
  const f = fixture(t), release = Promise.withResolvers(), calls = []
  let settled = false, cleaned = false
  const pending = verifyVitest({ ...f, run: async args => {
    calls.push(lane(args)); blob(args)
    if (lane(args) === 'node') { await release.promise; cleaned = true; throw new Error('Synthetic Node failure') }
  } })
  const outcome = pending.then(() => { settled = true; return undefined }, error => { settled = true; return error })
  try { await turn(); assert.equal(settled, false); assert.equal(cleaned, false); assert.deepEqual(calls, ['node']) }
  finally { release.resolve() }
  assert.match((await outcome)?.message ?? '', /Synthetic Node failure/)
  assert.equal(cleaned, true)
  assert.deepEqual(calls, ['node'])
})

test('an unassigned configured project fails before any tests can be omitted', async t => {
  const f = fixture(t)
  let invoked = false
  await assert.rejects(verifyVitest({ ...f, readProjects: async () => [...PROJECTS, 'future-project'], run: async () => { invoked = true } }), /project/i)
  assert.equal(invoked, false)
})

test('report merging failure cannot turn successful lanes into success', async t => {
  const f = fixture(t)
  await assert.rejects(verifyVitest({ ...f, run: async args => {
    blob(args)
    if (lane(args) === 'merge') throw new Error('Synthetic merge failure')
  } }), /Synthetic merge failure/)
})

test('a successful exit without every lane report cannot publish stale results', async t => {
  const f = fixture(t), output = join(f.cwd, '.account-tests/vitest-results.json')
  mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, 'old successful result')
  await assert.rejects(verifyVitest({ ...f, run: async () => { assert.equal(existsSync(output), false) } }), /report/i)
})

test('hosted runs retain one unfiltered Vitest invocation', async t => {
  const f = fixture(t), calls = []
  await verifyVitest({ ...f, env: { ...f.env, CI: '1', CRYKIT_NATIVE_TEST_LOOPBACK: 'ipv6' }, run: async (args, options) => { calls.push(args); assert.equal(nativeFixtureHost(options.env.CRYKIT_NATIVE_TEST_LOOPBACK), '127.0.0.1') } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].some(arg => arg.startsWith('--project=')), false)
  assert.equal(calls[0].some(arg => arg.startsWith('--sequence.sequencer=')), false)
})

test('native fixture listeners accept only the explicit loopback families', () => {
  assert.equal(nativeFixtureHost(''), '127.0.0.1')
  assert.equal(nativeFixtureHost('ipv4'), '127.0.0.1')
  assert.equal(nativeFixtureHost('ipv6'), '::1')
  for (const family of ['0.0.0.0', '::', '127.0.0.1', 'example.org', 'invalid']) assert.throws(() => nativeFixtureHost(family), /must be ipv4 or ipv6/)
})

function realFixture(t, bodies) {
  const f = fixture(t)
  delete f.readProjects
  writeFileSync(join(f.cwd, 'package.json'), JSON.stringify({ type: 'module' }))
  // Tiny runner fixtures deliberately leave some shards empty; the repository gate keeps its no-tests guard
  writeFileSync(join(f.cwd, 'vite.config.ts'), `import NativeTestSequencer from ${JSON.stringify(scriptPath('native-test-sequencer.ts'))}; export default { test: { sequence: process.env.CRYKIT_NATIVE_TEST_PARTITION === 'balanced' ? { sequencer: NativeTestSequencer } : undefined, maxWorkers: 1, passWithNoTests: true, projects: ${JSON.stringify(PROJECTS.map(name => ({ test: { name, include: name === 'unit' ? ['node.test.mjs'] : name === 'worker' ? ['native*.test.mjs'] : [] } })))} } }`)
  const entry = pathToFileURL(scriptPath('../node_modules/vitest/dist/index.js')).href
  for (const [name, body] of Object.entries(bodies)) writeFileSync(join(f.cwd, `${name}.test.mjs`), `import { test, expect, afterEach } from ${JSON.stringify(entry)};\n${body}\n`)
  return f
}

test('real pinned Vitest lanes merge every executed case without running them again', async t => {
  const f = realFixture(t, {
    node: `import { appendFileSync } from 'node:fs'; test('node case', () => { appendFileSync('executed.txt', 'node\\n'); expect(1).toBe(1) })`,
    native: `import { appendFileSync } from 'node:fs'; test('native case', () => { appendFileSync('executed.txt', 'native\\n'); expect(2).toBe(2) }); test('later native case', () => { appendFileSync('executed.txt', 'native-later\\n'); expect(3).toBe(3) })`,
    'native-peer': `import { appendFileSync } from 'node:fs'; test('independent native case', () => { appendFileSync('executed.txt', 'native-peer\\n'); expect(4).toBe(4) })`,
  })
  await verifyVitest({ ...f, report: () => {} })
  const report = JSON.parse(readFileSync(join(f.cwd, '.account-tests/vitest-results.json'), 'utf8'))
  assert.equal(report.numPassedTests, 4)
  assert.equal(report.numFailedTests, 0)
  assert.deepEqual(readFileSync(join(f.cwd, 'executed.txt'), 'utf8').trim().split('\n').sort(), ['native', 'native-later', 'native-peer', 'node'])
})

test('local verification reuses intact Vitest lanes and merges all cases after one blob is damaged', async t => {
  const bodies = {}
  for (const name of ['node', 'native-a', 'native-b', 'native-c', 'native-d']) {
    bodies[name] = `import { appendFileSync } from 'node:fs'; test('${name}', () => { appendFileSync('executed.txt', '${name}\\n'); expect(1).toBe(1) })`
  }
  const f = realFixture(t, bodies)
  const directory = join(f.cwd, 'cache')
  const run = async () => {
    const session = createCheckpointSession({ directory, identity: 'fixture', resume: true })
    try {
      await runLocalVitest({ ...f, session, report: () => {} })
      const merged = JSON.parse(readFileSync(join(f.cwd, '.account-tests/vitest-results.json'), 'utf8'))
      assert.equal(merged.numPassedTests, Object.keys(bodies).length)
      return session.summary()
    } finally { session.close() }
  }
  const first = await run()
  const record = JSON.parse(readFileSync(join(directory, readdirSync(directory).find(file => file.endsWith('.json'))), 'utf8'))
  const damaged = record.steps.find(step => step.id === 'vitest:native-2')
  writeFileSync(join(damaged.directory, 'blob.json'), 'truncated')
  const second = await run()
  assert.deepEqual(second.executed, [damaged.id])
  assert.deepEqual(second.reused.sort(), first.executed.filter(id => id !== damaged.id).sort())
  assert.equal(readFileSync(join(f.cwd, 'executed.txt'), 'utf8').trim().split('\n').length, Object.keys(bodies).length + 1)
})

test('real serial native children retain every case and reject overlapping backend lifetimes', async t => {
  const bodies = { node: `test('node case', () => expect(1).toBe(1))` }
  for (const name of ['native-a', 'native-b', 'native-c', 'native-d']) bodies[name] = `import { openSync, closeSync, unlinkSync, appendFileSync } from 'node:fs';
let lock;
afterEach(async () => { await new Promise(resolve => setImmediate(resolve)); closeSync(lock); unlinkSync('backend.lock'); appendFileSync('lifecycle.txt', 'end\\n') });
test('exclusive backend ${name}', async () => { lock = openSync('backend.lock', 'wx'); appendFileSync('lifecycle.txt', 'start\\n'); await new Promise(resolve => setTimeout(resolve, 30)); expect(1).toBe(1) })`
  const f = realFixture(t, bodies)
  f.env.CRYKIT_NATIVE_TEST_CONCURRENCY = '1'
  await verifyVitest({ ...f, report: () => {} })
  const report = JSON.parse(readFileSync(join(f.cwd, '.account-tests/vitest-results.json'), 'utf8'))
  assert.equal(report.numPassedTests, 5)
  assert.equal(report.numFailedTests, 0)
  assert.equal(existsSync(join(f.cwd, 'backend.lock')), false)
  assert.deepEqual(readFileSync(join(f.cwd, 'lifecycle.txt'), 'utf8').trim().split('\n'), ['start', 'end', 'start', 'end', 'start', 'end', 'start', 'end'])
})

function testExpectedVitestFailure(name, bodies, check) {
  test(name, async t => {
    const f = realFixture(t, bodies)
    // Both the shard and the merged report print the deliberate failure before the parent checks cleanup
    const log = join(f.cwd, 'vitest-output.log')
    const fd = openSync(log, 'w')
    try {
      await check({ ...f, stdio: ['ignore', fd, fd] })
    } catch (error) {
      t.diagnostic(readFileSync(log, 'utf8'))
      throw error
    } finally {
      closeSync(fd)
    }
  })
}

testExpectedVitestFailure('a native failure finishes asynchronous transaction cleanup before stopping later cases', {
  node: `test('node case', () => expect(1).toBe(1))`,
  native: `import { DatabaseSync } from 'node:sqlite'; import { writeFileSync } from 'node:fs';
const db = new DatabaseSync('retained.sqlite'); db.exec('CREATE TABLE records (value TEXT)');
afterEach(async () => {
  await new Promise(resolve => setImmediate(resolve));
  db.exec('COMMIT'); db.close(); writeFileSync('cleaned', 'yes');
});
test('fails inside its transaction', () => {
  db.exec('BEGIN'); db.exec("INSERT INTO records VALUES ('kept')"); expect('actual').toBe('expected');
});
test('later native case must not start', () => { writeFileSync('unexpected', 'yes') });`,
}, async f => {
  const sqliteFlags = process.allowedNodeEnvironmentFlags.has('--experimental-sqlite') ? ['--experimental-sqlite'] : []
  f.env.NODE_OPTIONS = [f.env.NODE_OPTIONS, ...sqliteFlags].filter(Boolean).join(' ')
  await assert.rejects(verifyVitest({ ...f, report: () => {} }), /native-\d+ lane failed/)
  assert.equal(readFileSync(join(f.cwd, 'cleaned'), 'utf8'), 'yes')
  assert.equal(existsSync(join(f.cwd, 'unexpected')), false)
  const count = execFileSync(process.execPath, [...sqliteFlags, '--input-type=module', '-e', "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync('retained.sqlite'); console.log(db.prepare('SELECT COUNT(*) AS count FROM records').get().count); db.close()"], { cwd: f.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  assert.equal(count, '1')
  const report = JSON.parse(readFileSync(join(f.cwd, '.account-tests/vitest-results.json'), 'utf8'))
  assert.equal(report.numFailedTests, 1)
  assert.equal(report.numPassedTests, 1)
})

testExpectedVitestFailure('a real failed native shard waits for its peer transaction commit and cleanup', {
  node: `test('node case', () => expect(1).toBe(1))`,
  native: `import { existsSync } from 'node:fs'; test('fails after the sibling enters its transaction', async () => { while (!existsSync('entered')) await new Promise(resolve => setTimeout(resolve, 2)); expect('actual').toBe('expected') })`,
  'native-peer': `import { DatabaseSync } from 'node:sqlite'; import { existsSync, writeFileSync } from 'node:fs';
const db = new DatabaseSync('retained.sqlite'); db.exec('CREATE TABLE records (value TEXT)');
afterEach(() => { db.close(); writeFileSync('cleaned', String(existsSync('committed'))) });
test('commits the active database transaction before cleanup', async () => {
  db.exec('BEGIN'); db.exec("INSERT INTO records VALUES ('kept')"); writeFileSync('entered', 'yes');
  while (!existsSync('release')) await new Promise(resolve => setTimeout(resolve, 2));
  db.exec('COMMIT'); writeFileSync('committed', 'yes');
})`,
}, async f => {
  // Enable the native SQLite fixture only through a flag explicitly supported by this Node runtime
  const sqliteFlags = process.allowedNodeEnvironmentFlags.has('--experimental-sqlite') ? ['--experimental-sqlite'] : []
  f.env.NODE_OPTIONS = [f.env.NODE_OPTIONS, ...sqliteFlags].filter(Boolean).join(' ')
  const pending = verifyVitest({ ...f, report: message => {
    if (/native-\d+ lane failed/.test(message)) {
      assert.equal(existsSync(join(f.cwd, 'cleaned')), false)
      writeFileSync(join(f.cwd, 'release'), 'yes')
    }
  } })
  await assert.rejects(pending, /native-\d+ lane failed/)
  assert.equal(readFileSync(join(f.cwd, 'cleaned'), 'utf8'), 'true')
  const count = execFileSync(process.execPath, [...sqliteFlags, '--input-type=module', '-e', "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync('retained.sqlite'); console.log(db.prepare('SELECT COUNT(*) AS count FROM records').get().count); db.close()"], { cwd: f.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  assert.equal(count, '1')
  assert.equal(JSON.parse(readFileSync(join(f.cwd, '.account-tests/vitest-results.json'), 'utf8')).numFailedTests, 1)
})

test('help and invalid arguments never require dependencies or start tests', t => {
  const f = fixture(t), scripts = join(f.cwd, 'scripts')
  mkdirSync(scripts)
  for (const name of ['verify-vitest.mjs', 'vitest-verification.mjs', 'verification-error.mjs']) copyFileSync(scriptPath(name), join(scripts, name))
  for (const flag of ['-h', '--help']) {
    const result = spawnSync(process.execPath, [join(scripts, 'verify-vitest.mjs'), flag], { cwd: f.cwd, encoding: 'utf8' })
    assert.equal(result.status, 0); assert.match(result.stdout, /Usage:/); assert.equal(result.stderr, '')
  }
  for (const args of [['--unknown'], ['test-filter'], ['--', 'test-filter']]) {
    const result = spawnSync(process.execPath, [join(scripts, 'verify-vitest.mjs'), ...args], { cwd: f.cwd, encoding: 'utf8' })
    assert.equal(result.status, 2); assert.equal(result.stdout, '')
  }
  const missing = spawnSync(process.execPath, [join(scripts, 'verify-vitest.mjs')], { cwd: f.cwd, encoding: 'utf8' })
  assert.equal(missing.status, 3)
  assert.equal(existsSync(join(f.cwd, '.account-tests')), false)
})
