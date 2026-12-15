import { createContext, useContext } from 'react'
import type { WorkspaceContextValue } from './WorkspaceProvider'

// A deferred screen can refresh the provider module while a consumer still uses the old hooks
// Keep the context outside that module graph so both renders see the same captured workspace
export const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(undefined)
export function useOptionalWorkspace(): WorkspaceContextValue | undefined { return useContext(WorkspaceContext) }
export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('A captured workspace is required')
  return value
}
