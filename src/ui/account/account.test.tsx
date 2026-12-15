import 'fake-indexeddb/auto'
import { act, StrictMode, useState } from 'react'
import * as profile from '../../account/profile'
import * as lifecycle from '../../account/lifecycle'
import * as management from '../../account/management'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountView } from './AccountView'
import { AccountAccessForm } from './AccountAccessForm'
import { WorkspaceProvider } from '../WorkspaceProvider'
import { useWorkspace } from '../workspace-context'
import * as guest from '../../workspace/guest-repository'
import * as deviceSelection from '../../workspace/device-selection'
import { captureEmailCapability, clearEmailCapability } from '../../account/email-capability'
import { parseAppRoute, formatAppRoute } from '../navigation/routes'
import type { WorkspaceRepository } from '../../workspace/repository'

vi.mock('./useAccountServiceStatus', () => ({ useAccountServiceStatus: () => ({ state: 'ready', accountsAvailable: true, signupAvailable: true, retry: () => {} }) }))
vi.mock('../../account/device-store', () => ({ listCachedProfiles: async () => [] }))
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  window.history.replaceState(null, '', '#/settings/account')
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); clearEmailCapability(); profile.invalidateProfile(); vi.restoreAllMocks() })
const render = async () => { await act(async () => root.render(<AccountView onOpenWorkspace={async () => {}} onContinueLocal={async () => {}}/>)) }
const accessForm = (action: 'Create account and send email' | 'Sign in') => [...container.querySelectorAll('button')].find(button => button.textContent === action)!.form!
function expectFieldError(field: HTMLInputElement, title: string, message: string) {
  expect(document.activeElement).toBe(field)
  expect(field.getAttribute('aria-invalid')).toBe('true')
  const notice = field.form!.querySelector('[role="alert"]')
  expect(notice?.querySelector('strong')?.textContent).toBe(title)
  expect(notice?.textContent).toContain(message)
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.contains(notice)).toBe(true)
}
const click = async (name: string) => { const button = [...container.querySelectorAll('button')].find(button => button.textContent === name)!; expect(button).toBeDefined(); await act(async () => button.click()) }
async function submitSignIn(password: string) {
  const form = accessForm('Sign in')
  form.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'synthetic@example.org'
  form.querySelector<HTMLInputElement>('input[name="password"]')!.value = password
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}
it('labelsPublicNameAndRecoveryLimitsPlainly', async () => {
  await render()
  const screenName = container.querySelector<HTMLInputElement>('input[aria-label="Public screen name"]')!
  screenName.value = 'test-player'
  expect(screenName.validity.valid).toBe(true)
  screenName.value = 'test.player'
  expect(screenName.validity.patternMismatch).toBe(true)
  expect(accessForm('Create account and send email').querySelector<HTMLInputElement>('input[name="remember"]')!.checked).toBe(false)
  expect(container.textContent).toContain('Your email cannot unlock your saved data.')
})
it('makes public terms available before account access and beside signup without leaving the form', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
  await render()
  const terms = container.querySelector<HTMLAnchorElement>('a[href$="privacy/"]')
  expect(terms).not.toBeNull()
  expect(terms!.target).toBe('_blank')
  expect(terms!.rel).toContain('noreferrer')
  expect(accessForm('Create account and send email').querySelector('a[href$="privacy/"]')).not.toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})
it('verificationLinkRequiresConfirmation', async () => {
  const capability = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  window.history.replaceState(null, '', '#/account/verify/' + capability)
  captureEmailCapability()
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
  await render()
  expect(window.location.hash).toBe('#/settings/account')
  expect(fetch).not.toHaveBeenCalled()
  expect(container.textContent).toContain('Confirm email')
})
it('lostAllAccessDoesNotReplaceData', async () => {
  localStorage.setItem('synthetic-ciphertext', 'unchanged')
  await render(); await click('Lost access?')
  expect(container.textContent).toContain('Your email cannot unlock your saved data.')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Start over')!.disabled).toBe(true)
  expect(localStorage.getItem('synthetic-ciphertext')).toBe('unchanged')
})
it('accountRouteRoundTripsWithoutCapabilities', () => {
  const route = parseAppRoute('#/settings/account')
  expect(route.page).toEqual({ page: 'settings', section: 'account' })
  expect(formatAppRoute(route)).toBe('#/settings/account')
})

it('skippedRecoveryRemainsVisible', async () => {
  const { RecoveryPanel } = await import('./RecoveryPanel')
  await act(async () => root.render(<RecoveryPanel token={{ accountId: 'synthetic', generation: 1 }} busy={false} recoveryRevision={null} onIssue={() => {}} onRecover={async () => {}}/>))
  await click('Skip for now')
  expect(container.textContent).toContain('Recovery setup skipped. You still need a recovery code.')
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Create recovery code')).toBe(true)
})
it('focusesValidationAndPreservesPasswordWhitespace', async () => {
  const submit = vi.fn(async () => {})
  await act(async () => root.render(<AccountAccessForm mode="signin" busy={false} onSubmit={submit}/>))
  const form = container.querySelector('form')!
  const email = container.querySelector<HTMLInputElement>('input[name="email"]')!
  const password = container.querySelector<HTMLInputElement>('input[name="password"]')!
  email.value = 'synthetic@example.org'; password.value = 'short'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expectFieldError(password, 'Invalid password', 'Use at least 15 characters')
  expect(submit).not.toHaveBeenCalled()
  password.value = ' e\u0301 synthetic password '
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ password: ' e\u0301 synthetic password ', remember: false }), expect.any(Function))
  expect(password.value).toBe('')
})
it('keeps signup validation and credentials separate from the existing sign-in form', async () => {
  const register = vi.fn(async () => {})
  const signin = vi.fn(async () => {})
  await act(async () => root.render(<>
    <AccountAccessForm mode="signup" busy={false} onSubmit={register}/>
    <AccountAccessForm mode="signin" busy={false} onSubmit={signin}/>
  </>))
  const signupForm = accessForm('Create account and send email')
  const signinForm = accessForm('Sign in')
  const taggedAddress = 'player+library@example.org'
  const signupPassword = signupForm.elements.namedItem('password') as HTMLInputElement
  const signinEmail = signinForm.elements.namedItem('email') as HTMLInputElement
  const signinPassword = signinForm.elements.namedItem('password') as HTMLInputElement
  const signupEmail = signupForm.elements.namedItem('email') as HTMLInputElement
  expect(document.getElementById(signupEmail.getAttribute('aria-describedby')!)?.textContent).toBe('Your email stays private.')
  signupEmail.value = taggedAddress
  signupForm.querySelector<HTMLInputElement>('[name="username"]')!.value = 'library'
  signupPassword.value = 'synthetic signup password'
  await act(async () => signupForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(register).not.toHaveBeenCalled()
  expectFieldError(signupEmail, 'Email address not accepted', 'Try a different email address.')
  expect(signinForm.querySelector('[role="alert"]')).toBeNull()
  expect(signinEmail.value).toBe('')
  expect(signinPassword.value).toBe('')
  signinEmail.value = taggedAddress
  signinPassword.value = 'synthetic sign-in password'
  await act(async () => signinForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(signin).toHaveBeenCalledWith(expect.objectContaining({ email: taggedAddress, password: 'synthetic sign-in password' }), expect.any(Function))
  expect(signinPassword.value).toBe('')
  expect(signupPassword.value).toBe('synthetic signup password')
})
it('shows an actionable address error when the service rejects a disposable mailbox', async () => {
  const auth = await import('../../account/auth-client')
  vi.spyOn(auth, 'registerAccount').mockRejectedValue(new Error('EMAIL_NOT_ALLOWED'))
  await render()
  const form = accessForm('Create account and send email')
  const email = form.elements.namedItem('email') as HTMLInputElement
  const name = form.elements.namedItem('username') as HTMLInputElement
  const password = form.elements.namedItem('password') as HTMLInputElement
  email.value = 'declined@example.org'
  name.value = 'library'
  password.value = 'synthetic valid password'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expectFieldError(email, 'Email address not accepted', 'Try a different email address.')
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(accessForm('Sign in').querySelector('[aria-invalid]')).toBeNull()
  await act(async () => name.dispatchEvent(new Event('input', { bubbles: true })))
  expect(email.getAttribute('aria-invalid')).toBe('true')
  email.value = 'replacement@example.org'
  await act(async () => email.dispatchEvent(new Event('input', { bubbles: true })))
  expect(email.hasAttribute('aria-invalid')).toBe(false)
  expect(form.querySelector('[role="alert"]')).toBeNull()
  expect(document.getElementById(email.getAttribute('aria-describedby')!)?.textContent).toBe('Your email stays private.')
  expect(container.textContent).not.toContain('Check your email to verify your account')
})
it('keeps a delayed rejection from marking a replacement email as invalid', async () => {
  const auth = await import('../../account/auth-client')
  let refuse!: (reason: Error) => void
  vi.spyOn(auth, 'registerAccount').mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject }))
  await render()
  const form = accessForm('Create account and send email')
  const email = form.elements.namedItem('email') as HTMLInputElement
  email.value = 'first@example.org'
  form.querySelector<HTMLInputElement>('[name="username"]')!.value = 'library'
  form.querySelector<HTMLInputElement>('[name="password"]')!.value = 'synthetic valid password'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  email.value = 'replacement@example.org'
  await act(async () => refuse(new Error('EMAIL_NOT_ALLOWED')))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(email.hasAttribute('aria-invalid')).toBe(false)
})
it('checks a proposed new address and keeps the confirmed address after a refusal', async () => {
  const accountId = 'AAAAAAAAAAAAAAAAAAAAAA'
  profile.installProfile(accountId, new Uint8Array(32), { accountId, username: 'synthetic', sessionId: 'session', deviceId: 'device', csrf: 'secret', authenticatedAt: 1 })
  vi.spyOn(management, 'readAccountView').mockResolvedValue({ username: 'synthetic', email: 'current@example.org', revision: 1, recoveryRevision: null, expiresAt: Date.now() + 10000, access: 'active' })
  const request = vi.spyOn(management, 'changeProfileEmail').mockRejectedValue(new Error('EMAIL_NOT_ALLOWED'))
  await render()
  const proposed = container.querySelector<HTMLInputElement>('input[aria-label="New email"]')!
  const form = proposed.form!
  expect(form.textContent).not.toContain('Try a different email address.')
  proposed.value = 'synthetic+other@example.org'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(request).not.toHaveBeenCalled()
  expectFieldError(proposed, 'Email address not accepted', 'Try a different email address.')
  proposed.value = 'declined@example.org'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(request).toHaveBeenCalledOnce()
  expectFieldError(proposed, 'Email address not accepted', 'Try a different email address.')
  expect(container.textContent).toContain('current@example.org')
})
it('loads account details once when sign-in installs a new profile', async () => {
  profile.invalidateProfile()
  const metadata = vi.spyOn(management, 'readAccountView').mockResolvedValue({ username: 'synthetic', email: 'synthetic@example.org', revision: 1, recoveryRevision: null, expiresAt: Date.now() + 10000, access: 'active' })
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32), { accountId: 'AAAAAAAAAAAAAAAAAAAAAA', username: 'synthetic', sessionId: 'session', deviceId: 'device', csrf: 'secret', authenticatedAt: 1 }))
  vi.spyOn(lifecycle, 'reconcilePendingRevocations').mockResolvedValue({ revocationPending: false })
  await render()
  await submitSignIn('synthetic account password')
  expect(container.textContent).toContain('Signed in as synthetic')
  expect(metadata).toHaveBeenCalledTimes(1)
})
it('discardsLateFailureAfterLock', async () => {
  const profile = await import('../../account/profile')
  const lifecycle = await import('../../account/lifecycle')
  const management = await import('../../account/management')
  const token = profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32), { accountId: 'AAAAAAAAAAAAAAAAAAAAAA', username: 'synthetic', sessionId: 'session', deviceId: 'device', csrf: 'secret', authenticatedAt: 1 })
  vi.spyOn(management, 'readAccountView').mockResolvedValue({ username: 'synthetic', email: 'synthetic@example.org', revision: 1, recoveryRevision: null, expiresAt: Date.now() + 10000, access: 'active' })
  let reject!: (error: Error) => void
  vi.spyOn(lifecycle, 'renewProfile').mockImplementation(() => new Promise((_resolve, failure) => { reject = failure }))
  await render()
  await click('Renew session')
  await act(async () => profile.invalidateProfile())
  await act(async () => reject(new Error('SERVICE_UNAVAILABLE')))
  expect(container.textContent).not.toContain('This service or email delivery is unavailable.')
  expect(() => profile.assertActiveProfile(token)).toThrow()
})
it('cancelsLateApprovalStartAfterPanelUnmount', async () => {
  const { DeviceApprovalPanel } = await import('./DeviceApprovalPanel')
  const lifecycle = await import('../../account/lifecycle')
  let finish!: (value: import('../../account/lifecycle').ApprovalView) => void
  const pending = new Promise<import('../../account/lifecycle').ApprovalView>(resolve => { finish = resolve })
  vi.spyOn(lifecycle, 'startAccountDeviceApproval').mockReturnValue(pending)
  vi.spyOn(lifecycle, 'waitForAccountDeviceApproval').mockResolvedValue()
  const cancel = vi.spyOn(lifecycle, 'cancelAccountDeviceApproval').mockImplementation(() => {})
  let work: Promise<void> | undefined
  await act(async () => root.render(<DeviceApprovalPanel busy={false} run={action => { work = action() }} onAccess={async () => {}}/>))
  await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await act(async () => root.render(<p>Other screen</p>))
  const view = { handle: { id: 'synthetic' }, requestId: 'synthetic', fingerprint: '0000 0000 0000 0000', expiresAt: Date.now() + 10000 }
  await act(async () => { finish(view); await work })
  expect(cancel).toHaveBeenCalledWith(view.handle)
})
it('emailUnavailableKeepsLocalContinuationAndRetryVisible', async () => {
  const auth = await import('../../account/auth-client')
  vi.spyOn(auth, 'registerAccount').mockRejectedValue(new Error('SERVICE_UNAVAILABLE'))
  await render()
  const form = accessForm('Create account and send email')
  form.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'synthetic@example.org'
  form.querySelector<HTMLInputElement>('input[name="username"]')!.value = 'synthetic'
  form.querySelector<HTMLInputElement>('input[name="password"]')!.value = 'synthetic valid password'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(container.textContent).toContain('This service or email delivery is unavailable.')
  expect(document.activeElement?.getAttribute('role')).toBe('alert')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Continue using this device')?.disabled).toBe(false)
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Create account and send email')?.disabled).toBe(false)
})
it('expiredVerificationKeepsExplicitRetryAndDiscard', async () => {
  const email = await import('../../account/email-capability')
  window.history.replaceState(null, '', '#/account/verify/' + 'A'.repeat(43)); captureEmailCapability()
  vi.spyOn(email, 'confirmPendingEmail').mockRejectedValue(new Error('INVALID_REQUEST'))
  await render(); await click('Confirm email')
  expect(container.textContent).toContain('This request is invalid or expired.')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Confirm email')?.disabled).toBe(false)
  await click('Discard link')
  expect(email.emailConfirmationKind()).toBeUndefined()
})
it('newLockActionDiscardsAnOlderSignInFailure', async () => {
  const profile = await import('../../account/profile')
  const lifecycle = await import('../../account/lifecycle')
  profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  let reject!: (error: Error) => void
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(() => new Promise((_resolve, failure) => { reject = failure }))
  await render()
  await submitSignIn('synthetic valid password')
  await click('Lock')
  await act(async () => reject(new Error('AUTH_FAILED')))
  expect(container.textContent).not.toContain('Sign-in failed.')
})

function connectedProfile() {
  const token = profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32).fill(7), { accountId: 'AAAAAAAAAAAAAAAAAAAAAA', username: 'synthetic', sessionId: 'session', deviceId: 'device', csrf: 'secret', authenticatedAt: 1 })
  vi.spyOn(management, 'readAccountView').mockResolvedValue({ username: 'synthetic', email: 'synthetic@example.org', revision: 1, recoveryRevision: null, expiresAt: Date.now() + 10000, access: 'active' })
  return token
}
const leaveAccount = async () => { await act(async () => root.render(<p>Other destination</p>)) }
async function submitPassword(label: string, password: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  input.value = password
  await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}
it('keeps one recovery panel through account settings changes and profile remounts', async () => {
  connectedProfile()
  vi.spyOn(lifecycle, 'changeProfilePassword').mockImplementation(async (_token, _password, transactionId) => {
    throw Object.assign(new Error('CREDENTIAL_CHANGE_UNCONFIRMED'), { transactionId })
  })
  const repository = { kind: 'account' } as WorkspaceRepository
  const renderAccount = async () => { await act(async () => root.render(<AccountView repository={repository} onOpenWorkspace={async () => {}} onContinueLocal={async () => {}}/>)) }
  const expectSingleRecovery = () => {
    expect([...container.querySelectorAll('h2')].filter(heading => heading.textContent === 'Recovery code')).toHaveLength(1)
    expect([...container.querySelectorAll('button')].filter(button => button.textContent === 'Create recovery code')).toHaveLength(1)
    expect(container.querySelectorAll('section[aria-label="Storage and recovery"]')).toHaveLength(1)
  }
  await renderAccount()
  expectSingleRecovery()
  await submitPassword('New password', 'original synthetic password')
  expectSingleRecovery()
  await leaveAccount()
  await renderAccount()
  expectSingleRecovery()
  await leaveAccount()
  connectedProfile()
  await renderAccount()
  expectSingleRecovery()
})
it('pendingPasswordSurvivesNavigationAndResumesOriginalTransaction', async () => {
  const token = connectedProfile()
  let transaction = ''
  vi.spyOn(lifecycle, 'changeProfilePassword').mockImplementation(async (_token, _password, id) => { transaction = id; throw Object.assign(new Error('CREDENTIAL_CHANGE_UNCONFIRMED'), { transactionId: id }) })
  const resume = vi.spyOn(lifecycle, 'resumeProfileCredentialChange').mockResolvedValue({ role: 'password' })
  await render(); await submitPassword('New password', 'original synthetic password')
  await leaveAccount(); await render()
  expect(container.textContent).toContain('Check pending change')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Change password')!.disabled).toBe(true)
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Create recovery code')!.disabled).toBe(true)
  container.querySelector<HTMLInputElement>('input[aria-label="New password"]')!.value = 'different synthetic password'
  await click('Check pending change')
  expect(resume).toHaveBeenCalledWith(token, transaction)
  expect(container.textContent).toContain('Verify new password')
  await leaveAccount(); await render()
  expect(container.textContent).toContain('Local unlocking still needs repair')
  await click('Lock'); await render()
  expect(container.textContent).not.toContain('Verify new password')
})
it('confirmedPasswordLocalFailureSurvivesNavigationAndRepair', async () => {
  connectedProfile()
  vi.spyOn(lifecycle, 'changeProfilePassword').mockRejectedValue(new Error('OFFLINE_PASSWORD_UPDATE_FAILED'))
  vi.spyOn(management, 'repairOfflinePassword').mockResolvedValue()
  await render(); await submitPassword('New password', 'original synthetic password')
  await leaveAccount(); await render()
  expect(container.textContent).toContain('Local unlocking still needs repair')
  expect(container.querySelector('input[aria-label="Verify new password"]')).not.toBeNull()
  await submitPassword('Verify new password', 'original synthetic password')
  await leaveAccount(); await render()
  expect(container.querySelector('input[aria-label="Verify new password"]')).toBeNull()
})
it('recoveryPendingCompletionWhileAwaySurvivesRemount', async () => {
  connectedProfile()
  let reject!: (error: Error) => void
  vi.spyOn(management, 'createProfileRecovery').mockImplementation((_token, id) => new Promise((_resolve, failure) => { reject = error => failure(Object.assign(error, { transactionId: id })) }))
  vi.spyOn(lifecycle, 'resumeProfileCredentialChange').mockResolvedValue({ role: 'recovery', display: 'synthetic recovery display' })
  await render(); await click('Create recovery code')
  await leaveAccount(); await render()
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Change password')!.disabled).toBe(true)
  await leaveAccount()
  await act(async () => reject(new Error('CREDENTIAL_CHANGE_UNCONFIRMED')))
  await render(); await click('Check pending change')
  expect(container.textContent).toContain('synthetic recovery display')
  await leaveAccount(); await render()
  expect(container.textContent).toContain('synthetic recovery display')
  await click('Lock')
  expect(container.textContent).not.toContain('synthetic recovery display')
})
it.each(['AUTH_REQUIRED', 'CSRF_FAILED'])('remountPublishesDisconnectedMetadataFailure %s', async reason => {
  const token = connectedProfile()
  await render(); await leaveAccount()
  vi.mocked(management.readAccountView).mockImplementation(async () => { profile.setProfileSession(token); throw new Error(reason) })
  await render()
  expect(container.textContent).toContain('Online access disconnected.')
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
  expect(container.textContent).not.toContain('Online access connected.')
  expect(await profile.withAccountKey(token, async key => key[0])).toBe(7)
})

it('explains online access rejected by background sync before Account opens', async () => {
  const token = connectedProfile()
  await expect(profile.withProfileSession(token, async () => { throw new Error('CSRF_FAILED') })).rejects.toThrow('CSRF_FAILED')
  await render()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Online access expired.')
  expect(container.textContent).toContain('Account unlocked on this device')
  expect(container.textContent).toContain('Online access disconnected.')
  expect(await profile.withAccountKey(token, async key => key[0])).toBe(7)
})

it('expiredPendingCommandStaysVisibleUntilExplicitDiscard', async () => {
  connectedProfile()
  vi.spyOn(lifecycle, 'changeProfilePassword').mockRejectedValue(Object.assign(new Error('CREDENTIAL_CHANGE_UNCONFIRMED'), { transactionId: 'saved-id' }))
  vi.spyOn(lifecycle, 'resumeProfileCredentialChange').mockRejectedValue(new Error('CREDENTIAL_CHANGE_NOT_PENDING'))
  await render(); await submitPassword('New password', 'original synthetic password')
  await leaveAccount(); await render(); await click('Check pending change')
  expect(container.textContent).toContain('The saved change expired or was cleared.')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Change password')!.disabled).toBe(true)
  await click('Clear saved retry')
  expect(container.textContent).toContain('This does not undo a server change.')
  await leaveAccount(); await render()
  expect(container.textContent).not.toContain('Check pending change')
})
it('oldCredentialCompletionCannotRepopulateSuccessorWorkflow', async () => {
  connectedProfile()
  let finish!: (display: string) => void
  vi.spyOn(management, 'createProfileRecovery').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  await render(); await click('Create recovery code'); await leaveAccount()
  profile.invalidateProfile(); connectedProfile()
  await act(async () => finish('obsolete recovery display'))
  await render()
  expect(container.textContent).not.toContain('obsolete recovery display')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Change password')!.disabled).toBe(false)
})
it('remountMetadataUnavailableIsVisibleAndRetryable', async () => {
  connectedProfile(); await render(); await leaveAccount()
  vi.mocked(management.readAccountView).mockRejectedValue(new Error('SERVICE_UNAVAILABLE'))
  await render()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('This service or email delivery is unavailable.')
  expect([...container.querySelectorAll('button')].find(button => button.textContent === 'Reconnect')!.disabled).toBe(false)
})
it('profile-transition unmount does not cancel the sign-out revocation epoch', async () => {
  profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  let finish!: () => void
  let completed = false
  vi.spyOn(lifecycle, 'signOutProfile').mockImplementation(async () => {
    profile.invalidateProfile()
    const epoch = profile.captureProfileEpoch()
    await new Promise<void>(resolve => { finish = resolve })
    epoch.assertCurrent()
    completed = true
    return { revocationPending: true }
  })
  await render()
  await click('Sign out')
  await act(async () => root.render(<p>Account locked</p>))
  await act(async () => finish())
  expect(completed).toBe(true)
})
it('later abandoned sign-in cancels its epoch even after an earlier view transition', async () => {
  profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  await render(); await click('Lock')
  let epoch!: ReturnType<typeof profile.captureProfileEpoch>
  let finish!: () => void
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => {
    profile.invalidateProfile()
    epoch = profile.captureProfileEpoch()
    await new Promise<void>(resolve => { finish = resolve })
    epoch.assertCurrent()
    return profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  })
  await submitSignIn('synthetic long password')
  await act(async () => root.render(<p>Other screen</p>))
  expect(epoch.signal.aborted).toBe(true)
  await act(async () => finish())
  expect(profile.currentProfileToken()).toBeUndefined()
})

it('surfacesLocalBackupFailureWithoutRequiringOnlineAccess', async () => {
  const backup = vi.fn(async () => { throw new Error('Finish the open form before exporting.') })
  await act(async () => root.render(<AccountView onOpenWorkspace={async () => {}} onContinueLocal={async () => {}} onBackup={backup}/>))
  await click('Account backup')
  expect(backup).toHaveBeenCalledOnce()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Finish the open form before exporting.')
  expect(container.querySelector('[role="alert"]')?.textContent).not.toContain('when connected')
})

it.each([false, true])('leaving idle Account settings preserves the real guest workspace with StrictMode=%s', async strict => {
  profile.invalidateProfile()
  window.history.replaceState(null, '', '#/builds')
  vi.spyOn(deviceSelection, 'readDeviceSelection').mockResolvedValue({ key: 'selected', version: 1, kind: 'guest' })
  // Background retained-branch scanning does not participate in Account's auth ownership
  vi.spyOn(guest, 'observeGuestRecovery').mockResolvedValue(() => {})
  vi.spyOn(guest, 'guestRecoveryNotices').mockResolvedValue([])
  let workspace!: ReturnType<typeof useWorkspace>
  function GuestNavigation() {
    workspace = useWorkspace()
    const [account, setAccount] = useState(false)
    return <><button onClick={() => setAccount(value => !value)}>{account ? 'Leave account settings' : 'Open account settings'}</button>{account && <AccountView onOpenWorkspace={workspace.openAccount} onContinueLocal={workspace.continueLocal}/>}</>
  }
  const content = <WorkspaceProvider><GuestNavigation/></WorkspaceProvider>
  await act(async () => root.render(strict ? <StrictMode>{content}</StrictMode> : content))
  const original = workspace, epoch = profile.captureGuestWorkspaceEpoch()
  await click('Open account settings')
  await click('Leave account settings')
  expect(profile.currentProfileToken()).toBeUndefined()
  expect(workspace.repository).toBe(original.repository)
  expect(workspace.isCurrent()).toBe(true)
  expect(epoch.signal.aborted).toBe(false)
  epoch.assertCurrent()
})

it('settled failed sign-in no longer owns cancellation when Account settings unmounts', async () => {
  profile.invalidateProfile()
  vi.spyOn(lifecycle, 'signInProfile').mockRejectedValue(new Error('AUTH_FAILED'))
  await render()
  await submitSignIn('synthetic long password')
  expect(container.textContent).toContain('Sign-in failed.')
  const epoch = profile.captureProfileEpoch(), guestEpoch = profile.captureGuestWorkspaceEpoch()
  await act(async () => root.render(<p>Other screen</p>))
  expect(epoch.signal.aborted).toBe(false)
  expect(guestEpoch.signal.aborted).toBe(false)
  epoch.assertCurrent(); guestEpoch.assertCurrent()
})

it('abandoned hanging sign-in still aborts its owned epoch without an installed profile', async () => {
  profile.invalidateProfile()
  let finish!: () => void
  let epoch!: ReturnType<typeof profile.captureProfileEpoch>
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => {
    epoch = profile.captureProfileEpoch()
    await new Promise<void>(resolve => { finish = resolve })
    epoch.assertCurrent()
    return profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  })
  await render()
  await submitSignIn('synthetic long password')
  expect(profile.currentProfileToken()).toBeUndefined()
  await act(async () => root.render(<p>Other screen</p>))
  expect(epoch.signal.aborted).toBe(true)
  await act(async () => finish())
  expect(profile.currentProfileToken()).toBeUndefined()
})

it('opens automatically after sign-in without a second workspace action', async () => {
  vi.spyOn(management, 'readAccountView').mockResolvedValue({ username: 'synthetic', email: 'synthetic@example.org', revision: 1, recoveryRevision: 1, expiresAt: Date.now() + 10000, access: 'active' })
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32), { accountId: 'AAAAAAAAAAAAAAAAAAAAAA', username: 'synthetic', sessionId: 'session', deviceId: 'device', csrf: 'secret', authenticatedAt: 1 }))
  vi.spyOn(lifecycle, 'reconcilePendingRevocations').mockResolvedValue({ revocationPending: false })
  const open = vi.fn(async () => {})
  await act(async () => root.render(<AccountView onOpenWorkspace={open} onContinueLocal={async () => {}}/>))
  await submitSignIn('synthetic account password')
  expect(open).toHaveBeenCalledWith(profile.currentProfileToken())
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Open account workspace')).toBe(false)
})

it('blocks authentication before pending local saves can lose their profile epoch', async () => {
  const signIn = vi.spyOn(lifecycle, 'signInProfile')
  const epoch = profile.captureProfileEpoch()
  await act(async () => root.render(<AccountView beforeAuthentication={() => { throw new Error('WORKSPACE_PENDING_CHANGES') }} onOpenWorkspace={async () => {}} onContinueLocal={async () => {}}/>))
  await submitSignIn('synthetic account password')
  expect(signIn).not.toHaveBeenCalled()
  expect(() => epoch.assertCurrent()).not.toThrow()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Finish saving')
})

it('keeps recovery access acknowledgment visible until explicit continuation', async () => {
  vi.spyOn(management, 'readAccountView').mockResolvedValue({ username: 'synthetic', email: 'synthetic@example.org', revision: 1, recoveryRevision: 1, expiresAt: Date.now() + 10000, access: 'active' })
  vi.spyOn(lifecycle, 'recoverProfile').mockImplementation(async () => profile.installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32), { accountId: 'AAAAAAAAAAAAAAAAAAAAAA', username: 'synthetic', sessionId: 'session', deviceId: 'device', csrf: 'secret', authenticatedAt: 1 }))
  vi.spyOn(lifecycle, 'reconcilePendingRevocations').mockResolvedValue({ revocationPending: false })
  const open = vi.fn(async () => {})
  await act(async () => root.render(<AccountView onOpenWorkspace={open} onContinueLocal={async () => {}}/>))
  const email = container.querySelector<HTMLInputElement>('input[aria-label="Recovery email"]')!
  email.value = 'synthetic@example.org'; container.querySelector<HTMLInputElement>('input[name="code"]')!.value = 'synthetic code'
  await act(async () => email.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(open).not.toHaveBeenCalled()
  expect(container.querySelector('[aria-label="Security acknowledgment"]')).not.toBeNull()
  await click('I have saved my security information. Continue')
  expect(open).toHaveBeenCalledOnce()
})
