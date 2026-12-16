const minuteMs = 60_000
const maximumAge = { backup: 30 * 60 * minuteMs, capacity: 15 * minuteMs }
export type Signal = keyof typeof maximumAge
export type Observations = Record<Signal, number | null>

// A previous generation cannot establish recovery coverage for the serving generation
// Reverification retains the previously verified point and its original capture time
export const freshnessSql = `
      SELECT (SELECT created_at FROM service_snapshots WHERE state <> 'expired'
                AND created_at > ? AND source_generation=r.generation AND state IN ('complete','reverifying')
                ORDER BY created_at DESC LIMIT 1) AS backup,
             (SELECT MAX(sampled_at) FROM capacity_samples WHERE generation=r.generation) AS capacity
        FROM recovery_control r WHERE id=1 AND state='open'
    `

export function observationState(signal: Signal, observed: number | null, at: number) {
  return observed === null || !Number.isSafeInteger(observed) || observed <= 0 || observed > at
    ? 'unknown'
    : at - observed > maximumAge[signal] ? 'stale' : 'fresh'
}
