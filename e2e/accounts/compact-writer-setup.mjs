import { execFileSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build, resolveConfig } from 'vite'
import { copyAccountRuntimeInput } from '../../scripts/account-acceptance-metadata.mjs'
import { freezeAccountMigrations } from '../../scripts/account-acceptance-migrations.mjs'
import {
  assertBuildGates, DISABLED_GATES, gateDefines, installRetainedInputs, qualificationOptions,
  qualificationSource, QUALIFICATION_INPUT_DIRECTORY, QUALIFICATION_INPUT_RECEIPT, readRetainedInputs,
  requireQualificationAssets, snapshotFileHashes,
} from '../../scripts/compact-writer-qualification.mjs'
import { prepareAccountInputs } from './global-setup.ts'

const proofEntrypoints = ['account-workspace.html', 'crypto-proof.html']
const proofBase = '/__accounts-proof/'
const writerOffBase = proofBase + 'writer-off/'

function buildPackageScript(script, attempt) {
  const log = resolve(attempt, script.replaceAll(':', '-') + '.log')
  const output = openSync(log, 'wx')
  try { execFileSync('npm', ['run', script], { stdio: ['ignore', output, output] }) }
  catch (error) { throw new Error(`${script} failed. See ${log}`, { cause: error }) }
  finally { closeSync(output) }
}

async function buildProof(gates, base, outDir) {
  await build({
    configFile: resolve('vite.accounts.config.ts'),
    logLevel: 'warn',
    define: gateDefines(gates),
    base,
    build: { outDir },
    plugins: [{
      name: 'validate-compact-qualification-gates',
      configResolved(config) {
        assertBuildGates(config.define, gates, base)
        if (config.base !== base) throw new Error(`Wrong qualification proof base: ${config.base}`)
      },
    }],
  })
  await requireQualificationAssets(outDir, proofEntrypoints)
}

async function buildCatalogFallbackReader(proof) {
  const base = proofBase + 'catalog-fallback-reader/'
  const entry = 'catalog-fallback-reader.html'
  const catalog = resolve('src/catalog/bundled.ts')
  const forbiddenPackages = new Set(['vanilla-current.json', 'vanilla-current.packed.json'].map(file => resolve('src/catalog', file)))
  const outDir = resolve(proof, 'catalog-fallback-reader')
  const omitCatalog = () => ({
    name: 'qualification-omit-bundled-catalog',
    enforce: 'pre',
    configResolved(config) { assertBuildGates(config.define, DISABLED_GATES, base) },
    load(id) {
      const module = id.split('?')[0]
      if (forbiddenPackages.has(module)) throw new Error('Catalog package loaded in the fallback-only reader')
      // Keep the actual archive admission code and remove only the packaged catalog input
      if (module === catalog) return `
        export const BUNDLED_CATALOGS = Object.freeze([])
        export const CURRENT_CATALOG = Object.freeze({ entities: Object.freeze({}) })
        export const DEFAULT_CATALOG = CURRENT_CATALOG
      `
    },
  })
  await build({
    configFile: false, logLevel: 'warn', root: 'e2e/accounts', base, publicDir: false,
    define: gateDefines(DISABLED_GATES),
    build: { outDir, emptyOutDir: true, target: 'es2022', rollupOptions: { input: resolve('e2e/accounts', entry) } },
    worker: { format: 'es', plugins: () => [omitCatalog()] },
    plugins: [omitCatalog()],
  })
  await requireQualificationAssets(outDir, [entry])
}

export default async function prepareCompactWriterQualification() {
  const options = qualificationOptions(process.env)
  const attempt = await realpath(process.env.CRYKIT_COMPACT_ATTEMPT)
  const retained = await readRetainedInputs(options)
  const source = await qualificationSource()
  await writeFile(resolve(attempt, 'source.json'), JSON.stringify(source, null, 2) + '\n', { flag: 'wx' })

  const production = await resolveConfig({ configFile: resolve('vite.config.ts') }, 'build', 'production')
  assertBuildGates(production.define, DISABLED_GATES, 'production')
  buildPackageScript('build:assets', attempt)
  buildPackageScript('build:account-tests', attempt)

  // One composed snapshot is shared across the run; each case still creates its own TLS and storage
  const directory = resolve(attempt, QUALIFICATION_INPUT_DIRECTORY)
  const proof = resolve(directory, 'assets/__accounts-proof')
  await mkdir(directory)
  const migrations = await freezeAccountMigrations(process.cwd(), directory)
  // Build gated browser bytes directly into the snapshot so ordinary prepared acceptance stays writer-disabled
  await prepareAccountInputs(directory, target => buildProof(options.gates, proofBase, target), copyAccountRuntimeInput)
  await buildProof(DISABLED_GATES, writerOffBase, resolve(proof, 'writer-off'))
  if (options.gates.catalog) await buildCatalogFallbackReader(proof)
  const baseline = await installRetainedInputs(proof, options, retained)
  await requireQualificationAssets(directory, ['assets/index.html', 'assets/_headers', 'wrangler.local.jsonc',
    ...['local', 'production', 'wasm', 'opaque-adapter'].map(name => name + '/manifest.json')])

  if (JSON.stringify(await qualificationSource()) !== JSON.stringify(source)) {
    throw new Error('Candidate source changed during qualification input preparation')
  }
  const receipt = {
    source,
    variant: options.variant,
    gates: { candidate: options.gates, writerOff: DISABLED_GATES, production: DISABLED_GATES },
    baseline: { ...baseline, input: options.oldInput, manifest: options.oldManifest, catalogReader: options.catalogReader },
    node: process.version,
    playwright: JSON.parse(await readFile('node_modules/@playwright/test/package.json', 'utf8')).version,
    platform: { os: process.platform, arch: process.arch },
    files: await snapshotFileHashes(directory),
    migrations: await snapshotFileHashes(migrations),
  }
  await writeFile(resolve(attempt, QUALIFICATION_INPUT_RECEIPT), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
  process.env.CRYKIT_ACCOUNT_INPUTS = directory
}
