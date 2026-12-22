import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

export const snapshot = new URL('./blocklist.json', import.meta.url)
const license = new URL('./LICENSE.txt', import.meta.url)
const project = 'disposable-email-domains/disposable-email-domains'
export const upstream = `https://github.com/${project}`
export const revisionPattern = /^[a-f0-9]{40}$/
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

async function download(revision, filename) {
  const response = await fetch(`https://raw.githubusercontent.com/${project}/${revision}/${filename}`, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`Upstream ${filename} returned HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

export async function fetchList(revision) {
  const [source, upstreamLicense, localLicense] = await Promise.all([
    download(revision, 'disposable_email_blocklist.conf'), download(revision, 'LICENSE.txt'), readFile(license, 'utf8'),
  ])
  const licenseText = text => text.replace(/[ \t]+$/gm, '').trimEnd()
  if (licenseText(upstreamLicense.toString('utf8')) !== licenseText(localLicense)) throw new Error('Upstream license changed. Review the dedication before updating the snapshot.')
  const domains = source.toString('utf8').split('\n')
  if (domains.pop() !== '' || domains.length === 0) throw new Error('Expected a nonempty newline-terminated blocklist')
  // Validate in source order so failures identify the original line even for nonadjacent duplicates
  const seen = new Set()
  for (const [index, domain] of domains.entries()) {
    if (!domain.includes('.') || domain.length > 253 || !domain.split('.').every(part => label.test(part))) {
      throw new Error(`Invalid upstream domain on line ${index + 1}`)
    }
    if (seen.has(domain)) throw new Error(`Duplicate upstream domain on line ${index + 1}`)
    seen.add(domain)
  }
  // ASCII labels sort deterministically without a locale. Keep the raw digest for provenance
  // and record a separate offline integrity check only when sorting changes the bytes
  domains.sort()
  const sourceSha256 = createHash('sha256').update(source).digest('hex')
  const normalizedSha256 = createHash('sha256').update(domains.join('\n') + '\n').digest('hex')
  if (normalizedSha256 === sourceSha256) return { revision, sourceSha256, domains }
  return { revision, sourceSha256, normalizedSha256, domains }
}

export const serialize = data => JSON.stringify(data, null, 2) + '\n'

export async function latestRevision() {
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
