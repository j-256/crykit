import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfigFromFile } from 'vite'
import { BaseSequencer } from 'vitest/node'
import NativeTestSequencer from './native-test-sequencer.ts'

const root = '/synthetic-project'
const spec = (path, project = 'worker') => ({ moduleId: join(root, path), project: { name: project } })
const partition = (files, index, count = 2) => new NativeTestSequencer({ config: { root, shard: { index, count } } }).shard(files)

async function configuredSequencer({ ci, native, hosted } = {}) {
  const environment = { CI: ci, CRYKIT_NATIVE_TEST_PARTITION: native, CRYKIT_HOSTED_PERSISTENCE_PARTITION: hosted }
  const original = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]))
  function setEnvironment(values) {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  try {
    setEnvironment(environment)
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, 'vite.config.ts')
    assert.ok(loaded)
    return loaded.config.test.sequence?.sequencer
  } finally {
    setEnvironment(original)
  }
}

test('balances expensive fixtures without omitting new files or overlapping projects', async () => {
  const files = [spec('src/persistence/conflicts.test.ts', 'persistence-service'), spec('src/persistence/lineage-conflicts.test.ts', 'persistence-service'), spec('src/persistence/mapping-bulk-conflicts.test.ts', 'persistence-service'), spec('worker/new.test.ts'), spec('worker/new.test.ts', 'future-project')]
  const first = await partition(files, 1), second = await partition(files, 2)
  assert.equal(first.includes(files[0]), true)
  assert.equal(second.includes(files[1]), true)
  assert.equal(second.includes(files[2]), true)
  assert.equal(new Set([...first, ...second]).size, files.length)
  assert.equal(first.length + second.length, files.length)
  assert.deepEqual(await partition([...files].reverse(), 1), first)
  assert.deepEqual(await partition([...files].reverse(), 2), second)
})

test('empty, filtered and additional shards still partition every discovered specification once', async () => {
  for (const files of [[], [spec('worker/unknown.test.ts')], [spec('worker/a.test.ts'), spec('worker/b.test.ts'), spec('worker/c.test.ts')]]) {
    for (const count of [1, 2, 4]) {
      const shards = await Promise.all(Array.from({ length: count }, (_, index) => partition(files, index + 1, count)))
      assert.equal(shards.flat().length, files.length)
      assert.equal(new Set(shards.flat()).size, files.length)
      for (const file of files) assert.ok(shards.flat().includes(file))
    }
  }
})

test('hosted persistence balances nine bins independently of discovery order and cached timings', async () => {
  const Sequencer = await configuredSequencer({ ci: 'true', hosted: 'balanced' }) ?? BaseSequencer
  const recovery = spec('src/persistence/signin-reconciliation-recovery.test.ts', 'persistence-service')
  const conflicts = spec('src/persistence/conflicts.test.ts', 'persistence-service')
  const unknown = (suffix, project = 'persistence') => spec(`src/persistence/extra-${suffix}.test.ts`, project)
  const a = unknown('a'), aService = unknown('a', 'persistence-service')
  const b = unknown('b'), c = unknown('c'), d = unknown('d'), e = unknown('e')
  const f = unknown('f'), g = unknown('g'), h = unknown('h')
  const files = [h, conflicts, aService, e, c, recovery, g, a, b, d, f]
  const shardCount = 9
  const assign = (discovered, cache) => Promise.all(Array.from({ length: shardCount }, (_, offset) =>
    new Sequencer({ config: { root, shard: { index: offset + 1, count: shardCount } }, cache }).shard(discovered)))

  const bins = await assign(files)
  // Unknown files must grow their bin's cost, including a new project at the same path
  assert.deepEqual(bins, [[recovery], [conflicts], [a, g], [aService, h], [b], [c], [d], [e], [f]])
  assert.equal(bins.flat().length, files.length)
  assert.deepEqual(new Set(bins.flat()), new Set(files))
  const staleCache = { getTestSpecificationResult() { throw new Error('Placement read cached timings') } }
  assert.deepEqual(await assign([...files].reverse(), staleCache), bins)
  const emptyBins = Array.from({ length: shardCount }, () => [])
  assert.deepEqual(await assign([aService]), [[aService], ...emptyBins.slice(1)])
  assert.deepEqual(await assign([]), emptyBins)
})

const readHostedWorkflow = () => readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8')

test('the hosted worker matrix assigns every file once and installs Chromium only for recovery', async () => {
  const workflow = readHostedWorkflow()
  const recovery = 'worker/jobs/service-recovery-browser.test.ts'
  const list = (...filters) => JSON.parse(execFileSync(process.execPath, [
    'node_modules/vitest/vitest.mjs', 'list', '--project', 'worker', ...filters, '--filesOnly', '--json',
  ], { encoding: 'utf8' })).map(entry => entry.file)
  const all = list()
  const regular = list('--exclude=' + recovery).map(file => ({ moduleId: file }))
  const covered = list(recovery)
  assert.deepEqual(covered, [join(process.cwd(), recovery)])
  const rows = [...workflow.matchAll(/name: '([^']+)', script: 'test:worker -- ([^']+)'/g)]
  assert.deepEqual(rows.filter(row => row[2] === recovery).map(row => row[1]), ['worker recovery browser'])
  assert.match(workflow, /name: Install native recovery test browser\n\s+if: matrix\.check\.name == 'worker recovery browser'\n/)
  for (const [, name, command] of rows.filter(row => row[2] !== recovery)) {
    const shard = /^(\d+)\/(\d+)$/.exec(name.replace(/^worker /, ''))
    assert.ok(shard, name)
    assert.equal(command, '--exclude=' + recovery + ' --shard=' + shard[0])
    // Vitest list discovers the files before sharding; use the hosted runner's default sequencer on that inventory
    const sequencer = new BaseSequencer({ config: { root: process.cwd(), shard: { index: Number(shard[1]), count: Number(shard[2]) } } })
    covered.push(...(await sequencer.shard(regular)).map(spec => spec.moduleId))
  }
  assert.deepEqual(covered.sort(), all.sort())
})

function assertNumberedPersistenceMatrix(workflow, shardCount) {
  const numbered = [...workflow.matchAll(/^\s*- \{ name: 'persistence (\d+)\/(\d+)', script: '([^']+)' \}$/gm)]
  const command = 'test:persistence -- --exclude="src/persistence/sync-integration*.test.ts"'
  assert.deepEqual(numbered.map(match => match.slice(1)), Array.from({ length: shardCount }, (_, index) => {
    const shard = index + 1
    return [String(shard), String(shardCount), command + ' --shard=' + shard + '/' + shardCount]
  }))
  // Count names outside the exact flow rows so an extra block row cannot evade the contract
  const names = [...workflow.matchAll(/(?:^[ \t]*(?:-[ \t]+)?|[,{][ \t]*)(?:name|'name'|"name"):[ \t]*['"]?(persistence \d+\/\d+)(?=['"]?[ \t]*(?:[,}#]|$))/gm)]
    .map(match => match[1])
  assert.deepEqual(names, numbered.map(match => 'persistence ' + match[1] + '/' + match[2]), 'Unexpected numbered persistence job')
}

test('the hosted workflow enables balanced placement for the complete numbered persistence matrix', () => {
  const workflow = readHostedWorkflow()
  const shardCount = 9
  assertNumberedPersistenceMatrix(workflow, shardCount)
  const marker = workflow.split('\n').find(line => line.trimStart().startsWith('CRYKIT_HOSTED_PERSISTENCE_PARTITION:'))
  assert.ok(marker?.includes("startsWith(matrix.check.name, 'persistence ') && endsWith(matrix.check.name, '/" + shardCount + "') && 'balanced' || ''"))
  assert.match(workflow, /name: 'persistence sync', script: 'test:persistence -- src\/persistence\/sync-integration'/)
})

test('the numbered persistence matrix rejects an extra YAML block row', () => {
  const workflow = readHostedWorkflow().replace(/^([ \t]+)(- \{ name: 'persistence 9\/9'.*)$/m, [
    '$1$2',
    "$1- name: 'persistence 10/10'",
    '$1  script: \'test:persistence -- --exclude="src/persistence/sync-integration*.test.ts" --shard=10/10\'',
  ].join('\n'))
  assert.throws(() => assertNumberedPersistenceMatrix(workflow, 9), /Unexpected numbered persistence job/)
})

test('placement markers select hosted CI or local native costs only in their intended environment', async () => {
  // These fixtures rank in opposite order under the local and hosted cost tables
  const copiedJourney = spec('src/persistence/copied-conflict-journey.test.ts', 'persistence-service')
  const lineageConflicts = spec('src/persistence/lineage-conflicts.test.ts', 'persistence-service')
  const firstBin = Sequencer => new (Sequencer ?? BaseSequencer)({ config: { root, shard: { index: 1, count: 2 } } }).shard([copiedJourney, lineageConflicts])

  assert.deepEqual(await firstBin(await configuredSequencer({ native: 'balanced', hosted: 'balanced' })), [lineageConflicts])
  assert.deepEqual(await firstBin(await configuredSequencer({ ci: 'true', native: 'balanced', hosted: 'balanced' })), [copiedJourney])
  assert.equal(await configuredSequencer({ hosted: 'balanced' }), undefined)
  assert.equal(await configuredSequencer({ ci: 'true', native: 'balanced' }), undefined)
  assert.equal(await configuredSequencer({ ci: 'true', hosted: 'true' }), undefined)
})
