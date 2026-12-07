import type { D1PreparedStatement } from '@cloudflare/workers-types/experimental'
import type { ServiceContext } from '../context'
import { randomId } from '../auth/identity'
import { runGuardedBatch } from '../db/guarded-batch'
import { ApiFailure } from '../http'
import { controlBodyBytes, decode, digest } from '../sync/storage'
import {
  readRevocationHead,
  readRevocationLiabilities,
  verifyRevocationLedgerPage,
  type LedgerScan,
  type RevocationEvent,
} from './ledger'
import { readSnapshotIndexGroup, readSnapshotLink, readSnapshotManifest, type SnapshotItem } from './service-backup'
import {
  encodeBytes,
  openRecovery,
  recoveryFragmentBytes,
  recoveryMaximumRowBytes,
  serviceBackupRetentionMs,
  type ObjectReference,
  type RecoveryManifest,
} from './recovery-codec'
import { decodePackedRecoveryPage, type RecoveryPackedFragment } from './recovery-packed-page'
import {
  recoveryProjection,
  recoveryTables,
  normalizeRecoveryTuple,
  type RecoveryTable,
} from './recovery-projection'
import {
  allocateRecoveryObject,
  readRecoveryObject,
  recoveryObject,
  type RecoveryObject,
  writeRecoveryObject,
} from './recovery-storage'

interface Restore {
  state: string
  generation: string
  snapshot_id: string | null
  phase: string
  cursor: number
  ledger: string | null
  code: string | null
}
const excludedRestoreTables = new Set<RecoveryTable>([
  'quota_counters',
  'scan_leases',
  'publication_borrows',
  'admin_access_sessions',
  'admin_sessions',
  'admin_confirmations',
  'admin_previews',
])
const restoreRowsPerStep = 32
const restoreChunkRowsPerStep = 8
const restoreAssemblyBytes = 3 * 1024 * 1024
const restoreInstallBytes = 2 * 1024 * 1024
// Packed writers fill interior pages. Leave headroom for partial first and final pages and bound malformed splits
const restoreFragmentsPerStep = 512

function guard(row: Restore, compareCode = false) {
  return {
    sql: `SELECT state='restoring' AND generation=? AND snapshot_id=? AND phase=? AND cursor=?${compareCode ? ' AND code IS ?' : ''} FROM recovery_control WHERE id=1`,
    bindings: [row.generation, row.snapshot_id, row.phase, row.cursor, ...(compareCode ? [row.code] : [])],
  }
}
async function control(context: ServiceContext) {
  const row = await context.env.DB!.prepare('SELECT * FROM recovery_control WHERE id=1').first<Restore>()
  if (!row) throw new ApiFailure('INTEGRITY_FAILED')
  return row
}
// Every installed row and independent-ledger page must fit after its accounting triggers run
// Checking only the initial manifest reservation would miss later acknowledged liabilities
async function restoreBatch(row: Restore, context: ServiceContext, statements: readonly D1PreparedStatement[], compareCode = false) {
  const db = context.env.DB!,
    check = randomId()
  await runGuardedBatch(db, guard(row, compareCode), [
    ...statements,
    db
      .prepare(
        "INSERT INTO transaction_guards(id,passed) SELECT ?,CASE WHEN payload_bytes+reserved_metadata+metadata_bytes<=? THEN 1 ELSE 0 END FROM quota_counters WHERE scope='global'",
      )
      .bind(check, Number(context.env.STORAGE_CAP_BYTES)),
    db.prepare('DELETE FROM transaction_guards WHERE id=?').bind(check),
  ])
}
async function advance(
  row: Restore,
  context: ServiceContext,
  phase: string,
  cursor = 0,
  ledger: string | null = row.ledger,
) {
  await restoreBatch(row, context, [
    context.env
      .DB!.prepare('UPDATE recovery_control SET phase=?,cursor=?,ledger=? WHERE id=1')
      .bind(phase, cursor, ledger),
  ])
}
export async function requireRecoveryOpen(context: ServiceContext): Promise<void> {
  if ((await control(context)).state !== 'open') throw new ApiFailure('SERVICE_UNAVAILABLE')
}
export async function closeServiceForRecovery(context: ServiceContext): Promise<void> {
  // This D1 fence also rejects a writer that passed request middleware before closure
  await context.env.DB!.prepare("UPDATE recovery_control SET state='closed' WHERE id=1 AND state='open'").run()
}
function readBackupBytes(ref: ObjectReference, context: ServiceContext) {
  return readRecoveryObject({ bucket: 'backup', object_key: ref.key, size: ref.size, digest: ref.digest }, context)
}
async function importCipher(row: Restore, item: SnapshotItem, context: ServiceContext, verified?: Uint8Array) {
  if (!item.sourceKey || !item.accountId) throw new ApiFailure('INTEGRITY_FAILED')
  const db = context.env.DB!
  if (await deleted(item.accountId, context)) return
  let mapped = await db
    .prepare('SELECT object_id FROM recovery_object_map WHERE original=?')
    .bind(item.sourceKey)
    .first<string>('object_id')
  if (!mapped) {
    const allocated = await allocateRecoveryObject(
      `restore:${row.generation}:${item.sourceKey}`,
      item.object.size,
      item.object.digest,
      item.accountId,
      'live',
      guard(row),
      context,
      (id) => [db.prepare('INSERT INTO recovery_object_map(original,object_id) VALUES (?,?)').bind(item.sourceKey, id)],
    )
    mapped = allocated.id
  }
  const bytes = verified ?? await readBackupBytes(item.object, context)
  await writeRecoveryObject(mapped, bytes, guard(row), context)
}
async function download(row: Restore, manifest: RecoveryManifest, context: ServiceContext) {
  if (row.cursor < 0) {
    await advance(row, context, 'assemble', 0, row.code)
    await context.env.DB!.prepare('UPDATE recovery_control SET code=NULL WHERE id=1').run()
    return
  }
  const ref = JSON.parse(row.ledger!) as ObjectReference
  const link = await readSnapshotLink(context, manifest.snapshotId, row.cursor, ref),
    item = link.item,
    db = context.env.DB!
  if (item.kind === 'cipher') await importCipher(row, item, context)
  else {
    if (
      !item.table ||
      !recoveryTables.includes(item.table as RecoveryTable) ||
      !Number.isSafeInteger(item.row) ||
      !Number.isSafeInteger(item.offset) ||
      !Number.isSafeInteger(item.total) ||
      item.total! > recoveryMaximumRowBytes ||
      item.offset! < 0 ||
      !item.label
    )
      throw new ApiFailure('INTEGRITY_FAILED')
    const encrypted = await readRecoveryObject(
      { bucket: 'backup', object_key: item.object.key, size: item.object.size, digest: item.object.digest },
      context,
    )
    const plain = await openRecovery(encrypted, item.label, context)
    if (item.offset! + plain.length > item.total!) throw new ApiFailure('INTEGRITY_FAILED')
    const body = Array.from(plain)
    await restoreBatch(row, context, [
      db
        .prepare(
          'INSERT INTO recovery_fragments(table_name,source_rowid,offset,total,body) VALUES (?,?,?,?,?) ON CONFLICT(table_name,source_rowid,offset) DO NOTHING',
        )
        .bind(item.table, item.row!, item.offset!, item.total!, JSON.stringify(body)),
    ])
  }
  if ((row.cursor === 0) !== (link.previous === null)) throw new ApiFailure('INTEGRITY_FAILED')
  context.checkpoint('restore.item.verified')
  await advance(row, context, 'download', row.cursor - 1, JSON.stringify(link.previous))
}

function stagePackedPage(db: NonNullable<ServiceContext['env']['DB']>, fragments: readonly RecoveryPackedFragment[]) {
  // One bind and one statement per authenticated page, even when it contains many tiny tuples
  return db.prepare(`INSERT INTO recovery_fragments(table_name,source_rowid,offset,total,body)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]') FROM json_each(?)`)
    .bind(JSON.stringify(fragments.map(({ table, row, offset, total, bytes }) => [table, row, offset, total, encodeBytes(bytes)])))
}

async function downloadV2(row: Restore, manifest: RecoveryManifest, context: ServiceContext) {
  const db = context.env.DB!
  if (row.cursor < 0) {
    await restoreBatch(row, context, [db.prepare("UPDATE recovery_control SET phase='assemble',cursor=0,ledger=?,code=NULL WHERE id=1").bind(row.code)])
    return
  }
  const link = await readSnapshotIndexGroup(context, manifest.snapshotId, row.cursor, JSON.parse(row.ledger!) as ObjectReference)
  const statements: D1PreparedStatement[] = []
  // Keep only one target object in memory. Verify even a deleted owner's backup bytes before skipping its live copy
  for (const item of link.items) {
    const bytes = await readBackupBytes(item.object, context)
    if (item.kind === 'cipher') await importCipher(row, item, context, bytes)
    else if (item.kind === 'packed' && item.label)
      statements.push(stagePackedPage(db, decodePackedRecoveryPage(await openRecovery(bytes, item.label, context))))
    else throw new ApiFailure('INTEGRITY_FAILED')
  }
  context.checkpoint('restore.item.verified')
  // Cipher writes are durably fenced and replayable. Metadata inserts and the predecessor move together
  statements.push(db.prepare('UPDATE recovery_control SET cursor=?,ledger=? WHERE id=1').bind(link.start - 1, JSON.stringify(link.previous)))
  await restoreBatch(row, context, statements)
}

async function assemble(row: Restore, context: ServiceContext) {
  const db = context.env.DB!,
    first = await db
      .prepare('SELECT table_name,source_rowid,total FROM recovery_fragments ORDER BY table_name,source_rowid LIMIT 1')
      .first<{ table_name: string; source_rowid: number; total: number }>()
  if (!first) {
    await advance(row, context, 'install', 0)
    return
  }
  const parts = await db
    .prepare(
      'SELECT offset,total,body FROM recovery_fragments WHERE table_name=? AND source_rowid=? ORDER BY offset LIMIT ?',
    )
    .bind(first.table_name, first.source_rowid, Math.ceil(recoveryMaximumRowBytes / recoveryFragmentBytes))
    .all<{ offset: number; total: number; body: string }>()
  const bytes = new Uint8Array(first.total)
  let length = 0
  for (const part of parts.results) {
    const chunk = Uint8Array.from(JSON.parse(part.body) as number[])
    if (part.offset !== length || part.total !== first.total) throw new ApiFailure('INTEGRITY_FAILED')
    bytes.set(chunk, length)
    length += chunk.length
  }
  if (length !== first.total) throw new ApiFailure('INTEGRITY_FAILED')
  const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  const values = normalizeRecoveryTuple(first.table_name as RecoveryTable, JSON.parse(body))
  await restoreBatch(row, context, [
    db
      .prepare('INSERT INTO recovery_import_rows(table_name,source_rowid,body) VALUES (?,?,?)')
      .bind(first.table_name, first.source_rowid, JSON.stringify(values)),
    db
      .prepare('DELETE FROM recovery_fragments WHERE table_name=? AND source_rowid=?')
      .bind(first.table_name, first.source_rowid),
  ])
}

interface StagedRestoreRow {
  table_name: RecoveryTable
  source_rowid: number
  total: number
  minimum: number
  parts: number
  encoded_bytes: number
}

async function assembleV2(row: Restore, context: ServiceContext) {
  const db = context.env.DB!
  const candidates = await db.prepare(`SELECT table_name,source_rowid,MAX(total) total,MIN(total) minimum,COUNT(*) parts,SUM(length(body)) encoded_bytes
    FROM recovery_fragments GROUP BY table_name,source_rowid ORDER BY table_name,source_rowid LIMIT ?`)
    .bind(restoreRowsPerStep).all<StagedRestoreRow>()
  if (!candidates.results.length) {
    await advance(row, context, 'install')
    return
  }
  const selected: StagedRestoreRow[] = []
  let encoded = 0, fragments = 0
  for (const candidate of candidates.results) {
    if (!recoveryTables.includes(candidate.table_name) || candidate.minimum !== candidate.total ||
      candidate.total <= 0 || candidate.total > recoveryMaximumRowBytes || candidate.parts > restoreFragmentsPerStep ||
      candidate.encoded_bytes <= 0 || candidate.encoded_bytes > restoreAssemblyBytes) throw new ApiFailure('INTEGRITY_FAILED')
    encoded += candidate.encoded_bytes
    fragments += candidate.parts
    if (encoded > restoreAssemblyBytes || fragments > restoreFragmentsPerStep) break
    selected.push(candidate)
  }
  const identities = JSON.stringify(selected.map((item) => [item.table_name, item.source_rowid]))
  const parts = await db.prepare(`SELECT f.table_name,f.source_rowid,f.offset,f.total,f.body FROM json_each(?) AS selected
    JOIN recovery_fragments f ON f.table_name=json_extract(selected.value,'$[0]') AND f.source_rowid=json_extract(selected.value,'$[1]')
    ORDER BY f.table_name,f.source_rowid,f.offset`)
    .bind(identities)
    .all<{ table_name: string; source_rowid: number; offset: number; total: number; body: string }>()
  const statements: D1PreparedStatement[] = []
  let index = 0
  for (const item of selected) {
    const bytes = new Uint8Array(item.total)
    let length = 0
    for (let partIndex = 0; partIndex < item.parts; partIndex++) {
      const part = parts.results[index++]
      if (!part || part.table_name !== item.table_name || part.source_rowid !== item.source_rowid || part.offset !== length || part.total !== item.total)
        throw new ApiFailure('INTEGRITY_FAILED')
      const chunk = decode(part.body)
      if (!chunk.length || length + chunk.length > item.total) throw new ApiFailure('INTEGRITY_FAILED')
      bytes.set(chunk, length)
      length += chunk.length
    }
    if (length !== item.total) throw new ApiFailure('INTEGRITY_FAILED')
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
    const values = normalizeRecoveryTuple(item.table_name, JSON.parse(body))
    statements.push(db.prepare('INSERT INTO recovery_import_rows(table_name,source_rowid,body) VALUES (?,?,?)')
      .bind(item.table_name, item.source_rowid, JSON.stringify(values)))
  }
  if (index !== parts.results.length) throw new ApiFailure('INTEGRITY_FAILED')
  // The advancing cursor also fences overlapping assembly invocations that picked the same tuples
  statements.push(
    db.prepare(`DELETE FROM recovery_fragments WHERE (table_name,source_rowid) IN
      (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`).bind(identities),
    db.prepare('UPDATE recovery_control SET cursor=? WHERE id=1').bind(row.cursor + selected.length),
  )
  await restoreBatch(row, context, statements)
}
async function generation(original: string, row: Restore, context: ServiceContext) {
  const db = context.env.DB!
  let value = await db
    .prepare('SELECT replacement FROM recovery_generations WHERE original=?')
    .bind(original)
    .first<string>('replacement')
  if (!value) {
    value = randomId()
    await restoreBatch(row, context, [
      db.prepare('INSERT INTO recovery_generations(original,replacement) VALUES (?,?)').bind(original, value),
    ])
  }
  return value
}
async function deleted(accountId: string, context: ServiceContext) {
  return !!(await context.env
    .DB!.prepare(
      "SELECT 1 FROM recovery_ledger_events WHERE json_extract(event,'$.kind')='account-deleted' AND json_extract(event,'$.accountId')=? LIMIT 1",
    )
    .bind(accountId)
    .first())
}
type InstallRecord = { source_rowid: number; body: string }
type InstallData = Record<string, string | number | null>
function installData(table: RecoveryTable, record: InstallRecord): InstallData {
  // A staged restore can resume after a schema upgrade with rows assembled by the previous Worker
  const values = normalizeRecoveryTuple(table, JSON.parse(record.body))
  return Object.fromEntries(recoveryProjection[table].map((name, index) => [name, values[index]]))
}
function owningAccount(table: RecoveryTable, data: InstallData) {
  return table === 'accounts' ? String(data.id) : typeof data.account_id === 'string' ? data.account_id : null
}
function originalGeneration(table: RecoveryTable, data: InstallData) {
  if (table === 'storage_generations') return String(data.id)
  if (table === 'upload_chunks') return String(data.generation)
  if (table === 'upload_reservations' || table === 'publication_pins' || table === 'recovery_revisions')
    return data.generation ? String(data.generation) : null
  return null
}

interface InstallReferences {
  generation(original: string): string | Promise<string>
  chunk(original: string): RecoveryObject | null | Promise<RecoveryObject | null>
}

async function install(row: Restore, manifest: RecoveryManifest, context: ServiceContext) {
  const db = context.env.DB!,
    table = recoveryTables[row.cursor]
  if (!table) {
    if ((await db.prepare('SELECT COUNT(*) n FROM recovery_import_rows').first<number>('n')) !== manifest.rows)
      throw new ApiFailure('INTEGRITY_FAILED')
    await advance(row, context, 'revocations', 0, row.ledger)
    return
  }
  if (excludedRestoreTables.has(table)) {
    await advance(row, context, 'install', row.cursor + 1)
    return
  }
  if (manifest.version === 2) {
    await installV2(row, table, context)
    return
  }
  const record = await db
    .prepare(
      'SELECT source_rowid,body FROM recovery_import_rows WHERE table_name=? AND source_rowid>COALESCE((SELECT CAST(code AS INTEGER) FROM recovery_control WHERE id=1),0) ORDER BY source_rowid LIMIT 1',
    )
    .bind(table)
    .first<InstallRecord>()
  if (!record) {
    await restoreBatch(row, context, [db.prepare('UPDATE recovery_control SET cursor=cursor+1,code=NULL WHERE id=1')])
    return
  }
  const data = installData(table, record), account = owningAccount(table, data)
  const statements = (account !== null && await deleted(account, context)) ? [] : await installation(table, data, {
    generation: (original) => generation(original, row, context),
    async chunk(original) {
      const mapped = await db.prepare('SELECT object_id FROM recovery_object_map WHERE original=?').bind(original).first<string>('object_id')
      return mapped ? await recoveryObject(mapped, context) : null
    },
  }, context)
  await restoreBatch(row, context, [...statements, db.prepare('UPDATE recovery_control SET code=? WHERE id=1').bind(String(record.source_rowid))])
}

async function installV2(row: Restore, table: RecoveryTable, context: ServiceContext) {
  const db = context.env.DB!
  const records = await db.prepare(`WITH next AS (
      SELECT source_rowid,length(CAST(body AS BLOB)) bytes FROM recovery_import_rows WHERE table_name=? AND source_rowid>? ORDER BY source_rowid LIMIT ?
    ), bounded AS (SELECT source_rowid,SUM(bytes) OVER (ORDER BY source_rowid) bytes FROM next)
    SELECT i.source_rowid,i.body FROM bounded JOIN recovery_import_rows i ON i.table_name=? AND i.source_rowid=bounded.source_rowid
    WHERE bounded.bytes<=? ORDER BY i.source_rowid`)
    .bind(table, Number(row.code ?? 0), table === 'upload_chunks' ? restoreChunkRowsPerStep : restoreRowsPerStep, table, restoreInstallBytes)
    .all<InstallRecord>()
  const last = records.results.at(-1)
  if (!last) {
    await restoreBatch(row, context, [db.prepare('UPDATE recovery_control SET cursor=cursor+1,code=NULL WHERE id=1')], true)
    return
  }
  const data = records.results.map((record) => installData(table, record))
  const accounts = [...new Set(data.map((value) => owningAccount(table, value)).filter((value) => value !== null))]
  const revoked = accounts.length ? await db.prepare(`SELECT DISTINCT json_extract(event,'$.accountId') account_id FROM recovery_ledger_events
    WHERE json_extract(event,'$.kind')='account-deleted' AND json_extract(event,'$.accountId') IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(accounts)).all<{ account_id: string }>() : null
  const excluded = new Set(revoked?.results.map(({ account_id }) => account_id))
  const admitted = data.filter((value) => !excluded.has(owningAccount(table, value) ?? ''))
  const generationIds = [...new Set(admitted.map((value) => originalGeneration(table, value)).filter((value) => value !== null))]
  const generations = generationIds.length ? await db.prepare('SELECT original,replacement FROM recovery_generations WHERE original IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(generationIds)).all<{ original: string; replacement: string }>() : null
  const replacements = new Map(generations?.results.map(({ original, replacement }) => [original, replacement]))
  const statements: D1PreparedStatement[] = []
  const newGenerations: [string, string][] = []
  for (const original of generationIds) {
    if (!replacements.has(original)) {
      const replacement = randomId()
      replacements.set(original, replacement)
      newGenerations.push([original, replacement])
    }
  }
  if (newGenerations.length) statements.push(db.prepare(`INSERT INTO recovery_generations(original,replacement)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)`).bind(JSON.stringify(newGenerations)))
  const readyKeys = table === 'upload_chunks' ? admitted.filter((value) => value.state === 'ready').map((value) => value.object_key) : []
  const chunks = readyKeys.length ? await db.prepare(`SELECT m.original,o.* FROM recovery_object_map m JOIN service_backup_objects o ON o.id=m.object_id
    WHERE m.original IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(readyKeys)).all<RecoveryObject & { original: string }>() : null
  const objects = new Map(chunks?.results.map((object) => [object.original, object]))
  const references: InstallReferences = {
    generation(original) {
      const replacement = replacements.get(original)
      if (replacement === undefined) throw new ApiFailure('INTEGRITY_FAILED')
      return replacement
    },
    chunk: (original) => objects.get(original) ?? null,
  }
  for (const value of admitted) statements.push(...await installation(table, value, references, context))
  // Rows of one table share its phase cursor. Compare the previous source-row cursor too before advancing it
  statements.push(db.prepare('UPDATE recovery_control SET code=? WHERE id=1').bind(String(last.source_rowid)))
  await restoreBatch(row, context, statements, true)
}

async function installation(table: RecoveryTable, data: InstallData, references: InstallReferences, context: ServiceContext) {
  const db = context.env.DB!, columns: readonly string[] = recoveryProjection[table]
  if (table === 'devices') data.revoked_at = context.now()
  if (table === 'email_jobs') {
    data.payload = null
    data.eligible = 0
    data.lease_token = null
    data.lease_until = null
    if (['queued', 'waiting', 'running'].includes(String(data.state))) {
      data.state = 'failed'
      if (!['accepted', 'uncertain'].includes(String(data.delivery))) data.delivery = 'cancelled'
    }
  }
  if (table === 'service_jobs') {
    data.lease_token = null
    data.lease_until = null
  }
  if (table === 'publication_work' && ['validating', 'complete'].includes(String(data.state))) data.state = 'abandoned'
  if (table === 'publication_certificates') data.state = 'invalidated'
  const generationId = originalGeneration(table, data)
  if (generationId !== null) data[table === 'storage_generations' ? 'id' : 'generation'] = await references.generation(generationId)
  const extra = []
  if (table === 'upload_chunks') {
    const old = String(data.object_key)
    if (data.state === 'ready') {
      const object = await references.chunk(old)
      if (
        !object ||
        object.state !== 'ready' ||
        object.digest !== data.cipher_digest ||
        object.size !== data.cipher_bytes
      )
        throw new ApiFailure('INTEGRITY_FAILED')
      await readRecoveryObject(object, context)
      Object.assign(data, {
        object_key: object.object_key,
        seed: object.seed,
        marker: object.marker,
        seed_etag: object.seed_etag,
      })
      extra.push(
        db
          .prepare('UPDATE quota_counters SET payload_bytes=payload_bytes+? WHERE scope=?')
          .bind(object.size + controlBodyBytes * 2, data.account_id),
      )
    } else if (data.state === 'closed') {
      const marker = decode(String(data.marker))
      await context.env.OBJECTS!.put(old, marker)
      const saved = await context.env.OBJECTS!.get(old)
      if (
        !saved ||
        (await digest(new Uint8Array(await saved.arrayBuffer()))) !== (await digest(marker)) ||
        saved.etag === data.seed_etag
      )
        throw new ApiFailure('INTEGRITY_FAILED')
      extra.push(
        db
          .prepare("UPDATE quota_counters SET payload_bytes=payload_bytes+32 WHERE scope='global' OR scope=?")
          .bind(data.account_id),
      )
    } else throw new ApiFailure('INTEGRITY_FAILED')
  }
  if (table === 'upload_reservations')
    extra.push(
      db
        .prepare(
          "UPDATE quota_counters SET reserved_metadata=reserved_metadata+? WHERE scope='global' OR scope=?",
        )
        .bind(data.descriptor_reserve, data.account_id),
    )
  // Staging migrations seed settings; replace that singleton without discarding captured policy
  return [
    db
      .prepare(
        `INSERT INTO ${table}(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})${
          table === 'service_settings'
            ? ` ON CONFLICT(id) DO UPDATE SET ${columns
                .filter((name) => name !== 'id')
                .map((name) => `${name}=excluded.${name}`)
                .join(',')}`
            : ''
        }`,
      )
      .bind(...columns.map((name) => data[name])),
    ...extra,
  ]
}
async function reconcile(row: Restore, manifest: RecoveryManifest, context: ServiceContext) {
  const db = context.env.DB!,
    scan = row.ledger ? (JSON.parse(row.ledger) as LedgerScan) : undefined
  const result = await verifyRevocationLedgerPage(context, scan, manifest.ledger)
  const statements = result.events.map((event) =>
    db
      .prepare('INSERT INTO recovery_ledger_events(intent_id,event) VALUES (?,?) ON CONFLICT(intent_id) DO NOTHING')
      .bind(event.intentId, JSON.stringify(event)),
  )
  statements.push(
    db
      .prepare('UPDATE recovery_control SET ledger=?,phase=?,cursor=?,code=? WHERE id=1')
      .bind(
        JSON.stringify(result.next ?? manifest.last),
        result.next ? 'ledger' : 'download',
        result.next ? 0 : manifest.items - 1,
        result.next ? null : JSON.stringify(result.head),
      ),
  )
  await restoreBatch(row, context, statements)
}
async function revoke(row: Restore, context: ServiceContext) {
  const db = context.env.DB!,
    entry = await db
      .prepare('SELECT rowid,event FROM recovery_ledger_events WHERE rowid>? ORDER BY rowid LIMIT 1')
      .bind(row.cursor)
      .first<{ rowid: number; event: string }>()
  if (!entry) {
    // An append during reconciliation cannot slip into a claimed verified restore
    const head = await readRevocationHead(context, JSON.parse(row.ledger!))
    if (JSON.stringify(head) !== row.ledger) throw new ApiFailure('SERVICE_UNAVAILABLE')
    context.checkpoint('restore.ledger.verified')
    await restoreBatch(row, context, [
      db.prepare("UPDATE recovery_control SET state='verified',phase='verified',cursor=0,code=NULL WHERE id=1"),
    ])
    return
  }
  const event = JSON.parse(entry.event) as RevocationEvent,
    statements = []
  if (event.kind === 'account-deleted') {
    const pages = await readRevocationLiabilities(event.intentId, context)
    if (!pages) throw new ApiFailure('INTEGRITY_FAILED')
    const pageIndex = Number(row.code ?? 0),
      page = pages[pageIndex]
    for (const liability of page?.entries ?? []) {
      const existing = await db
        .prepare('SELECT marker FROM recovery_liabilities WHERE object_key=?')
        .bind(liability.managedKey)
        .first<string>('marker')
      if (existing && existing !== liability.markerIdentity) throw new ApiFailure('INTEGRITY_FAILED')
      if (!existing) {
        statements.push(
          db
            .prepare('INSERT INTO recovery_liabilities(object_key,marker,bytes) VALUES (?,?,?)')
            .bind(liability.managedKey, liability.markerIdentity, liability.retainedBytes),
          db
            .prepare(
              "UPDATE quota_counters SET payload_bytes=payload_bytes+CASE WHEN EXISTS(SELECT 1 FROM upload_chunks WHERE object_key=?) THEN 0 ELSE 32 END,metadata_bytes=metadata_bytes+512 WHERE scope='global'",
            )
            .bind(liability.managedKey),
        )
      }
    }
    if (pageIndex + 1 < pages.length) {
      statements.push(db.prepare('UPDATE recovery_control SET code=? WHERE id=1').bind(String(pageIndex + 1)))
      await restoreBatch(row, context, statements)
      return
    }
    // Authority is suppressed immediately; normal deletion continues its exact journal after promotion
    // Restored copies for a deleted owner are kept closed and never returned through customer auth
    statements.push(
      db
        .prepare("UPDATE accounts SET access='deleting',session_epoch=MAX(session_epoch,?) WHERE id=?")
        .bind(event.sessionEpoch, event.accountId),
      db.prepare("UPDATE shares SET state='stopped' WHERE account_id=?").bind(event.accountId),
    )
  } else if (event.kind === 'share-stopped')
    statements.push(
      db
        .prepare("UPDATE shares SET state='stopped' WHERE id=? AND account_id=?")
        .bind(event.shareId, event.accountId),
    )
  else if (event.kind === 'operator-revoked')
    statements.push(
      db
        .prepare("UPDATE operators SET state='revoked',revision=MAX(revision,?) WHERE id=?")
        .bind(event.sessionEpoch, event.operatorId),
    )
  else if (event.kind === 'invitation-revoked') {
    // operatorId binds the creator identity, never authority to revoke that creator
    statements.push(
      db
        .prepare(
          "UPDATE admin_invitations SET state='cancelled',revision=MAX(revision,?) WHERE id=? AND created_by=?",
        )
        .bind(event.sessionEpoch, event.invitationId, event.operatorId),
    )
  } else throw new ApiFailure('INTEGRITY_FAILED')
  statements.push(db.prepare('UPDATE recovery_control SET cursor=?,code=NULL WHERE id=1').bind(entry.rowid))
  await restoreBatch(row, context, statements)
}
// The target is a separately provisioned, never-served staging database/bucket pair
// One invocation advances one bounded phase and leaves all HTTP and scheduled work closed
export async function restoreServiceSnapshot(context: ServiceContext, snapshotId: string): Promise<void> {
  if (!context.env.DB || !context.env.LEDGER_BACKUPS || !context.env.OBJECTS)
    throw new ApiFailure('INTEGRITY_FAILED')
  const db = context.env.DB!,
    manifest = await readSnapshotManifest(context, snapshotId)
  let row = await control(context)
  if (row.snapshot_id === null) {
    // Even pre-membership authority makes a target previously served, not empty staging
    await runGuardedBatch(
      db,
      {
        sql: "SELECT state='closed' AND NOT EXISTS(SELECT 1 FROM accounts) AND NOT EXISTS(SELECT 1 FROM service_backup_objects) AND NOT EXISTS(SELECT 1 FROM operators) AND NOT EXISTS(SELECT 1 FROM admin_actions) AND NOT EXISTS(SELECT 1 FROM admin_invitations) AND NOT EXISTS(SELECT 1 FROM admin_access_sessions) AND NOT EXISTS(SELECT 1 FROM admin_previews) FROM recovery_control WHERE id=1",
        bindings: [],
      },
      [
        db
          .prepare(
            "UPDATE recovery_control SET state='restoring',generation=?,snapshot_id=?,phase='ledger',cursor=0,ledger=NULL WHERE id=1",
          )
          .bind(randomId(), snapshotId),
        db
          .prepare("UPDATE quota_counters SET reserved_metadata=reserved_metadata+? WHERE scope='global'")
          .bind(8192 + manifest.bytes * 6 + manifest.rows * 512),
        db
          .prepare(
            "INSERT INTO transaction_guards(id,passed) SELECT ?,CASE WHEN payload_bytes+reserved_metadata+metadata_bytes<=? THEN 1 ELSE 0 END FROM quota_counters WHERE scope='global'",
          )
          .bind(snapshotId, Number(context.env.STORAGE_CAP_BYTES)),
        db.prepare('DELETE FROM transaction_guards WHERE id=?').bind(snapshotId),
      ],
    )
    return
  }
  if (row.snapshot_id !== snapshotId) throw new ApiFailure('INTEGRITY_FAILED')
  if (row.state === 'verified') return
  if (row.state !== 'restoring') throw new ApiFailure('INTEGRITY_FAILED')
  context.checkpoint(`restore.${row.phase}.before`)
  if (row.phase === 'download') await (manifest.version === 2 ? downloadV2 : download)(row, manifest, context)
  else if (row.phase === 'assemble') await (manifest.version === 2 ? assembleV2 : assemble)(row, context)
  else if (row.phase === 'install') await install(row, manifest, context)
  else if (row.phase === 'ledger') await reconcile(row, manifest, context)
  else if (row.phase === 'revocations') await revoke(row, context)
  else throw new ApiFailure('INTEGRITY_FAILED')
}
// Local promotion contract only: the operational owner must supply the frozen original
// Provider deployment/binding changes are deliberately outside this function's authority
export async function promoteServiceRestore(staged: ServiceContext, original: ServiceContext): Promise<void> {
  const row = await control(staged),
    source = await control(original)
  if (
    row.state !== 'verified' ||
    source.state !== 'closed' ||
    staged.env.DB === original.env.DB ||
    staged.env.OBJECTS === original.env.OBJECTS
  )
    throw new ApiFailure('INTEGRITY_FAILED')
  const manifest = await readSnapshotManifest(staged, row.snapshot_id!)
  if (
    source.generation !== manifest.sourceGeneration ||
    staged.env.REVOCATION_LEDGER !== original.env.REVOCATION_LEDGER
  )
    throw new ApiFailure('INTEGRITY_FAILED')
  if (
    await original.env
      .DB!.prepare(
        "SELECT EXISTS(SELECT 1 FROM revocation_intents WHERE acknowledged=0) OR EXISTS(SELECT 1 FROM share_mutations WHERE kind='stop' AND receipt IS NULL) OR EXISTS(SELECT 1 FROM admin_revocations WHERE acknowledged=0) OR EXISTS(SELECT 1 FROM service_snapshots WHERE state NOT IN ('complete','paused','expired')) AS pending",
      )
      .first<number>('pending')
  )
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  const head = await readRevocationHead(staged, JSON.parse(row.ledger!))
  if (JSON.stringify(head) !== row.ledger) throw new ApiFailure('SERVICE_UNAVAILABLE')
  // Keep original storage and control liabilities charged until the operational owner proves disposal
  const retained = await original.env
    .DB!.prepare(
      "SELECT payload_bytes+reserved_metadata+metadata_bytes AS bytes FROM quota_counters WHERE scope='global'",
    )
    .first<number>('bytes')
  if (retained === null) throw new ApiFailure('INTEGRITY_FAILED')
  // Convert the remaining service-clock interval to wall time for D1, including rehearsals with a synthetic clock
  const wallNow = Date.now()
  const remaining = manifest.createdAt + serviceBackupRetentionMs - staged.now()
  if (remaining <= 0) throw new ApiFailure('NOT_FOUND')
  const db = staged.env.DB!
  try {
    await runGuardedBatch(
      db,
      { sql: "SELECT state='verified' AND generation=? FROM recovery_control WHERE id=1", bindings: [row.generation] },
      [
        db.prepare("UPDATE recovery_control SET state='restoring' WHERE id=1"),
        db.prepare("UPDATE quota_counters SET reserved_metadata=reserved_metadata+? WHERE scope='global'").bind(retained),
        db.prepare(
          "INSERT INTO transaction_guards(id,passed) SELECT ?,CASE WHEN payload_bytes+reserved_metadata+metadata_bytes<=MIN(?,COALESCE((SELECT project_capacity_bytes FROM service_settings WHERE id='service'),?)) AND NOT EXISTS(SELECT 1 FROM admin_revocations WHERE acknowledged=0) THEN 1 ELSE 0 END FROM quota_counters WHERE scope='global'",
        ).bind(row.generation, Number(staged.env.STORAGE_CAP_BYTES), Number(staged.env.STORAGE_CAP_BYTES)),
        db.prepare('DELETE FROM transaction_guards WHERE id=?').bind(row.generation),
        // An expired opening attempt violates the state constraint and rolls back the retained charge too
        db.prepare(`UPDATE recovery_control SET state=CASE WHEN
          CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)<?
          THEN 'open' ELSE NULL END,phase='promoted' WHERE id=1`).bind(wallNow + remaining),
      ],
    )
  } catch (error) {
    if (String(error).includes('NOT NULL constraint failed: recovery_control.state')) throw new ApiFailure('NOT_FOUND')
    throw error
  }
}
