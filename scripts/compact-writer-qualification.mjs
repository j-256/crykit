import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { hasAccountInputMetadataSegment, isAccountInputMetadataName, OS_METADATA_NAME } from './account-acceptance-metadata.mjs'

const PROOF_PREFIX = 'assets/__accounts-proof/'
const OLD_WORKSPACE = PROOF_PREFIX + 'account-workspace.html'
const OLD_PUBLIC = 'assets/index.html'
const OLD_MAPPING_WORKER = 'assets/account-local-mapping-worker-C6lF72Ba.js'
const OLD_ASSET_MANIFEST_SHA256 = '772b4249f4b4cc13bbd603f4d7f2efd638d552edac5c4da256aa85e6f0c7f956'
const OMITTED_CATALOG_READER_SHA256 = '3483b0c235e832764c24b2641225fcec057bb3b4640c04f45584c12ec9e431c5'
// The original synthetic build included a measurement overlay on the recorded source tree
const OLD_SOURCE = {
  head: 'de594e362b80cc14147b377579407e618c000ceb',
  tree: '4dc8d614db52288b2d60770dccec809b44720271',
  worktreeDiffSha256: '615ad25b7c62b335d3fda2599eb8fda768099c007f8ebc79af3f2f229e0e718e',
  sourceReceiptSha256: 'da398eb4e36818d39f9fab28d7d6156d589d056314661b3d1467c6e7baf90767',
}
const OLD_EXPORTS = [
  'workspace-BYAKQJ0S.js', 'account-graph-BJ7RvXuw.js', 'profile-CFNkEXtD.js',
  'account-database-yErrwvoT.js', 'account-managed-repository-CKK6oBee.js',
  'pull-Dw9BPiKE.js', 'snapshot-DPL1MswI.js',
].map(name => PROOF_PREFIX + 'assets/' + name)
const REQUIRED_OLD_FILES = [OLD_WORKSPACE, OLD_PUBLIC, PROOF_PREFIX + OLD_MAPPING_WORKER, ...OLD_EXPORTS]
const GATE_DEFINES = {
  catalog: '__CRYKIT_COMPACT_CATALOG_QUALIFICATION__',
  comparison: '__CRYKIT_MANAGED_COMPARISON_QUALIFICATION__',
}
export const DISABLED_GATES = Object.freeze({ catalog: false, comparison: false })
export const QUALIFICATION_INPUT_DIRECTORY = 'inputs'
export const QUALIFICATION_INPUT_RECEIPT = 'inputs.json'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function validPath(path) {
  return typeof path === 'string' && !/[\\:\x00-\x1f]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..')
}

export function parseOldManifest(bytes, expectedSha256 = OLD_ASSET_MANIFEST_SHA256, required = REQUIRED_OLD_FILES) {
  if (sha256(bytes) !== expectedSha256) throw new Error('Old asset manifest SHA-256 mismatch')
  const files = JSON.parse(bytes)?.files
  if (!files || typeof files !== 'object' || Array.isArray(files) || Object.entries(files).some(([path, digest]) =>
    !validPath(path) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) {
    throw new Error('Invalid old asset manifest paths or SHA-256 values')
  }
  for (const path of required) {
    if (!Object.hasOwn(files, path)) throw new Error(`Missing required old asset ${path}`)
  }
  return files
}

async function regularFile(root, path) {
  if (!validPath(path)) throw new Error(`Invalid qualification asset path ${path}`)
  const file = resolve(root, path)
  let stat
  try { stat = await lstat(file) }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Missing qualification asset ${path}`, { cause: error })
    throw error
  }
  if (stat.isSymbolicLink() || await realpath(file) !== file) throw new Error(`Symbolic links are forbidden in qualification assets: ${path}`)
  if (!stat.isFile()) throw new Error(`Qualification asset is not a regular file: ${path}`)
  return file
}

export async function installVerifiedFiles(source, destination, files, targets) {
  const root = await realpath(source)
  const destinationRoot = await realpath(destination)
  for (const [path, target] of Object.entries(targets)) {
    const bytes = await readFile(await regularFile(root, path))
    if (sha256(bytes) !== files[path]) throw new Error(`Qualification asset SHA-256 mismatch: ${path}`)
    if (!validPath(target)) throw new Error(`Invalid qualification asset target ${target}`)
    const output = resolve(destinationRoot, target)
    await mkdir(dirname(output), { recursive: true })
    if (await realpath(dirname(output)) !== dirname(output)) throw new Error(`Symbolic links are forbidden in qualification assets: ${target}`)
    // Exclusive creation keeps a colliding candidate chunk intact and admits only byte-identical reuse
    try { await writeFile(output, bytes, { flag: 'wx' }) }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (!bytes.equals(await readFile(await regularFile(destinationRoot, target)))) throw new Error(`Immutable asset collision: ${target}`)
    }
  }
}

export async function snapshotFileHashes(root, { historicalReader = false } = {}) {
  if (!(await lstat(root)).isDirectory()) throw new Error('Qualification input snapshot must be a directory')
  const files = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (historicalReader && entry.name === OS_METADATA_NAME) continue
      // The fixture's loaders cannot consume these regular OS metadata files, which may appear after setup
      const metadata = !historicalReader && isAccountInputMetadataName(entry.name)
      const path = resolve(directory, entry.name)
      if (entry.isFile()) {
        if (!metadata) files.push([relative(root, path).split(sep).join('/'), sha256(await readFile(path))])
      } else if (entry.isDirectory() && !metadata) await walk(path)
      else throw new Error(`Unsupported qualification asset type: ${relative(root, path)}`)
    }
  }
  await walk(root)
  return Object.fromEntries(files.sort())
}

export function qualificationGates(variant) {
  if (!['catalog', 'comparison', 'combined'].includes(variant)) {
    throw new Error('Set CRYKIT_COMPACT_WRITER_VARIANT to catalog, comparison or combined')
  }
  return { catalog: variant !== 'comparison', comparison: variant !== 'catalog' }
}

export function gateDefines(gates) {
  return Object.fromEntries(Object.entries(GATE_DEFINES).map(([name, key]) => [key, gates[name]]))
}

export function assertBuildGates(defines, expected, label) {
  for (const [name, key] of Object.entries(GATE_DEFINES)) {
    if (defines?.[key] !== expected[name]) {
      throw new Error(`Invalid ${label} ${name} build gate: expected ${expected[name]}, received ${String(defines?.[key])}`)
    }
  }
}

function requiredPath(env, key) {
  const value = env[key]
  if (!value || !isAbsolute(value)) throw new Error(`Set ${key} to an absolute path`)
  return value
}

export function qualificationOptions(env) {
  const variant = env.CRYKIT_COMPACT_WRITER_VARIANT
  const gates = qualificationGates(variant)
  return {
    variant, gates,
    oldInput: requiredPath(env, 'CRYKIT_COMPACT_OLD_INPUT'),
    oldManifest: requiredPath(env, 'CRYKIT_COMPACT_OLD_MANIFEST'),
    catalogReader: gates.catalog ? requiredPath(env, 'CRYKIT_COMPACT_CATALOG_READER') : undefined,
    evidence: requiredPath(env, 'CRYKIT_COMPACT_EVIDENCE_DIR'),
  }
}

export function qualificationEvidenceDirectory(path, checkout = process.cwd()) {
  function canonicalPath(value) {
    try { return realpathSync(value) }
    catch (error) {
      const parent = dirname(value)
      if (error.code !== 'ENOENT' || parent === value) throw error
      return resolve(canonicalPath(parent), basename(value))
    }
  }
  const destination = canonicalPath(resolve(path))
  const fromCheckout = relative(realpathSync(checkout), destination)
  if (!fromCheckout || (!isAbsolute(fromCheckout) && fromCheckout.split(sep)[0] !== '..')) {
    throw new Error('CRYKIT_COMPACT_EVIDENCE_DIR must be outside the checkout')
  }
  return destination
}

export function applyQualificationEnvironment(env, gates) {
  env.CRYKIT_OWN_ACCOUNT_RUNTIME = '1'
  env.CRYKIT_ACCOUNT_FROZEN_MIGRATIONS = '1'
  env.CRYKIT_COMPACT_CATALOG_QUALIFICATION = gates.catalog ? '1' : '0'
  env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION = gates.comparison ? '1' : '0'
  env.CRYKIT_OLD_MAPPING_WORKER_PATH = '/__accounts-proof/' + OLD_MAPPING_WORKER
}

export async function qualificationSource() {
  const git = (...args) => execFileSync('git', args)
  const gitText = (...args) => git(...args).toString().trim()
  const untracked = Object.fromEntries(await Promise.all(git('ls-files', '--others', '--exclude-standard', '-z').toString().split('\0')
    .filter(Boolean).sort().map(async path => [path, sha256(await readFile(path))])))
  return {
    head: gitText('rev-parse', 'HEAD'),
    tree: gitText('rev-parse', 'HEAD^{tree}'),
    worktreeDiffSha256: sha256(git('diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--')),
    untracked,
  }
}

export async function readRetainedInputs(options) {
  const oldManifest = await readFile(options.oldManifest)
  const oldFiles = parseOldManifest(oldManifest)
  let readerFiles
  if (options.catalogReader) {
    // Preserve the inventory rule used when the historical reader digest was pinned
    readerFiles = await snapshotFileHashes(await realpath(options.catalogReader), { historicalReader: true })
    if (!Object.hasOwn(readerFiles, 'index.html') || sha256(JSON.stringify(readerFiles)) !== OMITTED_CATALOG_READER_SHA256) {
      throw new Error('Retained catalog-omitted reader tree SHA-256 mismatch')
    }
  }
  return { oldFiles, readerFiles }
}

export async function installRetainedInputs(proof, options, { oldFiles, readerFiles }) {
  const oldTargets = { [OLD_WORKSPACE]: 'old-account-workspace.html' }
  for (const file of Object.keys(oldFiles)) {
    if (hasAccountInputMetadataSegment(file)) continue
    if (file.startsWith(PROOF_PREFIX + 'assets/')) oldTargets[file] = file.slice(PROOF_PREFIX.length)
    // The unchanged public HTML uses relative URLs, so keep its complete static tree together
    else if (file.startsWith('assets/') && !file.startsWith(PROOF_PREFIX)) oldTargets[file] = 'old-public/' + file.slice('assets/'.length)
  }
  await installVerifiedFiles(options.oldInput, proof, oldFiles, oldTargets)
  if (readerFiles) {
    await installVerifiedFiles(options.catalogReader, proof, readerFiles, Object.fromEntries(
      Object.keys(readerFiles).filter(path => !hasAccountInputMetadataSegment(path)).map(path => [path, 'catalog-reader/' + path]),
    ))
  }
  return {
    source: OLD_SOURCE, manifestSha256: OLD_ASSET_MANIFEST_SHA256,
    workspaceSha256: oldFiles[OLD_WORKSPACE], publicSha256: oldFiles[OLD_PUBLIC],
    mappingWorkerSha256: oldFiles[PROOF_PREFIX + OLD_MAPPING_WORKER],
    catalogOmittedReaderTreeSha256: readerFiles ? OMITTED_CATALOG_READER_SHA256 : undefined,
  }
}

export function assertQualificationResults(tests) {
  if (!tests.length) throw new Error('No compact qualification tests were selected')
  const failures = tests.filter(test => test.expectedStatus !== 'passed' || test.results.length !== 1 || test.results[0].status !== 'passed')
  if (failures.length) {
    throw new Error(`Compact qualification cases did not execute and pass once: ${failures.map(test => test.titlePath?.().filter(Boolean).join(' › ') ?? test.title).join(', ')}`)
  }
}

export async function requireQualificationAssets(root, paths) {
  const canonical = await realpath(root)
  await Promise.all(paths.map(path => regularFile(canonical, path)))
}
