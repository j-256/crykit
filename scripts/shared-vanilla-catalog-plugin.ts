import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createServer, type Plugin } from 'vite'
import { SHARED_VANILLA_ARCHIVE_START, SHARED_VANILLA_ASSET_BYTES, SHARED_VANILLA_ASSET_DIRECTORY, SHARED_VANILLA_BODY_BYTES, VANILLA_CHECKSUM_PREFIX } from '../src/catalog/shared-vanilla-archive.ts'
import { STARTER_CATALOG_ID } from '../src/catalog/catalog-ids.ts'
import type { PackedJson } from '../src/catalog/packed-json.ts'
import type { BundledSourceRevisionReceipt } from '../src/catalog/source-revisions.ts'
import type { CatalogSnapshot } from '../src/domain/types.ts'

const CURRENT_RECEIPT_FILE = 'vanilla-current.json'
const CURRENT_PACKED_FILE = 'vanilla-current.packed.json'
const SOURCE_RECEIPTS_FILE = 'source-revisions.json'
const VANILLA_ARCHIVE_DIRECTORY = 'vanilla-archive'
const SHA256_HEX = /^[a-f0-9]{64}$/
const REVISION = /^v[1-9][0-9]*$/
const ARCHIVE_FILE = /^(v[1-9][0-9]*)\.([a-f0-9]{64})\.packed\.json$/
type SourceValidator = Pick<typeof import('../src/domain/source-fulfillment.ts'), 'sourcePayloadValid'>
type CatalogValidator = Pick<typeof import('../src/interchange/native.ts'), 'immutableCatalogSnapshot'>
let validators: Promise<SourceValidator & CatalogValidator> | undefined

function loadValidators() {
  // Load app modules only during a release build so Vite's config loader never has to resolve the browser graph
  return validators ??= (async () => {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const server = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, watch: null, ws: false } })
    try {
      const { immutableCatalogSnapshot } = await server.ssrLoadModule('/src/interchange/native.ts') as CatalogValidator
      const { sourcePayloadValid } = await server.ssrLoadModule('/src/domain/source-fulfillment.ts') as SourceValidator
      return { immutableCatalogSnapshot, sourcePayloadValid }
    } finally { await server.close() }
  })()
}

interface ArchiveIdentity {
  readonly revisionId: string
  readonly checksum: string
}

function revisionVersion(revisionId: string): number | undefined {
  if (!REVISION.test(revisionId)) return undefined
  const version = Number(revisionId.slice(1))
  if (Number.isSafeInteger(version)) return version
}

function checksumHex(checksum: string): string {
  return checksum.startsWith(VANILLA_CHECKSUM_PREFIX) ? checksum.slice(VANILLA_CHECKSUM_PREFIX.length) : ''
}

function retainedSources(directory: string): { file: string; identity: ArchiveIdentity }[] {
  const archiveDirectory = join(directory, VANILLA_ARCHIVE_DIRECTORY)
  if (readdirSync(directory, { withFileTypes: true }).every(entry => entry.name !== VANILLA_ARCHIVE_DIRECTORY)) return []
  return readdirSync(archiveDirectory, { withFileTypes: true }).map(entry => {
    const match = ARCHIVE_FILE.exec(entry.name)
    if (!entry.isFile() || !match || revisionVersion(match[1]!) === undefined) throw new Error(`Invalid packed vanilla archive filename: ${entry.name}`)
    return { file: join(archiveDirectory, entry.name), identity: { revisionId: match[1]!, checksum: `${VANILLA_CHECKSUM_PREFIX}${match[2]}` } }
  })
}

function packedBody(source: string, revisionId: string): CatalogSnapshot {
  const packed = JSON.parse(source) as PackedJson | null
  if (!packed || packed.schemaVersion !== 1 || packed.encoding !== 'gzip-base64' || typeof packed.data !== 'string' || typeof packed.sha256 !== 'string' || !SHA256_HEX.test(packed.sha256) || Object.keys(packed).length !== 4) throw new Error(`Invalid packed vanilla catalog envelope for ${revisionId}`)

  const compressed = Buffer.from(packed.data, 'base64')
  if (compressed.toString('base64') !== packed.data) throw new Error(`Invalid packed vanilla catalog encoding for ${revisionId}`)
  const bytes = gunzipSync(compressed, { maxOutputLength: SHARED_VANILLA_BODY_BYTES })
  // The packed digest checks the decoded bytes; the catalog checksum below checks domain identity
  if (createHash('sha256').update(bytes).digest('hex') !== packed.sha256) throw new Error(`Vanilla packed checksum differs for ${revisionId}`)
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as CatalogSnapshot
}

export function sharedVanillaCatalogPlugin(directory = fileURLToPath(new URL('../src/catalog/', import.meta.url))): Plugin {
  return {
    name: 'crykit-shared-vanilla-catalog',
    configureServer(server) {
      // Mirror production archive URLs in development without resolving user-supplied filesystem paths
      const files = new Map(retainedSources(directory).map(({ identity, file }) => [`/${SHARED_VANILLA_ASSET_DIRECTORY}/${identity.revisionId}/${checksumHex(identity.checksum)}.json`, file]))
      server.middlewares.use((request, response, next) => {
        const file = request.method === 'GET' && request.url && files.get(request.url)
        if (!file) return next()
        response.setHeader('Content-Type', 'application/json')
        response.end(readFileSync(file))
      })
    },
    generateBundle: { order: 'pre', async handler() {
      const current = JSON.parse(readFileSync(join(directory, CURRENT_RECEIPT_FILE), 'utf8')) as (ArchiveIdentity & { id: string; schemaVersion: number }) | null
      if (!current || current.schemaVersion !== 1 || current.id !== STARTER_CATALOG_ID || typeof current.revisionId !== 'string' || revisionVersion(current.revisionId) === undefined || typeof current.checksum !== 'string' || !SHA256_HEX.test(checksumHex(current.checksum))) throw new Error('Invalid current vanilla catalog receipt')
      const receipts = JSON.parse(readFileSync(join(directory, SOURCE_RECEIPTS_FILE), 'utf8')) as { sources: BundledSourceRevisionReceipt[] }
      const sources = [{ file: join(directory, CURRENT_PACKED_FILE), identity: current }, ...retainedSources(directory)]
      const released = new Map(receipts.sources.filter(receipt => receipt.id === STARTER_CATALOG_ID).map(receipt => [receipt.revisionId, receipt.checksum]))
      const checksums = new Map<string, string>()
      for (const { identity } of sources) {
        if (checksums.has(identity.revisionId)) throw new Error(`Vanilla archive has repeated revision ${identity.revisionId}`)
        checksums.set(identity.revisionId, identity.checksum)
      }
      // Receipts keep every released pin readable from the first revision that supports shared storage
      for (const receipt of receipts.sources) {
        if (receipt.id !== STARTER_CATALOG_ID || (revisionVersion(receipt.revisionId) ?? 0) < SHARED_VANILLA_ARCHIVE_START) continue
        const checksum = checksums.get(receipt.revisionId)
        if (!checksum) throw new Error(`Vanilla archive is missing the packed catalog for ${receipt.revisionId}`)
        if (checksum !== receipt.checksum) throw new Error(`Vanilla archive identity differs from the release receipt for ${receipt.revisionId}`)
      }
      const { immutableCatalogSnapshot, sourcePayloadValid } = await loadValidators()
      const assets = sources.map(({ file, identity }) => {
        const source = readFileSync(file, 'utf8')
        if (Buffer.byteLength(source) > SHARED_VANILLA_ASSET_BYTES) throw new Error(`Vanilla packed asset exceeds its size limit for ${identity.revisionId}`)
        const catalog = immutableCatalogSnapshot(packedBody(source, identity.revisionId))
        if (catalog.id !== STARTER_CATALOG_ID || catalog.revisionId !== identity.revisionId || catalog.checksum !== identity.checksum) throw new Error(`Vanilla archive identity differs for ${identity.revisionId}`)
        if (!sourcePayloadValid(catalog, receipts.sources)) throw new Error(`Vanilla catalog checksum differs for ${identity.revisionId}`)
        if (released.get(identity.revisionId) !== identity.checksum) throw new Error(`Vanilla archive has no matching release receipt for ${identity.revisionId}`)
        return { type: 'asset' as const, fileName: `${SHARED_VANILLA_ASSET_DIRECTORY}/${identity.revisionId}/${checksumHex(identity.checksum)}.json`, source }
      })
      // Validate the entire archive before exposing any of its assets
      for (const asset of assets) this.emitFile(asset)
    } },
  }
}
