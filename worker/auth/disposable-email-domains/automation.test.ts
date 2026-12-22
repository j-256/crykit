import { expect, it } from 'vitest'
import { assess, reconcile } from './automation'

const domains = Array.from({ length: 100 }, (_, i) => `mail${i}.example`)
const current = { domains, sourceSha256: 'old', revision: 'before' }
const next = (domains: string[]) => ({ domains, sourceSha256: 'new', revision: 'after' })

it('ignores upstream commit churn and counts additions and removals together', () => {
  expect(assess(current, { ...current, revision: 'other' }, [])).toBeUndefined()
  expect(assess(current, next(domains), [])).toBeUndefined()
  expect(assess(current, next([...domains.slice(1), 'other.example']), [])).toBe('1 added, 1 removed')
  expect(() => assess(current, next([...domains.slice(2), 'other.example']), [])).toThrow('limit 2')
  const many = Array.from({ length: 20_000 }, (_, i) => `mail${i}.example`)
  expect(() => assess({ ...current, domains: many }, next(many.slice(251)), [])).toThrow('limit 250')
})

it('requires review for provider domains and parents of allowed addresses', () => {
  for (const domain of ['gmail.com', 'appleid.com', 'fastmail.com', 'example.org']) {
    expect(() => assess(current, next([...domains, domain]), ['fastmail.com'])).toThrow('would block')
  }
  expect(assess(current, next([...domains, 'othergmail.com']), [])).toBe('1 added, 0 removed')
})

const base = '1'.repeat(40), tree = '2'.repeat(40), head = '3'.repeat(40), other = '4'.repeat(40)
const branch = `automation/disposable-domains-${base}-${tree}`
const update = { base, bot: 'updater[bot]', contents: 'snapshot', summary: '1 added, 0 removed', comparison: 'comparison' }
const pull = {
  number: 7, user: { login: update.bot }, state: 'open', draft: false, base: { ref: 'main', sha: base },
  head: { sha: head, ref: branch, repo: { full_name: 'j-256/crykit' } },
}
const commit = { sha: head, parents: [{ sha: base }], tree: { sha: tree } }
const ready = { name: 'release-ready', app: { slug: 'github-actions' }, head_sha: head, conclusion: 'success' }
const list = '/pulls?state=open&base=main&per_page=100&page=1'
const checks = `/commits/${head}/check-runs?check_name=release-ready&filter=latest`
const history = `/pulls?state=all&head=j-256:${branch}&base=main`
const refs = '/git/matching-refs/heads/' + branch

function github(overrides: Record<string, unknown> = {}) {
  const writes: [string, object | undefined][] = []
  const responses: Record<string, unknown> = {
    ['/git/commits/' + base]: { tree: { sha: 'original' } },
    [list]: [pull], 'POST /git/trees': { sha: tree }, '/git/ref/heads/main': { object: { sha: base } },
    [history]: [], [refs]: [], 'POST /git/commits': commit, 'POST /git/refs': {}, 'POST /pulls': pull,
    ['/git/commits/' + head]: commit, [checks]: { check_runs: [ready] }, '/pulls/7': pull,
    'PUT /pulls/7/merge': { merged: true }, 'PATCH /pulls/7': {}, ...overrides,
  }
  const api = async <T>(path: string, method?: string, body?: object): Promise<T> => {
    const key = method ? method + ' ' + path : path
    if (method) writes.push([key, body])
    if (!(key in responses)) throw new Error('Unexpected request ' + key)
    return responses[key] as T
  }
  return { api, writes }
}

it('proposes only the generated snapshot and resumes after a branch-only partial failure', async () => {
  const { api, writes } = github({ [list]: [] })
  expect(await reconcile(api, update)).toBe('Opened domain PR #7')
  expect(writes).toEqual([
    ['POST /git/trees', { base_tree: 'original', tree: [{ path: 'worker/auth/disposable-email-domains/blocklist.json', mode: '100644', type: 'blob', content: 'snapshot' }] }],
    ['POST /git/commits', { message: expect.any(String), tree, parents: [base] }],
    ['POST /git/refs', { ref: 'refs/heads/' + branch, sha: head }],
    ['POST /pulls', expect.objectContaining({ base: 'main', head: branch, body: expect.stringContaining(update.summary) })],
  ])
  const retry = github({ [list]: [], [refs]: [{ ref: 'refs/heads/' + branch, object: { sha: head } }] })
  await reconcile(retry.api, update)
  expect(retry.writes.map(([key]) => key)).toEqual(['POST /git/trees', 'POST /pulls'])
})

it('reuses pending verification and merges only the verified head by rebase', async () => {
  const pending = github({ [checks]: { check_runs: [] } })
  expect(await reconcile(pending.api, update)).toContain('Waiting')
  expect(pending.writes).toHaveLength(1)
  const { api, writes } = github()
  expect(await reconcile(api, { ...update, completedHead: head })).toContain('Merged')
  expect(writes.at(-1)).toEqual(['PUT /pulls/7/merge', { sha: head, merge_method: 'rebase' }])
  const obsolete = github()
  expect(await reconcile(obsolete.api, { ...update, completedHead: other })).toContain('Ignored')
  expect(obsolete.writes).toEqual([])
})

it('supersedes an intact outdated proposal without force pushing or merging it', async () => {
  const stale = { ...pull, head: { ...pull.head, ref: branch.replace(tree, other) } }
  const { api, writes } = github({ [list]: [stale], ['/git/commits/' + head]: { ...commit, tree: { sha: other } } })
  await reconcile(api, update)
  expect(writes.map(([key]) => key)).toEqual(['POST /git/trees', 'PATCH /pulls/7', 'POST /git/commits', 'POST /git/refs', 'POST /pulls'])
  expect(writes[1][1]).toEqual({ state: 'closed' })
})

it('refuses unexpected ownership, modified proposals, stale checks, and races', async () => {
  for (const overrides of [
    { [list]: [pull, pull] }, { [list]: [{ ...pull, user: { login: 'other' } }] }, { [list]: [{ ...pull, draft: true }] },
    { [list]: [], [history]: [{ ...pull, state: 'closed' }] }, { '/git/ref/heads/main': { object: { sha: other } } },
    ...[{ parents: [{ sha: other }] }, { parents: [{ sha: base }, { sha: other }] }, { tree: { sha: other } }].map(change =>
      ({ ['/git/commits/' + head]: { ...commit, ...change } })),
    ...[{ conclusion: 'failure' }, { conclusion: 'skipped' }, { head_sha: other }, { app: { slug: 'other' } }].map(change =>
      ({ [checks]: { check_runs: [{ ...ready, ...change }] } })),
    { '/pulls/7': { ...pull, head: { ...pull.head, sha: other } } }, { '/pulls/7': { ...pull, base: { ref: 'elsewhere', sha: base } } },
  ]) {
    const { api, writes } = github(overrides)
    await expect(reconcile(api, { ...update, completedHead: history in overrides ? undefined : head })).rejects.toThrow()
    expect(writes.filter(([key]) => key !== 'POST /git/trees')).toEqual([])
  }
  await expect(reconcile(github({ 'PUT /pulls/7/merge': { merged: false } }).api, update)).rejects.toThrow('declined')
})
