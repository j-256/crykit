import type { AccountStorageTier } from './admin-protocol'

export const adoptionDays = 30
export const utcDayMs = 86_400_000

export interface Adoption {
  // Null sections exceeded the read bound. An observed empty population has explicit zeros
  accounts: {
    activations: { dayStart: number; count: number }[]
    tiers: Record<AccountStorageTier, number>
    withSync: number
    atQuota: number
    nearQuota: number
  } | null
  pending: { unfinished: number; awaitingVerification: number } | null
  sharing: { owners: number; active: number } | null
  signedInAccounts: number | null
  documents: number | null
  revisions: number | null
}

export type BudgetPeriod = 'daily' | 'monthly'
export type BudgetResource = 'request' | 'work' | 'operations' | 'bytes' | 'mail' | 'generalMail'
export interface BudgetReading {
  resource: BudgetResource
  classification?: 'public' | 'readiness' | 'sign-in' | 'authenticated' | 'maintenance'
  used: number | null
  maximum: number
}

export interface BudgetReport {
  resetsAt: number
  readings: BudgetReading[]
  perAccount: { operations: number; bytes: number } | null
}

interface ObservationSignal {
  at: number | null
  state: 'unknown' | 'fresh' | 'stale'
}

export interface AdminDashboard {
  adoption: Adoption
  storage: {
    starterUsed: number | null
    starterLimit: number
    publicWriteLimit: number
    newAccountLimit: number
  }
  budgets: Record<BudgetPeriod, BudgetReport>
  oldestQueuedAt: number | null
  registration: 'public' | 'restricted' | 'disabled' | 'paused'
  emailEnabled: boolean
  backup: ObservationSignal
  capacity: ObservationSignal
  launch: {
    starts: number
    activations: number
    countLimit: number
    windowMinutes: number
    signupPressure: number
    projectedBytes: number
    projectLimit: number
    retentionDays: number
    reservationBytes: number
    overdueAudit: boolean
    overdueSummary: boolean
  } | null
}
