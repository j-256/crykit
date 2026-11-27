import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const OLD_ENTRY = 'assets/__accounts-proof/account-workspace.html'
const OLD_CHUNK = 'assets/__accounts-proof/assets/old-chunk.js'
const sha256 = value => createHash('sha256').update(value).digest('hex')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'crykit-compact-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const input = join(root, 'old')
  const proof = join(root, 'proof')
  await mkdir(join(input, 'assets/__accounts-proof/assets'), { recursive: true })
  await mkdir(join(proof, 'assets'), { recursive: true })
  await writeFile(join(input, OLD_ENTRY), 'unchanged HTML')
  await writeFile(join(input, OLD_CHUNK), 'unchanged chunk')
  const files = { [OLD_ENTRY]: sha256('unchanged HTML'), [OLD_CHUNK]: sha256('unchanged chunk') }
  const manifest = JSON.stringify({ files })
  return { root, input, proof, files, manifest }
}

test('the pinned manifest digest rejects substituted history', async t => {
  const { parseOldManifest } = await import('./compact-writer-qualification.mjs')
  const { manifest } = await fixture(t)
  assert.throws(() => parseOldManifest(manifest + ' ', sha256(manifest)), /Old asset manifest SHA-256 mismatch/)
})

test('manifest refuses malformed hashes, paths that can escape and a missing entry', async t => {
  const { parseOldManifest } = await import('./compact-writer-qualification.mjs')
  const { files } = await fixture(t)
  for (const invalid of [
    { ...files, '../escape.js': sha256('escape') },
    { ...files, 'assets/__accounts-proof/assets/../escape.js': sha256('escape') },
    { ...files, 'assets\\__accounts-proof\\assets\\escape.js': sha256('escape') },
    { ...files, [OLD_CHUNK]: 'not a SHA-256' },
    { [OLD_CHUNK]: files[OLD_CHUNK] },
  ]) {
    const manifest = JSON.stringify({ files: invalid })
    assert.throws(() => parseOldManifest(manifest, sha256(manifest), [OLD_ENTRY]), /Invalid old asset manifest|Missing required old asset/)
  }
})

test('copies old bytes unchanged and reuses an identical candidate collision', async t => {
  const { installVerifiedFiles } = await import('./compact-writer-qualification.mjs')
  const { input, proof, files } = await fixture(t)
  await writeFile(join(proof, 'assets/old-chunk.js'), 'unchanged chunk')
  await installVerifiedFiles(input, proof, files, { [OLD_ENTRY]: 'old-account-workspace.html', [OLD_CHUNK]: 'assets/old-chunk.js' })
  assert.equal(await readFile(join(proof, 'old-account-workspace.html'), 'utf8'), 'unchanged HTML')
  assert.equal(await readFile(join(proof, 'assets/old-chunk.js'), 'utf8'), 'unchanged chunk')
  assert.equal(await readFile(join(input, OLD_ENTRY), 'utf8'), 'unchanged HTML')
})

test('fails for a changed asset, a missing asset, a symlink or a different collision', async t => {
  const { installVerifiedFiles } = await import('./compact-writer-qualification.mjs')
  const { root, input, proof, files } = await fixture(t)
  const oldChunk = join(input, OLD_CHUNK)
  const target = join(proof, 'assets/old-chunk.js')
  const install = () => installVerifiedFiles(input, proof, files, { [OLD_CHUNK]: 'assets/old-chunk.js' })
  await writeFile(oldChunk, 'changed chunk')
  await assert.rejects(install(), /SHA-256 mismatch/)
  await rm(oldChunk)
  await assert.rejects(install(), /Missing qualification asset/)
  await writeFile(join(root, 'external.js'), 'unchanged chunk')
  await symlink(join(root, 'external.js'), oldChunk)
  await assert.rejects(install(), /Symbolic links are forbidden/)
  await rm(oldChunk)
  await writeFile(oldChunk, 'unchanged chunk')
  await writeFile(target, 'different candidate bytes')
  await assert.rejects(install(), /Immutable asset collision/)
  assert.equal(await readFile(target, 'utf8'), 'different candidate bytes')
})

test('requires an explicit variant and verifies both resolved build gate values', async () => {
  const { qualificationGates, assertBuildGates } = await import('./compact-writer-qualification.mjs')
  assert.throws(() => qualificationGates(undefined), /CRYKIT_COMPACT_WRITER_VARIANT/)
  assert.throws(() => qualificationGates('off'), /CRYKIT_COMPACT_WRITER_VARIANT/)
  assert.deepEqual(qualificationGates('catalog'), { catalog: true, comparison: false })
  assert.deepEqual(qualificationGates('comparison'), { catalog: false, comparison: true })
  assert.deepEqual(qualificationGates('combined'), { catalog: true, comparison: true })
  const fixture = { __CRYKIT_COMPACT_CATALOG_QUALIFICATION__: true, __CRYKIT_MANAGED_COMPARISON_QUALIFICATION__: false }
  assert.doesNotThrow(() => assertBuildGates(fixture, { catalog: true, comparison: false }, 'candidate'))
  assert.throws(() => assertBuildGates(fixture, { catalog: false, comparison: false }, 'reader'), /reader.*catalog/)
  assert.throws(() => assertBuildGates(fixture, { catalog: true, comparison: true }, 'candidate'), /candidate.*comparison/)
  assert.throws(() => assertBuildGates({}, { catalog: false, comparison: false }, 'production'), /production.*catalog/)
})

test('requires every selected case to have one passing result', async () => {
  const { assertQualificationResults } = await import('./compact-writer-qualification.mjs')
  const passing = { title: 'writer proof', expectedStatus: 'passed', results: [{ status: 'passed' }] }
  assert.doesNotThrow(() => assertQualificationResults([passing]))
  for (const tests of [
    [],
    [{ ...passing, expectedStatus: 'skipped', results: [{ status: 'skipped' }] }],
    [{ ...passing, expectedStatus: 'failed', results: [{ status: 'failed' }] }],
    [{ ...passing, results: [] }],
    [{ ...passing, results: [{ status: 'failed' }, { status: 'passed' }] }],
  ]) assert.throws(() => assertQualificationResults(tests), /No compact qualification tests|did not execute and pass once/)
})

test('compact runtime reads only the sorted frozen SQL while ordinary acceptance reads the checkout', async t => {
  const { freezeAccountMigrations, readAccountMigrations } = await import('./account-acceptance-migrations.mjs')
  const { root } = await fixture(t)
  const checkout = join(root, 'checkout')
  const acceptance = join(root, 'snapshot')
  const source = join(checkout, 'worker/migrations')
  const frozen = join(acceptance, 'migrations')
  await mkdir(source, { recursive: true })
  await mkdir(acceptance)
  await writeFile(join(source, '0002-test.sql'), 'select 2;')
  await writeFile(join(source, '.DS_Store'), 'not a migration')
  await writeFile(join(source, 'notes.txt'), 'not a migration')
  await writeFile(join(source, '0001-test.sql'), 'select 1;')
  await freezeAccountMigrations(checkout, acceptance)
  await writeFile(join(frozen, '.DS_Store'), 'not a frozen migration')
  await writeFile(join(source, '0001-test.sql'), 'select 9;')
  const queries = migrations => migrations.map(({ name, bytes }) => [name, bytes.toString('utf8')])
  assert.deepEqual(queries(await readAccountMigrations(checkout, acceptance, true)), [
    ['0001-test.sql', 'select 1;'], ['0002-test.sql', 'select 2;'],
  ])
  assert.deepEqual(queries(await readAccountMigrations(checkout, acceptance, false)), [
    ['0001-test.sql', 'select 9;'], ['0002-test.sql', 'select 2;'],
  ])
  await rm(frozen, { recursive: true })
  await assert.rejects(readAccountMigrations(checkout, acceptance, true), /Missing frozen account SQL migrations/)
})

test('a matrix rejects a smoke-only or incomplete inventory and a filtered smoke is diagnostic', async () => {
  const { expectedQualificationCases, qualificationRunVerdict } = await import('./compact-writer-cases.mjs')
  const gates = { catalog: true, comparison: false }
  const expected = expectedQualificationCases(gates)
  assert.ok(expected.some(test => test.project === 'webkit' && test.title.includes('before upload')))
  assert.deepEqual(expected.filter(test => test.title.startsWith('qualifies full old startup')).map(test => test.project), ['desktop'])
  const passing = expected.map(test => ({ ...test, expectedStatus: 'passed', results: [{ status: 'passed' }] }))
  const smokeOnly = passing.filter(test => test.file === 'compact-writer-inputs.spec.ts' && test.project === 'desktop')
  assert.throws(() => qualificationRunVerdict('matrix', expected, smokeOnly), /Incomplete compact qualification inventory/)
  assert.throws(() => qualificationRunVerdict('matrix', expected, passing.slice(1)), /Incomplete compact qualification inventory/)
  assert.equal(qualificationRunVerdict('matrix', expected, passing), 'qualified')
  assert.equal(qualificationRunVerdict('diagnostic', expected, smokeOnly), 'diagnostic-passed')
  assert.throws(() => qualificationRunVerdict('diagnostic', expected, [
    { ...smokeOnly[0], expectedStatus: 'skipped', results: [{ status: 'skipped' }] },
  ]), /did not execute and pass once/)
})

test('a passing browser result requires the exact composed runtime files from setup', async t => {
  const { default: CompactWriterReporter } = await import('../e2e/accounts/compact-writer-reporter.mjs')
  const { qualificationSource } = await import('./compact-writer-qualification.mjs')
  const source = await qualificationSource()
  const migration = 'migrations/0001-test.sql'
  const asset = 'assets/runtime.js'
  const files = { [asset]: sha256('void 1'), [migration]: sha256('select 1;') }
  const expected = [{ project: 'desktop', file: 'compact-writer-inputs.spec.ts', title: 'immutable input smoke' }]
  const [selected] = expected

  for (const [description, mutation, error, prepare] of [
    ['unchanged snapshot', undefined, undefined],
    ['changed, removed, and added OS metadata', async directory => {
      await writeFile(join(directory, 'assets/.DS_Store'), 'edited layout')
      await rm(join(directory, '.DS_Store'))
      await writeFile(join(directory, 'migrations/.ds_store'), 'new layout')
    }, undefined, async directory => {
      await writeFile(join(directory, 'assets/.DS_Store'), 'original layout')
      await writeFile(join(directory, '.DS_Store'), 'old layout')
    }],
    ['changed migration bytes', directory => writeFile(join(directory, migration), 'select 1; -- same query'), /changed: migrations\/0001-test\.sql/],
    ['missing migration', directory => rm(join(directory, migration)), /missing: migrations\/0001-test\.sql/],
    ['additional migration', directory => writeFile(join(directory, 'migrations/0002-extra.sql'), 'select 2;'), /additional: migrations\/0002-extra\.sql/],
    ['changed JavaScript', directory => writeFile(join(directory, asset), 'void 2'), /changed: assets\/runtime\.js/],
    ['missing JavaScript', directory => rm(join(directory, asset)), /missing: assets\/runtime\.js/],
    ['additional JavaScript', directory => writeFile(join(directory, 'assets/extra.js'), 'void 0'), /additional: assets\/extra\.js/],
    ['additional ordinary dotfile', directory => writeFile(join(directory, 'assets/.build-marker'), ''), /additional: assets\/\.build-marker/],
    ['symlink with metadata name', directory => symlink(join(directory, asset), join(directory, 'assets/.DS_Store')), /Unsupported qualification asset type: assets\/\.DS_Store/],
  ]) await t.test(description, async t => {
    const { root: attempt } = await fixture(t)
    const directory = join(attempt, 'inputs')
    await mkdir(join(directory, 'assets'), { recursive: true })
    await mkdir(join(directory, 'migrations'))
    await writeFile(join(directory, asset), 'void 1')
    await writeFile(join(directory, migration), 'select 1;')
    await prepare?.(directory)
    await writeFile(join(attempt, 'inputs.json'), JSON.stringify({ source, files }))
    await writeFile(join(attempt, 'source.json'), JSON.stringify(source))
    await mutation?.(directory)

    const reporter = new CompactWriterReporter({ attempt, variant: 'comparison', selection: { mode: 'matrix' }, expected })
    reporter.onBegin(undefined, { allTests: () => [{
      parent: { project: () => ({ name: selected.project }) }, location: { file: selected.file }, title: selected.title,
      expectedStatus: 'passed', results: [{ status: 'passed' }],
    }] })
    const status = await reporter.onEnd({ status: 'passed' })
    const verdict = JSON.parse(await readFile(join(attempt, 'qualification.json'), 'utf8'))
    assert.equal(verdict.nativeStatus, 'passed')
    assert.equal(verdict.verdict, error ? 'failed' : 'qualified')
    assert.deepEqual(status, error ? { status: 'failed' } : undefined)
    if (error) assert.match(verdict.error, error)
  })
})

test('the qualification command rejects a reporter override before a selected skip can run', () => {
  const entry = fileURLToPath(new URL('./run-compact-writer-qualification.mjs', import.meta.url))
  const run = spawnSync(process.execPath, [entry, '--grep', 'skipped qualification selection', '--reporter=list'], { encoding: 'utf8' })
  assert.equal(run.status, 2, run.stderr)
  assert.match(run.stderr, /Unknown option.*--reporter/)
  assert.equal(run.stdout, '')
})

test('evidence validation rejects a symlink into the checkout before creating output', async t => {
  const { qualificationEvidenceDirectory } = await import('./compact-writer-qualification.mjs')
  const { root, input, proof } = await fixture(t)
  const link = join(root, 'evidence-link')
  await symlink(input, link)
  assert.throws(() => qualificationEvidenceDirectory(join(link, 'missing'), input), /must be outside the checkout/)
  assert.throws(() => qualificationEvidenceDirectory(join(input, 'missing'), input), /must be outside the checkout/)
  assert.equal(qualificationEvidenceDirectory(join(proof, 'new'), input), join(await realpath(proof), 'new'))
})

test('inventory mode forwards the selected project and file without running or building tests', () => {
  const entry = fileURLToPath(new URL('./run-compact-writer-qualification.mjs', import.meta.url))
  const run = spawnSync(process.execPath, [entry, '--list', 'compact-writer-inputs.spec.ts', '--project=desktop'], {
    env: {
      ...process.env,
      CRYKIT_COMPACT_WRITER_VARIANT: 'comparison',
      CRYKIT_COMPACT_OLD_INPUT: tmpdir(),
      CRYKIT_COMPACT_OLD_MANIFEST: join(tmpdir(), 'not-used-by-inventory.json'),
      CRYKIT_COMPACT_EVIDENCE_DIR: tmpdir(),
    },
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /\[desktop\] › compact-writer-inputs\.spec\.ts/)
  assert.doesNotMatch(run.stdout, /managed-comparisons-qualification\.spec\.ts|\[firefox\]|\[webkit\]|Running/)
})
