import { FieldHelp as AdminHelp } from '../FieldHelp'

export { AdminHelp }

const good = new Set(['running', 'active', 'complete', 'completed', 'verified'])
const warning = new Set(['paused', 'pending', 'queued', 'waiting', 'read-only', 'uncertain', 'invited', 'accepted'])
const danger = new Set(['failed', 'blocked', 'deleting', 'revoked', 'cancelled', 'removed', 'rejected'])

export function statusTone(value: string): string {
  const normalized = value.toLowerCase()
  if (normalized.includes('accepted') || normalized.includes('uncertain') || normalized.includes('waiting')) return 'warning'
  return good.has(normalized) ? 'good' : warning.has(normalized) ? 'warning' : danger.has(normalized) ? 'danger' : ''
}

export function StatusBadge({ value, helpText }: { value: string; helpText?: string }) {
  const tone = statusTone(value)
  return <span className={`admin-status${tone ? ` admin-status--${tone}` : ''}${helpText ? ' admin-status--help' : ''}`}>{helpText ? <AdminHelp label={value} text={helpText} /> : value}</span>
}
