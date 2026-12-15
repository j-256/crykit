import { useQueuedTileUpdates } from './useQueuedTileUpdates'
import 'fake-indexeddb/auto'
import App from '../App'
import { GuestCoordinatorDatabase } from '../workspace/guest-coordinator'
import { createGuestLocalStore } from '../workspace/guest-local-store'
import { prepareLocalWorkspace } from '../workspace/local-root'
import { createPersonalDefinition } from '../domain'
import { createTestLocalData } from '../domain/test-helpers'
import { act, StrictMode, useState, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { captureProfileEpoch, currentProfileToken, installProfile, invalidateProfile, type ProfileToken } from '../account/profile'
import { observeAccountForeground, waitForAccountForeground } from '../account/background-work'
import { WorkspaceProvider } from './WorkspaceProvider'
import { useWorkspace } from './workspace-context'
import { ModInspectorView } from './ModInspectorView'
import { releaseEditorAutosaveForeground, updateEditorAutosaveForeground } from './editor-session'
import { ownedFileReceipt, reconcileOwnedFileOutcome, resolveOwnedFileReceipt, verifyOwnedFileReceipt, reconcilableFileOutcome, registerOwnedFileCommitter, type OwnedFileOutcome } from '../workspace/owned-file-command'
import { AccountView } from './account/AccountView'
import { NAVIGATION_EVENT } from './navigation/history'
import { formatAppRoute, routeForDestination } from './navigation'
import { BuildInputProvider, useBuildInput, useBuildInputState } from './build-input-session'
import * as account from '../workspace/account-repository'
import * as lifecycle from '../account/lifecycle'
import * as selection from '../workspace/device-selection'
import * as device from '../account/device-store'
import { markWorkspaceAccess } from '../workspace/profile-selection'
import { createGuestRepository } from '../workspace/guest-repository'
import * as guest from '../workspace/guest-repository'
import '../workspace/guest-managed-monitor.test-helpers'
import { GUEST_ACTIVATED_EVENT } from '../workspace/guest-workspace'
import { CryKitDatabase, setDatabaseForTests } from '../persistence/database'
import * as guestStartup from '../workspace/guest-managed-startup'

const { FixtureTextEncoder } = vi.hoisted(() => {
  // jsdom supplies Node's encoder, which returns foreign arrays rejected by the actual crypto wrapper
  class FixtureTextEncoder extends TextEncoder {
    override encode(value?: string): Uint8Array<ArrayBuffer> { return new Uint8Array(super.encode(value)) }
  }
  vi.stubGlobal('TextEncoder', FixtureTextEncoder)
  return { FixtureTextEncoder }
})

vi.mock('./account/useAccountServiceStatus', () => ({ useAccountServiceStatus: () => ({ state: 'ready', accountsAvailable: true, signupAvailable: true, retry: () => {} }) }))
// Ownership fixtures keep their closed synthetic planner; catalog admission is covered by native browser journeys
vi.mock('../catalog/bundled', async importOriginal => ({ ...await importOriginal<typeof import('../catalog/bundled')>(), BUNDLED_CATALOGS: [] }))

vi.mock('../workspace/device-selection', () => ({ readDeviceSelection: vi.fn(async () => undefined), writeDeviceSelection: vi.fn(async () => {}) }))
vi.mock('../account/device-store', () => ({ listCachedProfiles: vi.fn(async () => []) }))
let root: Root
let container: HTMLDivElement
let db: CryKitDatabase
let token: ProfileToken
let open: (token: ProfileToken) => Promise<void>
let selectedSyncState: ReturnType<typeof useWorkspace>['syncState']
let selectedRepository: ReturnType<typeof createGuestRepository>
let reopenGuest: () => Promise<void>
let reopenAccount: () => Promise<void>

it('opens a fresh account entry without preparing guest data, then explicitly continues locally', async () => {
  const previous = window.location.hash
  const prepare = vi.spyOn(guestStartup, 'prepareGuestStartup')
  window.history.replaceState(null, '', '#/settings/account')
  invalidateProfile()
  try {
    await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
    expect(container.querySelector('input[type="email"]')).not.toBeNull()
    expect(container.textContent).not.toContain('guest:clean')
    expect(prepare).not.toHaveBeenCalled()
    const button = [...container.querySelectorAll('button')].find(value => value.textContent === 'Continue using this device')!
    await act(async () => button.click())
    expect(container.textContent).toContain('guest:clean')
    await selectedRepository.load()
    expect(prepare).toHaveBeenCalled()
  } finally { window.history.replaceState(null, '', previous || '#/builds') }
})

function Probe() {
  const workspace = useWorkspace()
  open = workspace.openAccount
  selectedRepository = workspace.repository
  reopenGuest = workspace.reopenGuest
  reopenAccount = workspace.reopenAccount
  selectedSyncState = workspace.syncState
  const [draft, setDraft] = useState('clean')
  const currentDraft = useRef(draft); currentDraft.current = draft
  useLayoutEffect(() => workspace.registerDraftPresence(() => currentDraft.current !== 'clean'), [workspace.registerDraftPresence])
  return <>{workspace.notices}<button onClick={() => setDraft('private draft')}>{workspace.repository.kind}:{draft}</button></>
}

it('reports a failed selection check without inventing a successor or an open draft', async () => {
  const read = vi.spyOn(guest, 'guestRepositorySelection').mockRejectedValue(new Error('Synthetic selection read failure'))
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  await vi.waitFor(() => expect(container.textContent).toContain('Could not check for a newer workspace'))
  expect(container.textContent).not.toContain('Your open draft')
  expect(container.textContent).not.toContain('A newer local workspace is ready')
  expect(container.textContent).toContain('Synthetic selection read failure')
  read.mockRestore()
  const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry workspace check')!
  await act(async () => retry.click())
  await vi.waitFor(() => expect(container.textContent).not.toContain('Could not check for a newer workspace'))
  expect(container.textContent).toContain('guest:clean')
})
beforeEach(async () => {
  vi.stubGlobal('TextEncoder', FixtureTextEncoder)
  await sameRealmIndexedDb(false)
  vi.mocked(selection.readDeviceSelection).mockResolvedValue(undefined)
  vi.mocked(device.listCachedProfiles).mockResolvedValue([])
  sessionStorage.clear()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  db = new CryKitDatabase(`provider-${crypto.randomUUID()}`); setDatabaseForTests(db)
  // Provider ownership tests need a real closed planner, not unrelated first-run starter Build archives
  const localData = { ...createTestLocalData(), revision: 0, changes: [] }
  const coordinator = new GuestCoordinatorDatabase(`${db.name}-coordinator`)
  try {
    const store = createGuestLocalStore(coordinator, () => {})
    const state = { planner: { localData, lineage: { rootLocalDataId: localData.id }, catalogs: [], sources: [], evidence: [], history: [] }, editorDocuments: [], saveDocuments: [], assets: [], conflicts: [], retainedContent: [], blobs: [], libraryDefaults: { version: 1 as const, layers: [] } }
    const prepared = await prepareLocalWorkspace(store.adapter, 'fixture', state, { check: () => {}, assertCurrent: async () => {} })
    await store.activate('fixture', prepared.head, undefined, () => {})
  } finally { coordinator.close() }
  token = installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); invalidateProfile(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setDatabaseForTests(undefined); await db.delete() })
it('remounts drafts on account activation and locks without opening guest data', async () => {
  const repository = { ...createGuestRepository(), kind: 'account' as const }
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue(repository)
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  await act(async () => container.querySelector('button')!.click())
  expect(container.textContent).toBe('guest:private draft')
  await act(async () => open(token))
  expect(container.textContent).toContain('account:clean')
  await act(async () => invalidateProfile())
  expect(container.textContent).toContain('Account workspace locked')
  expect(container.textContent).not.toContain('guest:')
})
it.each(['transition', 'pagehide'] as const)('a delayed old account opening cannot install after %s', async reason => {
  let resolve!: (value: Awaited<ReturnType<typeof account.openAccountRepository>>) => void
  vi.spyOn(account, 'openAccountRepository').mockReturnValue(new Promise(finish => { resolve = finish }))
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const pending = open(token)
  invalidateProfile(reason)
  resolve({ ...createGuestRepository(), kind: 'account' })
  await expect(pending).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
  expect(container.textContent).toBe('guest:clean')
})

async function accountNavigationFixture(strict: boolean) {
  invalidateProfile()
  window.history.replaceState(null, '', '#/builds')
  let selected!: ReturnType<typeof useWorkspace>
  let mounts = 0
  let input!: NonNullable<ReturnType<typeof useBuildInput>>
  function BuildDraft() {
    input = useBuildInput()!
    const [title, setTitle] = useBuildInputState('title', 'Fresh guest Build')
    return <><input aria-label="Reopened Build title" readOnly value={title}/><button onClick={() => setTitle('Editable after authentication')}>Edit reopened Build</button></>
  }
  function Navigation() {
    selected = useWorkspace()
    const [account, setAccount] = useState(false)
    useLayoutEffect(() => { mounts++ }, [])
    const navigate = () => {
      window.history.replaceState(null, '', account ? '#/builds' : '#/settings/account')
      // Notify before React unmounts Account, as the real navigation controller does
      window.dispatchEvent(new Event(NAVIGATION_EVENT))
      flushSync(() => setAccount(!account))
    }
    return <><button onClick={navigate}>{account ? 'Leave Account' : 'Enter Account'}</button>{account ? <AccountView onOpenWorkspace={selected.openAccount} onContinueLocal={selected.continueLocal}/> : <BuildInputProvider scope="auth-return-test"><BuildDraft/></BuildInputProvider>}</>
  }
  const content = <WorkspaceProvider><Navigation/></WorkspaceProvider>
  await act(async () => root.render(strict ? <StrictMode>{content}</StrictMode> : content))
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(value => value.textContent === label)!
    expect(button, label).toBeDefined()
    await act(async () => button.click())
  }
  await click('Enter Account')
  return { selected: () => selected, mounts: () => mounts, input: () => input, click }
}
async function submitAccountSignIn() {
  const form = [...container.querySelectorAll('button')].find(button => button.textContent === 'Sign in')!.form!
  form.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'synthetic@example.org'
  form.querySelector<HTMLInputElement>('input[name="password"]')!.value = 'synthetic long password'
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}

it('keeps account startup navigable and opens the selected destination only after admission', async () => {
  const { AccountDatabase } = await import('../persistence/account-database')
  const { seedManagedWorkspace } = await import('../persistence/managed-sync.test-helpers')
  const { writeSyncState } = await import('../account/sync/outbox')
  const { SIGNIN_DECISION_KEY } = await import('../workspace/signin-reconciliation')
  const { accountLocalId } = await import('../workspace/account-cache')
  const { progress } = await import('../workspace/signin-merge.test-helpers')
  const accountId = accountLocalId(), database = new AccountDatabase(accountId)
  let finishInspection!: (value: undefined) => void
  const inspection = new Promise<undefined>(resolve => { finishInspection = resolve })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(guest, 'captureExistingGuestWorkspaceForSignin').mockReturnValue(inspection)
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => {
    token = installProfile(accountId, new Uint8Array(32))
    await seedManagedWorkspace(database, token, progress('Synthetic account Progress'))
    const head = (await database.profileMeta.get('active'))!
    await writeSyncState(database, token, SIGNIN_DECISION_KEY, { version: 1, kind: 'signin-decision', accountId, source: null, action: 'account', operationId: accountLocalId(), status: 'complete' }, undefined, [head.head])
    return token
  })
  invalidateProfile()
  window.history.replaceState(null, '', '#/settings/account')
  try {
    await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
    await submitAccountSignIn()
    await vi.waitFor(async () => { await act(async () => {}); expect(container.querySelector('[role="progressbar"]')).not.toBeNull() })
    const navigation = container.querySelector('nav[aria-label="Primary navigation"]')
    expect(navigation).not.toBeNull()
    const progressButton = navigation!.querySelector<HTMLButtonElement>('button[title="Progress"]')!
    const retryLocation = window.location.href
    await act(async () => progressButton.click())
    expect(progressButton.getAttribute('aria-expanded')).toBe('true')
    const seals = navigation!.querySelector<HTMLAnchorElement>('#sidebar-progress-pages a')!
    await act(async () => seals.click())
    expect(seals.getAttribute('aria-current')).toBe('page')
    expect(window.location.href).toBe(retryLocation)
    expect(container.textContent).not.toContain('guest:clean')
    expect(container.textContent).not.toContain('account:clean')
    expect(container.textContent).not.toContain('0 Builds')
    expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Cancel and return to workspace')).toBe(true)
    await act(async () => finishInspection(undefined))
    await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('account:clean') })
    expect(window.location.hash).toBe(formatAppRoute(routeForDestination('progress')))
  } finally {
    finishInspection(undefined)
    await act(async () => root.unmount())
    root = createRoot(container)
    await database.delete()
    window.history.replaceState(null, '', '#/builds')
  }
})

it.each([false, true])('abandoned authentication reopens a fenced guest only after leaving Account with StrictMode=%s', async strict => {
  let finish!: () => void
  let epoch!: ReturnType<typeof captureProfileEpoch>
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => {
    epoch = captureProfileEpoch()
    await new Promise<void>(resolve => { finish = resolve })
    epoch.assertCurrent()
    return installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  })
  const view = await accountNavigationFixture(strict), old = view.selected()
  await observe(() => old.repository.load())
  await submitAccountSignIn()
  await view.click('Leave Account')
  expect(epoch.signal.aborted).toBe(true)
  expect(view.selected().isCurrent()).toBe(true)
  expect(view.selected().repository).not.toBe(old.repository)
  expect(() => view.input().controller.assertView(view.input().view)).not.toThrow()
  await view.click('Edit reopened Build')
  expect(container.querySelector<HTMLInputElement>('[aria-label="Reopened Build title"]')!.value).toBe('Editable after authentication')
  await observe(() => view.selected().repository.load())
  await expect(old.repository.load()).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
  await act(async () => finish())
  expect(currentProfileToken()).toBeUndefined()
})
it.each([false, true])('failed activation remains mounted until leaving Account and reopens the latest guest epoch with StrictMode=%s', async strict => {
  vi.spyOn(lifecycle, 'signInProfile').mockImplementation(async () => { invalidateProfile(); invalidateProfile(); throw new Error('AUTH_FAILED') })
  const view = await accountNavigationFixture(strict), old = view.selected(), mounts = view.mounts()
  await observe(() => old.repository.load())
  await submitAccountSignIn()
  expect(container.textContent).toContain('Sign-in failed.')
  expect(view.mounts()).toBe(mounts)
  expect(view.selected().repository).toBe(old.repository)
  expect(old.isCurrent()).toBe(false)
  await view.click('Leave Account')
  expect(view.selected().isCurrent()).toBe(true)
  await observe(() => view.selected().repository.load())
  await expect(old.repository.load()).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
})
it.each([false, true])('failed local unlock reopens a fresh guest after leaving Account with StrictMode=%s', async strict => {
  vi.mocked(selection.readDeviceSelection).mockResolvedValue({ key: 'selected', version: 1, kind: 'guest' })
  vi.mocked(device.listCachedProfiles).mockResolvedValue([{ accountId: token.accountId, remembered: true, passwordAvailable: false, revocationPending: false }])
  vi.spyOn(lifecycle, 'unlockRememberedProfile').mockImplementation(async () => { invalidateProfile(); throw new Error('AUTH_FAILED') })
  const view = await accountNavigationFixture(strict), old = view.selected(), mounts = view.mounts()
  await observe(() => old.repository.load())
  await view.click('Unlock remembered account')
  expect(container.textContent).toContain('Sign-in failed.')
  expect(view.mounts()).toBe(mounts)
  expect(view.selected().repository).toBe(old.repository)
  await view.click('Leave Account')
  expect(view.selected().isCurrent()).toBe(true)
  expect(() => view.input().controller.assertView(view.input().view)).not.toThrow()
  await view.click('Edit reopened Build')
  expect(container.querySelector<HTMLInputElement>('[aria-label="Reopened Build title"]')!.value).toBe('Editable after authentication')
  await observe(() => view.selected().repository.load())
  await expect(old.repository.load()).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
})
it.each(['repository', 'selection'] as const)('failed account %s opening also reopens the guest after leaving Account', async phase => {
  if (phase === 'repository') vi.spyOn(account, 'openAccountRepository').mockRejectedValue(new Error('Synthetic opening failure'))
  else {
    vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
    vi.mocked(selection.writeDeviceSelection).mockRejectedValueOnce(new Error('Synthetic opening failure'))
  }
  const view = await accountNavigationFixture(false), old = view.selected()
  const nextToken = installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  await act(async () => { await expect(old.openAccount(nextToken)).rejects.toThrow('Synthetic opening failure') })
  await view.click('Leave Account')
  expect(view.selected().isCurrent()).toBe(true)
  expect(view.selected().repository).not.toBe(old.repository)
  expect(old.isCurrent()).toBe(false)
  await observe(() => view.selected().repository.load())
})
it('a delayed account selection transaction rejects after deferred guest reopening even while its profile stays active', async () => {
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
  const view = await accountNavigationFixture(false)
  await act(async () => invalidateProfile())
  const nextToken = installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32))
  let guard!: () => void
  let finish!: () => void
  vi.mocked(selection.writeDeviceSelection).mockImplementationOnce(async (_next, assertCurrent) => {
    guard = assertCurrent!
    await new Promise<void>(resolve => { finish = resolve })
    guard()
  })
  let pending!: Promise<unknown>
  await act(async () => { pending = view.selected().openAccount(nextToken).catch(error => error) })
  expect(guard).toBeDefined()
  await view.click('Leave Account')
  const successor = view.selected()
  expect(successor.repository.kind).toBe('guest')
  expect(successor.isCurrent()).toBe(true)
  expect(currentProfileToken()).toBe(nextToken)
  let guardError: unknown
  try { guard() } catch (error) { guardError = error }
  let openingError: unknown
  await act(async () => { finish(); openingError = await pending })
  expect(guardError).toMatchObject({ code: 'PROFILE_CHANGED' })
  expect(openingError).toMatchObject({ code: 'PROFILE_CHANGED' })
  expect(view.selected().repository).toBe(successor.repository)
  expect(view.selected().isCurrent()).toBe(true)
})
it.each(['account', 'guest'] as const)('deferred guest reopening preserves an explicit %s successor', async kind => {
  const opened = { ...createGuestRepository(), kind: 'account' as const }
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue(opened)
  const view = await accountNavigationFixture(false), old = view.selected(), mounts = view.mounts()
  await act(async () => invalidateProfile())
  expect(view.mounts()).toBe(mounts)
  expect(view.selected().repository).toBe(old.repository)
  await act(async () => {
    if (kind === 'account') await view.selected().openAccount(installProfile('AAAAAAAAAAAAAAAAAAAAAA', new Uint8Array(32)))
    else await view.selected().continueLocal()
  })
  const successor = view.selected()
  await act(async () => window.dispatchEvent(new Event(NAVIGATION_EVENT)))
  expect(view.selected().repository).toBe(successor.repository)
  expect(view.selected().isCurrent()).toBe(true)
  expect(view.selected().repository.kind).toBe(kind)
})

it.each(['password-only', 'missing-envelope', 'bad-envelope', 'locked-tab', 'invalid-selection', 'missing-selection'])('startup keeps %s account access closed without guest fallback', async mode => {
  markWorkspaceAccess(mode === 'locked-tab' ? 'account-locked' : 'account-open')
  vi.mocked(selection.readDeviceSelection).mockResolvedValue(mode === 'missing-selection' ? undefined : { key: 'selected', version: 1, kind: 'account', accountId: token.accountId })
  if (mode === 'invalid-selection') vi.mocked(selection.readDeviceSelection).mockRejectedValue(new Error('invalid'))
  vi.mocked(device.listCachedProfiles).mockResolvedValue(mode === 'missing-envelope' ? [] : [{ accountId: token.accountId, remembered: mode !== 'password-only', passwordAvailable: true, revocationPending: false }])
  const unlock = vi.spyOn(lifecycle, 'unlockRememberedProfile').mockRejectedValue(new Error('invalid envelope'))
  invalidateProfile()
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  expect(container.textContent).toContain('Account workspace locked')
  expect(container.textContent).not.toContain('guest:')
  if (mode === 'locked-tab') expect(unlock).not.toHaveBeenCalled()
})
it('remembered startup opens exactly the selected account through verified lifecycle access', async () => {
  const selectedId = token.accountId
  invalidateProfile()
  vi.mocked(selection.readDeviceSelection).mockResolvedValue({ key: 'selected', version: 1, kind: 'account', accountId: selectedId })
  vi.mocked(device.listCachedProfiles).mockResolvedValue([{ accountId: selectedId, remembered: true, passwordAvailable: true, revocationPending: false }, { accountId: 'YmJiYmJiYmJiYmJiYmJiYg', remembered: true, passwordAvailable: true, revocationPending: false }])
  const unlock = vi.spyOn(lifecycle, 'unlockRememberedProfile').mockImplementation(async accountId => installProfile(accountId, new Uint8Array(32)))
  const repository = { ...createGuestRepository(), kind: 'account' as const }
  const opened = vi.spyOn(account, 'openAccountRepository').mockResolvedValue(repository)
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  await vi.waitFor(async () => { await act(async () => {}); expect(container.querySelector('button')?.textContent).toBe('account:clean') })
  expect(unlock).toHaveBeenCalledWith(selectedId)
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ accountId: selectedId }))
  expect(container.querySelector('button')!.textContent).toBe('account:clean')
  expect(selectedSyncState).toBe('signin-required')
})
it('explicit local continuation from a locked account records guest selection', async () => {
  markWorkspaceAccess('account-locked')
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const button = [...container.querySelectorAll('button')].find(value => value.textContent === 'Continue using this device')!
  await act(async () => button.click())
  expect(container.textContent).toBe('guest:clean')
  expect(selection.writeDeviceSelection).toHaveBeenCalledWith({ key: 'selected', version: 1, kind: 'guest' }, expect.any(Function))
})
it('explicit local continuation creates a fresh guest export lifetime without reviving the old guest', async () => {
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const old = selectedRepository
  const initial = (await observe(() => old.load())).localData
  await act(async () => open(token))
  await act(async () => invalidateProfile())
  const button = [...container.querySelectorAll('button')].find(value => value.textContent === 'Continue using this device')!
  await act(async () => button.click())
  const fresh = selectedRepository
  expect(fresh).not.toBe(old)
  const bytes = await observe(() => fresh.exportPlannerBackup())
  const preview = await observe(() => fresh.previewImport(bytes, 'local-workspace.zip'))
  expect(preview.proposed.localData).toEqual(initial)
  const draft = createPersonalDefinition(initial, { name: 'Unsaved local continuation', kind: 'item' })
  const draftBytes = await observe(() => fresh.exportPlannerBackup(draft))
  const draftPreview = await observe(() => fresh.previewImport(draftBytes, 'local-draft.zip'))
  const exported = draftPreview.proposed.localData
  // Native recovery export appends its own inert checkpoint without saving the draft
  expect(exported).toEqual({ ...draft, updatedAt: exported.updatedAt, changes: exported.changes })
  expect(exported.changes).toEqual([...initial.changes, { id: expect.stringMatching(/^change:/), command: 'recovery-draft-export', previousRevision: initial.revision, nextRevision: initial.revision + 1, recordedAt: exported.updatedAt, changedPaths: ['$'] }])
  expect(draftPreview.proposed.history.at(-1)).toMatchObject({ command: 'recovery-draft-export', before: initial, after: exported })
  expect((await observe(() => fresh.load())).localData).toEqual(initial)
  await expect(old.exportPlannerBackup(draft)).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
  await act(async () => invalidateProfile())
  await expect(fresh.exportPlannerBackup(draft)).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
})

it.each([false, true])('guest Build input survives pagehide/pageshow with StrictMode=%s', async strict => {
  invalidateProfile()
  let selected!: ReturnType<typeof useWorkspace>
  let input!: NonNullable<ReturnType<typeof useBuildInput>>
  function Draft() {
    selected = useWorkspace()
    input = useBuildInput()!
    const [title, setTitle] = useBuildInputState('title', 'Initial guest title')
    return <><input aria-label="Guest Build title" readOnly value={title}/><button onClick={() => { setTitle(current => current === 'Initial guest title' ? 'Retained guest title' : 'Edited after return'); input.controller.dirty(input.view, true) }}>Edit guest draft</button></>
  }
  const content = <WorkspaceProvider><BuildInputProvider scope="guest-lifecycle-test"><Draft/></BuildInputProvider></WorkspaceProvider>
  await act(async () => root.render(strict ? <StrictMode>{content}</StrictMode> : content))
  await act(async () => container.querySelector('button')!.click())
  const original = selected, view = input.view
  const before = await observe(() => selected.repository.load())
  // Exercise lifecycle's exact transition without closing Dexie's process-wide jsdom transport
  await act(async () => invalidateProfile('pagehide'))
  await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  expect(selected.isCurrent()).toBe(true)
  expect(input.view).toBe(view)
  expect(input.controller.recoveryInput(view).title).toBe('Retained guest title')
  expect(input.controller.snapshot().dirty).toBe(true)
  expect(container.querySelector('input')!.value).toBe('Retained guest title')
  expect(container.textContent).not.toContain('Build input needs recovery')
  expect((await observe(() => selected.repository.load())).localData).toEqual(before.localData)
  expect(selected.repository).toBe(original.repository)
  await act(async () => container.querySelector('button')!.click())
  expect(container.querySelector('input')!.value).toBe('Edited after return')
  expect(input.controller.recoveryInput(view).title).toBe('Edited after return')
})

it('pagehide clears access without converting remembered reopening into an explicit lock', async () => {
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  await act(async () => open(token))
  expect(sessionStorage.getItem('crykit-workspace-access-v1')).toBe('account-open')
  await act(async () => { invalidateProfile('pagehide') })
  await act(async () => window.dispatchEvent(new Event('pageshow')))
  expect(container.textContent).toContain('Account workspace locked')
  expect(sessionStorage.getItem('crykit-workspace-access-v1')).toBe('account-open')
})

it('missing device selection with cached accounts presents access choices in a new tab', async () => {
  invalidateProfile()
  vi.mocked(device.listCachedProfiles).mockResolvedValue([{ accountId: token.accountId, remembered: true, passwordAvailable: true, revocationPending: false }])
  const unlock = vi.spyOn(lifecycle, 'unlockRememberedProfile')
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  expect(container.textContent).toContain('Account workspace locked')
  expect(container.textContent).not.toContain('guest:')
  expect(unlock).not.toHaveBeenCalled()
})

it('opens a successor guest repository only after rereading the actual active pointer', async () => {
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const original = selectedRepository
  const state = await observe(() => original.readWorkspace())
  await act(async () => { await original.commitWorkspace(state, state.planner.localData.revision) })
  await vi.waitFor(async () => { await act(async () => {}); expect(selectedRepository).not.toBe(original) })
  expect(container.textContent).toBe('guest:clean')
  await expect(original.save(state.planner.localData, state.planner.localData.revision)).rejects.toThrow('retired')
})
it('awaits one pointer-confirmed guest handoff before a bulk caller can resume editing', async () => {
  const stopHint = (event: Event) => event.stopImmediatePropagation()
  window.addEventListener(GUEST_ACTIVATED_EVENT, stopHint, { once: true })
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const original = selectedRepository
  const state = await observe(() => original.readWorkspace())
  const readSelection = guest.guestRepositorySelection
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let waiting = false
  const selections = vi.spyOn(guest, 'guestRepositorySelection').mockImplementation(async repository => {
    const selected = await readSelection(repository)
    if (repository !== original) { waiting = true; await gate }
    return selected
  })
  const committed = await observe(() => original.commitWorkspace(state, state.planner.localData.revision))
  let settled = false
  const pending = reopenGuest().then(() => { settled = true })
  await vi.waitFor(() => expect(waiting).toBe(true))
  window.dispatchEvent(new Event(GUEST_ACTIVATED_EVENT))
  const repeated = reopenGuest()
  expect(settled).toBe(false)
  expect(selectedRepository).toBe(original)
  await act(async () => { release(); await Promise.all([pending, repeated]) })
  expect(settled).toBe(true)
  expect(selectedRepository).not.toBe(original)
  // The successor's subscription rereads its pointer without opening another repository
  expect(new Set(selections.mock.calls.filter(([repository]) => repository !== original).map(([repository]) => repository))).toEqual(new Set([selectedRepository]))
  expect((await observe(() => selectedRepository.load())).localData).toEqual(committed.localData)
  expect(committed.localData.revision).toBe(state.planner.localData.revision + 1)
  await expect(original.save(state.planner.localData, state.planner.localData.revision)).rejects.toThrow('retired')
}, 30_000)
it('late actual guest activation cannot replace an account-selected workspace or its draft', async () => {
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const original = selectedRepository, state = await observe(() => original.readWorkspace())
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
  await act(async () => {
    const pending = original.commitWorkspace(state, state.planner.localData.revision)
    await open(token)
    await pending
  })
  await act(async () => container.querySelector('button')!.click())
  expect(container.querySelector('button')!.textContent).toBe('account:private draft')
})

it('retains a dirty captured guest form when an activation hint arrives and permits readonly draft export', async () => {
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  const original = selectedRepository, state = await observe(() => original.readWorkspace())
  await act(async () => container.querySelector('button')!.click())
  await act(async () => { await original.commitWorkspace(state, state.planner.localData.revision) })
  await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('A newer local workspace is ready') })
  expect(selectedRepository).toBe(original)
  expect(container.textContent).toContain('guest:private draft')
  expect(container.textContent).not.toContain('Could not check for a newer workspace')
  await act(async () => { await expect(reopenGuest()).rejects.toThrow('Finish or recover open drafts') })
  await expect(original.save(state.planner.localData, state.planner.localData.revision)).rejects.toThrow('retired')
  const backup = await observe(() => original.exportPlannerBackup(state.planner.localData))
  expect(backup.length).toBeGreaterThan(0)
})

it('keeps every independent draft registration active when another registration is replaced', async () => {
  let selected!: ReturnType<typeof useWorkspace>
  function Owners() { selected = useWorkspace(); return <span>owners</span> }
  await act(async () => root.render(<WorkspaceProvider><Owners/></WorkspaceProvider>))
  const first = selected.registerDraftPresence(() => true)
  const second = selected.registerDraftPresence(() => false)
  const view = selected.editorSession.controller.attach()
  expect(() => selected.beginEditorCommand(view, 'import')).toThrow(/another open draft/)
  second()
  expect(() => selected.beginEditorCommand(view, 'import')).toThrow(/another open draft/)
  first()
  expect(selected.beginEditorCommand(view, 'import').command.operation).toBe('import')
})

async function observe<T>(read: () => Promise<T>): Promise<T> {
  let value!: T
  await act(async () => { value = await read() })
  return value
}

// Observe the actual selected-head transaction, independently of optional window hints
function afterNextGuestPublication(callback: () => void): void {
  const coordinatorName = `${db.name}-coordinator`
  const put = IDBObjectStore.prototype.put
  const watch = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
    if (this.name === 'active' && this.transaction.db.name === coordinatorName && args[0]?.manifest?.version === 3) {
      watch.mockRestore()
      this.transaction.addEventListener('complete', callback, { once: true })
    }
    return put.apply(this, args)
  })
}

async function sameRealmIndexedDb(mockHash = true) {
  const nativeClone = globalThis.structuredClone
  const rehome = (value: unknown): unknown => {
    if (ArrayBuffer.isView(value)) return new Uint8Array(Array.from(value as Uint8Array))
    if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') return new Uint8Array(Array.from(new Uint8Array(value as ArrayBuffer))).buffer
    if (Array.isArray(value)) return value.map(rehome)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, rehome(child)]))
    return value
  }
  // fake-indexeddb uses Node's clone, while this DOM fixture's codecs correctly require same-realm values
  vi.stubGlobal('structuredClone', (value: unknown) => rehome(nativeClone(value)))
  if (mockHash) {
    const { createHash } = await import('node:crypto')
    const blobs = await import('../workspace/blobs')
    // Retain the accepted owner-fixture's exact SHA implementation; browser coverage uses real libsodium
    vi.spyOn(blobs, 'hashBlob').mockImplementation(async source => createHash('sha256').update(await blobs.readBlob(source, source.byteLength)).digest('hex'))
  }
}

it('preserves a pointer-gap descendant through owned remount and fences old callbacks and hydration', async () => {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  const { readEditorContent } = await import('../workspace/editor-document')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  let hydrated = false
  function EditorOwner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    const captured = view
    useLayoutEffect(() => selected.registerDraftPresence(owner => session.controller.snapshot().dirty && owner !== session.controller.owner), [selected.registerDraftPresence])
    useLayoutEffect(() => {
      if (session.hydration) { session.controller.editText(captured, '{"during-hydration":'); void selected.confirmEditorHydration(captured).then(() => { hydrated = true }) }
      return () => { /* The provider transfers the incarnation before retiring this subtree */ }
    }, [])
    return <span>{session.controller.snapshot().input?.text ?? 'empty'}</span>
  }
  await act(async () => root.render(<WorkspaceProvider><EditorOwner/></WorkspaceProvider>))
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  const editor = () => createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) })
  await act(async () => { await editor().importFile({ filename: 'owned.json', text: '{}', referenceId: 'native' }) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  expect(hydrated).toBe(true)
  const old = selected, oldView = view
  selected.editorSession.controller.editText(view, '{"captured-V":')
  const snapshot = selected.editorSession.controller.snapshot()
  let gapApplied = false
  afterNextGuestPublication(() => { gapApplied = true; selected.editorSession.controller.editText(oldView, '{"pointer-gap":') })
  await act(async () => { await editor().saveUnfinished(snapshot.documentId!, snapshot.input!, snapshot.revision!) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  expect(gapApplied).toBe(true)
  expect(selected.editorSession.controller.snapshot().input?.text).toBe('{"during-hydration":')
  expect(selected.editorSession.controller.snapshot().dirty).toBe(true)
  expect(() => old.beginEditorCommand(oldView, 'saveUnfinished')).toThrow()
  await expect(old.confirmEditorHydration(oldView)).rejects.toThrow()
  const state = await observe(() => selected.repository.readWorkspace()), file = state.editorDocuments[0]
  expect((await readEditorContent(state, file)).unfinishedText).toBe('{"captured-V":')
})

it('reports durable V with recovery when an unrelated owner appears after publication and retries the same receipt', async () => {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  let otherDirty = false
  function Owner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    const captured = view
    useLayoutEffect(() => selected.registerDraftPresence(owner => otherDirty || session.controller.snapshot().dirty && owner !== session.controller.owner), [selected.registerDraftPresence])
    useLayoutEffect(() => { if (session.hydration) void selected.confirmEditorHydration(captured) }, [])
    return <span>owner</span>
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  const editor = () => createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) })
  await act(async () => { await editor().importFile({ filename: 'owned.json', text: '{}', referenceId: 'native' }) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  selected.editorSession.controller.editText(view, '{"durable-V":')
  const snapshot = selected.editorSession.controller.snapshot(), originalView = view
  afterNextGuestPublication(() => {
    selected.editorSession.controller.editText(view, '{"latest-V+1":')
    otherDirty = true
  })
  await act(async () => { await expect(editor().saveUnfinished(snapshot.documentId!, snapshot.input!, snapshot.revision!)).rejects.toThrow('captured draft was saved') })
  expect(selected.editorSession.phase).toBe('recovery')
  expect(selected.editorSession.controller.snapshot().input?.text).toBe('{"latest-V+1":')
  expect(() => selected.beginEditorCommand(view, 'saveUnfinished')).toThrow()
  const actual = createEditorRepository(createGuestRepository(db))
  expect((await observe(() => actual.read(snapshot.documentId!)))!.content.unfinishedText).toBe('{"durable-V":')
  otherDirty = false
  await act(async () => { await selected.retryEditorCommand(originalView) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  expect(selected.editorSession.controller.snapshot().input?.text).toBe('{"latest-V+1":')
  expect(selected.editorSession.controller.snapshot().dirty).toBe(true)
  expect(selected.fileCommandPending()).toBe(false)
  expect((await observe(() => actual.read(snapshot.documentId!)))!.file.revision).toBe(snapshot.revision! + 1)
})

it('profile selection clears file ownership and a retired completion cannot replace successor recovery state', async () => {
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() { selected = useWorkspace(); return <span>owner</span> }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  const old = selected, oldView = old.editorSession.controller.attach()
  old.editorSession.transferView = oldView
  const ticket = old.beginEditorCommand(oldView, 'import')
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
  await act(async () => selected.openAccount(token))
  expect(selected.fileCommandPending()).toBe(false)
  expect(selected.editorSession.transferView).toBeUndefined()
  expect(selected.editorSession.phase).toBe('idle')
  const successorView = selected.editorSession.controller.attach()
  selected.beginEditorCommand(successorView, 'import')
  await expect(old.completeEditorCommand({ status: 'not-saved', error: new Error('old failure') }, ticket)).rejects.toThrow(/retired/)
  expect(selected.fileCommandPending()).toBe(true)
  expect(selected.editorSession.phase).toBe('staging')
  expect(selected.editorSession.recovery).toBeUndefined()
})

async function mountedEditorFileGate() {
  let selected!: ReturnType<typeof useWorkspace>
  function Owner({ editor }: { editor: boolean }) {
    selected = useWorkspace()
    return editor ? <ModInspectorView/> : null
  }
  const showEditor = (editor: boolean) => act(async () => root.render(<WorkspaceProvider><Owner editor={editor}/></WorkspaceProvider>))
  await showEditor(true)
  const view = selected.editorSession.transferView!
  const old = selected, ticket = old.beginEditorCommand(view, 'import')
  await showEditor(false)
  expect(selected.isCurrent()).toBe(true)
  expect(selected.repository).toBe(old.repository)
  expect(selected.editorSession.transferView).toBeUndefined()
  expect(() => selected.editorSession.controller.assertView(view)).toThrow('retired')
  expect(selected.fileCommandPending()).toBe(true)
  return { selected: () => selected, old, ticket, showEditor }
}

it('drains the pending file gate when a definitely failed Editor command returns after actual unmount', async () => {
  const { old, ticket, selected } = await mountedEditorFileGate()
  const outcome: OwnedFileOutcome = { status: 'not-saved', error: new Error('Synthetic terminal Editor failure') }
  const reported = await old.completeEditorCommand(outcome, ticket).catch(error => error)
  expect(reported).toMatchObject({ message: expect.stringContaining('retired'), ticket, outcome })
  expect(selected().fileCommandPending()).toBe(false)
  expect(selected().editorSession.command).toBeUndefined()
  expect(selected().editorSession.phase).toBe('idle')
  const view = selected().saveSession.controller.attach()
  const next = selected().beginSaveCommand(view, 'saveImport')
  await expect(selected().completeSaveCommand({ status: 'not-saved' }, next)).rejects.toThrow()
  expect(selected().fileCommandPending()).toBe(false)
})

it.each(['Save', 'Build'] as const)('holds a newer %s gate through cold Editor readiness and an old definite failure', async tool => {
  await sameRealmIndexedDb()
  const { old, ticket, selected, showEditor } = await mountedEditorFileGate()
  const workspace = selected()
  let begin!: () => Promise<() => Promise<unknown>>
  if (tool === 'Save') {
    const view = workspace.saveSession.controller.attach()
    workspace.saveSession.transferView = view
    await workspace.confirmSaveHydration(view)
    begin = async () => {
      const newer = workspace.beginSaveCommand(view, 'saveImport')
      return () => workspace.completeSaveCommand({ status: 'not-saved' }, newer).catch(error => error)
    }
  } else {
    const { previewCrystalEdit } = await import('../interchange/crystal-edit')
    const view = workspace.buildInputSession.controller.attach()
    workspace.buildInputSession.view = view
    await workspace.confirmBuildHydration(view)
    const before = await workspace.repository.load()
    const preview = await previewCrystalEdit(new TextEncoder().encode('{"ID":"pending-build-gate","Title":"Pending Build gate","EditorVersion":34,"Items":[]}'), 'pending-build-gate.json')
    begin = async () => {
      let entered!: () => void, finish!: (outcome: OwnedFileOutcome) => void
      const started = new Promise<void>(resolve => { entered = resolve })
      const held = new Promise<OwnedFileOutcome>(resolve => { finish = resolve })
      registerOwnedFileCommitter(workspace.repository, async () => { entered(); return held })
      let importing!: Promise<unknown>
      await act(async () => { importing = workspace.importBuildSource(preview, { id: before.localData.id, revision: before.revision }).catch(error => error); await Promise.race([started, importing]) })
      expect(workspace.buildInputSession.phase).toBe('staging')
      return async () => { finish({ status: 'not-saved' }); await importing }
    }
  }

  const oldGateSurvivedReadiness = workspace.fileCommandPending()
  // In both implementations start the new tool after the old gate drains
  // Only an actual Editor reattachment has authority to retire the old pending Editor view
  if (oldGateSurvivedReadiness) { await showEditor(true); await showEditor(false) }
  const finish = await begin()
  expect(workspace.fileCommandPending()).toBe(true)
  const newSession = tool === 'Save' ? workspace.saveSession : workspace.buildInputSession
  try {
    await expect(old.completeEditorCommand({ status: 'not-saved' }, ticket)).rejects.toThrow('retired')
    expect(workspace.fileCommandPending()).toBe(true)
    await showEditor(true)
    expect(selected().editorSession.transferView).toBeDefined()
    expect(workspace.fileCommandPending()).toBe(true)
    expect(newSession.phase).toBe('staging')
    expect(oldGateSurvivedReadiness).toBe(true)
  } finally { await act(async () => { await finish() }) }
  expect(workspace.fileCommandPending()).toBe(false)
})

it.each(['saved', 'uncertain', 'not-saved'] as const)('fences a late %s Editor result after same-workspace reattachment', async status => {
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() { selected = useWorkspace(); return <span>owner</span> }
  const repository = { ...createGuestRepository(db), kind: 'account' as const }
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue(repository)
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  await act(async () => selected.openAccount(token))
  const captured = selected, session = captured.editorSession, { controller } = session
  const edges: boolean[] = []
  observeAccountForeground(token, pending => edges.push(pending))
  const oldView = controller.attach()
  session.transferView = oldView
  const oldTicket = captured.beginEditorCommand(oldView, 'import')
  const assertCurrent = async () => { expect(captured.isCurrent()).toBe(true) }
  const completion = { repository, state: await repository.readWorkspace(), assertCurrent }
  const oldReceipt = ownedFileReceipt(oldTicket.command, async () => completion, assertCurrent)
  const saved: OwnedFileOutcome = { status: 'saved', receipt: oldReceipt }
  const failure = new Error('Synthetic old Editor failure')
  const late = status === 'saved' ? saved : status === 'uncertain' ? reconcilableFileOutcome({ status, error: failure }, async () => saved) : { status, error: failure }

  controller.release(oldView)
  const view = controller.attach()
  session.transferView = view
  await captured.confirmEditorHydration(view)
  controller.open(view, 'successor', 1, { original: '{}', applied: '{}', reference: 'fixture' }, { text: '{}', editedPath: [], fieldState: null, validation: 'unchecked' })
  controller.editText(view, '{"successor":')
  updateEditorAutosaveForeground(session, view, token, true)
  const successor = captured.beginEditorCommand(view, 'saveUnfinished')
  let stop!: () => void
  const held = new Promise<never>((_resolve, reject) => { stop = () => reject(new Error('End synthetic successor verification')) })
  const successorOutcome: OwnedFileOutcome = { status: 'saved', receipt: ownedFileReceipt(successor.command, () => held) }
  const successorResult = captured.completeEditorCommand(successorOutcome, successor).catch(error => error)
  const recovery = session.recovery
  expect(session.phase).toBe('reconciling')
  try {
    const reported = await captured.completeEditorCommand(late, oldTicket).catch(error => error)
    controller.editText(view, '{"continued":')
    updateEditorAutosaveForeground(session, view, token, session.phase !== 'recovery')
    expect(selected.repository).toBe(repository)
    expect(session.phase).toBe('reconciling')
    expect(captured.fileCommandPending()).toBe(true)
    expect(session.recovery).toBe(recovery)
    expect(edges).toEqual([false, true])
    expect(reported).toMatchObject({ message: expect.stringContaining('retired') })
    expect(reported.ticket).toBe(oldTicket)
    expect(reported.outcome).toBe(late)
    if (status !== 'not-saved') {
      const evidence = await reconcileOwnedFileOutcome(reported.outcome)
      expect(evidence).toBe(saved)
      expect(evidence.receipt).toBe(oldReceipt)
      await expect(verifyOwnedFileReceipt(evidence.receipt!)).resolves.toBeUndefined()
      await expect(resolveOwnedFileReceipt(evidence.receipt!)).rejects.toThrow('retired')
    }
  } finally { stop(); await successorResult }
})

it.each(['before successor mount', 'during receipt confirmation', 'after confirmed readiness'] as const)('scopes render fallback cleanup %s to its captured Editor handoff', async failureAt => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const repository = { ...createGuestRepository(db), kind: 'account' as const }, replacement = { ...repository }
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue(repository)
  let selected!: ReturnType<typeof useWorkspace>, failMount = failureAt === 'before successor mount', failLater!: () => void
  const installed: object[] = []
  function EditorOwner() {
    selected = useWorkspace()
    const session = selected.editorSession, view = session.transferView
    useLayoutEffect(() => { if (view) installed.push(view) }, [view])
    return <span>editor owner ready</span>
  }
  function Descendant() {
    const workspace = useWorkspace(), [failed, setFailed] = useState(false)
    failLater = () => setFailed(true)
    if (failed || failMount && workspace.repository === replacement) throw new Error('Synthetic Editor descendant render failure')
    return <EditorOwner/>
  }
  await act(async () => root.render(<WorkspaceProvider><Descendant/></WorkspaceProvider>))
  await act(async () => selected.openAccount(token))
  const original = selected, session = original.editorSession, { controller } = session
  const view = controller.attach()
  session.transferView = view
  controller.open(view, 'original', 1, { original: '{}', applied: '{}', reference: 'fixture' }, { text: '{}', editedPath: [], fieldState: null, validation: 'unchecked' })
  const edges: boolean[] = []
  observeAccountForeground(token, pending => edges.push(pending))
  controller.editText(view, '{"queued":')
  updateEditorAutosaveForeground(session, view, token, true)
  let resumed = false
  const waiting = waitForAccountForeground(token).then(() => { resumed = true })
  void waiting.catch(() => {})
  const ticket = original.beginEditorCommand(view, 'remove')
  let verificationGate: Promise<void> | undefined
  const completion = { repository: replacement, state: await repository.readWorkspace(), assertCurrent: async () => { await verificationGate } }
  const outcome: OwnedFileOutcome = { status: 'saved', receipt: ownedFileReceipt(ticket.command, async () => completion) }
  await act(async () => original.completeEditorCommand(outcome, ticket))
  const transferred = session.transferView!
  expect(transferred).not.toBe(view)
  let unblock!: () => void, pendingConfirmation: Promise<unknown> | undefined
  if (failureAt === 'during receipt confirmation') {
    verificationGate = new Promise<void>(resolve => { unblock = resolve })
    pendingConfirmation = selected.confirmEditorHydration(transferred).catch(error => error)
    await act(async () => failLater())
  }
  if (failMount) {
    expect(installed).not.toContain(transferred)
  }
  if (failureAt !== 'after confirmed readiness') {
    expect(container.textContent).toContain('This view could not be displayed')
    expect(edges).toEqual([false, true, false])
    await waiting
    expect(resumed).toBe(true)
    if (pendingConfirmation) {
      unblock()
      expect(await pendingConfirmation).toMatchObject({ message: expect.stringContaining('changed during editor hydration') })
    }
    expect(session.phase).toBe('recovery')
    expect(original.fileCommandPending()).toBe(true)
    expect(session.recovery?.outcome).toBe(outcome)
    expect(session.hydration?.completion).toBe(completion)
    failMount = false
    const back = [...container.querySelectorAll('button')].find(button => button.textContent === 'Return to CryKit')!
    await act(async () => back.click())
  }
  expect(installed).toContain(transferred)
  await act(async () => selected.confirmEditorHydration(transferred))
  await waiting
  expect(session.phase).toBe('idle')
  if (failureAt === 'after confirmed readiness') {
    controller.open(transferred, 'later', 1, { original: '{}', applied: '{}', reference: 'fixture' }, { text: '{}', editedPath: [], fieldState: null, validation: 'unchecked' })
    controller.editText(transferred, '{"later":')
    updateEditorAutosaveForeground(session, transferred, token, true)
    await act(async () => failLater())
    expect(container.textContent).toContain('This view could not be displayed')
    expect(edges).toEqual([false, true, false, true])
    expect(session.phase).toBe('idle')
    releaseEditorAutosaveForeground(session, transferred)
  }
})

async function transferQueuedEditor(workspace: ReturnType<typeof useWorkspace>, repository: typeof workspace.repository, assertCurrent = async () => {}) {
  const session = workspace.editorSession, { controller } = session, view = session.transferView!
  let completion!: NonNullable<typeof session.hydration>['completion'], outcome!: OwnedFileOutcome
  await act(async () => {
    controller.open(view, 'queued', 1, { original: '{}', applied: '{}', reference: 'fixture' }, { text: '{}', editedPath: [], fieldState: null, validation: 'unchecked' })
    controller.editText(view, '{"queued":')
    updateEditorAutosaveForeground(session, view, workspace.token, true)
    const ticket = workspace.beginEditorCommand(view, 'remove')
    completion = { repository, state: await workspace.repository.readWorkspace(), assertCurrent }
    outcome = { status: 'saved', receipt: ownedFileReceipt(ticket.command, async () => completion) }
    await workspace.completeEditorCommand(outcome, ticket)
  })
  expect(session.transferView).not.toBe(view)
  return { hydration: session.hydration!, completion, outcome }
}

async function mountedEditorWithAppSuccessors() {
  const repository = { ...createGuestRepository(db), kind: 'account' as const }
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue(repository)
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() {
    selected = useWorkspace()
    // The predecessor supplies the real Editor. Successors must pass the production planner load
    return selected.repository.kind === 'guest' || selected.repository === repository ? <ModInspectorView/> : <App/>
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  await act(async () => selected.openAccount(token))
  expect(selected.editorSession.transferView).toBeDefined()
  return { selected: () => selected, repository }
}

it('releases an Editor handoff at the production App planner load error screen', async () => {
  const { selected, repository } = await mountedEditorWithAppSuccessors()
  const original = selected(), session = original.editorSession
  let failLoad!: (error: Error) => void
  const loading = new Promise<never>((_resolve, reject) => { failLoad = reject })
  const replacement = { ...repository, load: () => loading }
  const edges: boolean[] = []
  observeAccountForeground(token, pending => edges.push(pending))
  const { hydration, completion, outcome } = await transferQueuedEditor(original, replacement)
  expect(edges).toEqual([false, true])
  const waiting = waitForAccountForeground(token)
  void waiting.catch(() => {})
  selected().captureEditorNavigation(routeForDestination('inventory'), session.controller.owner)
  const navigation = session.navigation
  await act(async () => failLoad(new Error('Synthetic successor planner read rejected')))

  expect(container.querySelector('h1')?.textContent).toBe('Your records could not be opened')
  expect(container.textContent).toContain('Synthetic successor planner read rejected')
  expect(container.querySelector('.inspector-toolbar')).toBeNull()
  expect(edges).toEqual([false, true, false])
  await waiting
  expect(session.phase).toBe('recovery')
  expect(session.hydration).toBe(hydration)
  expect(session.hydration?.completion).toBe(completion)
  expect(session.recovery?.outcome).toBe(outcome)
  expect(session.navigation).toBe(navigation)
  expect(selected().fileCommandPending()).toBe(true)
})

it('ignores a delayed obsolete App load failure while a newer handoff owns foreground', async () => {
  const { selected, repository } = await mountedEditorWithAppSuccessors()
  const session = selected().editorSession
  let failLoad!: (error: Error) => void, rejectObserved = false
  const loading = new Promise<never>((_resolve, reject) => { failLoad = reject })
  const first = { ...repository, load: () => loading.catch(error => { rejectObserved = true; throw error }) }
  const { hydration: firstHandoff } = await transferQueuedEditor(selected(), first)
  const firstOwner = selected()
  // Settle the first handoff through its owning provider while its App load is deliberately held
  await act(async () => firstOwner.confirmEditorHydration(firstHandoff.view))
  const edges: boolean[] = []
  observeAccountForeground(token, pending => edges.push(pending))
  const second = { ...repository, load: () => new Promise<never>(() => {}) }
  const { hydration: secondHandoff, outcome } = await transferQueuedEditor(firstOwner, second)
  const waiting = waitForAccountForeground(token)
  void waiting.catch(() => {})
  const current = selected()
  await act(async () => {
    failLoad(new Error('Obsolete synthetic planner load'))
    firstOwner.reportEditorHandoffLoadFailure()
  })

  expect(rejectObserved).toBe(true)
  expect(container.textContent).not.toContain('Your records could not be opened')
  expect(edges).toEqual([false, true])
  expect(session.phase).toBe('hydrating')
  expect(session.hydration).toBe(secondHandoff)
  expect(session.recovery?.outcome).toBe(outcome)
  expect(current.fileCommandPending()).toBe(true)
  await act(async () => current.confirmEditorHydration(secondHandoff.view))
  await waiting
  expect(edges).toEqual([false, true, false])
})

it.each(['resolve before retry', 'reject during retry'] as const)('stops a second fallback on the same boundary and retries the exact Editor handoff with an old check to %s', async oldCheck => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const repository = { ...createGuestRepository(db), kind: 'account' as const }, replacement = { ...repository }
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue(repository)
  let selected!: ReturnType<typeof useWorkspace>, failMount = true, failAgain!: () => void
  function Descendant() {
    selected = useWorkspace()
    const [failed, setFailed] = useState(false)
    failAgain = () => setFailed(true)
    if (failed || failMount && selected.repository === replacement) throw new Error('Controlled successor render failure')
    return <ModInspectorView/>
  }
  const back = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Return to CryKit')!
  await act(async () => root.render(<WorkspaceProvider><Descendant/></WorkspaceProvider>))
  await act(async () => selected.openAccount(token))
  const original = selected, session = original.editorSession
  let checkReceipt = async () => {}
  const { completion, outcome } = await transferQueuedEditor(original, replacement, () => checkReceipt())
  expect(container.querySelector('h1')?.textContent).toBe('This view could not be displayed')
  const destination = routeForDestination('inventory'), source = window.location.href
  selected.captureEditorNavigation(destination, session.controller.owner)
  const navigation = session.navigation

  let releaseCheck!: () => void, rejectCheck!: (error: Error) => void, entered = false
  const held = new Promise<void>((resolve, reject) => { releaseCheck = resolve; rejectCheck = reject })
  checkReceipt = async () => { entered = true; await held }
  failMount = false
  await act(async () => back().click())
  expect(entered).toBe(true)
  expect(container.querySelector('.inspector-toolbar')).not.toBeNull()
  const oldConfirmation = session.hydration?.confirmation
  expect(oldConfirmation).toBeDefined()
  await act(async () => failAgain())
  expect(container.querySelector('h1')?.textContent).toBe('This view could not be displayed')

  try {
    const assertStillPending = () => {
      expect(selected.fileCommandPending()).toBe(true)
      expect(session.phase).toBe('recovery')
      expect(session.hydration?.completion).toBe(completion)
      expect(session.recovery?.outcome).toBe(outcome)
      expect(session.navigation).toBe(navigation)
      expect(window.location.href).toBe(source)
    }
    if (oldCheck === 'resolve before retry') {
      await act(async () => releaseCheck())
      assertStillPending()
      checkReceipt = async () => {}
      await act(async () => back().click())
    } else {
      let releaseRetry!: () => void
      const retryGate = new Promise<void>(resolve => { releaseRetry = resolve })
      checkReceipt = () => retryGate
      await act(async () => back().click())
      const retryConfirmation = session.hydration?.confirmation
      expect(retryConfirmation).toBeDefined()
      expect(retryConfirmation).not.toBe(oldConfirmation)
      await act(async () => rejectCheck(new Error('Obsolete receipt check failed')))
      expect(session.hydration?.confirmation).toBe(retryConfirmation)
      assertStillPending()
      await act(async () => releaseRetry())
    }
    expect(container.querySelector('.inspector-toolbar')).not.toBeNull()
    expect(selected.fileCommandPending()).toBe(false)
    expect(session.phase).toBe('idle')
    expect(session.hydration).toBeUndefined()
    expect(session.navigation).toBeUndefined()
    expect(window.location.hash).toBe(formatAppRoute(destination))
  } finally { window.history.replaceState(null, '', source) }
})

it('holds the exact saved receipt after hydration is blocked and releases it only after a verified retry', async () => {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  let blocked = false
  function Owner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    useLayoutEffect(() => selected.registerDraftPresence(() => blocked), [selected.registerDraftPresence])
    return <span>owner</span>
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  await act(async () => {
    await createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) }).importFile({ filename: 'hydration.json', text: '{}', referenceId: 'native' })
  })
  const receipt = selected.editorSession.recovery!.outcome.receipt
  blocked = true
  await expect(selected.confirmEditorHydration(view)).rejects.toThrow('explicit reopening')
  expect(selected.editorSession.phase).toBe('recovery')
  expect(selected.editorSession.recovery!.outcome.receipt).toBe(receipt)
  expect(selected.fileCommandPending()).toBe(true)
  expect(() => selected.beginEditorCommand(view, 'saveUnfinished')).toThrow()
  blocked = false
  await act(async () => selected.retryEditorCommand(view))
  expect(selected.fileCommandPending()).toBe(false)
  expect(selected.editorSession.recovery).toBeUndefined()
  expect(selected.editorSession.phase).toBe('idle')
})

it('shares repeated editor readiness for one exact transferred view and receipt', async () => {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  function Owner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    return <span>owner</span>
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  const retired = selected, retiredView = view
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  await act(async () => {
    await createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) }).importFile({ filename: 'map.json', text: '{}', referenceId: 'native' })
  })
  const original = selected.editorSession.hydration!, completion = original.completion
  let release!: () => void, checks = 0
  const held = new Promise<void>(resolve => { release = resolve })
  selected.editorSession.hydration = { ...original, completion: { ...completion, assertCurrent: async () => { checks++; await held; await completion.assertCurrent() } } }
  const first = selected.confirmEditorHydration(view), second = selected.confirmEditorHydration(view)
  const outcomes = Promise.allSettled([first, second])
  release()
  await act(async () => { expect((await outcomes).map(value => value.status)).toEqual(['fulfilled', 'fulfilled']) })
  expect(checks).toBe(1)
  expect(selected.fileCommandPending()).toBe(false)
  expect(selected.editorSession.phase).toBe('idle')
  expect(selected.editorSession.hydration).toBeUndefined()
  expect(selected.editorSession.document?.file.filename).toBe('map.json')
  await expect(retired.confirmEditorHydration(retiredView)).rejects.toThrow()
})

it.each(['composition', 'gesture'] as const)('keeps the live %s owner after publication until its final input can transfer', async interaction => {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  function Owner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    const captured = view
    useLayoutEffect(() => selected.registerDraftPresence(owner => session.controller.snapshot().dirty && owner !== session.controller.owner), [selected.registerDraftPresence])
    useLayoutEffect(() => { if (session.hydration) void selected.confirmEditorHydration(captured) }, [])
    return <span>owner</span>
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  const editor = () => createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) })
  await act(async () => { await editor().importFile({ filename: 'interaction.json', text: '{}', referenceId: 'native' }) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  const controller = selected.editorSession.controller, oldView = view
  controller.editText(view, '{"captured":')
  const snapshot = controller.snapshot()
  let published!: () => void
  const publication = new Promise<void>(resolve => { published = resolve })
  afterNextGuestPublication(() => { controller.setInteraction(oldView, interaction, true); controller.editText(oldView, '{"live":'); published() })
  let pending!: ReturnType<ReturnType<typeof editor>['saveUnfinished']>
  await act(async () => { pending = editor().saveUnfinished(snapshot.documentId!, snapshot.input!, snapshot.revision!); await publication })
  expect(() => controller.assertView(oldView)).not.toThrow()
  expect(selected.fileCommandPending()).toBe(true)
  const durable = await createEditorRepository(createGuestRepository(db)).read(snapshot.documentId!)
  expect(durable!.content.unfinishedText).toBe('{"captured":')
  controller.editText(oldView, '{"released":')
  await act(async () => { controller.setInteraction(oldView, interaction, false); await pending })
  expect(controller.snapshot()).toMatchObject({ dirty: true, input: { text: '{"released":' } })
  expect(() => controller.assertView(oldView)).toThrow('retired')
})
it('Save marker capture cannot acknowledge unsaved pending input as durable', async () => {
  let selected!: ReturnType<typeof useWorkspace>
  function SaveOwner() { selected = useWorkspace(); return <span>Save owner</span> }
  await act(async () => root.render(<WorkspaceProvider><SaveOwner/></WorkspaceProvider>))
  const controller = selected.saveSession.controller, view = controller.attach()
  controller.open(view, 'save', 1, { original: 'original', working: 'working', requirements: '[]', coverage: 'supported', marker: 'null', context: 'native' }, new Uint8Array([1]), { version: 1, fields: {}, member: 0, presentation: {} })
  controller.editField(view, 'currency', 'not a number')
  expect(() => selected.beginSaveCommand(view, 'saveExport')).toThrow(/unfinished|pending|saved/i)
  expect(selected.fileCommandPending()).toBe(false)
  expect(controller.snapshot().input?.fields.currency).toBe('not a number')
  expect(controller.snapshot().dirty).toBe(true)
})

it.each([false, true])('opens fresh Build input during a pending planner write with StrictMode=%s', async strict => {
  let selected!: ReturnType<typeof useWorkspace>
  function Draft() {
    const input = useBuildInput()!
    const [title] = useBuildInputState('title', 'Fresh Build')
    return <input aria-label="Fresh Build title" disabled={input.pending} readOnly value={title}/>
  }
  function Planner() {
    selected = useWorkspace()
    // Planner commits expose optimistic setup changes before their durable write settles
    useLayoutEffect(() => selected.registerDraftPresence(() => true), [selected.registerDraftPresence])
    return <BuildInputProvider scope="fresh-pending-write"><Draft/></BuildInputProvider>
  }
  const content = <WorkspaceProvider><Planner/></WorkspaceProvider>
  await act(async () => root.render(strict ? <StrictMode>{content}</StrictMode> : content))
  expect(container.textContent).not.toContain('Build input needs recovery')
  expect(container.querySelector<HTMLInputElement>('input')!.disabled).toBe(false)
  expect(selected.isCurrent()).toBe(true)
  expect(selected.buildInputSession.hydration).toBeUndefined()
})

it('rejects fresh Build confirmation from retired views and workspace generations', async () => {
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() { selected = useWorkspace(); return null }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  const old = selected, session = selected.buildInputSession
  const oldView = session.controller.attach()
  session.controller.revoke()
  const view = session.controller.attach()
  await expect(selected.confirmBuildHydration(oldView)).rejects.toThrow('retired')
  await expect(selected.confirmBuildHydration(view)).resolves.toBeUndefined()
  vi.spyOn(account, 'openAccountRepository').mockResolvedValue({ ...createGuestRepository(), kind: 'account' })
  await act(async () => selected.openAccount(token))
  const successorView = session.controller.attach()
  await expect(old.confirmBuildHydration(successorView)).rejects.toThrow('workspace changed')
  await expect(selected.confirmBuildHydration(successorView)).resolves.toBeUndefined()
})

it.each([1, 2])('owned Build import remounts exact dirty input with %s hydration confirmations and leaves unrelated owners as blockers', async confirmations => {
  await sameRealmIndexedDb()
  const { previewCrystalEdit } = await import('../interchange/crystal-edit')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/build-input-controller').BuildInputView
  let hydrationResults: PromiseSettledResult<void>[] | undefined
  function BuildOwner() {
    selected = useWorkspace()
    const session = selected.buildInputSession
    view = session.view ?? session.controller.attach(); session.view = view
    const captured = view
    useLayoutEffect(() => selected.registerDraftPresence(owner => session.controller.snapshot().dirty && owner !== session.controller.owner), [selected.registerDraftPresence])
    useLayoutEffect(() => { if (session.hydration) void Promise.allSettled(Array.from({ length: confirmations }, () => selected.confirmBuildHydration(captured))).then(results => { hydrationResults = results }) }, [])
    return <span>{session.controller.read(view, 'title', () => 'clean')}</span>
  }
  await act(async () => root.render(<WorkspaceProvider><BuildOwner/></WorkspaceProvider>))
  const old = selected, oldView = view
  selected.buildInputSession.controller.edit(view, 'title', 'Exact unsaved title')
  selected.buildInputSession.controller.dirty(view, true)
  const before = await observe(() => selected.repository.load())
  const preview = await previewCrystalEdit(new TextEncoder().encode('{"ID":"provider-picker","Title":"Provider picker","EditorVersion":34,"Items":[]}'), 'picker.json')
  const blocker = selected.registerDraftPresence(() => true)
  await expect(selected.importBuildSource(preview, { id: before.localData.id, revision: before.revision })).rejects.toThrow('another open draft')
  blocker()
  await act(async () => { await selected.importBuildSource(preview, { id: before.localData.id, revision: before.revision }) })
  await act(async () => { await vi.waitFor(() => expect(hydrationResults).toBeDefined()) })
  expect(hydrationResults).toEqual(Array.from({ length: confirmations }, () => ({ status: 'fulfilled', value: undefined })))
  expect(selected.repository).not.toBe(old.repository)
  expect(container.textContent).toContain('Exact unsaved title')
  expect(selected.buildInputSession.controller.snapshot().dirty).toBe(true)
  expect(() => selected.buildInputSession.controller.edit(oldView, 'title', 'stale')).toThrow('retired')
  await expect(old.repository.load()).rejects.toThrow('retired')
  expect(selected.fileCommandPending()).toBe(false)
})

it('keeps a receipt-backed Build transfer blocked until other planner drafts and writes settle', async () => {
  await sameRealmIndexedDb()
  const { previewCrystalEdit } = await import('../interchange/crystal-edit')
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() {
    selected = useWorkspace()
    const session = selected.buildInputSession
    session.view ??= session.controller.attach()
    return null
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  const session = selected.buildInputSession, old = selected, oldView = session.view!
  session.controller.edit(oldView, 'title', 'Unsaved imported Build')
  session.controller.dirty(oldView, true)
  const before = await observe(() => selected.repository.load())
  const preview = await previewCrystalEdit(new TextEncoder().encode('{"ID":"blocked-hydration","Title":"Blocked hydration","EditorVersion":34,"Items":[]}'), 'hydration.json')
  await act(async () => selected.importBuildSource(preview, { id: before.localData.id, revision: before.revision }))
  expect(selected.repository).not.toBe(old.repository)
  const hydration = session.hydration, view = session.view!
  expect(hydration).toBeDefined()
  expect(session.phase).toBe('hydrating')
  const unblock = selected.registerDraftPresence(() => true)
  await expect(selected.confirmBuildHydration(view)).rejects.toThrow('workspace changed')
  expect(session.hydration).toBe(hydration)
  expect(selected.fileCommandPending()).toBe(true)
  expect(() => session.controller.edit(view, 'title', 'Blocked edit')).toThrow('Wait for the imported source')
  unblock()
  await expect(old.confirmBuildHydration(view)).rejects.toThrow('workspace changed')
  await expect(selected.confirmBuildHydration(oldView)).rejects.toThrow('retired')
  await act(async () => selected.confirmBuildHydration(view))
  expect(session.hydration).toBeUndefined()
  expect(session.phase).toBe('idle')
  expect(selected.fileCommandPending()).toBe(false)
  expect(session.controller.recoveryInput(view).title).toBe('Unsaved imported Build')
  expect(() => session.controller.edit(view, 'title', 'Reopened Build')).not.toThrow()
})

it.each(['other-owner', 'edited-input'] as const)('owned Build import keeps recovery after post-publication %s', async cause => {
  await sameRealmIndexedDb()
  const { previewCrystalEdit } = await import('../interchange/crystal-edit')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/build-input-controller').BuildInputView
  let otherDirty = false
  function BuildOwner() {
    selected = useWorkspace()
    const session = selected.buildInputSession
    view = session.view ?? session.controller.attach(); session.view = view
    const captured = view
    useLayoutEffect(() => selected.registerDraftPresence(owner => otherDirty || session.controller.snapshot().dirty && owner !== session.controller.owner), [selected.registerDraftPresence])
    useLayoutEffect(() => { if (session.hydration) void selected.confirmBuildHydration(captured) }, [])
    return <span>Build owner</span>
  }
  await act(async () => root.render(<WorkspaceProvider><BuildOwner/></WorkspaceProvider>))
  const original = selected.repository
  selected.buildInputSession.controller.edit(view, 'title', 'Captured title')
  selected.buildInputSession.controller.dirty(view, true)
  const before = await observe(() => original.load())
  const preview = await previewCrystalEdit(new TextEncoder().encode('{"ID":"late-picker","Title":"Late picker","EditorVersion":34,"Items":[]}'), 'late.json')
  afterNextGuestPublication(() => {
    if (cause === 'other-owner') otherDirty = true
    else selected.buildInputSession.controller.edit(view, 'title', 'Later input')
  })
  await act(async () => { await expect(selected.importBuildSource(preview, { id: before.localData.id, revision: before.revision })).rejects.toThrow('mod was saved') })
  expect(selected.repository).toBe(original)
  expect(selected.buildInputSession.phase).toBe('recovery')
  expect(selected.buildInputSession.controller.recoveryInput(view).title).toBe(cause === 'other-owner' ? 'Captured title' : 'Later input')
  expect(selected.fileCommandPending()).toBe(true)
  const durable = await createGuestRepository(db).readWorkspace()
  expect(durable.planner.sources.some(source => source.filename === 'late.json')).toBe(true)
  expect(durable.planner.localData.buildRevisions).toEqual(before.localData.buildRevisions)
  if (cause === 'other-owner') {
    otherDirty = false
    await act(async () => { await selected.retryBuildImport() })
    expect(selected.repository).not.toBe(original)
    expect(selected.buildInputSession.controller.snapshot().dirty).toBe(true)
    expect(selected.fileCommandPending()).toBe(false)
  } else {
    await act(async () => { await expect(selected.retryBuildImport()).rejects.toThrow('mod was saved') })
    expect(selected.repository).toBe(original)
    expect(selected.buildInputSession.controller.recoveryInput(view).title).toBe('Later input')
  }
}, 30_000)

it('explicit account reopening preserves the route and fences drafts, old callbacks and delayed profile results', async () => {
  const original = { ...createGuestRepository(), kind: 'account' as const }, successor = { ...createGuestRepository(), kind: 'account' as const }
  const opened = vi.spyOn(account, 'openAccountRepository').mockResolvedValue(original)
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  await act(async () => open(token))
  const staleReopen = reopenAccount
  window.location.hash = '#/inventory'
  opened.mockResolvedValue(successor)
  await act(async () => reopenAccount())
  expect(selectedRepository).toBe(successor)
  expect(window.location.hash).toBe('#/inventory')
  await expect(staleReopen()).rejects.toThrow(/captured account/)
  await act(async () => container.querySelector('button')!.click())
  await expect(reopenAccount()).rejects.toThrow(/drafts/)
  expect(selectedRepository).toBe(successor)
})

it('a profile change during explicit account reopening cannot install its delayed repository', async () => {
  const original = { ...createGuestRepository(), kind: 'account' as const }
  const opened = vi.spyOn(account, 'openAccountRepository').mockResolvedValue(original)
  await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
  await act(async () => open(token))
  let finish!: (value: typeof original) => void
  opened.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  let pending!: Promise<void>
  await act(async () => { pending = reopenAccount(); await Promise.resolve() })
  await act(async () => invalidateProfile())
  finish(original)
  await expect(pending).rejects.toMatchObject({ code: 'PROFILE_CHANGED' })
  expect(container.textContent).toContain('Account workspace locked')
})

it('keeps the exact Editor file and completion result through its owned library import', async () => {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  const { previewCrystalEdit } = await import('../interchange/crystal-edit')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  function EditorOwner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    useLayoutEffect(() => { if (session.hydration) void selected.confirmEditorHydration(view) }, [])
    return <span>{session.controller.snapshot().input?.text ?? 'empty'}</span>
  }
  await act(async () => root.render(<WorkspaceProvider><EditorOwner/></WorkspaceProvider>))
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  const text = '{"ID":"owned-editor-library","Title":"Owned library","EditorVersion":34,"Equipment":[]}'
  const editor = createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) })
  await act(async () => { await editor.importFile({ filename: 'owned.json', text, bytes: new TextEncoder().encode(text), referenceId: 'native' }) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  const original = selected.editorSession.document!, old = selected, oldView = view
  const loaded = await observe(() => selected.repository.load())
  const preview = await previewCrystalEdit(new TextEncoder().encode(text), 'owned.json')
  const result = { title: 'Owned library', unchanged: false, warnings: [] }
  await act(async () => { await selected.importEditorSource(preview, { id: loaded.localData.id, revision: loaded.revision }, selected.editorSession.controller.owner, result) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  expect(selected).not.toBe(old)
  expect(selected.editorSession.document).toEqual(original)
  expect(selected.editorSession.controller.snapshot()).toMatchObject({ documentId: original.file.id, revision: original.file.revision, dirty: false, input: { text } })
  expect(selected.editorSession.libraryResult).toEqual({ documentId: original.file.id, revision: original.file.revision, result })
  const state = await observe(() => selected.repository.readWorkspace())
  expect(state.editorDocuments).toEqual([original.file])
  expect(state.planner.sources[0]?.original.sha256).toBe(preview.sourceDigest)
  expect(await selected.repository.readModSource({ catalogId: preview.proposed.catalogs[0].id, catalogRevisionId: preview.proposed.catalogs[0].revisionId })).toEqual({ filename: 'owned.json', text })
  await expect(old.importEditorSource(preview, { id: loaded.localData.id, revision: loaded.revision }, old.editorSession.controller.owner, result)).rejects.toThrow()
  expect(() => old.beginEditorCommand(oldView, 'libraryImport')).toThrow()
  const before = await selected.repository.readWorkspace(), sameOwner = selected
  await act(async () => { await selected.importEditorSource(preview, { id: before.planner.localData.id, revision: before.planner.localData.revision }, selected.editorSession.controller.owner, { ...result, unchanged: true }) })
  expect(selected).toBe(sameOwner)
  expect(selected.fileCommandPending()).toBe(false)
  expect(await selected.repository.readWorkspace()).toEqual(before)
  selected.editorSession.controller.editText(view, '{"changed":')
  await expect(selected.importEditorSource(preview, { id: before.planner.localData.id, revision: before.planner.localData.revision }, selected.editorSession.controller.owner, result)).rejects.toThrow(/applied|input/)
  expect(await selected.repository.readWorkspace()).toEqual(before)
})

it('carries only the requested Reference retry through explicit guest update reopening', async () => {
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() { selected = useWorkspace(); return <span>Ready</span> }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  const old = selected, retry = { cardId: 'synthetic-reference', included: false, message: 'Synthetic saved failure' }
  selected.rememberReferenceRetry(retry)
  const other = createGuestRepository(db), before = await observe(() => other.load())
  await act(async () => { await other.save(before.localData, before.revision) })
  expect(selected.repository).toBe(old.repository)
  await act(async () => { await selected.reopenGuest(true) })
  expect(selected.repository).not.toBe(old.repository)
  expect(selected.readReferenceRetry()).toEqual(retry)
  expect(() => old.rememberReferenceRetry(retry)).toThrow()
  await act(async () => { await selected.continueLocal() })
  expect(selected.readReferenceRetry()).toBeUndefined()
})

it('carries completed mod import feedback through its explicit guest successor and clears it on workspace selection', async () => {
  let selected!: ReturnType<typeof useWorkspace>
  function Owner() { selected = useWorkspace(); return <span>Ready</span> }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  const old = selected
  const other = createGuestRepository(db), before = await observe(() => other.load())
  await act(async () => { await other.save(before.localData, before.revision) })
  const result = { saved: { title: 'Synthetic saved mod', unchanged: false, warnings: ['Synthetic import note'] }, futureDefault: false }
  await act(async () => { await selected.reopenGuest(false, result) })
  expect(selected.repository).not.toBe(old.repository)
  expect(selected.readModLibraryResult()).toEqual(result)
  result.saved.warnings.push('Unowned later mutation')
  expect(selected.readModLibraryResult()?.saved.warnings).toEqual(['Synthetic import note'])
  expect(() => old.readModLibraryResult()).toThrow()
  await expect(old.reopenGuest(false, result)).rejects.toThrow()
  await act(async () => { await selected.continueLocal() })
  expect(selected.readModLibraryResult()).toBeUndefined()
})

async function openedEditorOwner(kind: 'guest' | 'account' = 'guest') {
  await sameRealmIndexedDb()
  const { createEditorRepository } = await import('../workspace/editor-repository')
  let selected!: ReturnType<typeof useWorkspace>, view!: import('../workspace/editor-input-controller').EditorViewIncarnation
  let otherDirty = false
  function Owner() {
    selected = useWorkspace()
    const session = selected.editorSession
    view = session.transferView ?? session.controller.attach(); session.transferView = view
    const captured = view
    useLayoutEffect(() => selected.registerDraftPresence(owner => otherDirty || session.controller.snapshot().dirty && owner !== session.controller.owner), [selected.registerDraftPresence])
    useLayoutEffect(() => { if (session.hydration) void selected.confirmEditorHydration(captured) }, [])
    return <span>Editor owner</span>
  }
  await act(async () => root.render(<WorkspaceProvider><Owner/></WorkspaceProvider>))
  if (kind === 'account') await act(async () => { await selected.openAccount(token) })
  let ticket!: import('../workspace/editor-input-controller').EditorInputTicket
  const editor = () => createEditorRepository(selected.repository, { begin: operation => { ticket = selected.beginEditorCommand(view, operation); return ticket.command }, onOutcome: (outcome, file) => selected.completeEditorCommand(outcome, ticket, file) })
  await act(async () => { await editor().importFile({ filename: 'reopen.json', text: '{}', bytes: new TextEncoder().encode('{}'), referenceId: 'native' }) })
  await act(async () => { await vi.waitFor(() => expect(selected.fileCommandPending()).toBe(false)) })
  return { selected: () => selected, view: () => view, editor, otherDirty: (value: boolean) => { otherDirty = value } }
}

it.each(['guest', 'account'] as const)('explicit %s Editor reopening admits the winner before discarding this owner and enables further saves', async kind => {
  const f = await openedEditorOwner(kind), old = f.selected(), oldView = f.view(), id = old.editorSession.document!.file.id
  old.editorSession.controller.editText(oldView, '{"losing":true}')
  const { createEditorRepository } = await import('../workspace/editor-repository')
  const current = async () => kind === 'account' ? account.openAccountRepository(token) : createGuestRepository(db)
  const winner = createEditorRepository(await current())
  const row = await winner.saveUnfinished(id, { text: '{"winner":true}', editedPath: [], fieldState: null, validation: 'valid' }, old.editorSession.document!.file.revision)
  await createEditorRepository(await current()).applyDraft(id, row.revision)
  f.otherDirty(true)
  await expect(old.reopenEditorSavedVersion(oldView, id)).rejects.toThrow()
  expect(old.editorSession.controller.snapshot().input?.text).toBe('{"losing":true}')
  f.otherDirty(false)
  await act(async () => { await old.reopenEditorSavedVersion(oldView, id) })
  expect(f.selected()).not.toBe(old)
  expect(f.selected().editorSession.document!.content).toMatchObject({ originalText: '{}', lastAppliedText: '{"winner":true}', unfinishedText: '{"winner":true}' })
  expect(f.selected().editorSession.controller.snapshot()).toMatchObject({ documentId: id, dirty: false, input: { text: '{"winner":true}' } })
  await expect(old.reopenEditorSavedVersion(oldView, id)).rejects.toThrow()
  expect(() => old.beginEditorCommand(oldView, 'saveUnfinished')).toThrow()
  f.selected().editorSession.controller.editText(f.view(), '{"after-reopen":true}')
  const input = f.selected().editorSession.controller.snapshot()
  await act(async () => { await f.editor().saveUnfinished(id, input.input!, input.revision!) })
  await act(async () => { await vi.waitFor(() => expect(f.selected().fileCommandPending()).toBe(false)) })
  expect(f.selected().editorSession.document!.content).toMatchObject({ originalText: '{}', lastAppliedText: '{"winner":true}', unfinishedText: '{"after-reopen":true}' })
})

it.each(['input', 'profile', 'workspace'] as const)('held Editor reopening cannot replace newer %s authority', async change => {
  const f = await openedEditorOwner(), old = f.selected(), view = f.view(), id = old.editorSession.document!.file.id
  old.editorSession.controller.editText(view, '{"losing":true}')
  const independent = createGuestRepository(db)
  const fresh = createGuestRepository(db), read = fresh.readWorkspace.bind(fresh)
  let release!: () => void, entered = false
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(fresh, 'readWorkspace').mockImplementation(async () => { const state = await read(); entered = true; await gate; return state })
  vi.spyOn(guest, 'createGuestRepository').mockReturnValue(fresh)
  const pending = old.reopenEditorSavedVersion(view, id)
  void pending.catch(() => {})
  try {
    await vi.waitFor(() => expect(entered).toBe(true))
    if (change === 'input') old.editorSession.controller.editText(view, '{"newer-input":')
    else if (change === 'profile') await act(async () => invalidateProfile())
    else {
      const { createEditorRepository } = await import('../workspace/editor-repository')
      await createEditorRepository(independent).saveUnfinished(id, { text: '{"newer-winner":true}', editedPath: [], fieldState: null, validation: 'valid' }, old.editorSession.document!.file.revision)
    }
  } finally { release() }
  await act(async () => { await expect(pending).rejects.toThrow() })
  if (change !== 'profile') {
    expect(f.selected()).toBe(old)
    expect(old.editorSession.controller.snapshot()).toMatchObject({ dirty: true, input: { text: change === 'input' ? '{"newer-input":' : '{"losing":true}' } })
  } else expect(old.editorSession.controller.snapshot().input).toBeUndefined()
})

it('a Progress click blocks same-frame authentication until its immediate save settles', async () => {
  let release!: () => void
  const save = new Promise<void>(resolve => { release = resolve })
  const authenticate = vi.fn()
  const blocked: string[] = []
  function PendingSave() {
    const workspace = useWorkspace()
    const pending = useRef(0)
    const { enqueue } = useQueuedTileUpdates<string, boolean>()
    useLayoutEffect(() => workspace.registerDraftPresence(() => pending.current > 0), [workspace.registerDraftPresence])
    return <><button onClick={() => enqueue('progress', false, value => !value, () => {
      pending.current++
      return save.finally(() => { pending.current-- })
    }, reason => { throw reason })}>Progress</button><button onClick={() => {
      try { workspace.beforeAuthentication(); authenticate() }
      catch (reason) { blocked.push((reason as Error).message) }
    }}>Start authentication</button></>
  }
  await act(async () => root.render(<WorkspaceProvider><PendingSave/></WorkspaceProvider>))
  const epoch = captureProfileEpoch()
  const [progress, signin] = container.querySelectorAll('button')
  await act(async () => { progress.click(); signin.click() })
  expect(blocked).toEqual(['WORKSPACE_PENDING_CHANGES'])
  expect(authenticate).not.toHaveBeenCalled()
  expect(() => epoch.assertCurrent()).not.toThrow()
  await act(async () => { release(); await save })
  await act(async () => signin.click())
  expect(authenticate).toHaveBeenCalledOnce()
})

it.each(['remembered', 'locked'] as const)('owns pending recovery before %s selected-account startup can attach ordinary sync', async access => {
  const { AccountDatabase } = await import('../persistence/account-database')
  const { seedManagedWorkspace } = await import('../persistence/managed-sync.test-helpers')
  const { createGuestCopyService } = await import('../workspace/guest-copy')
  const recovery = await import('../workspace/account-recovery')
  const { ownWorkspaceSnapshot } = await import('../workspace/snapshot')
  const { stableWorkspaceSnapshotIdentity } = await import('../workspace/reviewed-replacement')
  const { workspace, progress, now } = await import('../workspace/signin-merge.test-helpers')
  const { createBlankLocalData } = await import('../domain/local-data')
  const { accountLocalId } = await import('../workspace/account-cache')
  const { LAUNCH_DATA_GENERATION } = await import('../domain/data-generation')
  const sync = await import('../account/sync/scheduler')
  token = installProfile(accountLocalId(), new Uint8Array(32))
  const database = new AccountDatabase(token.accountId)
  const snapshot = () => ownWorkspaceSnapshot({ version: 1, dataGeneration: LAUNCH_DATA_GENERATION, snapshotId: 'provider-recovery', capturedAt: now, revisionVector: { guest: 'provider-recovery', managedRevision: '1' }, state: progress('recovered') }, { async check() {}, async dispose() {} })
  const source = snapshot(), copy = createGuestCopyService(async () => source)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    await seedManagedWorkspace(database, token, workspace(createBlankLocalData({ now })))
    const { stagePublicationPages } = await import('../account/sync/publication')
    const { writeSyncState } = await import('../account/sync/outbox')
    const heads = await stagePublicationPages(database, token, 'local-remote-heads', [], () => [])
    await writeSyncState(database, token, 'projection', { version: 1, kind: 'remote-state', cursor: null, watermark: 0, publicationEpoch: 0, heads, initialComplete: true }, undefined, [heads])
    const reviewed = await import('../workspace/reviewed-replacement'), createReviewed = reviewed.createReviewedReplacementService
    vi.spyOn(reviewed, 'createReviewedReplacementService').mockImplementation((...args) => ({ ...createReviewed(...args), async refresh() { throw new Error('ONLINE_ACCESS_DISCONNECTED') } }))
    const pointId = accountLocalId(), preview = await copy.previewSigninMerge(token)
    await copy.prepareSigninMerge(token, preview, { id: `signin-receipt:recovery:${pointId}`, expected: undefined, value: { version: 1, kind: 'signin-decision', accountId: token.accountId, source: await stableWorkspaceSnapshotIdentity(source), action: 'merge', operationId: accountLocalId(), copyId: preview.copyId, status: 'preparing' } })
    await copy.dispose()
    const before = await database.profileMeta.get('active')
    const createRecovery = recovery.createAccountRecoveryService
    vi.spyOn(recovery, 'createAccountRecoveryService').mockImplementation(next => ({ ...createRecovery(next), async capture(id) { expect(id).toBe(pointId); await held; throw new Error('ONLINE_ACCESS_DISCONNECTED') }, list: async () => [] }))
    const attach = vi.spyOn(sync, 'attachSyncScheduler')
    const management = await import('../account/management')
    const metadata = vi.spyOn(management, 'readAccountView').mockRejectedValue(new Error('ONLINE_ACCESS_DISCONNECTED'))
    vi.spyOn(lifecycle, 'reconnectProfile').mockResolvedValue(undefined)
    vi.mocked(selection.readDeviceSelection).mockResolvedValue({ key: 'selected', version: 1, kind: 'account', accountId: token.accountId })
    vi.mocked(device.listCachedProfiles).mockResolvedValue([{ accountId: token.accountId, remembered: access === 'remembered', passwordAvailable: true, revocationPending: false }])
    vi.spyOn(lifecycle, 'unlockCachedProfile').mockImplementation(async accountId => token = installProfile(accountId, new Uint8Array(32)))
    if (access === 'locked') invalidateProfile()
    vi.spyOn(lifecycle, 'reconcilePendingRevocations').mockResolvedValue({ revocationPending: false })
    await act(async () => root.render(<WorkspaceProvider><Probe/></WorkspaceProvider>))
    if (access === 'locked') {
      expect(container.textContent).toContain('Account workspace locked')
      const password = container.querySelector<HTMLInputElement>('input[aria-label="Local password"]')!
      password.value = 'synthetic local password'
      await act(async () => password.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    }
    await vi.waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('Preparing your workspace'))
    expect(container.textContent).not.toContain('account:clean')
    expect(attach).not.toHaveBeenCalled()
    await act(async () => release())
    await vi.waitFor(() => expect(container.textContent).toContain('Recovery snapshot'))
    expect(attach).not.toHaveBeenCalled()
    expect(await database.profileMeta.get('active')).toEqual(before)
    expect(await database.outbox.count()).toBe(0)
    expect(await database.syncState.get('guest-copy:pending')).toBeDefined()
    metadata.mockResolvedValue({ username: 'reconnected_review_account', email: 'synthetic@example.org', revision: 1, recoveryRevision: 1, expiresAt: Date.now() + 10000, access: 'active' })
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Reconnect to review')!.click())
    await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('Account: reconnected_review_account') })
    expect(attach).not.toHaveBeenCalled()
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Cancel and return to workspace')!.click())
    await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('account:clean') })
    expect(await database.profileMeta.get('active')).toEqual(before)
    expect(await database.outbox.count()).toBe(0)
    const { readPendingRecoveryEntry } = await import('../workspace/signin-reconciliation')
    expect(await readPendingRecoveryEntry(token)).toBeUndefined()
  } finally {
    release(); await act(async () => root.unmount()); root = createRoot(container)
    await copy.dispose(); await database.delete()
  }
}, 30_000)
