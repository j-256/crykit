import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const CHECKPOINT_VERSION = 1
export const digest = value => createHash('sha256').update(value).digest('hex')
export function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}
export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(temporary, path)
}

// Content mode hashes names and bytes so rebuilding identical inputs preserves reuse
// Metadata mode cheaply detects mid-run writes between full content checks
// Dependency links include their target bytes so editing a linked package invalidates evidence
export function fingerprintPaths(root, paths, { ignore = () => false, metadata = false } = {}) {
  const hash = createHash('sha256')
  const visit = (path, name, ancestors = new Set()) => {
    if (ignore(name)) return
    const stat = lstatSync(path)
    hash.update(JSON.stringify([name, stat.mode & 0o777]))
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(path)
      if (ancestors.has(path)) throw new Error(`Cyclic verification input: ${name}`)
      hash.update(JSON.stringify(['link', target]))
      visit(resolve(dirname(path), target), name, new Set([...ancestors, path]))
    } else if (stat.isDirectory()) {
      hash.update('directory')
      for (const child of readdirSync(path).sort()) visit(join(path, child), `${name}/${child}`, ancestors)
    } else if (stat.isFile()) {
      hash.update(JSON.stringify(['file', stat.size]))
      hash.update(metadata ? JSON.stringify([stat.mtimeMs, stat.ctimeMs, stat.ino]) : readFileSync(path))
    } else throw new Error(`Unsupported verification input: ${name}`)
  }
  for (const path of [...paths].sort()) visit(join(root, path), path)
  return hash.digest('hex')
}

function acquireLock(path, owner) {
  const claim = () => writeFileSync(path, JSON.stringify(owner), { mode: 0o600, flag: 'wx' })
  try { claim(); return } catch (error) { if (error.code !== 'EEXIST') throw error }
  const previous = readJson(path)
  if (!Number.isInteger(previous?.pid) || previous.pid <= 0) throw new Error(`Uncertain verification owner: inspect ${path}`)
  try { process.kill(previous.pid, 0) } catch (error) {
    if (error.code !== 'ESRCH') throw error
    // Coordinator recovery remains authoritative; this only clears a dead local process lock
    // Rename the stale file before claiming so another claimant's lock cannot be unlinked
    const stale = `${path}.${previous.attempt}.stale`
    renameSync(path, stale)
    if (readJson(stale)?.attempt !== previous.attempt) throw new Error(`Verification ownership changed: inspect ${stale}`)
    claim()
    return
  }
  throw new Error(`Verification is already active (PID ${previous.pid})`)
}

export function acquireVerificationOwnership(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const owner = { pid: process.pid, attempt: randomUUID() }
  const lock = join(directory, 'active.json')
  acquireLock(lock, owner)
  return {
    assertCurrent() {
      if (readJson(lock)?.attempt !== owner.attempt) throw new Error('Another verification replaced this owner')
    },
    close() {
      if (readJson(lock)?.attempt === owner.attempt) unlinkSync(lock)
    },
  }
}

function readCampaign(directory, identity) {
  const previous = readJson(join(directory, `${digest(identity)}.json`))
  if (previous?.version === CHECKPOINT_VERSION && previous.identity === identity &&
    typeof previous.campaign === 'string' && /^[a-f0-9-]{36}$/.test(previous.campaign) &&
    Array.isArray(previous.steps) && previous.steps.every(step => step && typeof step.id === 'string' &&
      ['running', 'passed', 'failed', 'invalidated'].includes(step.status) && typeof step.directory === 'string' && typeof step.attempt === 'string')) return previous
}

export function createCheckpointSession({ directory, identity, resume = false, donor, assertCurrent = () => {}, report = () => {} }) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const owner = { pid: process.pid, attempt: randomUUID() }
  const lock = join(directory, 'active.json')
  acquireLock(lock, owner)
  const path = join(directory, `${digest(identity)}.json`)
  const previous = resume ? readCampaign(directory, identity) : undefined
  const record = previous ?? { version: CHECKPOINT_VERSION, identity, campaign: randomUUID(), steps: [] }
  // A test repair gets its own history. Never mask a failure or interruption on this tree with another tree's pass
  const source = resume && donor && !previous ? readCampaign(directory, donor.identity) : undefined
  const persist = () => {
    // Source/input drift must not prevent invalidation, but a replaced owner cannot write shared state
    if (readJson(lock)?.attempt !== owner.attempt) throw new Error('Another verification replaced this checkpoint owner')
    writeJson(join(directory, record.campaign, 'campaign.json'), record)
    writeJson(path, record)
  }
  const reused = []
  const executed = []
  const recovered = []
  const active = new Set()
  const assertOwner = () => {
    if (readJson(lock)?.attempt !== owner.attempt) throw new Error('Another verification replaced this checkpoint owner')
    assertCurrent()
  }
  return {
    campaign: record.campaign,
    invalidate(reason) {
      for (const step of record.steps) if (step.status === 'passed') { step.status = 'invalidated'; step.reason = reason }
      persist()
    },
    async run(id, execute, validate, files) {
      assertOwner()
      if (active.has(id)) throw new Error(`Checkpoint already running: ${id}`)
      active.add(id)
      try {
        const history = record.steps.filter(step => step.id === id)
        const candidate = !history.length && source && validate && donor.allows(id, files)
          ? source.steps.findLast(step => step.id === id) : undefined
        const saved = history.at(-1) ?? candidate
        if (saved?.status === 'passed') {
          try {
            await validate?.(saved.directory)
            assertOwner()
            if (candidate) {
              record.steps.push({ ...candidate, reusedFrom: source.campaign })
              persist()
            }
            reused.push(id)
            report(`[verify] Reusing ${id}${candidate ? ' from tree ' + donor.tree : ''}`)
            return saved.directory
          } catch (error) {
            assertOwner()
            report(`[verify] Rechecking ${id}: saved evidence is unavailable or invalid (${error.message})`)
          }
        }
        const artifacts = join(directory, record.campaign, owner.attempt, digest(id))
        mkdirSync(artifacts, { recursive: true, mode: 0o700 })
        const step = { id, status: 'running', directory: artifacts, attempt: owner.attempt, startedAt: new Date().toISOString() }
        record.steps.push(step)
        persist()
        executed.push(id)
        try {
          await execute(artifacts)
          await validate?.(artifacts)
          assertOwner()
          step.status = 'passed'
          step.completedAt = new Date().toISOString()
          if (history.some(item => item.status !== 'passed')) recovered.push(id)
        } catch (error) {
          step.status = 'failed'
          step.error = error.message
          throw error
        } finally {
          // Sibling completions share this in-memory record; synchronous writes cannot lose updates
          if (readJson(lock)?.attempt === owner.attempt) persist()
        }
        return artifacts
      } finally { active.delete(id) }
    },
    summary: () => ({ reused: [...reused], executed: [...executed], recovered: [...recovered] }),
    close() {
      if (active.size) throw new Error('Cannot close verification while checkpoints are running')
      if (readJson(lock)?.attempt === owner.attempt) unlinkSync(lock)
    },
  }
}
