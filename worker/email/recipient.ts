import type { D1Database } from '@cloudflare/workers-types/experimental'
import { keyedHash, mailboxAdmissionKey } from '../auth/identity'
import type { ServiceContext } from '../context'
import type { ServiceEmail } from './types'

export const recipientCooldownMs = 60_000

export async function recipientKey(message: ServiceEmail, context: ServiceContext): Promise<string | null> {
  if (message.kind === 'security-notice') return null
  // Only decrypted, authenticated templates select the exemption. Preserve the delivery address in the sealed job
  return keyedHash(context.env.EMAIL_STATE_SECRET, 'email-recipient-cooldown', mailboxAdmissionKey(message.recipient))
}

// A later attempt by this owner may resume only a durably known-unsent outcome
// Accepted and uncertain jobs never re-enter automatic retry; an authorized resend has its own job identity
const retryOwner = `job_id=email_jobs.id AND EXISTS (SELECT 1 FROM email_attempts a
  WHERE a.job_id=email_jobs.id AND a.attempt=email_jobs.attempts AND a.delivery='unsent')`
const blockedRecipient = `SELECT expires_at FROM email_recipient_cooldowns
  WHERE mailbox_key=? AND expires_at>? AND NOT (${retryOwner})`

export const recipientAvailable = `NOT EXISTS (${blockedRecipient})`

export function reserveRecipient(db: D1Database, key: string, jobId: string, until: number) {
  return db.prepare(`INSERT INTO email_recipient_cooldowns(mailbox_key,job_id,expires_at) VALUES (?,?,?)
    ON CONFLICT(mailbox_key) DO UPDATE SET job_id=excluded.job_id,expires_at=MAX(expires_at,excluded.expires_at)`).bind(key, jobId, until)
}

export function deferBlockedRecipient(db: D1Database, key: string, jobId: string, payload: string | null, now: number) {
  // A new job or a competing dispatcher may have won. Delay only the still-due row against the live owner
  return db.prepare(`UPDATE email_jobs SET state='waiting',code='RECIPIENT_COOLDOWN',updated_at=?,
    next_attempt_at=MIN(expires_at,(${blockedRecipient}))
    WHERE id=? AND payload IS ? AND state IN ('queued','waiting') AND next_attempt_at<=? AND eligible=1 AND expires_at>? AND EXISTS (${blockedRecipient})`)
    .bind(now, key, now, jobId, payload, now, now, key, now).run()
}
