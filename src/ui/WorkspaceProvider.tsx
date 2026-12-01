import { readAccountView } from '../account/management'
import { createAccountRecoveryService } from '../workspace/account-recovery'
import { createSigninReconciliation, readPendingRecoveryEntry } from '../workspace/signin-reconciliation'
import { SigninReconciliation, type SigninPreviewDestination } from './account/SigninReconciliation'
import { downloadWorkspaceBackup, requestWorkspaceDownload } from './download-stream'
import { guestPlannerValuesEqual } from '../persistence/guest-planner-equality'
import { recordWorkspaceStartup, WORKSPACE_STARTUP_PHASE } from '../diagnostics/workspace-startup'
import { createGuestCopyService } from '../workspace/guest-copy'
import { createBuildInputSession, type BuildInputActions } from './build-input-session'
import { importOwnedLibrarySource, previewLibrarySource, readLibrarySource } from '../workspace/mod-repository'
import { downloadCapturedWorkspace } from './download-stream'
import { createSaveSession, saveContentBase, type SaveWorkspaceActions } from './save-workspace'
import { readSaveContent, saveExportStatus } from '../workspace/save-repository'
import { parseSavePending } from '../workspace/save-pending'
import { emptySavePending } from '../workspace/save-input-controller'
import { BUILDS_ROUTE, NavigationProvider, parentRoute, parseAppRoute, routeDestination, useNavigationController, writeNavigationRoute, type AppRoute } from './navigation'
import { NAVIGATION_EVENT } from './navigation/history'
import { createEditorSession, releaseEditorAutosaveForeground, RetiredEditorCommandError, transferEditorAutosaveForeground, type EditorHydration, type EditorWorkspaceActions } from './editor-session'
import type { EditorInputTicket } from '../workspace/editor-input-controller'
import { reconcileOwnedFileOutcome, resolveOwnedFileReceipt, verifyOwnedFileReceipt, type OwnedFileCommand, type OwnedFileOutcome } from '../workspace/owned-file-command'
import { readEditorContent } from '../workspace/editor-document'
import { createContext, useContext, useEffect, useRef, useState, useCallback, type ReactNode } from 'react'
import { flushSync as flushReactUpdates } from 'react-dom'
import { assertActiveProfile, captureProfileEpoch, currentProfileToken, onProfileTransition, ProfileChangedError, type ProfileToken } from '../account/profile'
import { attachSyncScheduler, requestSync, subscribeSync, type SyncState } from '../account/sync/scheduler'
import { registerSyncProjectionGuard, runSyncIteration } from '../account/sync/outbox'
import { reconnectProfile, unlockRememberedProfile } from '../account/lifecycle'
import { listCachedProfiles } from '../account/device-store'
import { readDeviceSelection, writeDeviceSelection } from '../workspace/device-selection'
import { openAccountRepository, readAccountSaveRecovery } from '../workspace/account-repository'
import { createGuestRepository, captureGuestWorkspaceForCopy, guestRepositorySelection, readGuestSaveRecovery } from '../workspace/guest-repository'
import { GUEST_ACTIVATED_EVENT } from '../workspace/guest-workspace'
import { markWorkspaceAccess, readTabWorkspaceAccess, selectAccountPreferences, tabIsExplicitlyLocked, workspaceSelectionKey, type WorkspaceSelection } from '../workspace/profile-selection'
import type { WorkspaceRepository } from '../workspace/repository'
import { ErrorBoundary } from './ErrorBoundary'
import { GuestRecoveryNotice } from './GuestRecoveryNotice'
import { Shell } from './Shell'
import { AccountView } from './account/AccountView'
import { Button, LoadingScreen } from './components'

class GuestReopeningBlockedError extends Error {}

interface ReferenceRetry { readonly cardId: string; readonly included: boolean; readonly message: string }
interface ModLibraryResult { readonly saved: { readonly title: string; readonly unchanged: boolean; readonly warnings: readonly string[] }; readonly futureDefault: boolean }
function isAccountEntryRoute(): boolean {
  const page = parseAppRoute(window.location.hash).page
  return page.page === 'settings' && page.section === 'account'
}

interface AccountStartupDestination {
  readonly location: string
  readonly route: AppRoute
}

function AccountStartupShell({ children, onDestination }: { children: (previewDestination?: SigninPreviewDestination) => ReactNode; onDestination: (destination: AccountStartupDestination) => void }) {
  const navigation = useNavigationController()
  const [requested, setRequested] = useState<AccountStartupDestination>()
  const accountEntry = navigation.route.page.page === 'settings' && navigation.route.page.section === 'account'
  const route = requested?.location === window.location.href ? requested.route : accountEntry ? BUILDS_ROUTE : navigation.route
  const page = route.page.page
  const navigate = (next: AppRoute) => {
    // Reload must retry sign-in while the device selection still belongs to the previous workspace
    const destination = { route: next, location: window.location.href }
    setRequested(destination)
    onDestination(destination)
    return true
  }
  const close = () => {
    const parent = parentRoute(route)
    return parent ? navigate(parent) : false
  }
  return <NavigationProvider controller={{ ...navigation, route, destination: routeDestination(route), navigate, close }}><Shell accountPending>{children(page === 'builds' || page === 'progress' ? page : undefined)}</Shell></NavigationProvider>
}
const copyModLibraryResult = (value: ModLibraryResult): ModLibraryResult => ({ saved: { title: value.saved.title, unchanged: value.saved.unchanged, warnings: [...value.saved.warnings] }, futureDefault: value.futureDefault })
interface WorkspaceContextValue extends EditorWorkspaceActions, SaveWorkspaceActions, BuildInputActions {
  readonly repository: WorkspaceRepository
  readonly notices: ReactNode
  readonly localCopy: ReturnType<typeof createGuestCopyService>
  readonly token?: ProfileToken
  openAccount(token: ProfileToken): Promise<void>
  authenticated(token: ProfileToken): Promise<void>
  beforeAuthentication(): void
  reviewSigninReplacement(): Promise<void>
  reconcileRecovery(pointId: string): Promise<void>
  continueLocal(): Promise<void>
  reopenGuest(preserveReferenceRetry?: boolean, completedModImport?: ModLibraryResult): Promise<void>
  readReferenceRetry(): ReferenceRetry | undefined
  rememberReferenceRetry(value: ReferenceRetry | undefined): void
  readModLibraryResult(): ModLibraryResult | undefined
  clearModLibraryResult(): void
  reopenAccount(): Promise<void>
  readonly syncState: SyncState
  retrySync(): void
  flushSync(): void
  registerDraftPresence(read: (exceptOwner?: symbol) => boolean): () => void
}
const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(undefined)
export function useOptionalWorkspace(): WorkspaceContextValue | undefined { return useContext(WorkspaceContext) }
export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('A captured workspace is required')
  return value
}
export function WorkspaceProvider({ children }: { readonly children: ReactNode }) {
  const [accountEntry, setAccountEntry] = useState(isAccountEntryRoute)
  const [guest, setGuest] = useState(createGuestRepository)
  const [selection, setSelection] = useState<WorkspaceSelection>({ kind: 'opening', generation: 0 })
  const [repository, setRepository] = useState<WorkspaceRepository>(guest)
  const reconciliation = useRef<ReturnType<typeof createSigninReconciliation>>(undefined)
  const accountStartupDestination = useRef<AccountStartupDestination>(undefined)
  const reconciliationUnsubscribe = useRef<() => void>(undefined)
  const [reconciliationSource, setReconciliationSource] = useState('This device')
  const [reconciliationAccountName, setReconciliationAccountName] = useState<string>()
  const [reconciliationState, setReconciliationState] = useState<ReturnType<ReturnType<typeof createSigninReconciliation>['getSnapshot']>>()
  const current = useRef(selection)
  const version = useRef(0)
  const retiredGuest = useRef<{ selection: WorkspaceSelection; repository: WorkspaceRepository }>(undefined)
  const scheduleGuestReopening = useRef<() => void>(undefined)
  const draftReaders = useRef(new Set<(exceptOwner?: symbol) => boolean>())
  const draftPresence = useRef((owner?: symbol) => [...draftReaders.current].some(read => read(owner)))
  const editorSession = useRef(createEditorSession()).current
  const saveSession = useRef(createSaveSession()).current
  const buildInputSession = useRef(createBuildInputSession()).current
  // Readiness and terminal results can outlive their view, so release only the captured command's gate
  const pendingFileCommand = useRef<OwnedFileCommand>(undefined)
  const releasePendingFileCommand = (command: OwnedFileCommand | undefined) => {
    if (command && pendingFileCommand.current === command) pendingFileCommand.current = undefined
  }
  const beforeAuthentication = () => {
    if (pendingFileCommand.current || draftPresence.current() || editorSession.controller.snapshot().dirty || saveSession.controller.snapshot().dirty || buildInputSession.controller.snapshot().dirty) throw new Error('WORKSPACE_PENDING_CHANGES')
  }
  const localCopy = useRef(createGuestCopyService(() => captureGuestWorkspaceForCopy(), () => {
    if (pendingFileCommand.current || draftPresence.current() || editorSession.controller.snapshot().dirty || saveSession.controller.snapshot().dirty || buildInputSession.controller.snapshot().dirty) throw new Error('Save or discard open drafts before copying local work')
  })).current
  useEffect(() => {
    if (!accountEntry) return
    // Only the initial account entry bypasses planner startup; later settings navigation keeps open drafts mounted
    const leave = () => { if (!isAccountEntryRoute()) setAccountEntry(false) }
    window.addEventListener('hashchange', leave); window.addEventListener('popstate', leave); window.addEventListener(NAVIGATION_EVENT, leave)
    return () => { window.removeEventListener('hashchange', leave); window.removeEventListener('popstate', leave); window.removeEventListener(NAVIGATION_EVENT, leave) }
  }, [accountEntry])
  const referenceRetry = useRef<ReferenceRetry>(undefined)
  const modLibraryResult = useRef<ModLibraryResult>(undefined)
  const [, refreshBuildPhase] = useState(0)
  const resetEditorSession = () => {
    referenceRetry.current = undefined
    modLibraryResult.current = undefined
    buildInputSession.controller.revoke()
    buildInputSession.view = undefined
    buildInputSession.scope = undefined
    buildInputSession.recovery = undefined
    buildInputSession.hydration = undefined
    buildInputSession.phase = 'idle'
    saveSession.controller.revoke()
    saveSession.navigation = undefined
    saveSession.recovery = undefined
    saveSession.document?.content.originalBytes.fill(0)
    saveSession.document?.content.workingBytes.fill(0)
    saveSession.document = undefined
    saveSession.sourceReads.clear()
    saveSession.hydration = undefined
    saveSession.transferView = undefined
    saveSession.captureFocus = undefined
    saveSession.sources = []
    saveSession.candidate = undefined
    saveSession.inputSaveDeadline = undefined
    saveSession.immediateInputSave = false
    saveSession.phase = 'idle'
    saveSession.operation = undefined
    releaseEditorAutosaveForeground(editorSession, editorSession.autosaveForeground?.view)
    editorSession.controller.revoke()
    editorSession.navigation = undefined
    editorSession.applyRequested = undefined
    editorSession.libraryResult = undefined
    editorSession.recovery = undefined
    editorSession.command = undefined
    editorSession.document = undefined
    editorSession.hydration = undefined
    editorSession.transferView = undefined
    editorSession.captureFocus = undefined
    editorSession.scroll = undefined
    editorSession.explorer = undefined
    editorSession.phase = 'idle'
    pendingFileCommand.current = undefined
  }
  const currentRepository = useRef(repository)
  currentRepository.current = repository
  const [ownedGeneration, setOwnedGeneration] = useState(0)
  const [syncState, setSyncState] = useState<SyncState>('paused')
  const retrySync = useCallback(() => { const selected = current.current; if (selected.kind === 'account') requestSync(selected.token, 'retry') }, [])
  const flushSync = useCallback(() => { const selected = current.current; if (selected.kind === 'account') requestSync(selected.token, 'save') }, [])
  useEffect(() => {
    if (selection.kind !== 'account' || reconciliationState && !['complete', 'cancelled'].includes(reconciliationState.phase)) return
    const token = selection.token
    const unregister = registerSyncProjectionGuard(token, () => current.current === selection && !pendingFileCommand.current && !draftPresence.current() && !editorSession.controller.snapshot().dirty && !saveSession.controller.snapshot().dirty && !buildInputSession.controller.snapshot().dirty)
    const stop = attachSyncScheduler(token, runSyncIteration)
    const unsubscribe = subscribeSync(token, setSyncState)
    return () => { unsubscribe(); stop(); unregister() }
  }, [selection, reconciliationState?.phase])
  const [successorPending, setSuccessorPending] = useState(false)
  const [guestRefreshError, setGuestRefreshError] = useState<string>()
  const guestRefresh = useRef<{ repository: WorkspaceRepository; run: (preserveReferenceRetry?: boolean, completedModImport?: ModLibraryResult) => Promise<boolean> }>(undefined)
  const registerDraftPresence = useCallback((read: (exceptOwner?: symbol) => boolean) => {
    draftReaders.current.add(read)
    return () => { draftReaders.current.delete(read) }
  }, [])
  useEffect(() => {
    setGuestRefreshError(undefined)
    if (selection.kind !== 'guest' || repository.kind !== 'guest' || accountEntry) return
    let live = true
    const generation = version.current
    let pending: Promise<boolean> | undefined
    let preserveRetry = false
    let completedImport: ModLibraryResult | undefined
    const refreshSelection = async (): Promise<boolean> => {
      const previous = await guestRepositorySelection(repository)
      const active = await previous.readSelected()
      if (!active || guestPlannerValuesEqual(active, previous.manifest)) return false
      const successor = createGuestRepository(), nextBinding = await guestRepositorySelection(successor)
      const confirmed = await previous.readSelected()
      // Activation events carry no authority; a late guest result cannot replace a selected account
      if (!live || version.current !== generation || current.current.kind !== 'guest' || !guestPlannerValuesEqual(confirmed, nextBinding.manifest)) throw new Error('The selected workspace changed during reopening')
      if (pendingFileCommand.current || draftPresence.current() || editorSession.controller.snapshot().dirty || saveSession.controller.snapshot().dirty || buildInputSession.controller.snapshot().dirty) {
        throw new GuestReopeningBlockedError('Finish or recover open drafts before reopening the selected workspace')
      }
      // Only the explicit update action carries this inert requested choice; no callback survives reopening
      const retry = preserveRetry ? referenceRetry.current : undefined
      // Only a completed import's inert notice crosses this authenticated successor admission
      // Source files and callbacks remain attached to the retired owner
      const imported = completedImport
      resetEditorSession()
      referenceRetry.current = retry
      modLibraryResult.current = imported
      setSuccessorPending(false)
      const next: WorkspaceSelection = { kind: 'guest', generation: ++version.current }
      current.current = next
      setGuest(successor); setRepository(successor); setSelection(next)
      return true
    }
    const refresh = (preserveReferenceRetry = false, completedModImport?: ModLibraryResult): Promise<boolean> => {
      preserveRetry ||= preserveReferenceRetry
      if (completedModImport) completedImport = copyModLibraryResult(completedModImport)
      // A publication hint and its awaiting bulk caller share one complete successor admission
      if (pending) return pending
      const attempt = refreshSelection().then(changed => {
        if (live && version.current === generation && current.current.kind === 'guest') {
          setGuestRefreshError(undefined)
          setSuccessorPending(false)
        }
        return changed
      }).catch(error => {
        if (live && version.current === generation && current.current.kind === 'guest') {
          // A failed read proves neither a successor nor a draft; only the confirmed pointer and draft guard do
          const blocked = error instanceof GuestReopeningBlockedError
          setSuccessorPending(blocked)
          setGuestRefreshError(blocked ? undefined : error instanceof Error ? error.message : 'The workspace selection could not be read.')
        }
        throw error
      })
      const completed = attempt.finally(() => { if (pending === completed) { pending = undefined; preserveRetry = false; completedImport = undefined } })
      pending = completed
      return completed
    }
    const captured = { repository, run: refresh }
    guestRefresh.current = captured
    const hint = () => { void refresh().catch(() => { /* Explicit callers surface recovery errors */ }) }
    window.addEventListener(GUEST_ACTIVATED_EVENT, hint)
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(GUEST_ACTIVATED_EVENT)
    channel?.addEventListener('message', hint)
    hint()
    return () => {
      live = false
      if (guestRefresh.current === captured) guestRefresh.current = undefined
      window.removeEventListener(GUEST_ACTIVATED_EVENT, hint); channel?.close()
    }
  }, [repository, selection.kind, accountEntry])
  const reopenGuest = useCallback(async (preserveReferenceRetry = false, completedModImport?: ModLibraryResult) => {
    const captured = guestRefresh.current
    if (repository.kind !== 'guest' || current.current !== selection || captured?.repository !== repository) throw new Error('The captured guest workspace is no longer selected')
    const changed = await captured.run(preserveReferenceRetry, completedModImport)
    // An earlier hint may have observed the old pointer before this caller's publication
    // Recheck once after that shared attempt instead of accepting its pre-publication no-change result
    if (!changed && current.current === selection) await captured.run(preserveReferenceRetry, completedModImport)
    if (current.current.kind !== 'guest') throw new Error('The selected workspace changed during reopening')
  }, [repository, selection])
  useEffect(() => {
    let live = true
    let queued = false
    const schedule = () => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (!live) return
        const retired = retiredGuest.current
        if (!retired) return
        // Explicit local or account selection wins over an earlier abandoned authentication attempt
        if (current.current !== retired.selection || currentRepository.current !== retired.repository) {
          retiredGuest.current = undefined
          return
        }
        // Account's mounted continuation owns pending authentication until navigation leaves it
        // Reopening earlier would unmount that continuation and reject an otherwise successful sign-in
        if (isAccountEntryRoute()) return
        retiredGuest.current = undefined
        // A route may mount a temporary form before this queued successor commits
        // Retire it too so its deferred unmount cannot release the successor's reused view
        resetEditorSession()
        const local = createGuestRepository()
        const next: WorkspaceSelection = { kind: 'guest', generation: ++version.current }
        current.current = next
        currentRepository.current = local
        setSuccessorPending(false)
        setGuest(local); setRepository(local); setSelection(next)
      })
    }
    scheduleGuestReopening.current = schedule
    const stop = onProfileTransition(reason => {
      // Account cleanup still cancels pending authentication on every pagehide
      // A selected guest has no account key to scrub, and BFCache must retain its live input owner
      if (reason === 'pagehide' && current.current.kind === 'guest') return
      const previous = reconciliation.current
      reconciliation.current = undefined; reconciliationUnsubscribe.current?.(); setReconciliationState(undefined)
      void previous?.dispose()
      version.current++
      resetEditorSession()
      if (current.current.kind === 'guest') {
        retiredGuest.current = { selection: current.current, repository: currentRepository.current }
        // Navigation can notify before Account's unmount cleanup retires its pending auth epoch
        // Queue here too, and use the latest marker so repeated transitions share one fresh owner
        schedule()
        return
      }
      if (current.current.kind !== 'account') return
      const locked: WorkspaceSelection = { kind: 'locked', generation: version.current }
      current.current = locked
      selectAccountPreferences(true)
      // Pagehide clears the same keys and projections without recording a deliberate Lock
      if (reason !== 'pagehide') markWorkspaceAccess('account-locked')
      setSelection(locked)
    })
    window.addEventListener('hashchange', schedule); window.addEventListener('popstate', schedule); window.addEventListener(NAVIGATION_EVENT, schedule)
    return () => {
      live = false
      stop()
      if (scheduleGuestReopening.current === schedule) scheduleGuestReopening.current = undefined
      window.removeEventListener('hashchange', schedule); window.removeEventListener('popstate', schedule); window.removeEventListener(NAVIGATION_EVENT, schedule)
    }
  }, [])
  const openAccount = async (token: ProfileToken, preserveDestination = false) => {
    assertActiveProfile(token)
    if (current.current.kind === 'account' && current.current.token === token) {
      await reopenAccount()
      window.location.hash = '#/builds'
      return
    }
    resetEditorSession()
    const captured = ++version.current
    // A failed opening has already retired the selected guest's input owner even without an auth transition
    const previousGuest = current.current.kind === 'guest' ? { selection: current.current, repository: currentRepository.current } : undefined
    const assertOpening = () => {
      assertActiveProfile(token)
      if (version.current !== captured) throw new ProfileChangedError()
    }
    try {
      const opened = await openAccountRepository(token)
      assertOpening()
      // Guest reopening can retire this attempt without changing its still-unlocked account token
      await writeDeviceSelection({ key: 'selected', version: 1, kind: 'account', accountId: token.accountId }, assertOpening)
      assertOpening()
      const next: WorkspaceSelection = { kind: 'account', token }
      retiredGuest.current = undefined
      current.current = next
      selectAccountPreferences(true)
      markWorkspaceAccess('account-open')
      setAccountEntry(false)
      const requested = accountStartupDestination.current
      accountStartupDestination.current = undefined
      // Apply the deferred route only once the account owns this device selection
      if (preserveDestination && requested?.location === window.location.href) writeNavigationRoute(requested.route)
      else if (!preserveDestination || isAccountEntryRoute()) window.history.replaceState(null, '', '#/builds')
      setRepository(opened)
      setSelection(next)
    } catch (error) {
      if (previousGuest && current.current === previousGuest.selection && currentRepository.current === previousGuest.repository) {
        retiredGuest.current = previousGuest
        scheduleGuestReopening.current?.()
      }
      throw error
    }
  }

  const reopenAccount = useCallback(async () => {
    if (selection.kind !== 'account') throw new Error('The captured account workspace is no longer selected')
    const token = selection.token, generation = version.current
    const assertMayReopen = () => {
      assertActiveProfile(token)
      if (current.current !== selection || currentRepository.current !== repository || version.current !== generation) throw new Error('The captured account workspace is no longer selected')
      if (pendingFileCommand.current || draftPresence.current() || editorSession.controller.snapshot().dirty || saveSession.controller.snapshot().dirty || buildInputSession.controller.snapshot().dirty) throw new Error('Finish or recover open drafts before reopening the selected workspace')
    }
    assertMayReopen()
    const opened = await openAccountRepository(token)
    assertMayReopen()
    // The fresh wrapper authenticates the selected head; old callbacks retain their original view and generation
    // Reopening preserves the route but remounts queues and volatile inputs only after complete admission
    await opened.load()
    assertMayReopen()
    resetEditorSession()
    version.current++
    const next: WorkspaceSelection = { kind: 'account', token }
    current.current = next
    currentRepository.current = opened
    setRepository(opened); setSelection(next); setOwnedGeneration(value => value + 1)
  }, [repository, selection])
  const continueLocal = async () => {
    const captured = ++version.current
    resetEditorSession()
    const epoch = captureProfileEpoch()
    // Explicit continuation owns a new profile lifetime; the earlier guest wrapper keeps its original profile fence
    const local = createGuestRepository()
    await writeDeviceSelection({ key: 'selected', version: 1, kind: 'guest' }, epoch.assertCurrent)
    epoch.assertCurrent()
    if (version.current !== captured) throw new ProfileChangedError()
    const next: WorkspaceSelection = { kind: 'guest', generation: captured }
    retiredGuest.current = undefined
    current.current = next
    selectAccountPreferences(false)
    markWorkspaceAccess('guest')
    setAccountEntry(false)
    window.history.replaceState(null, '', '#/builds')
    setGuest(local)
    setRepository(local)
    setSelection(next)
  }
  const refreshReconciliationAccountName = async (token: ProfileToken, owner: ReturnType<typeof createSigninReconciliation>) => {
    assertActiveProfile(token)
    if (reconciliation.current !== owner) throw new ProfileChangedError()
    const view = await readAccountView(token)
    assertActiveProfile(token)
    if (reconciliation.current !== owner) throw new ProfileChangedError()
    setReconciliationAccountName(view.username)
  }
  const beginSignin = async (token: ProfileToken, recoveryPointId?: string) => {
    assertActiveProfile(token)
    const previous = reconciliation.current
    reconciliationUnsubscribe.current?.()
    await previous?.dispose()
    assertActiveProfile(token)
    const selected = current.current
    accountStartupDestination.current = undefined
    setReconciliationSource(recoveryPointId ? 'Recovery snapshot' : 'This device')
    const owner = createSigninReconciliation({
      ...(recoveryPointId ? { entry: { kind: 'recovery' as const, pointId: recoveryPointId }, captureGuest: async () => ({ snapshot: await createAccountRecoveryService(token).capture(recoveryPointId) }) } : {}),
      admittedOffline: !!recoveryPointId || selected.kind === 'account' && selected.token.accountId === token.accountId,
      openAccount: async next => { if (reconciliation.current !== owner) throw new ProfileChangedError(); await openAccount(next, !recoveryPointId && selected.kind === 'guest') },
      continueLocal: async next => { assertActiveProfile(next); if (reconciliation.current !== owner) throw new ProfileChangedError(); if (recoveryPointId || selected.kind === 'account') await openAccount(next); else await continueLocal() },
    })
    reconciliation.current = owner
    setReconciliationAccountName(undefined)
    // Display metadata never participates in storage identity or source grouping
    void refreshReconciliationAccountName(token, owner).catch(() => {})
    reconciliationUnsubscribe.current = owner.subscribe(() => { if (reconciliation.current === owner) setReconciliationState(owner.getSnapshot()) })
    setReconciliationState(owner.getSnapshot())
    await owner.begin(token)
  }
  const authenticated = async (token: ProfileToken) => {
    const selected = current.current
    const saved = await readDeviceSelection()
    assertActiveProfile(token)
    if (current.current !== selected) throw new ProfileChangedError()
    // Unlocking the explicitly selected account reopens its admitted data, never a new guest migration
    if (selected.kind === 'locked' && saved?.kind === 'account' && saved.accountId === token.accountId) {
      const pending = await readPendingRecoveryEntry(token)
      assertActiveProfile(token)
      if (current.current !== selected) throw new ProfileChangedError()
      if (pending) await beginSignin(token, pending.pointId)
      else await openAccount(token)
    } else await beginSignin(token)
  }
  const reviewSigninReplacement = async () => {
    beforeAuthentication()
    const selected = current.current
    if (selected.kind !== 'account') throw new ProfileChangedError()
    await beginSignin(selected.token)
  }
  const reconcileRecovery = async (pointId: string) => {
    beforeAuthentication()
    const selected = current.current
    if (selected.kind !== 'account') throw new ProfileChangedError()
    await beginSignin(selected.token, pointId)
  }
  useEffect(() => () => { reconciliationUnsubscribe.current?.(); void reconciliation.current?.dispose() }, [])
  const startup = useRef<Promise<{ selection: WorkspaceSelection; repository?: WorkspaceRepository; recovery?: { token: ProfileToken; pointId: string } }>>(undefined)
  useEffect(() => {
    let live = true
    // StrictMode attaches twice; unlock only once so the second pass cannot invalidate its own key
    startup.current ??= (async () => {
      recordWorkspaceStartup(WORKSPACE_STARTUP_PHASE.begin)
      if (tabIsExplicitlyLocked()) return { selection: { kind: 'locked' as const, generation: 0 } }
      const epoch = captureProfileEpoch()
      const selected = await readDeviceSelection()
      recordWorkspaceStartup(WORKSPACE_STARTUP_PHASE.selection)
      epoch.assertCurrent()
      if (selected?.kind !== 'account' && readTabWorkspaceAccess()?.startsWith('account')) return { selection: { kind: 'locked' as const, generation: 0 } }
      if (selected?.kind === 'guest') return { selection: { kind: 'guest' as const, generation: 0 } }
      const cached = await listCachedProfiles()
      recordWorkspaceStartup(WORKSPACE_STARTUP_PHASE.profiles)
      epoch.assertCurrent()
      // Missing selection cannot choose among cached accounts or silently relabel their workspace
      if (!selected) return { selection: { kind: cached.length ? 'locked' as const : 'guest' as const, generation: 0 } }
      if (!cached.some(profile => profile.accountId === selected.accountId && profile.remembered)) return { selection: { kind: 'locked' as const, generation: 0 } }
      const token = currentProfileToken() ?? await unlockRememberedProfile(selected.accountId)
      recordWorkspaceStartup(WORKSPACE_STARTUP_PHASE.unlocked)
      if (token.accountId !== selected.accountId) throw new ProfileChangedError()
      const pending = await readPendingRecoveryEntry(token)
      assertActiveProfile(token)
      // Keep account editing and its scheduler unmounted until exact recovery ownership is restored
      if (pending) return { selection: { kind: 'opening' as const, generation: 0 }, recovery: { token, pointId: pending.pointId } }
      const repository = await openAccountRepository(token)
      recordWorkspaceStartup(WORKSPACE_STARTUP_PHASE.repository)
      assertActiveProfile(token)
      return { selection: { kind: 'account' as const, token }, repository }
    })()
    void startup.current.then(async result => {
      if (!live) return
      if (result.recovery) { await beginSignin(result.recovery.token, result.recovery.pointId); return }
      current.current = result.selection
      selectAccountPreferences(result.selection.kind !== 'guest')
      if (result.repository) setRepository(result.repository)
      setSelection(result.selection)
    }).catch(() => {
      if (!live) return
      recordWorkspaceStartup(WORKSPACE_STARTUP_PHASE.failed)
      const locked: WorkspaceSelection = { kind: 'locked', generation: ++version.current }
      current.current = locked
      selectAccountPreferences(true)
      setSelection(locked)
    })
    return () => { live = false }
  }, [])
  const capturedGeneration = version.current
  const isCurrent = () => version.current === capturedGeneration && currentRepository.current === repository && current.current === selection
  const ownsEditorCommand = (ticket: EditorInputTicket) => isCurrent() && pendingFileCommand.current === ticket.command && editorSession.command === ticket && editorSession.transferView === ticket.view
  function stopEditorHandoff(handoff: EditorHydration) {
    if (editorSession.hydration !== handoff || editorSession.transferView !== handoff.view || version.current !== handoff.generation) return
    // A fallback can commit before the successor Editor mounts, or while its receipt check is pending
    // Keep the handoff identity for subsequent fallback notifications while retiring its current confirmation
    handoff.confirmation = undefined
    editorSession.phase = 'recovery'
    releaseEditorAutosaveForeground(editorSession, handoff.view)
  }
  const editorHandoff = editorSession.hydration
  const editorActions: EditorWorkspaceActions = {
    editorSession,
    reportEditorHandoffLoadFailure: () => { if (editorHandoff && isCurrent()) stopEditorHandoff(editorHandoff) },
    reopenEditorSavedVersion: async (view, documentId) => {
      const controller = editorSession.controller, input = controller.snapshot()
      const check = () => {
        controller.assertView(view)
        if (!isCurrent() || input.documentId !== documentId || editorSession.document?.file.id !== documentId || controller.snapshot().input !== input.input) throw new Error('The Editor changed before reopening its saved version')
        if (pendingFileCommand.current || editorSession.phase !== 'idle' || !controller.canTransfer() || draftPresence.current(controller.owner) || saveSession.controller.snapshot().dirty || buildInputSession.controller.snapshot().dirty) throw new Error('Finish or recover other open drafts before reopening this file')
      }
      check()
      const opened = selection.kind === 'account' ? await openAccountRepository(selection.token) : createGuestRepository()
      const state = await opened.readWorkspace()
      check()
      const file = state.editorDocuments.find(value => value.id === documentId)
      if (!file) throw new Error('This saved file is unavailable. Keep or download the open draft before choosing another file.')
      const content = await readEditorContent(state, file)
      let installed = false
      try {
        check()
        await opened.load()
        check()
        // Explicit reopening may discard this Editor's input only after the selected file and all its bodies are admitted
        // Replacing the wrapper also retires old callbacks; reopening just the row would leave future saves fenced to the loser
        resetEditorSession()
        const nextView = controller.attach()
        controller.open(nextView, file.id, file.revision, { original: JSON.stringify(file.original), applied: JSON.stringify(file.lastApplied), reference: file.referenceId }, { text: content.unfinishedText, editedPath: file.unfinished.editedPath, fieldState: file.unfinished.fieldState, validation: file.unfinished.validation })
        editorSession.transferView = nextView
        editorSession.document = { file, content }
        const generation = ++version.current
        const next: WorkspaceSelection = selection.kind === 'account' ? { kind: 'account', token: selection.token } : { kind: 'guest', generation }
        current.current = next; currentRepository.current = opened
        setRepository(opened); setSelection(next); setOwnedGeneration(generation); setSuccessorPending(false)
        if (next.kind === 'guest') setGuest(opened)
        installed = true
      } finally {
        if (!installed) { content.originalBytes.fill(0); content.lastAppliedBytes.fill(0) }
      }
    },
    isCurrent,
    fileCommandPending: () => Boolean(pendingFileCommand.current),
    importEditorSource: async (preview, expected, owner, result) => {
      const session = editorSession, file = session.document?.file, view = session.transferView
      const input = session.controller.snapshot()
      const source = preview.proposed.sources[0]
      if (owner !== session.controller.owner || !file || !view || input.dirty || input.documentId !== file.id || input.revision !== file.revision || input.input?.text !== session.document!.content.lastAppliedText || !source || new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source.bytes) !== input.input.text || source.filename !== file.filename) throw new Error('The applied Editor input changed before importing its source')
      const ticket = editorActions.beginEditorCommand(view, 'libraryImport')
      session.libraryResult = undefined
      try {
        const incoming = await previewLibrarySource(preview)
        ticket.command.assertMayActivate()
        const state = await repository.readWorkspace()
        ticket.command.assertMayActivate()
        if (state.planner.localData.id !== expected.id || state.planner.localData.revision !== expected.revision) throw new Error('The workspace changed before importing the Editor source')
        // Normalized source integrity and exact original-byte ownership are separate identities
        if (state.planner.catalogs.some(catalog => catalog.id === incoming.catalogId && catalog.revisionId === incoming.catalogRevisionId && catalog.checksum === preview.proposed.catalogs[0]?.checksum)) {
          const stored = await readLibrarySource(repository, incoming)
          ticket.command.assertMayActivate()
          // An identical original needs no new command or ownership transfer; pin equality alone is insufficient
          if (stored.bytes.byteLength === source.bytes.byteLength && stored.bytes.every((value, index) => value === source.bytes[index])) {
            if (!ownsEditorCommand(ticket)) throw new Error('The editor command owner was retired')
            session.command = undefined
            releasePendingFileCommand(ticket.command)
            session.phase = 'idle'
            return
          }
        }
      } catch (error) {
        await editorActions.completeEditorCommand({ status: 'not-saved', error }, ticket, file)
        return
      }
      const outcome = await importOwnedLibrarySource(repository, preview, ticket.command, expected)
      // Only a saved owned command can carry this inert result through the exact file's remount
      if (outcome.status === 'saved' && ownsEditorCommand(ticket)) {
        session.libraryResult = { documentId: file.id, revision: file.revision, result: { ...result, warnings: [...result.warnings] } }
      }
      await editorActions.completeEditorCommand(outcome, ticket, file)
    },
    beginEditorCommand: (view, operation) => {
      if (pendingFileCommand.current) throw new Error('Another file command is still being reconciled')
      const guard = () => {
        if (!isCurrent() || draftPresence.current(editorSession.controller.owner)) throw new Error('The workspace or another open draft changed during file saving')
      }
      const ticket = editorSession.controller.capture(view, operation, guard)
      if (operation !== 'libraryImport') editorSession.libraryResult = undefined
      editorSession.command = ticket
      pendingFileCommand.current = ticket.command
      editorSession.phase = 'staging'
      return ticket
    },
    completeEditorCommand: async (outcome, ticket, file) => {
      const ownsCommand = ownsEditorCommand(ticket)
      const view = ticket.view
      if (outcome.status === 'not-saved' && isCurrent() && editorSession.command === ticket) {
        // A definite failure ends its own attempt even if the Editor already unmounted
        editorSession.command = undefined
        editorSession.recovery = undefined
        editorSession.phase = 'idle'
        releasePendingFileCommand(ticket.command)
        releaseEditorAutosaveForeground(editorSession, view)
      }
      // The original caller retains its receipt or reconciliation evidence without changing the successor's state
      if (!ownsCommand) throw new RetiredEditorCommandError(ticket, outcome)
      const recovery = { outcome, ticket, file }
      if (outcome.status !== 'not-saved') editorSession.recovery = recovery
      if (outcome.status !== 'saved' || !outcome.receipt) {
        if (outcome.status !== 'not-saved') {
          editorSession.phase = 'recovery'
          releaseEditorAutosaveForeground(editorSession, view)
        }
        throw outcome.error ?? new Error('File save outcome is uncertain. Keep your draft for recovery.')
      }
      let handoff: EditorHydration | undefined
      try {
        ticket.command.assertMayActivate()
        editorSession.phase = 'reconciling'
        const completion = await resolveOwnedFileReceipt(outcome.receipt)
        ticket.command.assertMayActivate()
        const content = file ? await readEditorContent(completion.state, file) : undefined
        ticket.command.assertMayActivate()
        do {
          await editorSession.controller.waitForTransfer()
          ticket.command.assertMayActivate()
          await completion.assertCurrent()
          ticket.command.assertMayActivate()
          // Receipt I/O can overlap a new gesture or composition; transfer only after an idle recheck
          // Keep the final check and ownership transfer in one synchronous continuation
        } while (!editorSession.controller.canTransfer())
        if (!ownsEditorCommand(ticket)) throw new RetiredEditorCommandError(ticket, outcome)
        editorSession.captureFocus?.()
        if (file?.id !== editorSession.document?.file.id) {
          editorSession.scroll = undefined
          editorSession.explorer = undefined
        }
        if (file && content) {
          if (ticket.command.operation === 'saveUnfinished' || ticket.command.operation === 'libraryImport') editorSession.controller.acknowledge(ticket, file.revision)
          else editorSession.controller.open(view, file.id, file.revision, { original: JSON.stringify(file.original), applied: JSON.stringify(file.lastApplied), reference: file.referenceId }, { text: content.unfinishedText, editedPath: file.unfinished.editedPath, fieldState: file.unfinished.fieldState, validation: file.unfinished.validation })
          editorSession.document = { file, content }
        } else { editorSession.controller.close(view); editorSession.document = undefined }
        const transferred = editorSession.controller.transfer(view)
        transferEditorAutosaveForeground(editorSession, view, transferred)
        editorSession.transferView = transferred
        const generation = ++version.current
        editorSession.phase = 'hydrating'
        handoff = { view: transferred, completion, generation }
        editorSession.hydration = handoff
        currentRepository.current = completion.repository
        // Ownership retirement and DOM replacement must finish in the same continuation
        // A deferred commit leaves retired controls clickable and loses their later navigation state
        flushReactUpdates(() => {
          setRepository(completion.repository)
          if (selection.kind === 'guest') {
            const next: WorkspaceSelection = { kind: 'guest', generation }
            current.current = next; setSelection(next); setGuest(completion.repository)
          }
          setOwnedGeneration(generation)
          setSuccessorPending(false)
        })
      } catch (reason) {
        if (handoff) stopEditorHandoff(handoff)
        else if (ownsEditorCommand(ticket) && editorSession.recovery === recovery) {
          editorSession.phase = 'recovery'
          releaseEditorAutosaveForeground(editorSession, view)
        } else throw new RetiredEditorCommandError(ticket, outcome)
        // Publication and UI continuation have separate outcomes; rejected completion cannot claim rollback
        throw new Error(`The captured draft was saved. Reopening is pending; keep or export your later edits. ${reason instanceof Error ? reason.message : String(reason)}`)
      }
    },
    captureEditorNavigation: (destination, owner) => {
      if (owner !== editorSession.controller.owner) return
      if (!isCurrent() || draftPresence.current(owner)) throw new Error('Another workspace owner blocks this navigation')
      const snapshot = editorSession.controller.snapshot()
      editorSession.navigation = { destination: structuredClone(destination), sourceHash: window.location.hash, documentId: snapshot.documentId, input: JSON.stringify(snapshot.input) }
    },
    retryEditorCommand: async view => {
      editorSession.controller.assertView(view)
      if (!isCurrent()) throw new Error('This editor recovery view was retired')
      if (editorSession.hydration) return editorActions.confirmEditorHydration(view)
      const recovery = editorSession.recovery
      if (!recovery) throw new Error('There is no file command awaiting reconciliation')
      const outcome = await reconcileOwnedFileOutcome(recovery.outcome)
      if (!ownsEditorCommand(recovery.ticket) || editorSession.recovery !== recovery) throw new RetiredEditorCommandError(recovery.ticket, outcome)
      await editorActions.completeEditorCommand(outcome, recovery.ticket, recovery.file)
    },
    confirmEditorHydration: async view => {
      const hydration = editorSession.hydration
      const ticket = editorSession.command
      let pending: Promise<void> | undefined
      try {
        editorSession.controller.assertView(view)
        if (!isCurrent() || hydration && (hydration.view !== view || hydration.generation !== version.current || draftPresence.current(editorSession.controller.owner))) throw new Error('The saved draft needs explicit reopening before more edits')
        // A cold replacement retires an older Editor attempt, while repeated readiness leaves a live attempt pending
        if (!hydration && ticket?.view === view) return
        // StrictMode can repeat readiness while this exact transferred view's receipt check is pending
        // Share its verification without granting another view or workspace authority
        if (hydration?.confirmation) return hydration.confirmation
        const confirm = async () => {
          if (hydration) {
            await hydration.completion.assertCurrent()
            if (hydration !== editorSession.hydration || hydration.confirmation !== pending || hydration.generation !== version.current || !isCurrent() || draftPresence.current(editorSession.controller.owner)) throw new Error('Workspace changed during editor hydration')
          }
          editorSession.controller.hydrated(view)
          editorSession.hydration = undefined
          editorSession.recovery = undefined
          editorSession.phase = 'idle'
          releasePendingFileCommand(ticket?.command)
          editorSession.command = undefined
          const snapshot = editorSession.controller.snapshot()
          // A dirty descendant keeps the same reservation until its own quiet save settles
          if (!snapshot.dirty) releaseEditorAutosaveForeground(editorSession, view)
          if (selection.kind === 'account') requestSync(selection.token, 'quiet')
          const navigation = editorSession.navigation
          editorSession.navigation = undefined
          // Navigation belongs to the captured request, not an asynchronous callback from the retired App
          if (navigation && !snapshot.dirty && snapshot.documentId === navigation.documentId && JSON.stringify(snapshot.input) === navigation.input && window.location.hash === navigation.sourceHash) writeNavigationRoute(navigation.destination, 'push')
        }
        pending = confirm()
        if (hydration) hydration.confirmation = pending
        await pending
      } catch (error) {
        if (isCurrent() && editorSession.transferView === view && hydration === editorSession.hydration) {
          if (hydration) {
            // A stopped confirmation may reject after retry has taken the slot
            if (hydration.view === view && (!pending || hydration.confirmation === pending)) stopEditorHandoff(hydration)
          } else {
            editorSession.phase = 'recovery'
            releaseEditorAutosaveForeground(editorSession, view)
          }
        }
        throw error
      }
    },
  }
  const saveActions: SaveWorkspaceActions = {
    saveSession,
    beginSaveCommand: (view, operation) => {
      if (saveSession.sourceReads.size) throw new Error('Save definitions are still being loaded')
      // A volatile display fallback for a newer form is never authority to overwrite its stored payload
      if (operation === 'savePending' && saveSession.document && parseSavePending(saveSession.document.file.pendingForm).kind === 'unsupported') throw new Error('Reset unsupported unfinished input explicitly before saving a replacement')
      if (['saveExport', 'saveImport', 'saveRemove'].includes(operation) && saveSession.controller.snapshot().dirty) throw new Error('Save unfinished input before this operation')
      if (pendingFileCommand.current) throw new Error('Another file command is still being reconciled')
      const guard = () => {
        if (!isCurrent() || draftPresence.current(saveSession.controller.owner)) throw new Error('The workspace or another open draft changed during file saving')
      }
      const ticket = saveSession.controller.capture(view, operation, guard)
      pendingFileCommand.current = ticket.command
      saveSession.phase = 'staging'
      saveSession.operation = operation
      return ticket
    },
    completeSaveCommand: async (outcome, ticket, file) => {
      // A completed old transaction cannot mutate recovery or pending flags belonging to a successor profile
      if (!isCurrent() || pendingFileCommand.current !== ticket.command) throw new Error(outcome.status === 'saved' ? 'The captured draft was saved; its save owner was retired' : 'The save command owner was retired')
      saveSession.recovery = { outcome, ticket, file }
      if (outcome.status !== 'saved' || !outcome.receipt) {
        if (outcome.status === 'not-saved') { releasePendingFileCommand(ticket.command); saveSession.phase = 'idle'; saveSession.recovery = undefined }
        else saveSession.phase = 'recovery'
        throw outcome.error ?? new Error('File save outcome is uncertain. Keep your draft for recovery.')
      }
      try {
        ticket.command.assertMayActivate()
        saveSession.phase = 'reconciling'
        const completion = await resolveOwnedFileReceipt(outcome.receipt)
        ticket.command.assertMayActivate()
        if (file && JSON.stringify(completion.state.saveDocuments.find(value => value.id === file.id)) !== JSON.stringify(file)) throw new Error('Saved file container does not match the exact receipt result')
        const content = file ? await readSaveContent(completion.state, file) : undefined
        ticket.command.assertMayActivate()
        const exportStatus = file ? await saveExportStatus(completion.state, file) : 'never'
        ticket.command.assertMayActivate()
        await saveSession.controller.waitForTransfer()
        ticket.command.assertMayActivate()
        await completion.assertCurrent()
        ticket.command.assertMayActivate()
        saveSession.captureFocus?.()
        const view = saveSession.transferView
        if (!view) throw new Error('The file input owner is no longer mounted')
        if (file && content) {
          if (ticket.command.operation === 'savePending') saveSession.controller.acknowledge(ticket, file.revision)
          else { const parsed = parseSavePending(file.pendingForm); saveSession.controller.open(view, file.id, file.revision, saveContentBase(file), content.workingBytes, parsed.kind === 'supported' ? parsed.input : emptySavePending()) }
          saveSession.document = { file, content, exportStatus }
        } else { saveSession.controller.close(view); saveSession.document = undefined }
        const transferred = saveSession.controller.transfer(view)
        saveSession.transferView = transferred
        const generation = ++version.current
        saveSession.phase = 'hydrating'
        saveSession.hydration = { view: transferred, completion, generation }
        currentRepository.current = completion.repository
        setRepository(completion.repository)
        if (selection.kind === 'guest') {
          const next: WorkspaceSelection = { kind: 'guest', generation }
          current.current = next; setSelection(next); setGuest(completion.repository)
        }
        setOwnedGeneration(generation)
        setSuccessorPending(false)
      } catch (reason) {
        if (isCurrent()) saveSession.phase = 'recovery'
        // Publication and UI continuation have separate outcomes; rejected completion cannot claim rollback
        throw new Error(`The captured draft was saved. Reopening is pending; keep or export your later edits. ${reason instanceof Error ? reason.message : String(reason)}`)
      }
    },
    captureSaveNavigation: (destination, owner) => {
      if (owner !== saveSession.controller.owner) return
      if (!isCurrent() || draftPresence.current(owner)) throw new Error('Another workspace owner blocks this navigation')
      const snapshot = saveSession.controller.snapshot()
      saveSession.navigation = { destination: structuredClone(destination), sourceHash: window.location.hash, documentId: snapshot.documentId, input: JSON.stringify(snapshot.input) }
    },
    retrySaveCommand: async view => {
      saveSession.controller.assertView(view)
      if (!isCurrent()) throw new Error('This save recovery view was retired')
      if (saveSession.hydration) return saveActions.confirmSaveHydration(view)
      const recovery = saveSession.recovery
      if (!recovery) throw new Error('There is no file command awaiting reconciliation')
      const outcome = await reconcileOwnedFileOutcome(recovery.outcome)
      if (!isCurrent() || saveSession.recovery !== recovery) throw new Error('The file recovery owner changed')
      await saveActions.completeSaveCommand(outcome, recovery.ticket, recovery.file)
    },
    prepareSaveRecovery: async view => {
      const recovery = saveSession.recovery, input = saveSession.controller.snapshot().input
      const assertCurrent = () => {
        saveSession.controller.assertView(view)
        if (!isCurrent() || saveSession.recovery !== recovery || saveSession.phase !== 'recovery' || recovery?.outcome.status !== 'saved' || !recovery.outcome.receipt || !recovery.file || saveSession.sourceReads.size || draftPresence.current(saveSession.controller.owner) || saveSession.controller.snapshot().input !== input) throw new Error('The saved recovery owner or input changed')
        if (selection.kind === 'account') assertActiveProfile(selection.token)
      }
      const verify = async () => { assertCurrent(); await verifyOwnedFileReceipt(recovery!.outcome.receipt!); assertCurrent() }
      await verify()
      const file = recovery!.file!
      // Read the saved Apply result, never the older bytes still displayed by a rejected strict owner
      const content = selection.kind === 'account' ? await readAccountSaveRecovery(selection.token, file) : await readGuestSaveRecovery(repository, file)
      await verify()
      return { copy: { filename: file.filename, original: { byteLength: file.original.byteLength, sha256: file.original.sha256 }, working: { byteLength: file.working.byteLength, sha256: file.working.sha256 }, ...content, storedPending: file.pendingForm, livePending: input ? JSON.parse(JSON.stringify(input)) : null }, verify, assertCurrent }
    },
    reloadSaveRecovery: async (view, confirmDiscard) => {
      const recovery = saveSession.recovery, input = saveSession.controller.snapshot().input
      const assertCurrent = () => {
        saveSession.controller.assertView(view)
        if (!isCurrent() || saveSession.recovery !== recovery || saveSession.phase !== 'recovery' || recovery?.outcome.status !== 'saved' || !recovery.outcome.receipt || saveSession.sourceReads.size || draftPresence.current(saveSession.controller.owner) || saveSession.controller.snapshot().input !== input) throw new Error('Another workspace owner or draft blocks recovery reload')
        if (selection.kind === 'account') assertActiveProfile(selection.token)
      }
      assertCurrent()
      await verifyOwnedFileReceipt(recovery!.outcome.receipt!); assertCurrent()
      if (!confirmDiscard()) return
      // Confirmation cannot confer authority across a delayed profile, pointer or unrelated draft change
      await verifyOwnedFileReceipt(recovery!.outcome.receipt!); assertCurrent()
      window.location.reload()
    },
    confirmSaveHydration: async view => {
      const hydration = saveSession.hydration
      const command = hydration && saveSession.recovery?.ticket.command
      saveSession.controller.assertView(view)
      if (hydration && (hydration.view !== view || hydration.generation !== version.current || !isCurrent() || draftPresence.current(saveSession.controller.owner))) throw new Error('The saved draft needs explicit reopening before more edits')
      if (!hydration && saveSession.phase !== 'idle') return
      // StrictMode repeats readiness for the same transferred view before its receipt check settles
      // Coalescing belongs to that exact hydration; a different owner still fails the guards
      if (hydration?.confirmation) return hydration.confirmation
      const confirm = async () => {
        if (hydration) {
          await hydration.completion.assertCurrent()
          if (hydration !== saveSession.hydration || hydration.generation !== version.current || !isCurrent() || draftPresence.current(saveSession.controller.owner)) throw new Error('Workspace changed during save hydration')
        }
        saveSession.controller.hydrated(view)
        saveSession.hydration = undefined
        saveSession.recovery = undefined
        saveSession.phase = 'idle'
        releasePendingFileCommand(command)
        if (selection.kind === 'account') requestSync(selection.token, 'quiet')
        const navigation = saveSession.navigation
        saveSession.navigation = undefined
        const snapshot = saveSession.controller.snapshot()
        // Navigation belongs to the captured request, not an asynchronous callback from the retired App
        if (navigation && !snapshot.dirty && snapshot.documentId === navigation.documentId && JSON.stringify(snapshot.input) === navigation.input && window.location.hash === navigation.sourceHash) writeNavigationRoute(navigation.destination, 'push')
      }
      const pending = confirm()
      if (hydration) hydration.confirmation = pending
      try { await pending } catch (error) {
        if (isCurrent() && hydration === saveSession.hydration) { saveSession.phase = 'recovery'; if (hydration) hydration.confirmation = undefined }
        throw error
      }
    },
  }
  const finishBuildImport = async (outcome: OwnedFileOutcome, command: OwnedFileCommand) => {
    if (!isCurrent() || pendingFileCommand.current !== command) throw new Error('The import owner was retired. Reopen its workspace to inspect the saved library.')
    buildInputSession.recovery = { outcome, command }
    if (outcome.status !== 'saved' || !outcome.receipt) {
      if (outcome.status === 'not-saved') { releasePendingFileCommand(command); buildInputSession.phase = 'idle'; buildInputSession.recovery = undefined }
      else buildInputSession.phase = 'recovery'
      refreshBuildPhase(value => value + 1)
      throw outcome.error ?? new Error('The library import outcome is uncertain. Keep the Build input and retry.')
    }
    try {
      // Keep the original input owner until receipt, selected successor and strict form version all agree
      const completion = await resolveOwnedFileReceipt(outcome.receipt)
      command.assertMayActivate()
      await completion.assertCurrent()
      command.assertMayActivate()
      const view = buildInputSession.view
      if (!view) throw new Error('The Build form is no longer mounted')
      buildInputSession.view = buildInputSession.controller.transfer(view)
      const generation = ++version.current
      buildInputSession.phase = 'hydrating'
      buildInputSession.hydration = { completion, generation }
      currentRepository.current = completion.repository
      setRepository(completion.repository)
      if (selection.kind === 'guest') {
        const next: WorkspaceSelection = { kind: 'guest', generation }
        current.current = next; setSelection(next); setGuest(completion.repository)
      }
      setOwnedGeneration(generation); setSuccessorPending(false)
    } catch (reason) {
      if (isCurrent()) { buildInputSession.phase = 'recovery'; refreshBuildPhase(value => value + 1) }
      throw new Error(`The mod was saved to the library. Build reopening is pending; keep your input for recovery. ${reason instanceof Error ? reason.message : String(reason)}`)
    }
  }
  const buildActions: BuildInputActions = {
    buildInputSession,
    importBuildSource: async (preview, expected) => {
      if (pendingFileCommand.current || !buildInputSession.view) throw new Error('Another file command is pending or the Build form is closed')
      const command = buildInputSession.controller.capture(buildInputSession.view, () => {
        if (!isCurrent() || draftPresence.current(buildInputSession.controller.owner)) throw new Error('The workspace or another open draft changed during mod import')
      })
      pendingFileCommand.current = command; buildInputSession.phase = 'staging'; refreshBuildPhase(value => value + 1)
      const outcome = await importOwnedLibrarySource(repository, preview, command, expected)
      await finishBuildImport(outcome, command)
    },
    retryBuildImport: async () => {
      if (!isCurrent()) throw new Error('The Build recovery owner was retired')
      if (buildInputSession.hydration && buildInputSession.view) return buildActions.confirmBuildHydration(buildInputSession.view)
      const recovery = buildInputSession.recovery
      if (!recovery) throw new Error('There is no Build import awaiting reconciliation')
      const outcome = await reconcileOwnedFileOutcome(recovery.outcome)
      if (!isCurrent() || buildInputSession.recovery !== recovery) throw new Error('The Build recovery owner changed')
      await finishBuildImport(outcome, recovery.command)
    },
    confirmBuildHydration: async view => {
      const hydration = buildInputSession.hydration
      const command = hydration && buildInputSession.recovery?.command
      const guard = () => {
        buildInputSession.controller.assertView(view)
        // Fresh forms attach to the existing planner while its ordinary saves can still be pending
        // Only receipt-backed transfers replace input ownership and must wait for other drafts and writes
        if (!isCurrent() || hydration !== buildInputSession.hydration || hydration && (draftPresence.current(buildInputSession.controller.owner) || hydration.generation !== version.current)) throw new Error('The workspace changed during Build reopening')
      }
      guard()
      if (!hydration && buildInputSession.phase !== 'idle') return
      // StrictMode can confirm the same transferred view twice while its receipt check is pending
      // Share only that exact hydration's work; every caller and completion still checks its captured owner
      if (hydration?.confirmation) return hydration.confirmation
      const confirm = async () => {
        if (hydration) { await hydration.completion.assertCurrent(); guard() }
        buildInputSession.controller.hydrated(view)
        buildInputSession.hydration = undefined; buildInputSession.recovery = undefined; buildInputSession.phase = 'idle'
        releasePendingFileCommand(command)
        if (selection.kind === 'account' && hydration) requestSync(selection.token, 'quiet')
      }
      const pending = confirm()
      if (hydration) hydration.confirmation = pending
      try { await pending }
      catch (error) {
        if (hydration && buildInputSession.hydration === hydration) hydration.confirmation = undefined
        throw error
      }
    },
  }
  if (reconciliationState && !['complete', 'cancelled'].includes(reconciliationState.phase) && reconciliation.current) {
    const owner = reconciliation.current
    // Initial loading owns no editable data. Keep any actual data choice or recovery in its focused review
    const initializing = selection.kind === 'guest' && reconciliationSource === 'This device' &&
      reconciliationState.action === undefined && reconciliationState.replacement?.state !== 'paused' && !reconciliationState.local?.meaningful &&
      ['inspecting', 'preparing', 'opening'].includes(reconciliationState.phase)
    const actions = {
      ...owner,
      async reconnect() {
        const token = currentProfileToken()
        if (!token || reconciliation.current !== owner) throw new ProfileChangedError()
        await reconnectProfile(token)
        await refreshReconciliationAccountName(token, owner).catch(() => {})
        assertActiveProfile(token)
        if (reconciliation.current !== owner) throw new ProfileChangedError()
        await owner.retry()
      },
      async backup() {
        const sink = await requestWorkspaceDownload()
        try { await owner.withPrivateBackup(snapshot => downloadWorkspaceBackup(snapshot, Promise.resolve(sink))) }
        catch (error) { await sink?.abort(error).catch(() => {}); throw error }
      },
    }
    const renderReconciliation = (previewDestination?: SigninPreviewDestination) => <SigninReconciliation embedded={initializing} previewDestination={previewDestination} accountName={reconciliationAccountName} sourceLabel={reconciliationSource} state={reconciliationState} actions={actions}/>
    return initializing ? <AccountStartupShell onDestination={destination => { accountStartupDestination.current = destination }}>{renderReconciliation}</AccountStartupShell> : <main className="panel workspace-entry">{renderReconciliation()}</main>
  }
  if (selection.kind === 'opening') return <LoadingScreen workspaceOpening detail="Opening saved workspace..."/>
  if (selection.kind === 'locked') return <main className="panel workspace-entry"><h1>Account workspace locked</h1><p>Unlock your account to reopen its saved data.</p><AccountView beforeAuthentication={beforeAuthentication} onOpenWorkspace={authenticated} onContinueLocal={continueLocal} localCopy={localCopy}/></main>
  if (selection.kind === 'guest' && accountEntry) return <main className="panel workspace-entry"><AccountView beforeAuthentication={beforeAuthentication} onOpenWorkspace={authenticated} onContinueLocal={continueLocal} localCopy={localCopy}/></main>
  // The loaded planner shell owns these notices; startup failures must present one recovery decision
  // Mounting the retained-branch monitor before admission also mistakes startup errors for older edits
  const notices = selection.kind === 'guest' ? <div className="workspace-notices">
    {successorPending && <section className="panel guest-recovery-notice" role="alert"><h2>A newer local workspace is ready</h2><p>Open drafts or pending file changes still belong to the original workspace. Finish or recover them before reopening the selected workspace.</p><Button tone="secondary" onClick={() => window.dispatchEvent(new Event(GUEST_ACTIVATED_EVENT))}>Reopen selected workspace</Button></section>}
    {guestRefreshError && <section className="panel guest-recovery-notice" role="alert"><h2>Could not check for a newer workspace</h2><p>{guestRefreshError}</p><p>Your open workspace has been kept.</p><Button tone="secondary" onClick={() => window.dispatchEvent(new Event(GUEST_ACTIVATED_EVENT))}>Retry workspace check</Button></section>}
    <GuestRecoveryNotice repository={repository} canReplace={() => current.current === selection && current.current.kind === 'guest' && !draftPresence.current()}/>
  </div> : null
  return <WorkspaceContext.Provider value={{ repository, localCopy, notices, ...(selection.kind === 'account' ? { token: selection.token } : {}), openAccount, authenticated, beforeAuthentication, reviewSigninReplacement, reconcileRecovery, continueLocal, reopenGuest, reopenAccount, readReferenceRetry: () => { if (!isCurrent()) throw new Error('The Reference retry owner was retired'); return referenceRetry.current }, rememberReferenceRetry: value => { if (!isCurrent()) throw new Error('The Reference retry owner was retired'); referenceRetry.current = value && { ...value } }, readModLibraryResult: () => { if (!isCurrent()) throw new Error('The mod import result owner was retired'); return modLibraryResult.current && copyModLibraryResult(modLibraryResult.current) }, clearModLibraryResult: () => { if (!isCurrent()) throw new Error('The mod import result owner was retired'); modLibraryResult.current = undefined }, registerDraftPresence, flushSync, syncState, retrySync, ...editorActions, ...saveActions, ...buildActions }}><ErrorBoundary key={`${workspaceSelectionKey(selection)}:${ownedGeneration}`} recoveryDownload={() => downloadCapturedWorkspace(repository)} onRenderFailure={editorHandoff && (() => stopEditorHandoff(editorHandoff))}>{children}</ErrorBoundary></WorkspaceContext.Provider>
}
