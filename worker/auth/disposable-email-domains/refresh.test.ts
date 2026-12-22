import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { URL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'

const pin = '1'.repeat(40), latest = '2'.repeat(40)
const list = 'alpha.example\nbravo.example\n', dedication = 'Synthetic dedication\n'
const upstream = 'https://github.com/disposable-email-domains/disposable-email-domains'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'crykit-blocklist-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const snapshot = join(dir, 'blocklist.json'), script = join(dir, 'refresh.mjs')
  const json = JSON.stringify({ revision: pin, sourceSha256: createHash('sha256').update(list).digest('hex'), domains: list.trimEnd().split('\n') }, null, 2) + '\n'
  await Promise.all([
    copyFile(new URL('./source.mjs', import.meta.url), join(dir, 'source.mjs')),
    copyFile(new URL('./refresh.mjs', import.meta.url), script), writeFile(snapshot, json), writeFile(join(dir, 'LICENSE.txt'), dedication),
    writeFile(join(dir, 'git'), `#!/bin/sh\n[ "$*" = 'ls-remote --refs --exit-code ${upstream}.git refs/heads/main' ] || exit 1\n[ "$REMOTE_REF" ] || exit 1\nprintf '%s\\trefs/heads/main\\n' "$REMOTE_REF"\n`, { mode: 0o700 }),
    writeFile(join(dir, 'public-source.mjs'), `globalThis.fetch = async (value) => {
      const { origin, pathname } = new URL(value)
      const match = /^\\/disposable-email-domains\\/disposable-email-domains\\/([a-f0-9]{40})\\/(disposable_email_blocklist\\.conf|LICENSE\\.txt)$/.exec(pathname)
      if (origin !== 'https://raw.githubusercontent.com' || !match || match[1] !== process.env.FETCH_REV) throw Error('Unexpected source or revision')
      return new Response(match[2] === 'LICENSE.txt' ? process.env.DEDICATION : process.env.BLOCKLIST, { status: Number(process.env.SOURCE_STATUS) })
    }`),
  ])
  const run = (args: string[], changes: Record<string, string> = {}) => spawnSync(process.execPath, ['--import', join(dir, 'public-source.mjs'), script, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: dir, REMOTE_REF: latest, FETCH_REV: latest, BLOCKLIST: list, DEDICATION: dedication, SOURCE_STATUS: '200', ...changes },
  })
  return { dir, run, snapshot, json }
}

it('accepts unrelated upstream commits and leaves the bundled list and dedication untouched', async () => {
  const { dir, run, snapshot, json } = await fixture(), before = await stat(snapshot)
  for (const arg of ['--check-latest', '-l']) {
    const result = run([arg])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(latest)
  }
  expect(await readFile(snapshot, 'utf8')).toBe(json)
  expect((await stat(snapshot)).ino).toBe(before.ino)
  expect(await readFile(join(dir, 'LICENSE.txt'), 'utf8')).toBe(dedication)
})

it('sorts before storing, preserves the original checksum, and ignores order alone for freshness', async () => {
  const { run, snapshot, json } = await fixture()
  const shuffled = { BLOCKLIST: 'bravo.example\nalpha.example\n' }
  const fresh = run(['--check-latest'], shuffled)
  expect(fresh.status, fresh.stderr).toBe(0)
  expect(await readFile(snapshot, 'utf8')).toBe(json)
  const update = run([latest], shuffled)
  expect(update.status, update.stderr).toBe(0)
  expect(JSON.parse(await readFile(snapshot, 'utf8'))).toEqual({
    revision: latest,
    sourceSha256: createHash('sha256').update(shuffled.BLOCKLIST).digest('hex'),
    normalizedSha256: createHash('sha256').update(list).digest('hex'),
    domains: ['alpha.example', 'bravo.example'],
  })
  expect(run(['--check'], shuffled).status).toBe(0)
  expect(run(['--check']).status).toBe(1)
  expect(run(['--check-latest']).status).toBe(0)
})

it('reports original line numbers for nonadjacent duplicates and malformed domains before sorting', async () => {
  const { run, snapshot, json } = await fixture()
  for (const [domain, reason] of [['bravo.example', 'Duplicate'], ['-bad.example', 'Invalid']]) {
    const result = run([latest], { BLOCKLIST: 'bravo.example\nalpha.example\n' + domain + '\n' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(reason + ' upstream domain on line 3')
    expect(await readFile(snapshot, 'utf8')).toBe(json)
  }
})

it('reports additions and upstream reversions until a reviewed revision is explicitly refreshed', async () => {
  const { run, snapshot, json } = await fixture(), updated = list + 'charlie.example\n'
  const drift = run(['--check-latest'], { BLOCKLIST: updated })
  expect(drift.status).toBe(1)
  expect(drift.stderr).toContain(`${upstream}/compare/${pin}...${latest}`)
  expect(drift.stderr).toContain(`refresh.mjs ${latest}`)
  expect(await readFile(snapshot, 'utf8')).toBe(json)
  expect(run(['--', latest], { BLOCKLIST: updated }).status).toBe(0)
  expect(run(['--check'], { BLOCKLIST: updated }).status).toBe(0)
  expect(run(['--check-latest'], { REMOTE_REF: pin, FETCH_REV: pin }).status).toBe(1)
  expect(JSON.parse(await readFile(snapshot, 'utf8')).revision).toBe(latest)
})

it('fails visibly on a changed dedication, invalid source, or unavailable public upstream', async () => {
  const { run, snapshot, json } = await fixture()
  const failures: Record<string, string>[] = [{ DEDICATION: 'New terms' }, { BLOCKLIST: 'BAD\n' }, { SOURCE_STATUS: '503' }, { REMOTE_REF: '' }, { REMOTE_REF: 'invalid' }]
  for (const inputs of failures) {
    const result = run(['--check-latest'], inputs)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(upstream)
    expect(result.stderr).toContain('refresh.mjs --check-latest')
  }
  expect(await readFile(snapshot, 'utf8')).toBe(json)
})

it('keeps latest, pinned checks, and explicit update modes distinct', async () => {
  const { run, dir } = await fixture()
  for (const args of [[], ['--check-latest', latest], ['--check', '--check-latest'], ['not-a-revision'], ['--unknown']]) expect(run(args).status).toBe(2)
  for (const arg of ['-h', '--help']) expect(run([arg]).stdout).toContain('--check-latest')
  expect(run(['-c'], { FETCH_REV: pin }).status).toBe(0)
  expect(run([pin, '--check'], { FETCH_REV: pin }).status).toBe(0)
  expect(run(['-c', latest]).status).toBe(1)
  expect(run(['--check-latest'], { PATH: join(dir, 'missing') }).status).toBe(3)
})
