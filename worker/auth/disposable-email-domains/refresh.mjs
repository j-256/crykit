import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { fetchList, latestRevision, revisionPattern, serialize, snapshot, upstream } from './source.mjs'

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

function report(action, { revision, domains, sourceSha256 }) {
  console.log(`${action} ${domains.length} domains at ${revision}. Source SHA-256 ${sourceSha256}`)
}

async function refresh(revision, check) {
  const next = await fetchList(revision)
  const contents = serialize(next)
  if (check) {
    if (await readFile(snapshot, 'utf8') !== contents) throw new Error('The checked-in snapshot differs from the upstream revision')
  } else {
    // Both the pin and its records must move together, even if the refresh is interrupted
    const temporary = new URL(`./.blocklist-${randomUUID()}.tmp`, import.meta.url)
    try { await writeFile(temporary, contents, { flag: 'wx' }); await rename(temporary, snapshot) }
    finally { await rm(temporary, { force: true }) }
  }
  report(check ? 'Verified' : 'Updated', next)
}

async function checkLatest() {
  let pin, latest
  try {
    const bundled = JSON.parse(await readFile(snapshot, 'utf8'))
    pin = bundled.revision
    if (typeof pin !== 'string' || !revisionPattern.test(pin)) throw new Error('The bundled snapshot has an invalid revision')
    latest = await latestRevision()
    const next = await fetchList(latest)
    // Only the pinned check requires identical source bytes. A reorder leaves the reviewed pin in place
    const bundledDigest = bundled.normalizedSha256 ?? bundled.sourceSha256
    const latestDigest = next.normalizedSha256 ?? next.sourceSha256
    if (bundledDigest !== latestDigest || !isDeepStrictEqual(bundled.domains, next.domains)) {
      throw new Error('The checked-in snapshot differs from the upstream revision')
    }
    report('Verified', next)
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
