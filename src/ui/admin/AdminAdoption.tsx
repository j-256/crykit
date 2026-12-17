import { useState } from 'react'
import { adoptionDays, type AdminDashboard, type Adoption } from '../../account/admin-dashboard'
import { AdminHelp } from './admin-help'
import { routeHash } from './admin-route'

const dayLabel = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })
const weekDays = 7
const count = (value: number | undefined | null) => value?.toLocaleString() ?? 'Unavailable'

function Activations({ accounts }: { accounts: NonNullable<Adoption['accounts']> }) {
  const [period, setPeriod] = useState(weekDays)
  const days = accounts.activations.slice(-period)
  const sum = (series: typeof days) => series.reduce((n, day) => n + day.count, 0)
  const total = sum(days)
  // Compare equally long windows. Today's unfinished UTC bucket stays in the chart only
  const complete = accounts.activations.slice(0, -1)
  const lastWeek = sum(complete.slice(-weekDays))
  const priorWeek = sum(complete.slice(-2 * weekDays, -weekDays))
  const peak = Math.max(...days.map(day => day.count))
  const first = dayLabel.format(days[0].dayStart)
  const last = dayLabel.format(days[days.length - 1].dayStart)
  return (
    <div className="admin-trend">
      <div className="admin-dashboard-heading">
        <h2>New activations</h2>
        <div className="admin-periods" role="group" aria-label="Activation range">
          {[weekDays, adoptionDays].map(n => (
            <button key={n} type="button" aria-pressed={period === n} onClick={() => setPeriod(n)}>{n} days</button>
          ))}
        </div>
      </div>
      <p aria-live="polite"><strong>{count(total)}</strong> from {first} to {last} · {count(days[days.length - 1].count)} today so far (UTC)</p>
      {peak === 0 ? <p className="admin-chart-empty">No retained accounts activated during these days.</p> : (
        <div className="admin-chart" role="img" aria-label={`Daily activations from ${first} to ${last}. Peak ${peak}. Exact counts below.`}>
          {days.map(({ dayStart, count: n }, index) => (
            <div key={dayStart} title={`${dayLabel.format(dayStart)} · ${count(n)}`}>
              <div className="admin-plot">
                {period === weekDays && <span>{count(n)}</span>}
                <i style={{ height: `${100 * n / peak}%` }} />
              </div>
              <span>{period === weekDays || index === 0 || index === period - 1 ? dayLabel.format(dayStart) : null}</span>
            </div>
          ))}
        </div>
      )}
      <p className="admin-comparison">Last 7 full days · <strong>{count(lastWeek)}</strong> vs. {count(priorWeek)} the previous 7</p>
      <details>
        <summary>Daily counts</summary>
        <dl className="admin-daily-counts">
          {days.map(day => <div key={day.dayStart}><dt>{dayLabel.format(day.dayStart)}</dt><dd>{count(day.count)}</dd></div>)}
        </dl>
      </details>
    </div>
  )
}

export function AdminAdoption({ dashboard, total }: { dashboard: AdminDashboard; total: number | null }) {
  const { accounts, pending, sharing, signedInAccounts, documents, revisions } = dashboard.adoption
  const { launch } = dashboard
  const burst = (n: number) => `${count(n)}${n === launch?.countLimit ? '+' : ''}`
  return (
    <section className="admin-adoption admin-panel" aria-label="Account adoption">
      <div>
        {accounts ? <Activations accounts={accounts} /> : <h2>New activations unavailable</h2>}
        {launch && (
          <p className="admin-burst">
            Last {launch.windowMinutes} minutes · {burst(launch.starts)} signup starts · {burst(launch.activations)} activations
          </p>
        )}
        <p className="admin-caption">Only retained records count. Deleting an account removes its activation. Starts and activations can belong to different people.</p>
      </div>
      <div>
        <div className="admin-dashboard-heading">
          <h2>Adoption</h2>
          <a href={routeHash('accounts')}>Browse directory</a>
        </div>
        <dl className="admin-facts">
          <div><dt>Activated accounts</dt><dd>{count(total)}</dd></div>
          <div><dt><AdminHelp label="With a valid session" text="Accounts with an unexpired, unrevoked session on an authorized device. A session can stay valid while its owner is offline." /></dt><dd>{count(signedInAccounts)}</dd></div>
          <div><dt>With synced documents</dt><dd>{count(accounts?.withSync)}</dd></div>
          <div><dt>With active shares</dt><dd>{count(sharing?.owners)}</dd></div>
          <div><dt>Awaiting email verification</dt><dd>{count(pending?.awaitingVerification)}</dd></div>
          <div><dt>Unfinished setup</dt><dd>{count(pending?.unfinished)}</dd></div>
        </dl>
        <p className="admin-caption">Stored across accounts · {count(documents)} documents · {count(revisions)} revisions · <a href={routeHash('sharing')}>{count(sharing?.active)} active shares</a></p>
        {(!accounts || !pending || !sharing || signedInAccounts === null) && <p className="admin-caution">Some totals exceed the dashboard read limit. Partial counts are hidden.</p>}
      </div>
    </section>
  )
}
