import { downloadBytes } from './model'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react'
import type { ImportPreview } from '../interchange/types'
import { BuildInputController, type BuildInputField, type BuildInputView } from '../workspace/build-input-controller'
import type { OwnedFileCommand, OwnedFileCompletion, OwnedFileOutcome } from '../workspace/owned-file-command'
import { useWorkspace } from './workspace-context'
import { Button, InlineNotice } from './components'

export interface BuildInputSession {
  readonly controller: BuildInputController
  scope?: string
  view?: BuildInputView
  attachment?: symbol
  phase: 'idle' | 'staging' | 'hydrating' | 'recovery'
  hydration?: { readonly completion: OwnedFileCompletion; readonly generation: number; confirmation?: Promise<void> }
  recovery?: { readonly outcome: OwnedFileOutcome; readonly command: OwnedFileCommand }
}
export const createBuildInputSession = (): BuildInputSession => ({ controller: new BuildInputController(), phase: 'idle' })
export interface BuildInputActions {
  readonly buildInputSession: BuildInputSession
  importBuildSource(preview: ImportPreview, expected: { readonly id: string; readonly revision: number }): Promise<void>
  confirmBuildHydration(view: BuildInputView): Promise<void>
  retryBuildImport(): Promise<void>
}
interface BuildInputContextValue {
  readonly controller: BuildInputController
  readonly view: BuildInputView
  readonly pending: boolean
  readonly isAttached: () => boolean
}
const BuildInputContext = createContext<BuildInputContextValue | undefined>(undefined)
export const useBuildInput = () => useContext(BuildInputContext)
export function useBuildInputState<T>(key: BuildInputField, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const context = useBuildInput()
  const [value, setValue] = useState<T>(() => {
    const make = () => typeof initial === 'function' ? (initial as () => T)() : initial
    return context ? context.controller.read(context.view, key, make) : make()
  })
  const latest = useRef(value)
  latest.current = value
  const update: Dispatch<SetStateAction<T>> = next => {
    // A replacement can own the same logical view. A late setter from the old
    // component would edit the stored fields without updating the visible form
    if (context && !context.isAttached()) throw new Error('This Build form was retired')
    const resolved = typeof next === 'function' ? (next as (value: T) => T)(latest.current) : next
    // Store at event time so a completion cannot transfer an older render's input
    context?.controller.edit(context.view, key, resolved)
    latest.current = resolved; setValue(resolved)
  }
  return [value, update]
}
export function BuildInputProvider({ children, scope }: { readonly children: ReactNode; readonly scope: string }) {
  const workspace = useWorkspace(), session = workspace.buildInputSession
  const view = useMemo(() => {
    if (session.scope !== scope) {
      if (session.phase !== 'idle') throw new Error('Keep the importing Build open until its outcome is known')
      session.controller.revoke(); session.view = undefined; session.scope = scope
    }
    return session.view ?? (session.view = session.controller.attach())
  }, [scope, session])
  const [error, setError] = useState<string>()
  const [retrying, setRetrying] = useState(false)
  const [ready, setReady] = useState(!session.hydration)
  const mounted = useRef(true)
  useEffect(() => {
    const attachment = Symbol('build-form')
    session.attachment = attachment
    mounted.current = true
    void workspace.confirmBuildHydration(view).then(() => { if (mounted.current) setReady(true) }).catch(reason => { if (mounted.current) { setReady(false); setError(reason instanceof Error ? reason.message : String(reason)) } })
    return () => {
      mounted.current = false
      // A same-scope replacement can attach before the old cleanup runs, even
      // with a different mounted ref. Only the last attachment may release input
      queueMicrotask(() => {
        if (session.attachment !== attachment) return
        session.attachment = undefined
        if (session.view !== view || session.phase !== 'idle') return
        session.controller.release(view)
        session.view = undefined
      })
    }
  }, [view])
  // No loaded planner state is installed here; the new App already owns the verified successor
  const value = { controller: session.controller, view, pending: !ready || session.phase !== 'idle', isAttached: () => mounted.current }
  const recovery = session.phase === 'recovery' && session.recovery
  const saved = recovery && recovery.outcome.status === 'saved' || Boolean(session.hydration)
  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      // Initial form reopening can fail without any import receipt to reconcile
      if (session.recovery || session.hydration) await workspace.retryBuildImport()
      else await workspace.confirmBuildHydration(view)
      if (mounted.current) { setError(undefined); setReady(true) }
    }
    catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (mounted.current) setRetrying(false) }
  }
  // Recovery belongs to the form owner, outside its disabled fieldsets and any dismissible picker
  return <BuildInputContext.Provider value={value}>{(error || recovery) && <section aria-label="Build import recovery"><InlineNotice title="Build input needs recovery" tone="warning"><p>{saved ? 'The mod is saved in your library. Your Build is still unsaved.' : recovery ? 'The import outcome needs checking. Your Build input is kept here.' : 'This Build could not be reopened. If you have unsaved edits, try downloading them before reloading the page.'}</p>{error && <p>{error}</p>}<BuildInputRecoveryDownload/><Button disabled={retrying} type="button" onClick={() => void retry()}>Retry reopening</Button></InlineNotice></section>}{children}</BuildInputContext.Provider>
}

export function BuildInputRecoveryDownload() {
  const input = useBuildInput(), workspace = useWorkspace()
  const [error, setError] = useState<string>()
  if (!input) return null
  return <><Button type="button" tone="secondary" onClick={() => {
    try {
      if (!workspace.isCurrent()) throw new Error('This Build is no longer connected to its workspace')
      const values = input.controller.recoveryInput(input.view)
      // Inert recovery values omit live owner identity, receipts, callbacks, and repository permissions
      downloadBytes(new TextEncoder().encode(JSON.stringify({ format: 'crykit-build-input-recovery', version: 1, values }, null, 2)), 'build-input-recovery.json', 'application/json')
      setError(undefined)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }}>Download Build input</Button>{error && <p role="alert">Build input could not be downloaded: {error}</p>}</>
}
