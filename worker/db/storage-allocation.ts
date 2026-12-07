import type { D1PreparedStatement } from '@cloudflare/workers-types/experimental'
import type { ServiceContext } from '../context'

export const standardStorageQualificationMs = 7 * 24 * 60 * 60 * 1000

export function qualifyReturningAccount(accountId: string, now: number, context: ServiceContext) {
  // Apply within the authenticated sign-in or fresh-scan transaction so a full starter pool cannot strand a returning player
  return context.env.DB!.prepare(`UPDATE accounts SET storage_tier='standard',revision=revision+1
    WHERE id=?1 AND storage_tier='starter' AND access='active' AND verified_at IS NOT NULL AND first_published_at<=?2
    AND EXISTS(SELECT 1 FROM sync_documents WHERE account_id=?1)`).bind(accountId,now-standardStorageQualificationMs)
}

export function withStorageAllocationCheck(accountId: string, statements: readonly D1PreparedStatement[], context: ServiceContext, owner: 'account' | 'pending-registration' = 'account') {
  const db = context.env.DB!
  // Pending verification delivery and activation have no account baseline and add global metadata
  // The final DELETE validates the trigger-maintained totals and rolls the entire batch back on refusal
  return [
    db.prepare(`INSERT INTO storage_allocation_checks(account_id,account_bytes_before,project_bytes_before,deployment_capacity,pending_registration)
      VALUES (?1,(SELECT COALESCE(q.accounted_bytes,0) FROM accounts a LEFT JOIN quota_counters q ON q.scope=a.id WHERE a.id=?1),
        (SELECT accounted_bytes FROM quota_counters WHERE scope='global'),?2,?3)`).bind(accountId, Number(context.env.STORAGE_CAP_BYTES), Number(owner === 'pending-registration')),
    ...statements,
    db.prepare('DELETE FROM storage_allocation_checks WHERE account_id=?').bind(accountId),
  ]
}

export function isStorageQuotaFailure(error: unknown): boolean {
  return String(error).includes('storage_quota_exceeded')
}
