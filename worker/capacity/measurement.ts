import { opaqueIdBytes, OpaqueIdSchema } from '../../src/account/protocol'
import type { ServiceContext } from '../context'
import { ApiFailure } from '../http'
import { capacityMaximumContributors, capacityMaximumWindowMs, capacitySampleIntervalMs } from './limits'

export interface CapacitySample {
  sampledAt: number
  capacityBytes: number
  // Reservations are already included in usedBytes
  usedBytes: number
  reservedBytes: number
  // Older deliveries can lack the starter fields; every new observation reads both together
  starterUsedBytes?: number
  starterCapacityBytes?: number
  // This ceiling applies to total project usage when either unreviewed tier grows
  publicWriteCapacityBytes?: number
  windowStart: number | null
  growthBytes: number | null
  contributors: { accountId: string; growthBytes: number }[]
  comparedAccounts: number
  contributorsComplete: boolean
}

const historySlots = capacityMaximumWindowMs / capacitySampleIntervalMs + 1
const pageSize = 128
const opaqueIdCharacters = Math.ceil(opaqueIdBytes * 4 / 3)
const openGeneration = "(SELECT generation FROM recovery_control WHERE id=1 AND state='open')"
const validCounters = `typeof(q.accounted_bytes)='integer' AND q.accounted_bytes BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
  AND typeof(t.used_bytes)='integer' AND t.used_bytes BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
  AND (s.project_capacity_bytes IS NULL OR typeof(s.project_capacity_bytes)='integer')`

// Freeze the highest rowid when a sweep begins so newly appended accounts cannot keep its tail out of reach
// One lookahead row proves the page has a successor; opaque scope keys retain identity across sweeps
const captureSql = `
  WITH last AS MATERIALIZED (
    SELECT next_row,sweep_end FROM capacity_samples WHERE generation=${openGeneration} ORDER BY sampled_at DESC LIMIT 1
  ), cursor AS MATERIALIZED (
    SELECT COALESCE((SELECT next_row FROM last),0) AS after_row,
      COALESCE((SELECT sweep_end FROM last WHERE next_row IS NOT NULL),(SELECT MAX(rowid) FROM quota_counters)) AS sweep_end
  ), page AS MATERIALIZED (
    SELECT q.rowid AS position,scope,q.accounted_bytes AS used_bytes FROM quota_counters q
    WHERE q.rowid>(SELECT after_row FROM cursor) AND q.rowid<=(SELECT sweep_end FROM cursor) AND scope<>'global'
    ORDER BY q.rowid LIMIT ?
  ), visible AS MATERIALIZED (
    SELECT * FROM page ORDER BY position LIMIT ?
  )
  INSERT INTO capacity_samples(slot,sampled_at,generation,used_bytes,complete,sweep_end,next_row,counters)
  SELECT ?,?,r.generation,q.accounted_bytes,
    (SELECT after_row=0 FROM cursor) AND (SELECT COUNT(*) FROM page)<=?,(SELECT sweep_end FROM cursor),
    CASE WHEN (SELECT COUNT(*) FROM page)>? THEN (SELECT MAX(position) FROM visible) END,
    (SELECT json_group_array(json_array(CASE WHEN length(v.scope)=${opaqueIdCharacters}
      AND v.scope NOT GLOB '*[^A-Za-z0-9_-]*' THEN v.scope END,v.used_bytes,a.created_at)) FROM visible v
      LEFT JOIN accounts a ON a.id=v.scope AND a.access<>'deleting')
  FROM recovery_control r JOIN quota_counters q ON q.scope='global' JOIN service_settings s ON s.id='service'
  JOIN starter_storage_usage t ON t.id=1
  WHERE r.id=1 AND r.state='open' AND ${validCounters}
    AND NOT EXISTS(SELECT 1 FROM capacity_samples WHERE generation=r.generation AND sampled_at>=?)`

// Re-read the baseline page by key if the new page does not cover every scope
// CROSS JOIN keeps those bounded keys on the outside of both primary-key lookups
// D1 binds JS numbers as REAL; match the admission guard's INTEGER column before percentage arithmetic
const readSql = `
  WITH observed AS MATERIALIZED (
    SELECT * FROM capacity_samples WHERE slot=? AND sampled_at=? AND generation=${openGeneration}
  ), baseline AS MATERIALIZED (
    SELECT * FROM capacity_samples WHERE sampled_at BETWEEN ? AND ? AND generation=${openGeneration}
    ORDER BY sampled_at LIMIT 1
  ), settings AS (
    SELECT id,project_capacity_bytes,CAST(MIN(?,COALESCE(project_capacity_bytes,?)) AS INTEGER) AS effective_capacity
    FROM service_settings WHERE id='service'
  )
  SELECT r.state,s.id AS settingsId,(${validCounters}) AS valid,s.effective_capacity AS capacityBytes,
    q.accounted_bytes AS usedBytes,q.reserved_metadata AS reservedBytes,t.used_bytes AS starterUsedBytes,
    s.effective_capacity*policy.starter_pool_percent/100 AS starterCapacityBytes,
    s.effective_capacity*(100-policy.minimum_free_percent)/100 AS publicWriteCapacityBytes,p.sampled_at AS windowStart,
    p.used_bytes AS priorBytes,p.complete AS baselineComplete,c.complete AS currentComplete,
    p.counters AS priorCounters,c.counters AS currentCounters,
    CASE WHEN c.complete=0 AND p.sampled_at IS NOT NULL THEN (
      SELECT json_group_array(json_array(q.scope,q.accounted_bytes,a.created_at))
      FROM json_each(p.counters) entry CROSS JOIN quota_counters q CROSS JOIN accounts a
      WHERE q.scope=json_extract(entry.value,'$[0]') AND a.id=q.scope AND a.access<>'deleting'
    ) ELSE '[]' END AS livePriorCounters
  FROM recovery_control r LEFT JOIN settings s ON TRUE LEFT JOIN starter_storage_usage t ON t.id=1
  CROSS JOIN starter_storage_policy policy
  LEFT JOIN quota_counters q ON q.scope='global' LEFT JOIN observed c ON TRUE LEFT JOIN baseline p ON TRUE
  WHERE r.id=1`

type Reading = {
  state: string
  settingsId: string | null
  valid: number | null
  capacityBytes: number
  usedBytes: number | null
  reservedBytes: number | null
  starterUsedBytes: number | null
  starterCapacityBytes: number | null
  publicWriteCapacityBytes: number | null
  windowStart: number | null
  priorBytes: number | null
  baselineComplete: number | null
  currentComplete: number | null
  priorCounters: string | null
  currentCounters: string | null
  livePriorCounters: string
}
type Counter = [scope: string | null, usedBytes: number, liveAccountCreatedAt: number | null]

function rankedContributors(row: Reading) {
  const contributors: CapacitySample['contributors'] = []
  let comparedAccounts = 0
  let contributorsComplete = row.baselineComplete === 1 && row.currentComplete === 1
  if (!row.priorCounters || !row.currentCounters) return { comparedAccounts, contributorsComplete, contributors }
  const priorPage: Counter[] = JSON.parse(row.priorCounters)
  const currentPage: Counter[] = JSON.parse(row.currentCounters)
  const livePriorPage: Counter[] = JSON.parse(row.livePriorCounters)
  const baseline = new Map(priorPage.map(counter => [counter[0], counter]))
  const current = new Map([...currentPage, ...livePriorPage].map(counter => [counter[0], counter]))
  for (const [accountId, usedBytes, createdAt] of current.values()) {
    if (createdAt === null) continue
    const prior = baseline.get(accountId)
    // Only a complete baseline proves a newly observed scope previously charged zero bytes
    if (!prior && !row.baselineComplete) continue
    // Pending, deleted or replaced identities must not be presented as a continuous account
    if (!accountId || !OpaqueIdSchema.safeParse(accountId).success || (prior && prior[2] !== createdAt)
      || !Number.isSafeInteger(usedBytes) || (prior && !Number.isSafeInteger(prior[1]))) {
      contributorsComplete = false
      continue
    }
    comparedAccounts++
    const growthBytes = usedBytes - (prior?.[1] ?? 0)
    if (growthBytes > 0) contributors.push({ accountId, growthBytes })
  }
  contributors.sort((a, b) => b.growthBytes - a.growthBytes || a.accountId.localeCompare(b.accountId))
  return { comparedAccounts, contributorsComplete, contributors: contributors.slice(0, capacityMaximumContributors) }
}

export async function readCapacitySample(context: ServiceContext): Promise<CapacitySample | null> {
  const db = context.env.DB
  const deployment = Number(context.env.STORAGE_CAP_BYTES)
  const sampledAt = context.now()
  if (!db || !Number.isSafeInteger(deployment) || deployment <= 0 || !Number.isSafeInteger(sampledAt) || sampledAt < 0)
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  const interval = Math.floor(sampledAt / capacitySampleIntervalMs)
  const slot = interval % historySlots
  const earliest = sampledAt - capacityMaximumWindowMs
  // One D1 transaction keeps the project totals, both account endpoints and recovery generation coherent
  // Absolute time fences overlapping and delayed ticks before they can replace evidence or advance the cursor
  const [, capture, reading] = await db.batch<Reading>([
    db.prepare(`DELETE FROM capacity_samples WHERE ${openGeneration} IS NOT NULL
      AND (sampled_at<? OR generation<>${openGeneration})`).bind(earliest),
    db.prepare(captureSql).bind(pageSize + 1, pageSize, slot, sampledAt, pageSize, pageSize, interval * capacitySampleIntervalMs),
    db.prepare(readSql).bind(slot, sampledAt, earliest, sampledAt - capacitySampleIntervalMs, deployment, deployment),
  ])
  const row = reading.results[0]
  if (!row) throw new ApiFailure('SERVICE_UNAVAILABLE')
  if (row.state !== 'open') return null
  if (row.settingsId === null || row.usedBytes === null || row.reservedBytes === null || row.valid !== 1
    || row.starterUsedBytes === null || row.starterCapacityBytes === null || row.publicWriteCapacityBytes === null)
    throw new ApiFailure('SERVICE_UNAVAILABLE')
  if (!capture.meta.changes) return null
  return {
    sampledAt, capacityBytes: row.capacityBytes, usedBytes: row.usedBytes, reservedBytes: row.reservedBytes,
    starterUsedBytes: row.starterUsedBytes, starterCapacityBytes: row.starterCapacityBytes, publicWriteCapacityBytes: row.publicWriteCapacityBytes,
    windowStart: row.windowStart, growthBytes: row.priorBytes === null ? null : row.usedBytes - row.priorBytes,
    ...rankedContributors(row),
  }
}
