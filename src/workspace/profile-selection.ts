import { LAUNCH_DATA_GENERATION } from '../domain/data-generation'
import type { ProfileToken } from '../account/profile'

export type WorkspaceSelection = { readonly kind: 'guest'; readonly generation: number } | { readonly kind: 'account'; readonly token: ProfileToken } | { readonly kind: 'locked' | 'opening'; readonly generation: number }

// Account route preferences are volatile and profile-scoped; guest routes belong to one data generation
// Never persist private account search text in the guest browser-selection stores
let accountSelected = false
const accountPreferences = new Map<string, string>()
export function selectAccountPreferences(value: boolean): void { accountSelected = value; accountPreferences.clear() }
type GuestLifetime = 'tab' | 'device'
function guestStorage(lifetime: GuestLifetime) {
  return lifetime === 'device' ? window.localStorage : window.sessionStorage
}
export function readSelectionPreference(key: string, lifetime: GuestLifetime = 'tab'): string | null {
  return accountSelected ? accountPreferences.get(key) ?? null : guestStorage(lifetime).getItem(`${LAUNCH_DATA_GENERATION}:${key}`)
}
export function writeSelectionPreference(key: string, value: string, lifetime: GuestLifetime = 'tab'): void {
  if (accountSelected) accountPreferences.set(key, value)
  else guestStorage(lifetime).setItem(`${LAUNCH_DATA_GENERATION}:${key}`, value)
}
export function workspaceSelectionKey(selection: WorkspaceSelection): string {
  return selection.kind === 'account' ? `account:${selection.token.accountId}:${selection.token.generation}` : `${selection.kind}:${selection.generation}`
}

const TAB_SELECTION_KEY = 'crykit-workspace-access-v1'
export function readTabWorkspaceAccess(): string | null {
  try { return window.sessionStorage.getItem(TAB_SELECTION_KEY) } catch { return null }
}
export function tabIsExplicitlyLocked(): boolean { return readTabWorkspaceAccess() === 'account-locked' }
export function markWorkspaceAccess(mode: 'account-open' | 'account-locked' | 'guest'): void {
  try { window.sessionStorage.setItem(TAB_SELECTION_KEY, mode) } catch { /* Unavailable tab storage cannot grant unlock authority */ }
}
