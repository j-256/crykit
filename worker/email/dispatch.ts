import type { D1Database } from '@cloudflare/workers-types/experimental'

// Each stream has its own partial index. Sort and deduplicate only the bounded results across streams
const waiting = "state IN ('queued','waiting')"
export const dispatchStreams = Object.freeze({
  lost: "SELECT id,lease_until AS due FROM email_jobs INDEXED BY email_dispatch_lost WHERE state='running' AND lease_until<=? ORDER BY lease_until,id LIMIT ?",
  expired: `SELECT id,expires_at AS due FROM email_jobs INDEXED BY email_dispatch_expired WHERE ${waiting} AND expires_at<=? ORDER BY expires_at,id LIMIT ?`,
  invalid: `SELECT id,created_at AS due FROM email_jobs INDEXED BY email_dispatch_invalid WHERE ${waiting} AND eligible=0 ORDER BY created_at,id LIMIT ?`,
  security: 'SELECT job_id AS id,due_at AS due FROM email_security_schedule INDEXED BY email_security_due WHERE due_at<=? ORDER BY due_at,job_id LIMIT ?',
  general: `SELECT id,next_attempt_at AS due FROM email_jobs INDEXED BY email_dispatch_due WHERE ${waiting} AND eligible=1 AND next_attempt_at<=? ORDER BY next_attempt_at,id LIMIT ?`,
  pause: `SELECT id,next_attempt_at AS due FROM email_jobs INDEXED BY email_dispatch_pause WHERE ${waiting} AND eligible=1 AND delivery!='paused' AND next_attempt_at<=? ORDER BY next_attempt_at,id LIMIT ?`,
})
type Candidate = { id: string; due: number }

export async function dueEmailIds(db: D1Database, now: number, limit: number, senderAvailable: boolean, generalAvailable: boolean, securityAvailable: boolean): Promise<string[]> {
  const streams = [
    db.prepare(dispatchStreams.lost).bind(now,limit),
    db.prepare(dispatchStreams.expired).bind(now,limit),
    db.prepare(dispatchStreams.invalid).bind(limit),
  ]
  if (senderAvailable && securityAvailable) streams.push(db.prepare(dispatchStreams.security).bind(now,limit))
  if (!senderAvailable || generalAvailable) streams.push(db.prepare(senderAvailable ? dispatchStreams.general : dispatchStreams.pause).bind(now,limit))
  const results = await db.batch<Candidate>(streams)
  const safety = results.slice(0,3).flatMap(result => result.results).sort((a,b) => a.due - b.due || a.id.localeCompare(b.id))
  const [security,ordinary] = senderAvailable && securityAvailable
    ? [results[3].results, results[4]?.results ?? []]
    : [[], results[3]?.results ?? []]
  // An endless stream of invalidated signup mail cannot occupy the position reserved for an owner security notice
  return [...new Set([...security.slice(0,1), ...safety, ...security, ...ordinary].map(row => row.id))].slice(0,limit)
}
