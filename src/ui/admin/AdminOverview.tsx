import './admin-overview.css'
import type { AdminDashboard } from '../../account/admin-dashboard'
import { AdminAdoption } from './AdminAdoption'
import { AdminLimits, DashboardStatus, storageReadings } from './AdminLimits'
import type { AdminClient } from './admin-client'
import { accountedBytes, storageDistribution } from './admin-math'
import { AdminHelp } from './admin-help'
import { routeHash } from './admin-route'
import { size, time, type Observation, type Settings } from './admin-view'
import { DataState, useAdminData } from './useAdminData'

const emailStateHelp: Record<string, string> = {
  accepted: 'The provider accepted the message. Recipient delivery is unconfirmed.',
  complete: 'Processing finished. This does not confirm recipient delivery.',
  failed: 'Processing stopped. Inspect the job for the recorded outcome before retrying.',
  queued: 'The job is in the queue for its next processing attempt.',
  running: 'A worker has claimed the job for processing.',
  uncertain: 'Provider acceptance is unknown. Check the outcome before resending.',
  waiting: 'Processing is paused or waiting for a retry.',
}

interface Counters {
  payload_bytes: number
  reserved_metadata: number
  metadata_bytes: number
  metadata_rows: number
}
interface Overview extends Observation {
  accounts: number | null
  counters: Counters | null
  settings: Omit<Settings, keyof Observation>
  dashboard: AdminDashboard
  capacity: {
    usedBytes: number
    availableBytes: number
    overCapacity: boolean
  } | null
  email: {
    windowStart: number
    windowEnd: number
    states: { state: string; count: number }[]
  }
  recentFailures: {
    id: string
    job_id: string
    stage: string
    code: string
    created_at: number
  }[]
  oldestUnfinishedJob: {
    id: string
    type: string
    next_at: number
    created_at: number
  } | null
  estimate: true
}

export default function AdminOverview({ client }: { client: AdminClient }) {
  const { value, loading, error, refresh } = useAdminData<Overview>(client, 'overview')
  const used = accountedBytes(value?.counters)
  const distribution = storageDistribution(value?.counters)
  const emailMax = Math.max(0, ...(value?.email.states.map((row) => row.count) ?? []))
  const storage = value ? storageReadings(value.dashboard, used, value.settings.projectCapacityBytes) : []
  return (
    <section className="admin-overview">
      <div className="admin-dashboard-heading">
        <h1 tabIndex={-1}>Overview</h1>
        <button type="button" disabled={loading} onClick={() => void refresh()}>
          Refresh observations
        </button>
      </div>
      <DataState loading={loading} error={error} />
      {value && (
        <>
          <p className="admin-caption">Application database · Read {time(value.observedAt)} · Provider headroom unknown · Offline outboxes unobserved</p>
          <DashboardStatus dashboard={value.dashboard} settings={value.settings} storage={storage} />
          <AdminAdoption dashboard={value.dashboard} total={value.accounts} />
          <AdminLimits dashboard={value.dashboard} settings={value.settings} storage={storage} />
          <div className="admin-dashboard-grid">
            <section className="admin-panel">
              <h2>Storage composition</h2>
              <p>Accounted storage · {size(used)} of {size(value.settings.projectCapacityBytes)}</p>
              {distribution && (
                <>
                  <p className="admin-distribution-label">Share of accounted storage</p>
                  <div
                    className="admin-distribution"
                    role="img"
                    aria-label={`Share of accounted storage: encrypted payload ${distribution[0].toFixed(1)}%, reserved metadata ${distribution[1].toFixed(1)}%, stored metadata ${distribution[2].toFixed(1)}%`}
                  >
                    <span
                      className="admin-distribution__payload"
                      style={{ width: `${distribution[0]}%` }}
                    />
                    <span
                      className="admin-distribution__reserved"
                      style={{ width: `${distribution[1]}%` }}
                    />
                    <span
                      className="admin-distribution__stored"
                      style={{ width: `${distribution[2]}%` }}
                    />
                  </div>
                </>
              )}
              <div className="admin-storage-parts">
                <div>
                  <span>
                    <i className="admin-distribution-key admin-distribution__payload" aria-hidden="true" />
                    <AdminHelp label="Encrypted payload" text="Encrypted account content and its chunk-control reservation." />
                  </span>
                  <strong>{size(value.counters?.payload_bytes)}</strong>
                </div>
                <div>
                  <span>
                    <i className="admin-distribution-key admin-distribution__reserved" aria-hidden="true" />
                    <AdminHelp label="Reserved metadata" text="Space set aside for metadata and control overhead, including upload reservations, recovery work and fixed service allowances. It already counts toward capacity." />
                  </span>
                  <strong>{size(value.counters?.reserved_metadata)}</strong>
                </div>
                <div>
                  <span>
                    <i className="admin-distribution-key admin-distribution__stored" aria-hidden="true" />
                    <AdminHelp label="Stored metadata" text="Encoded account and service records counted by application accounting. This is not a measure of physical database page size." />
                  </span>
                  <strong>{size(value.counters?.metadata_bytes)}</strong>
                </div>
              </div>
              <p>
                {value.counters?.metadata_rows?.toLocaleString() ?? 'Unknown'} metadata rows. Each component counts once toward storage.
              </p>
            </section>
            <section className="admin-panel">
              <h2>Email job states</h2>
              <p>
                Observed {time(value.email.windowStart)} to {time(value.email.windowEnd)}. Job
                completion does not confirm recipient delivery.
              </p>
              {emailMax > 0 ? (
                <ul className="admin-bars">
                  {value.email.states.map((row) => (
                    <li key={row.state}>
                      <AdminHelp label={row.state} text={emailStateHelp[row.state] ?? 'Inspect the job for details.'} />
                      <div
                        className="admin-meter"
                        role="img"
                        aria-label={`${row.state}: ${row.count} ${row.count === 1 ? 'job' : 'jobs'}`}
                      >
                        <span style={{ width: `${(row.count / emailMax) * 100}%` }} />
                      </div>
                      <strong>{row.count.toLocaleString()}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No email jobs observed in this window.</p>
              )}
              <p>{value.dashboard.oldestQueuedAt === null ? 'No eligible email waiting.' : `Oldest eligible email queued ${time(value.dashboard.oldestQueuedAt)}`}</p>
              <a href={routeHash('jobs')}>Inspect jobs</a>
            </section>
          </div>
          <section className="admin-panel admin-oldest">
            <h2>Oldest unfinished job</h2>
            {value.oldestUnfinishedJob ? (
              <>
                <strong>{value.oldestUnfinishedJob.type}</strong>
                <p>Created {time(value.oldestUnfinishedJob.created_at)}</p>
                <a
                  className="admin-id"
                  href={routeHash('jobs', 'jobId', value.oldestUnfinishedJob.id)}
                >
                  Inspect job {value.oldestUnfinishedJob.id}
                </a>
              </>
            ) : (
              <strong>None observed</strong>
            )}
          </section>
          <section className="admin-panel admin-failures">
            <h2>Recent service failures</h2>
            <p>This is a capped sample of service job failures, not a complete history.</p>
            {value.recentFailures.length ? (
              <ul className="admin-list">
                {value.recentFailures.map((row) => (
                  <li key={row.id}>
                    <strong>{row.code}</strong>
                    <span>
                      {row.stage} · {time(row.created_at)}
                    </span>
                    <a className="admin-id" href={routeHash('jobs', 'jobId', row.job_id)}>
                      Inspect job {row.job_id}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p>None observed in this sample.</p>
            )}
          </section>
        </>
      )}
    </section>
  )
}
