import { cp, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'

const output = resolve('.account-tests')
const copyProof = (target: string) => cp(resolve(output, 'browser'), target, { recursive: true })

export async function prepareAccountInputs(directory: string, prepareProof = copyProof, filter?: (source: string) => boolean | Promise<boolean>) {
  // Copy only immutable builds once per attempt; no database, browser storage or key is shared
  // Retain the snapshot for failure diagnosis, independently of worker process lifetimes
  await cp(resolve('wrangler.local.jsonc'), resolve(directory, 'wrangler.local.jsonc'))
  const copyOptions = { recursive: true, filter }
  await cp(resolve('dist'), resolve(directory, 'assets'), copyOptions)
  const proof = resolve(directory, 'assets/__accounts-proof')
  await prepareProof(proof)
  await cp(resolve(proof, 'crypto-proof.html'), resolve(proof, 'index.html'))
  for (const name of ['local', 'production', 'wasm', 'opaque-adapter']) await cp(resolve(output, name), resolve(directory, name), copyOptions)
}

export default async function setup() {
  const directory = await mkdtemp(resolve('.account-tests', 'acceptance-inputs-'))
  await prepareAccountInputs(directory)
  process.env.CRYKIT_ACCOUNT_INPUTS = directory
}
