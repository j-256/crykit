import type { CapacitySample } from '../capacity/measurement'
import { capacityThresholds, projectedProjectMs, remainingBytes, type CapacityNotice } from './capacity'

const minuteMs = 60_000
const hourMs = 60 * minuteMs
const formatNumber = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const titles: Record<CapacityNotice, string> = {
  warning: 'storage capacity warning', critical: 'storage capacity critical', projection: 'storage capacity projected exhaustion',
  'starter-warning': 'starter pool warning', 'starter-critical': 'starter pool critical', 'public-write-warning': 'shared write ceiling warning',
}
function duration(ms: bigint): string {
  if (ms < BigInt(minuteMs)) return 'less than a minute'
  const isHours = ms >= BigInt(hourMs)
  const amount = formatNumber.format(Number(ms) / (isHours ? hourMs : minuteMs))
  return `${amount} ${isHours ? 'hour' : 'minute'}${amount === '1' ? '' : 's'}`
}
function signed(value: number): string { return value > 0 ? `+${value}` : String(value) }
function usage(used: number, capacity: number): string {
  const percent = capacity > 0 ? ` (${formatNumber.format(used / capacity * 100)}%)` : ''
  return `${used} of ${capacity} bytes${percent}`
}
export function capacityReference(sample: CapacitySample): string { return `capacity-${sample.sampledAt}` }

function reason(sample: CapacitySample, notice: CapacityNotice, source: string): string {
  if (notice === 'projection') return `Project storage on ${source} is projected to exhaust its capacity within 24 hours.`
  if (notice === 'public-write-warning') return sample.publicWriteCapacityBytes === 0
    ? `Project usage on ${source} exceeds the zero-byte shared write ceiling for starter and standard accounts.`
    : `Project usage on ${source} reached ${capacityThresholds.critical}% of the shared write ceiling for starter and standard accounts.`
  const starter = notice === 'starter-warning' || notice === 'starter-critical'
  if (starter && sample.starterCapacityBytes === 0) return `The starter pool on ${source} has accounted usage above its zero-byte capacity.`
  const severity = notice === 'critical' || notice === 'starter-critical' ? 'critical' : 'warning'
  return `${starter ? 'The starter pool' : 'Project storage'} on ${source} reached the ${capacityThresholds[severity]}% ${severity} threshold.`
}

function projectGrowth(sample: CapacitySample): string[] {
  if (sample.windowStart === null || sample.growthBytes === null) return ['No comparable project measurement was available for a growth window or exhaustion forecast.']
  const forecast = projectedProjectMs(sample)
  const window = `Project storage changed by ${signed(sample.growthBytes)} bytes from ${new Date(sample.windowStart).toISOString()} to ${new Date(sample.sampledAt).toISOString()}.`
  const projection = remainingBytes(sample.capacityBytes, sample.usedBytes) === 0 ? 'Project storage already meets or exceeds its configured capacity.'
    : forecast === null ? 'The project growth rate was flat or declining, so there is no projected exhaustion at this rate.'
      : `Estimated time to project exhaustion at this measured rate is ${duration(forecast)}.`
  const compared = `${sample.comparedAccounts} compared account${sample.comparedAccounts === 1 ? '' : 's'}`
  // Account snapshots cover every storage tier, even if a starter-pool crossing prompted this email
  const scope = sample.contributorsComplete ? `Project-wide account growth across all ${compared}, ordered by largest positive change.` : `Partial account coverage. Project-wide account growth among ${compared}, ordered by largest positive change.`
  const contributors = [...sample.contributors].sort((left, right) => right.growthBytes - left.growthBytes)
  const rows = contributors.map(row => `${row.accountId}  ${signed(row.growthBytes)} bytes`)
  if (!rows.length) rows.push('No positive changes were observed among the compared accounts.')
  return [window, projection, [scope, ...rows].join('\n')]
}

export function capacityMessage(sample: CapacitySample, notice: CapacityNotice, source: string, origin: string): { subject: string; text: string } {
  const lines = [
    reason(sample, notice, source),
    `Measured at ${new Date(sample.sampledAt).toISOString()} for ${origin}.`,
    `Project usage is ${usage(sample.usedBytes, sample.capacityBytes)}. This includes ${sample.reservedBytes} bytes of reserved metadata. ${remainingBytes(sample.capacityBytes, sample.usedBytes)} bytes remain.`,
  ]
  if (sample.starterCapacityBytes !== undefined && sample.starterUsedBytes !== undefined) {
    lines.push(`Starter pool usage is ${usage(sample.starterUsedBytes, sample.starterCapacityBytes)}. ${remainingBytes(sample.starterCapacityBytes, sample.starterUsedBytes)} bytes are unused in the starter pool. New starter allocations must also fit the account limit and preserve the project's free-space reserve. Starter pool growth and time to exhaustion are unknown.`)
  }
  if (sample.publicWriteCapacityBytes !== undefined) {
    lines.push(`Project usage against the shared write ceiling for starter and standard accounts is ${usage(sample.usedBytes, sample.publicWriteCapacityBytes)}. ${remainingBytes(sample.publicWriteCapacityBytes, sample.usedBytes)} bytes remain before the shared write ceiling.`)
  }
  lines.push(...projectGrowth(sample), `Open the admin panel at ${origin}/admin.`, `Support reference ${capacityReference(sample)}.`)
  return { subject: `CryKit ${titles[notice]} on ${source}`, text: lines.join('\n\n') }
}
