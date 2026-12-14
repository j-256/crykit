import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPushVerification, verificationContext, verificationRecordPath, verifyIntegration } from './integration-verification.mjs'
import { coordinateVerification } from './verification-coordination.mjs'
import { repairScope } from './verification-repairs.mjs'

const ZERO_OID = '0'.repeat(40)
const VERIFICATION_COMMANDS = ['prepare:verification', 'check:deterministic:base', 'test:e2e:saves:prepared', 'test:vitest:prepared', 'test:e2e', 'test:e2e:accounts:remaining']
const scriptPath = name => fileURLToPath(new URL(name, import.meta.url))

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'crykit-verification-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const cwd = join(directory, 'checkout')
  mkdirSync(cwd)
  const env = { ...process.env, XDG_CACHE_HOME: join(directory, 'cache') }
  delete env.WT_QUEUE_VERIFICATION_TOKEN
  delete env.CRYKIT_WT_QUEUE
  delete env.CRYKIT_BROWSER_PHASE_CONCURRENCY
  const git = (args, location = cwd) => execFileSync('git', args, { cwd: location, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(['init', '--quiet', '--initial-branch=main'])
  git(['config', 'user.name', 'Synthetic maintainer'])
  git(['config', 'user.email', 'maintainer@example.com'])
  git(['config', 'core.hooksPath', '.no-hooks'])
  writeFileSync(join(cwd, 'fixture.txt'), 'Initial source\n')
  git(['add', 'fixture.txt'])
  git(['commit', '--quiet', '-m', 'Initial fixture', '--', 'fixture.txt'])
  const options = { cwd, env, run: async () => {}, report: () => {}, validateHost: async () => {}, readInstalled: () => 'synthetic-installation', readPrepared: () => 'synthetic-build',
    createPlan: ({ cwd, env, run }) => Object.fromEntries(VERIFICATION_COMMANDS.slice(1).map(command => [command, { execute: async () => run(command, { cwd, env }) }])),
  }
  const input = (oid = git(['rev-parse', 'HEAD']), ref = 'main') => `refs/heads/${ref} ${oid} refs/heads/${ref} ${ZERO_OID}\n`
  return { directory, cwd, env, git, options, input }
}

test('only complete successful verification creates a record for the exact tree', async t => {
  const f = fixture(t)
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  const commands = []
  const result = await verifyIntegration({ ...f.options, run: async (command, { env }) => {
    assert.equal(env.CLOUDFLARE_CF_FETCH_ENABLED, 'false')
    commands.push(command)
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  } })
  assert.deepEqual(commands, VERIFICATION_COMMANDS)
  assert.equal(result.recorded, true)
  checkPushVerification(f.input(), f.options)
  f.git(['commit', '--quiet', '--allow-empty', '-m', 'Metadata only'])
  checkPushVerification(f.input(), f.options)
})

test('host validation precedes fingerprinting and a failed preflight revokes previous publication evidence', async t => {
  const f = fixture(t)
  let validated = false
  await verifyIntegration({ ...f.options, validateHost: async () => { validated = true }, readInstalled: () => {
    assert.ok(validated)
    return 'validated-installation'
  } })
  await assert.rejects(verifyIntegration({ ...f.options, ifNeeded: true, validateHost: async () => { throw new Error('missing browser dependency') },
    run: () => assert.fail('Preparation ran after failed host validation') }), /missing browser dependency/)
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})

test('publication account phases partition the complete matrix and preserve separate evidence', () => {
  const cwd = fileURLToPath(new URL('..', import.meta.url))
  const list = command => {
    const scripts = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts
    const args = scripts[command].split(' ')
    assert.equal(args.shift(), 'playwright')
    const report = JSON.parse(execFileSync(process.execPath, [join(cwd, 'node_modules/@playwright/test/cli.js'), ...args, '--list', '--reporter=json'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
    assert.deepEqual(report.errors, [])
    const cases = []
    const collect = (suite, ancestors = []) => {
      const titles = [...ancestors, suite.title]
      for (const spec of suite.specs ?? []) for (const test of spec.tests) cases.push(JSON.stringify([titles, spec.file, spec.line, spec.title, test.projectName, test.timeout, test.expectedStatus, spec.tags]))
      for (const child of suite.suites ?? []) collect(child, titles)
    }
    for (const suite of report.suites) collect(suite)
    return { cases, config: report.config }
  }
  const complete = list('test:e2e:accounts:prepared')
  const saves = list('test:e2e:saves:prepared')
  const remaining = list('test:e2e:accounts:remaining')
  assert.deepEqual(saves.config.projects.map(project => project.name), ['local-saves'])
  assert.ok(remaining.config.projects.every(project => project.name !== 'local-saves'))
  assert.ok(saves.cases.length > 0 && remaining.cases.length > 0)
  assert.deepEqual([...saves.cases, ...remaining.cases].sort(), complete.cases.sort())
  assert.equal(new Set([...saves.cases, ...remaining.cases]).size, complete.cases.length)
  for (const project of saves.config.projects) for (const other of remaining.config.projects) assert.notEqual(project.outputDir, other.outputDir)
  assert.equal(remaining.config.workers, complete.config.workers)
  assert.equal(saves.config.workers, process.env.CI ? 1 : 4)
  for (const phase of [saves, remaining]) {
    for (const project of phase.config.projects) {
      const original = complete.config.projects.find(item => item.name === project.name)
      assert.deepEqual({ ...project, outputDir: original.outputDir }, original)
    }
  }
})

test('changed source invalidates verification, including after synchronization adds files', async t => {
  const f = fixture(t)
  await verifyIntegration(f.options)
  writeFileSync(join(f.cwd, 'fixture.txt'), 'Changed source\n')
  assert.throws(() => checkPushVerification(f.input(), f.options), /clean checkout/)
  f.git(['add', 'fixture.txt'])
  f.git(['commit', '--quiet', '-m', 'Synchronized source', '--', 'fixture.txt'])
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  await verifyIntegration(f.options)
  checkPushVerification(f.input(), f.options)
})

test('queue-owned verification reuses only complete evidence for the exact clean tree and runtime', async t => {
  const f = fixture(t)
  await verifyIntegration(f.options)
  let executed = 0
  const options = { ...f.options, ifNeeded: true, run: async () => { executed++ } }
  assert.equal((await verifyIntegration(options)).reused, true)
  assert.equal(executed, 1)
  f.git(['commit', '--quiet', '--allow-empty', '-m', 'Metadata only'])
  assert.equal((await verifyIntegration(options)).reused, true)
  const path = verificationRecordPath(verificationContext(f.cwd, f.env))
  const valid = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...valid, runtime: { ...valid.runtime, node: 'different' } }))
  options.readInstalled = () => 'different-installation'
  await verifyIntegration(options)
  assert.equal(executed, VERIFICATION_COMMANDS.length + 2)
  writeFileSync(join(f.cwd, 'fixture.txt'), 'Unsaved source\n')
  assert.equal((await verifyIntegration(options)).recorded, false)
  assert.equal(executed, VERIFICATION_COMMANDS.length * 2 + 2)
  f.git(['add', 'fixture.txt'])
  f.git(['commit', '--quiet', '-m', 'Changed tree', '--', 'fixture.txt'])
  assert.equal((await verifyIntegration(options)).reused, undefined)
  assert.equal(executed, VERIFICATION_COMMANDS.length * 3 + 2)
})

test('coordination allows standalone clones but never falls back after a collision or invalid ownership', async t => {
  const f = fixture(t)
  const coordinator = join(f.directory, 'coordinator')
  const fake = source => {
    writeFileSync(coordinator, `#!${process.execPath}\n${source}\n`)
    chmodSync(coordinator, 0o755)
  }
  let direct = 0
  const run = async () => { direct++; return 'standalone' }
  const options = { cwd: f.cwd, env: { ...f.env, CRYKIT_WT_QUEUE: coordinator }, argv: ['synthetic-check'], report: () => {} }
  fake('process.exit(5)')
  assert.equal(await coordinateVerification(run, options), 'standalone')
  fake('process.exit(4)')
  await assert.rejects(coordinateVerification(run, options), error => error.exitCode === 4)
  assert.equal(direct, 1)
  fake('process.stdout.write(JSON.stringify({ action: "owned" }))')
  assert.equal(await coordinateVerification(run, { ...options, env: { ...options.env, WT_QUEUE_VERIFICATION_TOKEN: 'synthetic-token' } }), 'standalone')
  fake('process.stdout.write(JSON.stringify({ action: "run" }))')
  await assert.rejects(coordinateVerification(run, { ...options, env: { ...options.env, WT_QUEUE_VERIFICATION_TOKEN: 'synthetic-token' } }), /did not confirm ownership/)
  assert.equal(direct, 2)
  await assert.rejects(coordinateVerification(run, { ...options, env: { ...f.env, CRYKIT_WT_QUEUE: '/missing-selected-coordinator' } }), error => error.exitCode === 3)
  assert.equal(await coordinateVerification(run, { ...options, env: { ...f.env, PATH: '' } }), 'standalone')
})

test('failed and interrupted reruns invalidate earlier success before checks start', async t => {
  const f = fixture(t)
  for (const failedCommand of VERIFICATION_COMMANDS) {
    await verifyIntegration(f.options)
    const commands = []
    await assert.rejects(verifyIntegration({ ...f.options, run: async command => {
      commands.push(command)
      if (command === failedCommand) throw new Error('Synthetic failure or interruption')
    } }), /Synthetic failure/)
    const index = VERIFICATION_COMMANDS.indexOf(failedCommand)
    assert.deepEqual(commands, VERIFICATION_COMMANDS.slice(0, index < 4 ? index + 1 : VERIFICATION_COMMANDS.length))
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  }
})

test('a failed prerequisite check prevents Vitest and browser startup and invalidates prior success', async t => {
  const f = fixture(t)
  await verifyIntegration(f.options)
  const commands = []
  await assert.rejects(verifyIntegration({ ...f.options, run: async command => {
    commands.push(command)
    if (command === 'check:deterministic:base') throw new Error('Synthetic source audit failure')
  } }), /Synthetic source audit failure/)
  assert.deepEqual(commands, VERIFICATION_COMMANDS.slice(0, 2))
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})

test('prerequisites and exclusive saves finish before Vitest and browser siblings overlap without publishing partial success', async t => {
  const f = fixture(t)
  const preparation = Promise.withResolvers()
  const preparationStarted = Promise.withResolvers()
  const checks = Promise.withResolvers()
  const saves = Promise.withResolvers()
  const savesStarted = Promise.withResolvers()
  const vitest = Promise.withResolvers()
  const browsers = Promise.withResolvers()
  const checksStarted = Promise.withResolvers()
  const vitestStarted = Promise.withResolvers()
  const browsersStarted = Promise.withResolvers()
  const commands = []
  const pending = verifyIntegration({ ...f.options, run: async command => {
    commands.push(command)
    if (command === VERIFICATION_COMMANDS[0]) {
      preparationStarted.resolve()
      await preparation.promise
    } else if (command === 'check:deterministic:base') {
      checksStarted.resolve()
      await checks.promise
    } else if (command === 'test:e2e:saves:prepared') {
      savesStarted.resolve()
      await saves.promise
    } else if (command === 'test:vitest:prepared') {
      vitestStarted.resolve()
      await vitest.promise
    } else {
      if (commands.length === VERIFICATION_COMMANDS.length) browsersStarted.resolve()
      await browsers.promise
    }
  } })
  try {
    await preparationStarted.promise
    assert.deepEqual(commands, VERIFICATION_COMMANDS.slice(0, 1))
    preparation.resolve()
    await checksStarted.promise
    assert.deepEqual(commands, VERIFICATION_COMMANDS.slice(0, 2))
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    checks.resolve()
    await savesStarted.promise
    assert.deepEqual(commands, VERIFICATION_COMMANDS.slice(0, 3))
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    saves.resolve()
    await vitestStarted.promise
    assert.deepEqual(commands, VERIFICATION_COMMANDS.slice(0, 4))
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    vitest.resolve()
    await browsersStarted.promise
    assert.deepEqual(commands, VERIFICATION_COMMANDS)
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    browsers.resolve()
    assert.equal((await pending).recorded, true)
    checkPushVerification(f.input(), f.options)
  } finally { preparation.resolve(); checks.resolve(); saves.resolve(); vitest.resolve(); browsers.resolve(); await pending }
})

test('a failed browser lane drains its running sibling and prevents publication with explicit parallel scheduling', async t => {
  const f = fixture(t)
  f.env.CI = ''
  f.env.CRYKIT_BROWSER_PHASE_CONCURRENCY = '2'
  const phase = VERIFICATION_COMMANDS.slice(4)
  for (const failedCommand of phase) {
    await verifyIntegration(f.options)
    const sibling = Promise.withResolvers()
    const commands = []
    let settled = false
    const pending = verifyIntegration({ ...f.options, run: async command => {
      commands.push(command)
      if (command === failedCommand) throw new Error(`Synthetic ${command} failure`)
      if (phase.includes(command)) await sibling.promise
    } })
    pending.then(() => { settled = true }, () => { settled = true })
    const rejected = assert.rejects(pending, new RegExp(`Synthetic ${failedCommand} failure`))
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(settled, false)
      assert.deepEqual(commands, VERIFICATION_COMMANDS)
      assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
      sibling.resolve()
      await rejected
      assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    } finally { sibling.resolve(); await rejected }
  }
})

test('serial browser phases finish in order and attempt both even after failure', async t => {
  const f = fixture(t)
  const env = { ...f.env, CI: '', CRYKIT_BROWSER_PHASE_CONCURRENCY: '1' }
  const guest = 'test:e2e', account = 'test:e2e:accounts:remaining'
  const path = verificationRecordPath(verificationContext(f.cwd, env))
  for (const failed of [undefined, guest, account]) {
    const events = []
    const generalStarted = Promise.withResolvers(), releaseGeneral = Promise.withResolvers()
    const messages = []
    const pending = verifyIntegration({ ...f.options, env, report: message => messages.push(message), run: async command => {
      if (command !== guest && command !== account) return
      events.push(`start ${command}`)
      if (command === guest) { generalStarted.resolve(); await releaseGeneral.promise }
      events.push(`finish ${command}`)
      if (command === failed) throw new Error(`Synthetic ${command} failure`)
    } })
    const outcome = failed ? assert.rejects(pending, new RegExp(`Synthetic ${failed} failure`)) : pending
    try {
      await generalStarted.promise
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(events, [`start ${guest}`])
      assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    } finally { releaseGeneral.resolve(); await outcome }
    assert.deepEqual(events, [`start ${guest}`, `finish ${guest}`, `start ${account}`, `finish ${account}`])
    assert.ok(messages.some(message => message.includes('Browser phase concurrency=1')))
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).browserPhaseConcurrency, 1)
    if (failed) assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
    else checkPushVerification(f.input(), f.options)
  }
})

test('real npm prerequisites finish before Vitest and archives finish before concurrent browsers', async t => {
  const f = fixture(t)
  const events = join(f.directory, 'events')
  mkdirSync(events)
  const stages = ['prepare', 'checks', 'saves', 'vitest', 'browser', 'accounts']
  writeFileSync(join(f.cwd, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(VERIFICATION_COMMANDS.map((command, i) => [command, `node stages.mjs ${stages[i]}`])) }))
  writeFileSync(join(f.cwd, 'stages.mjs'), `
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
const READY_TIMEOUT_MS = 5_000
const POLL_INTERVAL_MS = 10
const marker = name => join(process.env.CRYKIT_VERIFICATION_FIXTURE, name)
const mark = name => writeFileSync(marker(name), 'Passed')
const stage = process.argv[2]
if (stage === 'prepare') mark('prepared')
else {
  assert.ok(existsSync(marker('prepared')))
  const names = ['browser', 'accounts']
  if (stage === 'checks') assert.equal(existsSync(marker('vitest')), false)
  else assert.ok(existsSync(marker('checks-passed')))
  if (stage === 'vitest') assert.ok(existsSync(marker('saves-passed')))
  if (stage === 'saves') assert.equal(existsSync(marker('vitest')), false)
  if (names.includes(stage)) assert.ok(existsSync(marker('vitest-passed')))
  else for (const name of names) assert.equal(existsSync(marker(name)), false)
  mark(stage)
  const deadline = Date.now() + READY_TIMEOUT_MS
  for (const name of names.includes(stage) ? names : []) {
    while (!existsSync(marker(name))) {
      if (Date.now() > deadline) throw new Error('Verification did not overlap: ' + name)
      await setTimeout(POLL_INTERVAL_MS)
    }
  }
  mark(stage + '-passed')
}
`)
  f.git(['add', 'package.json', 'stages.mjs'])
  f.git(['commit', '--quiet', '-m', 'Synthetic verification stages', '--', 'package.json', 'stages.mjs'])
  const result = await verifyIntegration({ ...f.options, run: undefined, env: { ...f.env, CRYKIT_VERIFICATION_FIXTURE: events } })
  assert.equal(result.recorded, true)
  checkPushVerification(f.input(), f.options)
})

test('a real npm prerequisite failure leaves long consumers unstarted and publication blocked', async t => {
  const f = fixture(t)
  const events = join(f.directory, 'events')
  mkdirSync(events)
  const stages = ['prepare', 'checks', 'saves', 'vitest', 'browser', 'accounts']
  writeFileSync(join(f.cwd, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(VERIFICATION_COMMANDS.map((command, i) => [command, `node stages.mjs ${stages[i]}`])) }))
  writeFileSync(join(f.cwd, 'stages.mjs'), `
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const stage = process.argv[2]
writeFileSync(join(process.env.CRYKIT_VERIFICATION_FIXTURE, stage), 'Started')
if (stage === 'checks') throw new Error('Synthetic source audit failure')
`)
  f.git(['add', 'package.json', 'stages.mjs'])
  f.git(['commit', '--quiet', '-m', 'Synthetic failing prerequisite', '--', 'package.json', 'stages.mjs'])
  await verifyIntegration(f.options)
  await assert.rejects(verifyIntegration({ ...f.options, run: undefined, env: { ...f.env, CRYKIT_VERIFICATION_FIXTURE: events } }), /check:deterministic:base failed/)
  assert.equal(readFileSync(join(events, 'prepare'), 'utf8'), 'Started')
  assert.equal(readFileSync(join(events, 'checks'), 'utf8'), 'Started')
  for (const stage of ['saves', 'vitest', 'browser', 'accounts']) assert.throws(() => readFileSync(join(events, stage)), { code: 'ENOENT' })
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})

test('dirty development verification runs both suites without authorizing publication', async t => {
  const f = fixture(t)
  writeFileSync(join(f.cwd, 'untracked.txt'), 'Uncommitted source\n')
  const commands = []
  const result = await verifyIntegration({ ...f.options, run: async command => { commands.push(command) } })
  assert.equal(result.recorded, false)
  assert.deepEqual(commands, VERIFICATION_COMMANDS)
  f.git(['add', 'untracked.txt'])
  f.git(['commit', '--quiet', '-m', 'New source', '--', 'untracked.txt'])
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})

test('source mutation and a changed committed tree during verification create no success', async t => {
  const f = fixture(t)
  await assert.rejects(verifyIntegration({ ...f.options, run: async command => {
    if (command === 'check:deterministic:base') {
      writeFileSync(join(f.cwd, 'fixture.txt'), 'Source changed while checking\n')
      f.git(['add', 'fixture.txt'])
      f.git(['commit', '--quiet', '-m', 'Changed during verification', '--', 'fixture.txt'])
    }
  } }), /Source changed/)
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})

test('publication checks actual pushed trees across worktrees and every ref in a push', async t => {
  const f = fixture(t)
  const main = f.git(['rev-parse', 'HEAD'])
  await verifyIntegration(f.options)
  const task = join(f.directory, 'task')
  f.git(['worktree', 'add', '--quiet', '-b', 'task', task])
  writeFileSync(join(task, 'fixture.txt'), 'Task source\n')
  f.git(['add', 'fixture.txt'], task)
  f.git(['commit', '--quiet', '-m', 'Task change', '--', 'fixture.txt'], task)
  const taskHead = f.git(['rev-parse', 'HEAD'], task)
  const updates = f.input(main) + f.input(taskHead, 'task')
  assert.throws(() => checkPushVerification(updates, f.options), /refs\/heads\/task: full verification/)
  await verifyIntegration({ ...f.options, cwd: task })
  checkPushVerification(updates, f.options)
})

test('malformed, wrong runtime, incomplete, and wrong-version records are rejected', async t => {
  const f = fixture(t)
  await verifyIntegration(f.options)
  const path = verificationRecordPath(verificationContext(f.cwd, f.env))
  const valid = JSON.parse(readFileSync(path, 'utf8'))
  for (const record of [
    '{',
    JSON.stringify({ ...valid, version: valid.version + 1 }),
    JSON.stringify({ ...valid, runtime: { ...valid.runtime, node: 'different' } }),
    JSON.stringify({ ...valid, commands: ['check'] }),
    JSON.stringify({ ...valid, commands: ['check', 'test:e2e'] }),
    JSON.stringify({ ...valid, completedAt: 'invalid' }),
    JSON.stringify({ ...valid, tree: ZERO_OID }),
  ]) {
    writeFileSync(path, record)
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  }
})

test('empty input and deletion need no verification; malformed updates fail closed', t => {
  const f = fixture(t)
  checkPushVerification('', f.options)
  checkPushVerification(`(delete) ${ZERO_OID} refs/heads/old ${f.git(['rev-parse', 'HEAD'])}\n`, f.options)
  for (const input of ['garbage', 'HEAD --help refs/heads/main ' + ZERO_OID, `HEAD ${ZERO_OID} refs/heads/main invalid`]) {
    assert.throws(() => checkPushVerification(input, f.options), /Invalid pre-push/)
  }
})

test('verification records cannot authorize a different repository', async t => {
  const first = fixture(t)
  const second = fixture(t)
  second.env.XDG_CACHE_HOME = first.env.XDG_CACHE_HOME
  await verifyIntegration(first.options)
  assert.equal(first.git(['rev-parse', 'HEAD^{tree}']), second.git(['rev-parse', 'HEAD^{tree}']))
  assert.throws(() => checkPushVerification(second.input(), second.options), /missing or stale/)
})

test('CLI documents both modes and rejects filtering, positional arguments, and missing Git', t => {
  const f = fixture(t)
  for (const script of ['verify-integration.mjs', 'check-push-verification.mjs']) {
    const cli = (args, env = f.env) => execFileSync(process.execPath, [scriptPath(script), ...args], { cwd: f.cwd, env, input: '', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    for (const flag of ['-h', '--help']) {
      const help = cli([flag])
      assert.match(help, /Usage:/)
      if (script === 'verify-integration.mjs') assert.match(help, /CRYKIT_BROWSER_PHASE_CONCURRENCY/)
    }
    for (const args of [['--grep', 'summons'], ['--help='], ['--', 'summons.spec.ts']]) assert.throws(() => cli(args), error => error.status === 2 && error.stdout === '')
    if (script === 'verify-integration.mjs') assert.throws(() => cli([], { ...f.env, PATH: '' }), error => error.status === 3 && /Git is required/.test(error.stderr))
    else assert.equal(cli(['--']), '')
  }
})

test('full verification rejects invalid native resources before coordination or preparation', t => {
  const f = fixture(t)
  for (const overrides of [{ CRYKIT_NATIVE_TEST_CONCURRENCY: '3' }, { CI: '1', CRYKIT_NATIVE_TEST_CONCURRENCY: '1' }]) {
    assert.throws(() => execFileSync(process.execPath, [scriptPath('verify-integration.mjs')], {
      cwd: f.cwd, env: { ...f.env, ...overrides, CRYKIT_WT_QUEUE: join(f.cwd, 'must-not-run') }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    }), error => error.status === 2 && /CRYKIT_NATIVE_TEST_CONCURRENCY/.test(error.stderr))
    assert.equal(existsSync(join(f.cwd, '.account-tests')), false)
  }
})

test('invalid browser phase concurrency rejects before CLI coordination or direct verification', async t => {
  const f = fixture(t)
  const base = { ...f.env, CI: '', CRYKIT_WT_QUEUE: join(f.cwd, 'must-not-run') }
  delete base.CRYKIT_NATIVE_TEST_CONCURRENCY
  for (const [CI, value] of [['', ''], ['', '3'], ['', '01'], ['1', '1'], ['1', '2']]) {
    const env = { ...base, CI, CRYKIT_BROWSER_PHASE_CONCURRENCY: value }
    assert.throws(() => execFileSync(process.execPath, [scriptPath('verify-integration.mjs')], {
      cwd: f.cwd, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    }), error => error.status === 2 && /CRYKIT_BROWSER_PHASE_CONCURRENCY/.test(error.stderr))
    await assert.rejects(verifyIntegration({ ...f.options, env }), error => error.exitCode === 2 && /CRYKIT_BROWSER_PHASE_CONCURRENCY/.test(error.message))
    assert.equal(existsSync(env.XDG_CACHE_HOME), false)
  }
})

test('the actual pre-push hook blocks an unverified tree and permits a verified local publication', async t => {
  const f = fixture(t)
  mkdirSync(join(f.cwd, 'scripts'))
  mkdirSync(join(f.cwd, '.githooks'))
  mkdirSync(join(f.cwd, 'e2e'))
  const files = ['integration-verification.mjs', 'check-push-verification.mjs', 'check-e2e-contracts.mjs', 'verification-coordination.mjs', 'verification-error.mjs', 'verification-checkpoints.mjs', 'verification-playwright.mjs', 'verification-plan.mjs', 'verification-repairs.mjs', 'vitest-verification.mjs']
  for (const name of files) copyFileSync(scriptPath(name), join(f.cwd, 'scripts', name))
  writeFileSync(join(f.cwd, 'scripts/privacy-check.mjs'), '// Synthetic privacy check\n')
  copyFileSync(fileURLToPath(new URL('../.githooks/pre-push', import.meta.url)), join(f.cwd, '.githooks/pre-push'))
  chmodSync(join(f.cwd, '.githooks/pre-push'), 0o755)
  writeFileSync(join(f.cwd, 'e2e/feature.spec.ts'), "const path = referencePath('base:monster:1')\n")
  const paths = [...files.map(name => `scripts/${name}`), 'scripts/privacy-check.mjs', '.githooks/pre-push', 'e2e/feature.spec.ts']
  f.git(['add', ...paths])
  f.git(['commit', '--quiet', '-m', 'Install publication hook', '--', ...paths])
  f.git(['config', 'core.hooksPath', '.githooks'])
  const remote = join(f.directory, 'remote.git')
  f.git(['init', '--bare', '--quiet', remote])
  f.git(['remote', 'add', 'origin', remote])
  assert.throws(() => f.git(['push', 'origin', 'HEAD:refs/heads/main']), error => /missing or stale/.test(error.stderr))
  assert.equal(f.git(['ls-remote', '--heads', 'origin']), '')
  await verifyIntegration(f.options)
  f.git(['push', 'origin', 'HEAD:refs/heads/main'])
  assert.match(f.git(['ls-remote', '--heads', 'origin']), new RegExp(f.git(['rev-parse', 'HEAD'])))
})

test('explicit resume retains passing phases after browser failure and keeps publication blocked until complete', async t => {
  const f = fixture(t)
  const commands = []
  let fail = true
  const run = async command => {
    commands.push(command)
    if (command === 'test:e2e' && fail) throw new Error('browser failure')
  }
  await assert.rejects(verifyIntegration({ ...f.options, run }), /browser failure/)
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  commands.length = 0
  fail = false
  const result = await verifyIntegration({ ...f.options, run, resume: true })
  assert.deepEqual(commands, ['prepare:verification', 'test:e2e'])
  assert.deepEqual(result.checkpoints.recovered, ['test:e2e'])
  checkPushVerification(f.input(), f.options)
})

function repairFixture(t) {
  const f = fixture(t)
  delete f.env.CI
  const executed = []
  const files = {
    'vitest:node': undefined, 'vitest:native-1': undefined,
    'guest:1/2': ['e2e/first.spec.ts'], 'guest:2/2': ['e2e/second.spec.ts'],
    'accounts:1/1': ['e2e/accounts/profile.spec.ts'], 'saves:1/1': ['e2e/local-save-performance.spec.ts'],
  }
  const commit = changes => {
    for (const [path, content] of Object.entries(changes)) {
      mkdirSync(join(f.cwd, path, '..'), { recursive: true })
      writeFileSync(join(f.cwd, path), content)
    }
    f.git(['add', '--', ...Object.keys(changes)])
    f.git(['commit', '--quiet', '-m', 'Fixture edit', '--', ...Object.keys(changes)])
  }
  commit({
    'e2e/first.spec.ts': "import './helper'", 'e2e/second.spec.ts': 'second',
    'e2e/helper.ts': "import './nested'", 'e2e/nested.ts': 'initial',
    'e2e/accounts/profile.spec.ts': "import '../nested'", 'e2e/local-save-performance.spec.ts': 'saves',
    'src/ui/view.test.tsx': 'initial', 'src/ui/view.tsx': 'app',
  })
  const verify = async ({ fail, ...options } = {}) => {
    executed.length = 0
    const group = prefix => ({ partitioned: true, execute: async session => {
      for (const [id, sources] of Object.entries(files)) if (id.startsWith(prefix)) {
        await session.run(id, async directory => {
          executed.push(id)
          if (id === fail) throw new Error('fixture failure')
          writeFileSync(join(directory, 'evidence'), id)
        }, directory => assert.equal(readFileSync(join(directory, 'evidence'), 'utf8'), id), sources)
      }
    } })
    return verifyIntegration({ ...f.options, ifNeeded: true, ...options,
      run: async command => { executed.push(command) },
      createPlan: options => ({ ...f.options.createPlan(options),
        [VERIFICATION_COMMANDS[2]]: group('saves:'), [VERIFICATION_COMMANDS[3]]: group('vitest:'),
        [VERIFICATION_COMMANDS[4]]: group('guest:'), [VERIFICATION_COMMANDS[5]]: group('accounts:'),
      }),
    })
  }
  return { ...f, verify, executed, commit }
}

test('a browser repair revalidates unaffected partitions and retries failed ones before publishing the new tree', async t => {
  const f = repairFixture(t)
  await assert.rejects(f.verify({ fail: 'guest:2/2' }), /fixture failure/)
  f.commit({ 'e2e/first.spec.ts': "import './helper'\n// Changed assertion without changing the manifest" })
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  const result = await f.verify()
  assert.deepEqual(f.executed, [...VERIFICATION_COMMANDS.slice(0, 2), 'guest:1/2', 'guest:2/2'])
  assert.deepEqual(result.checkpoints.reused.sort(), ['accounts:1/1', 'saves:1/1', 'vitest:native-1', 'vitest:node'])
  checkPushVerification(f.input(), f.options)
  f.commit({ 'src/ui/view.test.tsx': 'new assertion' })
  await f.verify({ ifNeeded: false, resume: true })
  assert.deepEqual(f.executed, [...VERIFICATION_COMMANDS.slice(0, 2), 'vitest:node'])
  checkPushVerification(f.input(), f.options)
})

test('browser helpers invalidate transitive users and shared inputs or discovery changes require the full plan', t => {
  const f = repairFixture(t)
  const scope = edit => {
    const previous = f.git(['rev-parse', 'HEAD^{tree}'])
    f.commit(edit)
    return repairScope(f.cwd, previous, f.git(['rev-parse', 'HEAD^{tree}']))
  }
  const allows = scope({ 'e2e/nested.ts': 'changed' })
  assert.equal(allows('guest:1/2', ['e2e/first.spec.ts']), false)
  assert.equal(allows('accounts:1/1', ['e2e/accounts/profile.spec.ts']), false)
  assert.equal(allows('guest:2/2', ['e2e/second.spec.ts']), true)
  assert.equal(allows('guest:2/2', []), false)
  assert.equal(allows('vitest:node'), true)
  assert.equal(scope({ 'src/ui/view.tsx': "import '../../e2e/helper'" }), undefined)
  assert.equal(scope({ 'e2e/nested.ts': 'shared' }), undefined)
  assert.equal(scope({ 'e2e/added.spec.ts': 'new' }), undefined)
})

test('a changed input identity prevents partial reuse even when the Git tree is unchanged', async t => {
  const f = fixture(t)
  let input = 'installation-a'
  let prepared = 'build-a'
  const commands = []
  const options = { ...f.options, readInstalled: () => input, readPrepared: () => prepared, run: async command => { commands.push(command) } }
  await verifyIntegration(options)
  for (const change of [() => { input = 'installation-b' }, () => { prepared = 'build-b' }]) {
    commands.length = 0
    change()
    await verifyIntegration({ ...options, resume: true })
    assert.deepEqual(commands, VERIFICATION_COMMANDS)
  }
})

test('dirty verification cannot seed clean checkpoints for the unchanged committed tree', async t => {
  const f = fixture(t)
  writeFileSync(join(f.cwd, 'untracked.txt'), 'dirty')
  await verifyIntegration(f.options)
  rmSync(join(f.cwd, 'untracked.txt'))
  const commands = []
  await verifyIntegration({ ...f.options, resume: true, run: async command => commands.push(command) })
  assert.deepEqual(commands, VERIFICATION_COMMANDS)
})

test('input changes during verification block publication even after all commands pass', async t => {
  const f = fixture(t)
  for (const [reader, label] of [['readInstalled', 'installed tools'], ['readPrepared', 'prepared outputs']]) {
    let input = 'a'
    await assert.rejects(verifyIntegration({ ...f.options, [reader]: () => input, run: async command => {
      if (command === 'test:vitest:prepared') input = 'b'
    } }), new RegExp(`inputs changed.*${label}`))
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  }
})

test('a second verifier cannot overwrite an active attempt while it prepares inputs', async t => {
  const f = fixture(t)
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  const first = verifyIntegration({ ...f.options, run: async command => {
    if (command === 'prepare:verification') { ready.resolve(); await release.promise }
  } })
  await ready.promise
  const path = verificationRecordPath(verificationContext(f.cwd, f.env))
  const attempt = JSON.parse(readFileSync(path, 'utf8')).attempt
  try {
    await assert.rejects(verifyIntegration(f.options), /already active/)
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).attempt, attempt)
  } finally { release.resolve(); await first }
})

test('input drift invalidates retained checkpoints even if the original installation is restored later', async t => {
  const f = fixture(t)
  let installed = 'original'
  const readInstalled = () => installed
  await assert.rejects(verifyIntegration({ ...f.options, readInstalled, run: async command => {
    if (command === 'test:vitest:prepared') { installed = 'changed'; throw new Error('interrupted after installation change') }
  } }), /inputs changed/)
  installed = 'original'
  const commands = []
  await verifyIntegration({ ...f.options, readInstalled, resume: true, run: async command => commands.push(command) })
  assert.deepEqual(commands, VERIFICATION_COMMANDS)
})

test('installation changes during preparation cannot seed checkpoints under the previous identity', async t => {
  const f = fixture(t)
  let installation = 'A'
  await assert.rejects(verifyIntegration({ ...f.options, readInstalled: () => installation, run: async command => {
    if (command === 'prepare:verification') installation = 'B'
    if (command === 'test:vitest:prepared') throw new Error('later failure')
  } }), /inputs changed/)
  installation = 'A'
  const commands = []
  await verifyIntegration({ ...f.options, readInstalled: () => installation, resume: true, run: async command => commands.push(command) })
  assert.deepEqual(commands, VERIFICATION_COMMANDS)
})

test('publication rejects missing, duplicated, or bogus checkpoint coverage', async t => {
  const f = fixture(t)
  await verifyIntegration(f.options)
  const path = verificationRecordPath(verificationContext(f.cwd, f.env))
  const valid = JSON.parse(readFileSync(path, 'utf8'))
  for (const executed of [[VERIFICATION_COMMANDS[1]], [...valid.checkpoints.executed, valid.checkpoints.executed[0]], ['bogus']]) {
    writeFileSync(path, JSON.stringify({ ...valid, checkpoints: { executed, reused: [] } }))
    assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
  }
})

test('lost coordinator ownership before checkpoint acceptance blocks publication', async t => {
  const f = fixture(t)
  const coordinator = join(f.directory, 'owner')
  const state = join(f.directory, 'owner-state')
  writeFileSync(state, 'owned')
  writeFileSync(coordinator, `#!${process.execPath}\nconst fs=require('node:fs');process.stdout.write(JSON.stringify({action:fs.readFileSync(${JSON.stringify(state)},'utf8')}))`)
  chmodSync(coordinator, 0o755)
  const env = { ...f.env, CRYKIT_WT_QUEUE: coordinator, WT_QUEUE_VERIFICATION_TOKEN: 'synthetic' }
  await assert.rejects(coordinateVerification(() => verifyIntegration({ ...f.options, env, run: async command => {
    if (command === 'check:deterministic:base') writeFileSync(state, 'inspect')
  } }), { cwd: f.cwd, env }), /did not confirm ownership/)
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})

test('an empty required phase cannot create a successful publication record', async t => {
  const f = fixture(t)
  await assert.rejects(verifyIntegration({ ...f.options, createPlan: options => ({ ...f.options.createPlan(options),
    'test:e2e': { partitioned: true, execute: async () => {} },
  }) }), /Incomplete verification coverage/)
  assert.throws(() => checkPushVerification(f.input(), f.options), /missing or stale/)
})
