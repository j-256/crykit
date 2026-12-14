import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build, createServer } from 'vite'

const catalogDirectory = new URL('../src/catalog/', import.meta.url)
const currentReceiptName = 'vanilla-current.json'
const currentPackedName = 'vanilla-current.packed.json'
const trustedReceipt = JSON.parse(await readFile(new URL(currentReceiptName, catalogDirectory), 'utf8'))
const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
after(() => server.close())

const loadPlugin = () => server.ssrLoadModule('/scripts/shared-vanilla-catalog-plugin.ts')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const pathFor = ({ revisionId, checksum }) => `catalogs/vanilla/${revisionId}/${checksum.slice('builtin:sha256:'.length)}.json`

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'crykit-shared-vanilla-catalog-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await Promise.all([currentReceiptName, currentPackedName, 'source-revisions.json', 'vanilla-archive'].map(name => cp(new URL(name, catalogDirectory), join(directory, name), { recursive: true })))
  return directory
}

async function packedRevision(revisionId, rewrite = value => value) {
  const { checkpointContentDigest } = await server.ssrLoadModule('/src/domain/checkpoint-identity.ts')
  const content = {
    id: trustedReceipt.id,
    revisionId,
    schemaVersion: 'synthetic-catalog-1',
    applicability: { state: 'unknown', reason: 'Synthetic build fixture' },
    rights: { state: 'unknown', reason: 'Synthetic build fixture' },
    entities: {},
    claims: [],
  }
  const checksum = `builtin:sha256:${checkpointContentDigest(content)}`
  const bytes = JSON.stringify(rewrite({ ...content, checksum }))
  const packed = `${JSON.stringify({ schemaVersion: 1, encoding: 'gzip-base64', sha256: digest(bytes), data: gzipSync(bytes).toString('base64') })}\n`
  return { revisionId, checksum, packed }
}

async function archivePacked(directory, { revisionId, checksum, packed }) {
  const archiveDirectory = join(directory, 'vanilla-archive')
  await mkdir(archiveDirectory, { recursive: true })
  await writeFile(join(archiveDirectory, `${revisionId}.${checksum.slice('builtin:sha256:'.length)}.packed.json`), packed)
}

async function registerRevision(directory, { revisionId, checksum }) {
  const receiptPath = join(directory, 'source-revisions.json')
  const receipts = JSON.parse(await readFile(receiptPath, 'utf8'))
  receipts.sources.push({ id: trustedReceipt.id, revisionId, checksum })
  await writeFile(receiptPath, JSON.stringify(receipts))
}

function emit(plugin, assets) {
  return plugin.generateBundle.handler.call({ emitFile(asset) { assets.push(asset) } })
}

test('Vite emits byte-identical current and historical archives before a post-build consumer', async t => {
  const directory = await fixture(t)
  const prior = await packedRevision('v123')
  await archivePacked(directory, prior)
  await registerRevision(directory, prior)
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  const entry = join(directory, 'main.js')
  await writeFile(entry, 'export const testEntry = 1\n')
  let bundleEntries
  await build({
    root: directory, configFile: false, logLevel: 'error', publicDir: false,
    plugins: [{ name: 'test-post-build-consumer', generateBundle: { order: 'post', handler(_options, bundle) { bundleEntries = bundle } } }, sharedVanillaCatalogPlugin(directory)],
    build: { write: false, rollupOptions: { input: entry } },
  })
  assert.equal(bundleEntries[pathFor(trustedReceipt)].source, await readFile(new URL(currentPackedName, catalogDirectory), 'utf8'))
  assert.equal(bundleEntries[pathFor(prior)].source, prior.packed)
})

test('rejects an archive filename identity mismatch before emitting any catalog', async t => {
  const directory = await fixture(t)
  const prior = await packedRevision('v123')
  await archivePacked(directory, { ...prior, revisionId: 'v124' })
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  const assets = []
  await assert.rejects(() => emit(sharedVanillaCatalogPlugin(directory), assets), /identity differs/)
  assert.deepEqual(assets, [])
})

test('rejects a changed unpacked body even when the packed SHA matches its decoded bytes', async t => {
  const directory = await fixture(t)
  const prior = await packedRevision('v123', value => ({ ...value, rights: { state: 'known', value: 'Different rights' } }))
  await archivePacked(directory, prior)
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  await assert.rejects(() => emit(sharedVanillaCatalogPlugin(directory), []), /catalog checksum differs/)
})

test('rejects a damaged packed digest or a mismatched current receipt', async t => {
  const directory = await fixture(t)
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  const packed = JSON.parse(await readFile(join(directory, currentPackedName), 'utf8'))
  await writeFile(join(directory, currentPackedName), JSON.stringify({ ...packed, sha256: '1'.repeat(64) }))
  await assert.rejects(() => emit(sharedVanillaCatalogPlugin(directory), []), /packed checksum differs/)
  await writeFile(join(directory, currentPackedName), JSON.stringify(packed))
  await writeFile(join(directory, currentReceiptName), JSON.stringify({ ...trustedReceipt, checksum: `builtin:sha256:${'1'.repeat(64)}` }))
  await assert.rejects(() => emit(sharedVanillaCatalogPlugin(directory), []), /identity differs/)
})

test('rejects repeated revision identities even with a different domain checksum', async t => {
  const directory = await fixture(t)
  const prior = await packedRevision('v123')
  await archivePacked(directory, prior)
  await archivePacked(directory, { ...prior, checksum: `builtin:sha256:${'1'.repeat(64)}` })
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  const assets = []
  await assert.rejects(() => emit(sharedVanillaCatalogPlugin(directory), assets), /repeated revision v123/)
  assert.deepEqual(assets, [])
})

test('requires the exact packed file for each forward-compatible vanilla receipt', async t => {
  const directory = await fixture(t)
  const { revisionId, checksum, packed } = await packedRevision('v123')
  await registerRevision(directory, { revisionId, checksum })
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  const assets = []
  await assert.rejects(() => emit(sharedVanillaCatalogPlugin(directory), assets), /missing.*v123/i)
  assert.deepEqual(assets, [])
  await archivePacked(directory, { revisionId, checksum, packed })
  await emit(sharedVanillaCatalogPlugin(directory), assets)
  assert.equal(assets.find(asset => asset.fileName === pathFor({ revisionId, checksum })).source, packed)
})

test('the dev server serves retained assets only under their exact release paths', async t => {
  const directory = await fixture(t)
  const prior = await packedRevision('v123')
  await archivePacked(directory, prior)
  await registerRevision(directory, prior)
  const { sharedVanillaCatalogPlugin } = await loadPlugin()
  const dev = await createServer({ root: directory, configFile: false, server: { port: 0, host: '127.0.0.1', watch: null, ws: false }, appType: 'custom', plugins: [sharedVanillaCatalogPlugin(directory)] })
  t.after(() => dev.close())
  await dev.listen()
  const url = new URL(pathFor(prior), dev.resolvedUrls.local[0])
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), prior.packed)
  assert.equal((await fetch(url.href.replace('v123', 'v124'))).status, 404)
})
