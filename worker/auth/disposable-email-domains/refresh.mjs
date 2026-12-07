import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { parseArgs, promisify } from 'node:util'

const command = 'node worker/auth/disposable-email-domains/refresh.mjs'
const usage = `Refresh the bundled disposable email domain list.

  ${command} REVISION
  ${command} -c|--check [REVISION]
  ${command} -l|--check-latest
  ${command} -h|--help

REVISION is a reviewed upstream commit, written as 40 lowercase hexadecimal characters.
--check verifies the exact pin and defaults to the revision recorded in blocklist.json.
--check-latest verifies the public main branch's list and dedication against the bundle.
Both checks leave files untouched. Requires Node.js 22 and HTTPS access to raw.githubusercontent.com.
--check-latest also requires Git and HTTPS access to github.com. Exit codes are 0 for success,
1 for an upstream, verification or file error, 2 for invalid arguments and 3 for missing Git.`
const snapshot = new URL('./blocklist.json', import.meta.url)
const license = new URL('./LICENSE.txt', import.meta.url)
const project = 'disposable-email-domains/disposable-email-domains'
const upstream = `https://github.com/${project}`
const revisionPattern = /^[a-f0-9]{40}$/
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

async function download(revision, filename) {
  const response = await fetch(`https://raw.githubusercontent.com/${project}/${revision}/${filename}`, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`Upstream ${filename} returned HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function refresh(revision, check, bundledRevision = revision) {
  const [source, upstreamLicense, localLicense] = await Promise.all([
    download(revision, 'disposable_email_blocklist.conf'), download(revision, 'LICENSE.txt'), readFile(license, 'utf8'),
  ])
  const licenseText = text => text.replace(/[ \t]+$/gm, '').trimEnd()
  if (licenseText(upstreamLicense.toString('utf8')) !== licenseText(localLicense)) throw new Error('Upstream license changed. Review the dedication before updating the snapshot.')
  const domains = source.toString('utf8').split('\n')
  if (domains.pop() !== '' || domains.length === 0) throw new Error('Expected a nonempty newline-terminated blocklist')
  for (const [index, domain] of domains.entries()) {
    if (!domain.includes('.') || domain.length > 253 || !domain.split('.').every(part => label.test(part)) || (index > 0 && domains[index - 1] >= domain)) {
      throw new Error(`Invalid, duplicate or unsorted upstream domain on line ${index + 1}`)
    }
  }
  const sourceSha256 = createHash('sha256').update(source).digest('hex')
  // A branch check compares the files at one immutable upstream commit while preserving the reviewed local pin
  const contents = JSON.stringify({ revision: bundledRevision, sourceSha256, domains }, null, 2) + '\n'
  if (check) {
    if (await readFile(snapshot, 'utf8') !== contents) throw new Error('The checked-in snapshot differs from the upstream revision')
  } else {
    // Both the pin and its records must move together, even if the refresh is interrupted
    const temporary = new URL(`./.blocklist-${randomUUID()}.tmp`, import.meta.url)
    try { await writeFile(temporary, contents, { flag: 'wx' }); await rename(temporary, snapshot) }
    finally { await rm(temporary, { force: true }) }
  }
  console.log(`${check ? 'Verified' : 'Updated'} ${domains.length} domains at ${revision}. Source SHA-256 ${sourceSha256}`)
}

async function latestRevision() {
  let result
  try {
    result = await promisify(execFile)('git', ['ls-remote', '--refs', '--exit-code', `${upstream}.git`, 'refs/heads/main'],
      { timeout: 30_000, maxBuffer: 8192, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  } catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(new Error('Git is required to check upstream main'), { exitCode: 3 })
    throw new Error('Could not read the public upstream main branch')
  }
  const match = /^([0-9a-f]{40})\trefs\/heads\/main\n?$/.exec(result.stdout)
  if (!match) throw new Error('Upstream main did not resolve to one full commit')
  return match[1]
}

async function checkLatest() {
  let pin, latest
  try {
    pin = JSON.parse(await readFile(snapshot, 'utf8')).revision
    if (typeof pin !== 'string' || !revisionPattern.test(pin)) throw new Error('The bundled snapshot has an invalid revision')
    latest = await latestRevision()
    await refresh(latest, true, pin)
    return 0
  } catch (error) {
    console.error(error.message)
    console.error(`Review ${latest ? `${upstream}/compare/${pin}...${latest}` : `${upstream}/commits/main/`}`)
    console.error(`Retry with ${command} --check-latest`)
    if (latest) console.error(`After reviewing the list and dedication, refresh with ${command} ${latest}`)
    return error.exitCode ?? 1
  }
}

async function main() {
  let args
  try { args = parseArgs({ allowPositionals: true, options: { check: { type: 'boolean', short: 'c' }, 'check-latest': { type: 'boolean', short: 'l' }, help: { type: 'boolean', short: 'h' } } }) }
  catch { console.error(usage); return 2 }
  if (args.values.help) { console.log(usage); return 0 }
  if (args.values['check-latest']) {
    if (args.values.check || args.positionals.length) { console.error(usage); return 2 }
    return checkLatest()
  }
  if (args.positionals.length > 1 || (!args.positionals.length && !args.values.check)) { console.error(usage); return 2 }
  const revision = args.positionals[0] ?? JSON.parse(await readFile(snapshot, 'utf8')).revision
  if (typeof revision !== 'string' || !revisionPattern.test(revision)) { console.error(usage); return 2 }
  await refresh(revision, args.values.check)
  return 0
}
try { process.exitCode = await main() }
catch (error) { console.error(error.message); process.exitCode = 1 }
