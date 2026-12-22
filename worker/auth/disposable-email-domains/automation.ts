const repository = 'j-256/crykit'
const branchPrefix = 'automation/disposable-domains-'
const snapshotPath = 'worker/auth/disposable-email-domains/blocklist.json'
const title = 'fix(auth): refresh disposable email domain snapshot'
const maximumChanges = 250
const maximumPercent = 2
const commonProviders = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com',
  'privaterelay.appleid.com', 'yahoo.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'example.org', 'example.com', 'example.net',
]

interface Snapshot { revision: string, sourceSha256: string, domains: string[] }

export function assess(current: Snapshot, next: Snapshot, fastmail: string[]) {
  const before = new Set(current.domains), after = new Set(next.domains)
  const added = next.domains.filter(domain => !before.has(domain))
  const removed = current.domains.filter(domain => !after.has(domain))
  // A source reorder changes the raw checksum without changing the policy
  if (!added.length && !removed.length) return
  const summary = `${added.length} added, ${removed.length} removed`
  // A listed parent also denies every mailbox below it, including private relay addresses
  for (const provider of [...commonProviders, ...fastmail]) {
    if (added.some(domain => provider === domain || provider.endsWith('.' + domain))) {
      throw new Error(`Manual review required: would block ${provider} (${summary})`)
    }
  }
  const limit = Math.min(maximumChanges, Math.floor(before.size * maximumPercent / 100))
  if (added.length + removed.length > limit) throw new Error(`Manual review required: ${summary}, limit ${limit}`)
  return summary
}

interface Pull {
  number: number
  user: { login: string }
  draft: boolean
  state: string
  head: { ref: string, sha: string, repo: { full_name: string } | null }
  base: { ref: string, sha: string }
}
interface Commit { sha: string, tree: { sha: string }, parents: { sha: string }[] }
interface Check { name: string, head_sha: string, app: { slug: string }, conclusion: string | null }
type Api = <T>(path: string, method?: 'POST' | 'PATCH' | 'PUT', body?: object) => Promise<T>
interface Update {
  base: string
  bot: string
  contents: string
  summary: string
  comparison: string
  completedHead?: string
}

async function openPulls(api: Api) {
  const pulls = []
  for (let page = 1; ; page++) {
    const results = await api<Pull[]>(`/pulls?state=open&base=main&per_page=100&page=${page}`)
    pulls.push(...results.filter(p => p.head.repo?.full_name === repository && p.head.ref.startsWith(branchPrefix)))
    if (results.length < 100) return pulls
  }
}

export async function reconcile(api: Api, update: Update) {
  const { base, bot, contents, summary, comparison, completedHead } = update
  const main = await api<Commit>('/git/commits/' + base)
  const pulls = await openPulls(api)
  if (pulls.length > 1 || pulls.some(p => p.user.login !== bot || p.draft)) throw new Error('Review unexpected or draft domain PR')
  const [pull] = pulls
  // A completion is only a wake-up signal. Never execute PR code or consume a build artifact with the App token
  if (completedHead && pull?.head.sha !== completedHead) return 'Ignored obsolete verification'
  const tree = await api<{ sha: string }>('/git/trees', 'POST', {
    base_tree: main.tree.sha, tree: [{ path: snapshotPath, mode: '100644', type: 'blob', content: contents }],
  })
  const branch = branchPrefix + base + '-' + tree.sha
  // Keep one immutable commit per proposal. A new base or different snapshot supersedes it without rewriting history
  const current = await api<{ object: { sha: string } }>('/git/ref/heads/main')
  if (current.object.sha !== base) throw new Error('Main advanced during refresh. Retry from main.')
  if (pull && pull.head.ref !== branch) {
    const identity = /^([a-f0-9]{40})-([a-f0-9]{40})$/.exec(pull.head.ref.slice(branchPrefix.length))
    if (!identity) throw new Error('Unexpected domain branch')
    await verifyCommit(api, pull.head.sha, identity[1], identity[2])
    await api('/pulls/' + pull.number, 'PATCH', { state: 'closed' })
    console.log(`Closed superseded domain PR #${pull.number}`)
  }
  if (pull?.head.ref !== branch) {
    const previous = await api<Pull[]>(`/pulls?state=all&head=j-256:${branch}&base=main`)
    if (previous.length) throw new Error('Proposal already exists or was closed. Review before reopening.')
    const refs = await api<{ ref: string, object: { sha: string } }[]>('/git/matching-refs/heads/' + branch)
    const existing = refs.find(ref => ref.ref === 'refs/heads/' + branch)
    if (existing) {
      // A previous run can stop between creating the ref and opening the PR
      await verifyCommit(api, existing.object.sha, base, tree.sha)
    } else {
      const commit = await api<Commit>('/git/commits', 'POST', { message: title, tree: tree.sha, parents: [base] })
      await api('/git/refs', 'POST', { ref: 'refs/heads/' + branch, sha: commit.sha })
    }
    const created = await api<Pull>('/pulls', 'POST', {
      head: branch, base: 'main', title, body: `Refresh the bundled disposable email domains (${summary}).\n\n[Compare upstream changes](${comparison})`,
    })
    return `Opened domain PR #${created.number}`
  }
  const head = pull.head.sha
  await verifyCommit(api, head, base, tree.sha)
  const { check_runs: checks } = await api<{ check_runs: Check[] }>(`/commits/${head}/check-runs?check_name=release-ready&filter=latest`)
  const ready = checks.filter(check => check.name === 'release-ready' && check.app.slug === 'github-actions' && check.head_sha === head)
  if (ready.length !== 1 || ready[0].conclusion !== 'success') {
    if (!completedHead && (!ready.length || ready[0].conclusion === null)) return `Waiting for release-ready on #${pull.number}`
    throw new Error(`Review release-ready on #${pull.number}`)
  }
  const live = await api<Pull>('/pulls/' + pull.number)
  if (live.state !== 'open' || live.draft || live.user.login !== bot || live.head.repo?.full_name !== repository ||
      live.base.ref !== 'main' || live.base.sha !== base || live.head.ref !== branch || live.head.sha !== head) {
    throw new Error('Domain PR changed during verification')
  }
  // Pin the merge to the verified head. GitHub enforces strict base freshness and the protected check at merge time
  const result = await api<{ merged: boolean }>('/pulls/' + pull.number + '/merge', 'PUT', { sha: head, merge_method: 'rebase' })
  if (!result.merged) throw new Error(`GitHub declined merge of #${pull.number}`)
  return `Merged domain PR #${pull.number}`
}

async function verifyCommit(api: Api, head: string, base: string, tree: string) {
  const commit = await api<Commit>('/git/commits/' + head)
  // Comparing the entire tree also checks modes and unrelated paths. Extra commits could replay separately during rebase
  if (commit.parents.length !== 1 || commit.parents[0].sha !== base || commit.tree.sha !== tree) {
    throw new Error('Expected a single snapshot commit on main')
  }
}
