#!/usr/bin/env node
import { readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildNativeCatalog, NATIVE_ENUM_TYPES, NATIVE_FAMILIES, NATIVE_SNAPSHOT_SCHEMA, validateNativeSnapshot } from '../src/domain/native-game.ts'
import { hash, parseGameDatabase } from './game-assets.mjs'
import { parseGameExecutableVersion } from './game-version.mjs'
import { buildGameIdentityManifest } from './update-game-identities.mjs'
import { buildClassTreeIdentities } from './update-class-tree-identities.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUTPUT = join(ROOT, 'src/catalog/native-game-data.json')
const IDENTITIES = join(ROOT, 'src/catalog/game-identities.json')
const CLASS_TREES = join(ROOT, 'src/catalog/class-tree-identities.json')
const MAX_SOURCE_BYTES = 32 * 1024 * 1024
const USAGE = `Usage: node --experimental-strip-types scripts/update-game-data.mjs -i|--input <Content|app> -e|--enums <file> [-h|--help]
       node --experimental-strip-types scripts/update-game-data.mjs --check [-h|--help]
Generate the bundled native gameplay reference snapshot from a Crystal Project
Windows Content directory or macOS app bundle. The sibling Crystal Project.exe supplies verified
file, product and assembly versions. No game code is executed.
  -i, --input <Content|app>        Windows Content, macOS .app or its Contents/Resources/Content
  -e, --enums <file>         Reviewed JSON with schemaVersion 1, executableSha256 (lowercase hex)
                             and enums mapping each native type to decimal codes and labels
      --check                 Verify the committed snapshot offline without writes
  -h, --help                  Show help
Update requires Node >=22.12 and bundled native identity projections.
Check requires only Node and committed files. No environment variables or network
requests are used. Machine paths and executable bytes are never bundled.
Results go to stdout; progress and errors go to stderr.
Exit: 0 success/help, 1 integrity/read failure, 2 invalid options.
`

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}

// A shared gameplay version can have distinct binaries. Bind labels to the exact input
// and accept only the reviewed enum maps so unrelated data cannot enter the catalog
export function enumLabels(receipt, executableSha256) {
  if (receipt?.schemaVersion !== 1 || receipt.executableSha256 !== executableSha256) throw new Error('Enum receipt does not match the game executable')
  const { enums } = receipt
  if (!enums || Object.keys(enums).length !== NATIVE_ENUM_TYPES.length) throw new Error('Unexpected native enum set')
  return Object.fromEntries(NATIVE_ENUM_TYPES.map(type => {
    const values = enums[type]
    if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length ||
      Object.entries(values).some(([code, label]) => !Number.isSafeInteger(Number(code)) || String(Number(code)) !== code || typeof label !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(label))) {
      throw new Error(`Invalid native enum ${type}`)
    }
    return [type, values]
  }))
}

export function identityBindingsFor(manifest, databases, classTrees = { classes: {} }) {
  const bindings = {}
  for (const [id, mapping] of Object.entries(manifest.mappings)) {
    const key = `${mapping.database}:${mapping.databaseId}`
    if (!databases[mapping.database]?.some(record => record?.ID === mapping.databaseId)) continue
    if (bindings[key] && bindings[key] !== id) throw new Error(`Identity crosswalk has multiple catalog identities for ${key}`)
    bindings[key] = id
  }
  for (const entry of Object.values(classTrees.classes)) for (const node of entry.nodes) {
    const family = node.nodeType === 2 ? 'ability' : 'passive'
    const key = `${family}:${node.dataId}`
    const record = databases[family]?.find(record => record?.ID === node.dataId)
    if (!record || record.Name !== node.name) throw new Error(`Class-tree identity points to a missing or changed record: ${key}`)
    if (bindings[key] && bindings[key] !== node.entityId) throw new Error(`Class-tree identity conflicts with the numeric crosswalk: ${key}`)
    bindings[key] = node.entityId
  }
  return bindings
}

export function extractionIdentitySourceFor(identityBytes, treeBytes, commit) {
  if (commit !== undefined && !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid identity source commit')
  return { sha256: hash(identityBytes), classTreesSha256: hash(treeBytes), ...(commit === undefined ? {} : { commit }) }
}

function clean(value) {
  if (Array.isArray(value)) return value.map(clean)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'Comments').map(([key, entry]) => [key, clean(entry)]))
  return value
}

function contentForDigest(snapshot) {
  const { contentDigest: _digest, catalogChecksum: _checksum, capturedAt: _date, ...content } = snapshot
  return canonicalJson(content)
}

function catalogDigest(snapshot) {
  const { checksum: _checksum, ...content } = buildNativeCatalog(snapshot)
  return hash(Buffer.from(canonicalJson(content)))
}

async function check() {
  const snapshot = JSON.parse(await readFile(OUTPUT, 'utf8'))
  validateNativeSnapshot(snapshot)
  if (hash(Buffer.from(contentForDigest(snapshot))) !== snapshot.contentDigest || catalogDigest(snapshot) !== snapshot.catalogChecksum) throw new Error('Native snapshot content or catalog checksum is stale')
  const identities = await readFile(IDENTITIES)
  const treeBytes = await readFile(CLASS_TREES)
  const identityManifest = JSON.parse(identities)
  const classTrees = JSON.parse(treeBytes)
  // Historical receipt hashes describe extraction inputs, while regenerated projections must preserve their exact numeric bindings
  if (canonicalJson(identityManifest) !== canonicalJson(buildGameIdentityManifest(snapshot)) || canonicalJson(classTrees) !== canonicalJson(buildClassTreeIdentities(snapshot))) throw new Error('Native identity projections differ from the fingerprinted source records')
  if (canonicalJson(identityBindingsFor(identityManifest, snapshot.databases, classTrees)) !== canonicalJson(snapshot.identityBindings)) throw new Error('Native snapshot bindings differ from the reviewed numeric crosswalk')
  const catalog = buildNativeCatalog(snapshot)
  console.log(`Verified ${snapshot.source.platform} ${snapshot.source.gameVersion} native definitions, source fingerprints, executable version evidence, enum labels, and catalog checksum (${Object.keys(catalog.entities).length} records)`)
}

// Both distributions ship a managed PE executable, so the host OS and file extension cannot identify the source
export function gameInput(input) {
  const path = resolve(input)
  const content = path.endsWith('.app') ? join(path, 'Contents', 'Resources', 'Content') : path
  const resources = dirname(content)
  const mac = basename(resources) === 'Resources' && basename(dirname(resources)) === 'Contents'
  return { content, platform: mac ? 'macOS' : 'Windows' }
}

async function update(input, enumPath) {
  const { content, platform } = gameInput(input)
  const executablePath = join(content, '..', 'Crystal Project.exe')
  const executableBytes = await readFile(executablePath)
  const version = parseGameExecutableVersion(executableBytes)
  const executableSha256 = hash(executableBytes)
  const enumBytes = await readFile(enumPath)
  if (enumBytes.length > MAX_SOURCE_BYTES) throw new Error('Enum receipt exceeds the source size limit')
  const enums = enumLabels(JSON.parse(enumBytes), executableSha256)
  console.error(`Verified Crystal Project ${platform} ${version.gameVersion} from the executable version resource`)
  const databases = {}
  const files = []
  for (const family of [...Object.keys(NATIVE_FAMILIES), 'patch', 'system'].sort()) {
    const path = `Database/${family}.dat`
    const bytes = await readFile(join(content, path))
    if (bytes.length > MAX_SOURCE_BYTES) throw new Error(`${path} exceeds the source size limit`)
    const parsed = parseGameDatabase(bytes, family)
    databases[family] = family === 'system' ? clean(Object.fromEntries(['BattleConfig', 'FieldConfig', 'Vocab'].map(key => [key, parsed.records[key]]))) : clean(parsed.records)
    files.push({ path, sha256: hash(bytes), size: bytes.length, databaseVersion: parsed.version })
  }
  const identityBytes = await readFile(IDENTITIES)
  const treeBytes = await readFile(CLASS_TREES)
  const identityManifest = JSON.parse(identityBytes)
  const identityBindings = identityBindingsFor(identityManifest, databases, JSON.parse(treeBytes))
  let previous
  try { previous = JSON.parse(await readFile(OUTPUT, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const snapshot = { schemaVersion: NATIVE_SNAPSHOT_SCHEMA, contentDigest: '0'.repeat(64), catalogChecksum: '0'.repeat(64), capturedAt: '', source: { platform, gameVersion: version.gameVersion, executable: { path: 'Crystal Project.exe', sha256: executableSha256, size: executableBytes.length, ...version }, files }, databases, enums, identityBindings, identitySource: extractionIdentitySourceFor(identityBytes, treeBytes, identityManifest.source.commit) }
  snapshot.contentDigest = hash(Buffer.from(contentForDigest(snapshot)))
  snapshot.capturedAt = previous?.contentDigest === snapshot.contentDigest ? previous.capturedAt : new Date().toISOString()
  snapshot.catalogChecksum = catalogDigest(snapshot)
  const bytes = `${JSON.stringify(snapshot, null, 2).replace(/[\u2014\u2018\u2019\u201c\u201d]/g, char => `\\u${char.charCodeAt(0).toString(16)}`).replace(/@(?=(?:V\.(?:Sep|Ban)|X\.(?:ConvertMpToHpRatio|ConvertMpToApRatio|ConvertApToMpRatio|StrWhileUnarmedBonusFlat)))/g, '\\u0040').replace(/(@C)@(?=[A-Za-z][A-Za-z0-9_]*\.Name)/g, '$1\\u0040')}\n`
  await writeFile(`${OUTPUT}.tmp`, bytes)
  await rename(`${OUTPUT}.tmp`, OUTPUT)
  console.log(`Saved ${platform} ${version.gameVersion} native gameplay definitions with numeric identities, mode overrides, enum labels, and source fingerprints`)
}

async function main() {
  let values
  try {
    values = parseArgs({ options: { input: { type: 'string', short: 'i' }, enums: { type: 'string', short: 'e' }, check: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, strict: true }).values
    if (values.help) { process.stdout.write(USAGE); return }
    if (values.check && (values.input !== undefined || values.enums !== undefined)) throw new Error('--check cannot be combined with --input or --enums')
    if (!values.check && !values.input?.trim()) throw new Error('--input is required when updating native data')
    if (!values.check && !values.enums?.trim()) throw new Error('--enums is required when updating native data')
  } catch (error) { console.error(error.message); process.exitCode = 2; return }
  try { if (values.check) await check(); else await update(values.input, values.enums) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
