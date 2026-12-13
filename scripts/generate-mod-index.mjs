#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { parseArgs } from 'node:util'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const MANIFEST = 'src/catalog/bundled-mod-sources.json'
const LAYER_HINTS = 'src/catalog/bundled-mod-map-layers.json'
const INDEX = 'src/catalog/bundled-mod-index.json'
const VANILLA_RECEIPT = 'src/catalog/vanilla-current.json'
const VANILLA_PACKED = 'src/catalog/vanilla-current.packed.json'
const REVISION_RECEIPTS = 'src/catalog/source-revisions.json'
const SOURCE_IDS = 'src/catalog/bundled-source-entity-ids.json'
const GENERATED_AT = '1970-01-01T00:00:00.000Z'
const MAX_SOURCE_BYTES = 96 * 1024 * 1024
const GZIP_OS_OFFSET = 9
const GZIP_OS_UNKNOWN = 255
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const HELP = `Usage: node scripts/generate-mod-index.mjs [-c|--check] [-h|--help]
Generate a compact search catalog for every directory-bundled Crystal Edit source
using the application's import interpreter. Preserve full originals unchanged.
Read src/catalog/bundled-mod-sources.json, digest-named gzip/base64 source assets,
fingerprinted native databases and reviewed mechanics. Write the mod search index,
vanilla snapshot, immutable revision receipts, and the
vanilla identity crosswalk. Match unassigned bundled placements against the
native map surfaces and write exact, unique layer hints. Requires Node >=22.12 and npm ci dependencies. No
environment variables, private inputs, or network requests are used.
  -c, --check  Verify generated outputs without writing
  -h, --help   Show help
Results use stdout; diagnostics use stderr. Exit: 0 success/help, 1 content or
integrity failure, 2 invalid options, 3 missing dependencies.
`

function packedJson(value) {
  const json = JSON.stringify(value)
  const compressed = gzipSync(json, { level: 9 })
  // The gzip OS byte varies by platform even for identical input; neutralize it for reproducible snapshots
  compressed[GZIP_OS_OFFSET] = GZIP_OS_UNKNOWN
  return `${JSON.stringify({ schemaVersion: 1, encoding: 'gzip-base64', sha256: digest(json), data: compressed.toString('base64') })}\n`
}

export function recordSourceRevision(receipts, receipt) {
  const previous = receipts.find(entry => entry.id === receipt.id && entry.revisionId === receipt.revisionId)
  // Source revisions are immutable receipts, not aliases for whichever body is packaged
  if (previous && (previous.checksum !== receipt.checksum || JSON.stringify(previous.payloadSource) !== JSON.stringify(receipt.payloadSource))) throw new Error(`Immutable source revision differs: ${receipt.id}@${receipt.revisionId}; allocate a new revision`)
  return previous ? receipts : [...receipts, receipt]
}

// Precompute only needed cells so opening a mod does not require downloading every terrain layer
async function surfaceHints(server, points) {
  const { decodeMapSurface, mapSurfaceCell } = await server.ssrLoadModule('/src/domain/map-surface.ts')
  const { layers, bounds } = JSON.parse(await readFile(join(ROOT, 'src/catalog/world-map.json'), 'utf8'))
  for (const { id, surface } of layers) {
    if (surface?.file !== `surface-${id}.json`) throw new Error('Missing native surface for mod placement')
    const bytes = await readFile(join(ROOT, 'src/assets/world-map', surface.file))
    if (digest(bytes) !== surface.sha256) throw new Error('Native surface checksum differs')
    const map = decodeMapSurface(bytes.toString('utf8'), bounds, id)
    for (const point of points.values()) {
      if (mapSurfaceCell(map, point.x, point.z)?.height === point.y) point.matches.push(id)
    }
  }
  return [...points.values()].filter(point => point.matches.length === 1).map(({ x, y, z, matches }) => ({ x, y, z, layer: matches[0] }))
}

export async function generateModIndex({ check = false } = {}) {
  const { createServer, normalizePath } = await import('vite')
  // The importer transitively loads the runtime library, which requires the receipts we are about to generate
  // Generate each project as a standalone import. Check mode uses the real library to catch any projection drift
  const standaloneImport = {
    name: 'standalone-mod-import',
    enforce: 'pre',
    load(id) {
      if (id === normalizePath(join(ROOT, MANIFEST))) return JSON.stringify({ schemaVersion: 1, mods: [] })
    },
  }
  const server = await createServer({ root: ROOT, configFile: false, plugins: check ? [] : [standaloneImport], logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' })
  try {
    const manifest = JSON.parse(await readFile(join(ROOT, MANIFEST), 'utf8'))
    const { vanillaCatalog, vanillaSourceCatalog } = await server.ssrLoadModule('/src/catalog/vanilla-catalog.ts')
    const { compiledEntityId } = await server.ssrLoadModule('/src/domain/catalog-identities.ts')
    const { crystalEditSourceKey } = await server.ssrLoadModule('/src/interchange/source-identity.ts')
    const { parseCatalogSourceId, parseSourceRevision } = await server.ssrLoadModule('/src/domain/source-identity.ts')
    const { catalogContentForChecksum } = await server.ssrLoadModule('/src/interchange/catalog-checksum.ts')
    const { immutableCatalogSnapshot } = await server.ssrLoadModule('/src/interchange/native.ts')
    const { previewCrystalEdit } = await server.ssrLoadModule('/src/interchange/crystal-edit.ts')
    const { modSearchCatalog } = await server.ssrLoadModule('/src/domain/mod-search.ts')
    const receipts = JSON.parse(await readFile(join(ROOT, REVISION_RECEIPTS), 'utf8'))
    const outputs = []
    const { checksum: _checksum, ...vanillaContent } = vanillaCatalog('')
    const vanillaChecksum = `builtin:sha256:${digest(catalogContentForChecksum(vanillaContent))}`
    const vanillaReceipt = { id: vanillaContent.id, revisionId: vanillaContent.revisionId, checksum: vanillaChecksum }
    receipts.sources = recordSourceRevision(receipts.sources, vanillaReceipt)
    outputs.push([VANILLA_RECEIPT, `${JSON.stringify({ schemaVersion: 1, ...vanillaReceipt }, null, 2)}\n`], [VANILLA_PACKED, packedJson(immutableCatalogSnapshot({ ...vanillaContent, checksum: vanillaChecksum }))])
    const sourceIds = Object.fromEntries(Object.values(vanillaSourceCatalog().entities).map(entity => [entity.id, compiledEntityId(entity)]))
    outputs.push([SOURCE_IDS, `${JSON.stringify(sourceIds, null, 2)}\n`])
    const points = new Map()
    const catalogs = []
    const seenProjects = new Set()
    for (const source of manifest.mods) {
      const id = `crystal-project/mod/${source.key}`
      if (parseCatalogSourceId(id)?.origin !== 'mod' || !parseSourceRevision('mod', source.revisionId)) throw new Error('Bundled mods require an explicit stable key and source revision')
      const pin = JSON.stringify([id, source.revisionId])
      if (seenProjects.has(pin)) throw new Error(`Duplicate bundled source revision: ${id}@${source.revisionId}`)
      seenProjects.add(pin)
      const packed = JSON.parse(await readFile(join(ROOT, 'src/assets/mod-sources', `${source.sha256}.json`), 'utf8'))
      const bytes = gunzipSync(Buffer.from(packed.data, 'base64'), { maxOutputLength: MAX_SOURCE_BYTES })
      if (bytes.length !== source.sourceBytes || digest(bytes) !== source.sha256) throw new Error(`Bundled source integrity differs: ${source.title}`)
      const preview = await previewCrystalEdit(new Uint8Array(bytes), `${source.title}.json`, GENERATED_AT)
      const project = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
      for (const entity of project.Entities ?? []) {
        const { X: x, Y: y, Z: z } = entity?.Coord ?? {}
        if (entity?.BiomeID === 0 && [x, y, z].every(Number.isInteger)) points.set([x, y, z].join(','), { x, y, z, matches: [] })
      }
      const catalog = preview.proposed.catalogs[0]
      if (catalog?.id !== `crystal-project/imported/${await crystalEditSourceKey(source.projectId)}`) throw new Error(`Bundled project identity differs: ${source.title}`)
      const receipt = { id, revisionId: source.revisionId, checksum: catalog.checksum, payloadSource: { catalogId: catalog.id, catalogRevisionId: catalog.revisionId } }
      receipts.sources = recordSourceRevision(receipts.sources, receipt)
      const bundled = { ...catalog, ...receipt }
      outputs.push([`src/assets/mod-catalogs/${source.key}-${source.revisionId}.json`, packedJson(bundled)])
      catalogs.push(modSearchCatalog(bundled))
    }
    const hints = points.size ? await surfaceHints(server, points) : []
    outputs.push([LAYER_HINTS, `${JSON.stringify(hints, null, 2)}\n`])
    outputs.push([REVISION_RECEIPTS, `${JSON.stringify(receipts, null, 2)}\n`])
    const json = JSON.stringify({ schemaVersion: 1, catalogs })
    const index = packedJson({ schemaVersion: 1, catalogs })
    for (const [path, text] of [[INDEX, index], ...outputs]) {
      if (check) { if (await readFile(join(ROOT, path), 'utf8') !== text) throw new Error(`Generated output differs: ${path}`) }
      else { await mkdir(dirname(join(ROOT, path)), { recursive: true }); await writeFile(join(ROOT, path), text) }
    }
    return { projects: catalogs.length, searchBytes: Buffer.byteLength(json), packedBytes: Buffer.byteLength(index) }
  } finally { await server.close() }
}

async function main() {
  let values
  try { values = parseArgs({ options: { check: { type: 'boolean', short: 'c' }, help: { type: 'boolean', short: 'h' } }, allowPositionals: false }).values }
  catch (error) { process.stderr.write(`${error.message}\n${HELP}`); process.exitCode = 2; return }
  if (values.help) { process.stdout.write(HELP); return }
  try { process.stdout.write(`${JSON.stringify(await generateModIndex(values))}\n`) }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = error.code === 'ERR_MODULE_NOT_FOUND' ? 3 : 1 }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
