import { useState } from 'react'
import type { AdminDashboard, BudgetPeriod, BudgetReading, BudgetResource } from '../../account/admin-dashboard'
import { capacity } from './admin-math'
import { AdminHelp } from './admin-help'
import { size, time, type Settings } from './admin-view'

type SettingsSnapshot = Pick<Settings, 'maxAccountBytes' | 'projectCapacityBytes' | 'deploymentCapacity' | 'loginSyncPaused' | 'uploadsPaused' | 'sharingPaused' | 'emailPaused'>
interface Reading {
  label: string
  used: number | null
  maximum: number
  bytes?: boolean
  help?: string
}

const resources: Record<BudgetResource, string> = {
  request: 'API requests', work: 'Work units', operations: 'Object operations', bytes: 'Object transfers',
  mail: 'All email attempts', generalMail: 'Ordinary email cutoff',
}
const classes = { public: 'Public', readiness: 'Readiness', 'sign-in': 'Sign-in', authenticated: 'Authenticated', maintenance: 'Maintenance' }
const periods = { daily: 'Daily', monthly: 'Monthly' }
const periodKeys = Object.keys(periods) as BudgetPeriod[]
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
const warningFraction = 0.8
const criticalFraction = 0.95
const integer = (n: number) => n.toLocaleString()

function bytes(n: number) {
  const unit = n > 0 ? Math.min(units.length - 1, Math.floor(Math.log2(n) / 10)) : 0
  return `${(n / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`
}

function budgetReading({ resource, used, maximum, classification }: BudgetReading): Reading {
  const label = classification ? `${classes[classification]} · ${resources[resource]}` : resources[resource]
  // Security mail can spend the protected remainder after ordinary mail stops
  return { label, used: resource === 'generalMail' && used !== null ? Math.min(used, maximum) : used, maximum, bytes: resource === 'bytes' }
}

export function storageReadings({ storage, launch }: AdminDashboard, used: number | null, maximum: number): Reading[] {
  return [
    { label: 'Accounted storage', used, maximum, bytes: true, help: 'All encrypted payload and metadata, including reservations. The lower of the project and deployment ceilings applies.' },
    { label: 'Public write ceiling', used, maximum: storage.publicWriteLimit, bytes: true, help: 'Starter and standard accounts can grow only while total project usage stays within this ceiling. Established accounts can use the protected space.' },
    { label: 'Starter pool', used: storage.starterUsed, maximum: storage.starterLimit, bytes: true, help: 'Storage charged to starter accounts. Growth must fit both this pool and the public write ceiling.' },
    ...(launch ? [{
      label: `${launch.retentionDays}-day backup projection`, used: launch.projectedBytes, maximum: launch.projectLimit, bytes: true,
      help: `Projected project usage with a full retention window at the observed size. Each capture reserves ${size(launch.reservationBytes)}. Existing reservations count once. Future growth is excluded.`,
    }] : []),
  ]
}

function pressure({ used, maximum }: Reading) {
  if (used === null) return 'Unavailable'
  if (used > maximum) return 'Exceeded'
  if (used === maximum) return 'Full'
  if (used >= maximum * criticalFraction) return 'Critical'
  if (used >= maximum * warningFraction) return 'Warning'
  return null
}

export function DashboardStatus({ dashboard, settings, storage }: {
  dashboard: AdminDashboard; settings: SettingsSnapshot; storage: Reading[]
}) {
  const { registration, launch, budgets, backup, capacity: sample } = dashboard
  const pauses = [
    settings.loginSyncPaused && 'login and sync', settings.uploadsPaused && 'uploads',
    settings.sharingPaused && 'sharing', settings.emailPaused && 'email',
  ].filter(Boolean)
  const concerns: string[] = []
  if (!dashboard.emailEnabled) concerns.push('Email transport disabled')
  if (!launch) concerns.push('Launch measurements unavailable')
  if (launch?.signupPressure) concerns.push(launch.signupPressure === 2 ? 'Critical signup volume' : 'Elevated signup volume')
  if (launch?.overdueAudit || launch?.overdueSummary) concerns.push('Retention cleanup overdue')
  if (backup.state !== 'fresh') concerns.push(backup.state === 'stale' ? 'Stale backup' : 'Backup freshness unknown')
  if (sample.state !== 'fresh') concerns.push(sample.state === 'stale' ? 'Stale capacity sample' : 'Capacity sample missing')
  if (!budgets.daily.perAccount) concerns.push('Object limits unavailable')
  const readings = [...storage, ...periodKeys.flatMap(period => budgets[period].readings.map(row => {
    const reading = budgetReading(row)
    return { ...reading, label: `${reading.label} (${period})` }
  }))]
  for (const row of readings) {
    const state = pressure(row)
    if (state) concerns.push(`${row.label} ${state.toLowerCase()}`)
  }
  return (
    <div className="admin-dashboard-status">
      <strong>{registration === 'public' ? 'Public registration enabled' : `Registration ${registration}`}</strong>
      <span>{pauses.length ? `Paused · ${pauses.join(', ')}` : registration === 'paused' ? 'No other service pauses' : 'No service pauses'}</span>
      {concerns.length > 0 && <p role="status" className="admin-caution"><strong>Review</strong> · {concerns.join(' · ')}</p>}
    </div>
  )
}

function LimitRows({ rows }: { rows: Reading[] }) {
  return (
    <ul className="admin-limit-rows">
      {rows.map(row => {
        const { label, used, maximum } = row
        const meter = capacity(used, maximum)
        const display = row.bytes ? bytes : integer
        const state = pressure(row)
        const remaining = used === null ? null : Math.max(0, maximum - used)
        // A near-full budget can round up to 100% before the final unit is spent
        const percent = meter.percent
        const percentage = percent === null ? null : percent > 0 && percent < 0.1 ? '<0.1%'
          : percent < 100 && percent > 99.9 ? '>99.9%' : `${Number(percent.toFixed(1))}%`
        return (
          <li key={label} data-state={state}>
            <strong>{row.help ? <AdminHelp label={label} text={row.help} /> : label}</strong>
            <span title={row.bytes && used !== null ? `${size(used)} of ${size(maximum)}` : undefined}>
              {used === null ? 'Unknown' : display(used)} of {display(maximum)}
            </span>
            <div className="admin-meter" aria-hidden="true"><span style={{ width: `${meter.barPercent}%` }} /></div>
            <span className="admin-limit-percent">{percentage}</span>
            <span className="admin-limit-left" title={row.bytes && remaining !== null ? size(remaining) : undefined}>
              {state && <b>{state} </b>}{remaining === null ? null : `${display(remaining)} left`}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function AdminLimits({ dashboard, settings, storage }: {
  dashboard: AdminDashboard; settings: SettingsSnapshot; storage: Reading[]
}) {
  const [period, setPeriod] = useState<BudgetPeriod>('daily')
  const { adoption: { accounts }, backup, capacity: sample } = dashboard
  const { readings, resetsAt, perAccount } = dashboard.budgets[period]
  const breakdown = readings.filter(row => row.classification).map(budgetReading)
  return (
    <div className="admin-limits">
      <section aria-label="Storage limits">
        <h2>Storage limits</h2>
        <LimitRows rows={storage} />
        <p className="admin-caption">
          These limits overlap. Usage includes reservations. Warnings start at {warningFraction * 100}% and become critical at {criticalFraction * 100}%.
        </p>
        <p className="admin-caption">
          New accounts start at {bytes(dashboard.storage.newAccountLimit)}. The maximum assignable quota is {bytes(settings.maxAccountBytes)} and the deployment ceiling is {bytes(settings.deploymentCapacity)}.
        </p>
        {accounts && (
          <p className="admin-caption">
            {integer(accounts.tiers.starter)} starter · {integer(accounts.tiers.standard)} standard · {integer(accounts.tiers.established)} established · {integer(accounts.nearQuota)} near quota (80% to under 100%) · {integer(accounts.atQuota)} at or over quota
          </p>
        )}
        <p className="admin-caption">
          Backup · {backup.state}{backup.at !== null && ` (${time(backup.at)})`} · Capacity sample · {sample.state}{sample.at !== null && ` (${time(sample.at)})`}
        </p>
      </section>
      <section aria-label="Service budgets">
        <div className="admin-dashboard-heading">
          <h2>Service budgets</h2>
          <div className="admin-periods" role="group" aria-label="Budget period">
            {periodKeys.map(key => <button type="button" key={key} aria-pressed={key === period} onClick={() => setPeriod(key)}>{periods[key]}</button>)}
          </div>
        </div>
        <p className="admin-caption" aria-live="polite">{periods[period]} counters reset {new Date(resetsAt).toUTCString()}. Both periods apply.</p>
        <LimitRows rows={readings.filter(row => !row.classification).map(budgetReading)} />
        <p className="admin-caption">All email attempts count toward the ordinary cutoff. Only security notices can use the reserve.</p>
        {perAccount && <p className="admin-caption">{periods[period]} object limits per account · {integer(perAccount.operations)} operations · {bytes(perAccount.bytes)} transferred</p>}
        <details>
          <summary>Requests and work by traffic class</summary>
          <p className="admin-caption">Each class shares the service budget. Work units charge operations by cost, including sync commits and cleanup.</p>
          <LimitRows rows={breakdown} />
        </details>
      </section>
    </div>
  )
}
