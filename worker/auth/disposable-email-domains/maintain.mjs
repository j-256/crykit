import { readFile } from 'node:fs/promises'
import { assess, reconcile } from './automation.ts'
import { fetchList, latestRevision, revisionPattern, serialize, snapshot, upstream } from './source.mjs'

const { APP_TOKEN, APP_SLUG, GITHUB_SHA, COMPLETED_HEAD } = process.env
// The public upstream Git subprocess must not inherit the repository installation token
delete process.env.APP_TOKEN

async function api(path, method = 'GET', body) {
  const response = await fetch('https://api.github.com/repos/j-256/crykit' + path, {
    method, headers: { Authorization: 'Bearer ' + APP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`${method} ${path} returned HTTP ${response.status}, request ${response.headers.get('x-github-request-id')}`)
  return response.json()
}

async function maintain() {
  if (!APP_TOKEN || !APP_SLUG || !revisionPattern.test(GITHUB_SHA)) throw new Error('Missing App token, identity, or main revision')
  const current = JSON.parse(await readFile(snapshot, 'utf8'))
  const revision = await latestRevision()
  const comparison = `${upstream}/compare/${current.revision}...${revision}`
  console.log(`Review ${comparison}`)
  const next = await fetchList(revision)
  const fastmail = JSON.parse(await readFile(new URL('../fastmail-domains.json', import.meta.url), 'utf8'))
  const summary = assess(current, next, fastmail.domains)
  if (!summary) return 'Bundled list is up to date'
  console.log(summary)
  return reconcile(api, {
    base: GITHUB_SHA, bot: APP_SLUG + '[bot]', contents: serialize(next), summary, comparison, completedHead: COMPLETED_HEAD,
  })
}

try { console.log(await maintain()) }
catch (error) { console.error(error.message); process.exitCode = 1 }
