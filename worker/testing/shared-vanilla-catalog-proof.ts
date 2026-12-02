import { currentProfileToken, type ProfileToken } from '../../src/account/profile'
import { readPublicationPages } from '../../src/account/sync/projection'
import { publicationPageSchema } from '../../src/account/sync/publication'
import { readRemoteState } from '../../src/account/sync/pull'
import { CURRENT_CATALOG } from '../../src/catalog/bundled'
import { AccountDatabase, type CipherRef } from '../../src/persistence/account-database'
import { CipherRefSchema } from '../../src/workspace/account-cache'
import { createAccountLocalStore } from '../../src/workspace/account-local-store'
import { openAccountSource } from '../../src/workspace/account-streams'
import { decodeWorkspaceDocument } from '../../src/workspace/document-codec'
import { privateRecordKey } from '../../src/workspace/documents'
import { admitLocalRoot } from '../../src/workspace/local-root'
import { z } from 'zod'

const vanillaKey = privateRecordKey('catalog', CURRENT_CATALOG.id, CURRENT_CATALOG.revisionId)
const effectiveUnits = publicationPageSchema(z.strictObject({ key: z.string(), body: CipherRefSchema, publication: CipherRefSchema }), 'local-effective-units')
const MAX_PROOF_DOCUMENT_BYTES = 1024

async function storedCatalog(database: AccountDatabase, token: ProfileToken, ref: CipherRef) {
  const record = await database.encryptedRevisions.get(ref.revisionId)
  if (!record) throw new Error('Stored catalog revision is missing')
  const source = await openAccountSource(database, token, ref, undefined, record)
  const document = await decodeWorkspaceDocument(source)
  if (document.kind !== 'catalog' || document.key !== vanillaKey) throw new Error('Stored record is not the exact vanilla catalog')
  return {
    ref,
    plainBytes: record.descriptor.plainBytes,
    cipherBytes: record.descriptor.chunks.reduce((total, chunk) => total + chunk.cipherBytes, 0),
    chunks: record.descriptor.chunks.length,
    dependencies: record.descriptor.dependencies.length,
    // Keep the report small even if a regression stores the entire catalog as JSON
    value: source.byteLength <= MAX_PROOF_DOCUMENT_BYTES ? document.value : null,
  }
}

export async function sharedVanillaCatalogStorage() {
  const token = currentProfileToken()
  if (!token) throw new Error('Sign in before inspecting account catalog storage')
  const database = new AccountDatabase(token.accountId)
  const store = createAccountLocalStore(database, token)
  try {
    const fence = await database.profileMeta.get('active')
    const remote = (await readRemoteState(database, token))?.value
    if (!fence || !remote?.initialComplete || remote.projectionPending !== false) throw new Error('Account has not finished syncing')
    const local = await admitLocalRoot(store.adapter, fence.head, store.lifetime)
    const localEntry = local.entries.find(entry => entry.key === vanillaKey)
    if (!localEntry) throw new Error('Selected device workspace has no vanilla catalog record')
    // Follow accepted remote membership to its original ciphertext ref. The selected device
    // workspace may have been rebuilt during pull and cannot prove what the service retained
    const units = remote.effective ? await readPublicationPages(database, token, remote.effective.units, effectiveUnits, entry => [entry.body, entry.publication]) : []
    const remoteEntry = units.find(entry => entry.key === vanillaKey)
    return {
      local: await storedCatalog(database, token, localEntry.ref),
      remote: remoteEntry ? await storedCatalog(database, token, remoteEntry.body) : null,
      publicationEpoch: remote.publicationEpoch,
    }
  } finally {
    try { await store.dispose() } finally { database.close() }
  }
}
