import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { changeSchema, clientSchema, operationSchema, payloadSchema, service } from '../worker/operations/contract.ts'

const help = `Manage CryKit through its private operations binding.
Usage
  node --experimental-strip-types scripts/crykit-operations.mjs init
  node --experimental-strip-types scripts/crykit-operations.mjs status
  node --experimental-strip-types scripts/crykit-operations.mjs preview CHANGE
  node --experimental-strip-types scripts/crykit-operations.mjs apply CHANGE APPROVAL

Changes
  ${changeSchema.options.join('\n  ')}

Options
  -h, --help    Show this help and exit
  --            End option processing

Requires Node >=22.12, npm ci, and CRYKIT_OPERATIONS_CLIENT set to an absolute
*-service-secrets.json path in a private directory (0700). The 0600 JSON file
contains version 1, service "crykit-operations", keyId (16 bytes), and privateKey
(Ed25519 PKCS8 DER, 48 bytes). Both binary values use unpadded base64url.
init creates a new file and prints only the public enrollment data. It cannot
overwrite an existing file. All other commands require CLOUDFLARE_API_TOKEN and
CLOUDFLARE_ACCOUNT_ID for the deployed service. Review the preview and pass
its exact v1.actionId.revision.digest approval to apply. Read status after an
uncertain outcome. Reuse the same approval to recover a committed receipt.

JSON on stdout. Exit 0 on success, 1 on local or transport failure, 2 on usage
error, or 3 when the service rejects or cannot confirm the command.
`

const randomId = () => randomBytes(16).toString('base64url')
function parse(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { help: { type: 'boolean', short: 'h' } } })
  if (values.help) return { verb: 'help' }
  const [verb, change, token] = positionals
  if (verb === 'init' && positionals.length === 1) return { verb }
  if (verb === 'status' && positionals.length === 1) return { verb }
  if (verb === 'preview' && positionals.length === 2) return operationSchema.parse({ verb, change, actionId: randomId() })
  if (verb === 'apply' && positionals.length === 3) {
    const [version, actionId, revision, digest, ...extra] = token.split('.')
    if (version === 'v1' && /^[1-9]\d*$/.test(revision) && !extra.length) {
      return operationSchema.parse({ verb, change, approval: { actionId, revision: Number(revision), digest } })
    }
  }
  throw new Error('Usage')
}

function privateMode(stat, mode) {
  return stat.uid === process.getuid() && (stat.mode & 0o777) === mode
}

async function init(path) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const client = clientSchema.parse({ version: 1, service, keyId: randomId(),
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') })
  await writeFile(path, JSON.stringify(client) + '\n', { flag: 'wx', mode: 0o600 })
  return { CLIENT_ID: client.keyId, CLIENT_PUBLIC_KEY: publicKey.export({ format: 'jwk' }).x }
}

async function loadClient(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !privateMode(stat, 0o600) || stat.size > 4096) throw new Error('Unsafe client file')
    return clientSchema.parse(JSON.parse(await file.readFile('utf8')))
  } finally {
    await file.close()
  }
}

async function connect() {
  // The fixed service binding has no public address. Do not load project secrets
  // into the proxy or write the signing key into Wrangler configuration
  process.env.WRANGLER_LOG = 'error'
  const { getPlatformProxy } = await import('wrangler')
  return getPlatformProxy({
    configPath: fileURLToPath(new URL('./operations-proxy.json', import.meta.url)),
    envFiles: [], persist: false, remoteBindings: true,
  })
}

export async function main(args, env = process.env, proxy = connect) {
  let operation
  try { operation = parse(args) } catch {
    console.error('Invalid operation or approval. Run with --help for usage.')
    return 2
  }
  if (operation.verb === 'help') { process.stdout.write(help); return 0 }
  const path = env.CRYKIT_OPERATIONS_CLIENT
  let stage = 'client configuration'
  try {
    if (!path || !isAbsolute(path) || !path.endsWith('-service-secrets.json')) throw new Error('Invalid path')
    const parent = await lstat(dirname(path))
    if (!parent.isDirectory() || !privateMode(parent, 0o700)) throw new Error('Unsafe directory')
    if (operation.verb === 'init') { console.log(JSON.stringify(await init(path))); return 0 }
    const client = await loadClient(path)
    const key = createPrivateKey({ key: Buffer.from(client.privateKey, 'base64url'), format: 'der', type: 'pkcs8' })
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid key')
    stage = 'Cloudflare connection'
    if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) throw new Error('Missing connection')
    const platform = await proxy()
    try {
      stage = 'command delivery or readback'
      const payload = JSON.stringify(payloadSchema.parse({ version: 1, service, keyId: client.keyId, issuedAt: Date.now(), operation }))
      const reply = await platform.env.OPS.command({ payload, signature: sign(null, Buffer.from(payload), key).toString('base64url') })
      if (reply?.ok === false && /^[A-Z_]{1,48}$/.test(reply.code) && /^[0-9a-f-]{36}$/.test(reply.requestId)) {
        console.error(JSON.stringify({ code: reply.code, requestId: reply.requestId }))
        return 3
      }
      if (reply?.ok !== true || !reply.result) throw new Error('Missing receipt')
      const { approval, ...result } = reply.result
      if (operation.verb === 'preview') {
        if (operation.actionId !== approval.actionId || operation.change !== result.change) throw new Error('Wrong preview')
        result.approval = ['v1', approval.actionId, approval.revision, approval.digest].join('.')
      }
      if (operation.verb === 'apply' && (result.receipt?.actionId !== operation.approval.actionId ||
        result.receipt?.targetRevision !== operation.approval.revision + 1 || result.receipt?.state !== 'complete')) throw new Error('Wrong receipt')
      console.log(JSON.stringify({ requestId: reply.requestId, ...result }))
      return 0
    } finally {
      await platform.dispose()
    }
  } catch {
    // Never print a parser error, private file contents, or an unexpected transport response
    console.error('CryKit failed during ' + stage + '. Check --help and verify status before retrying a change.')
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
