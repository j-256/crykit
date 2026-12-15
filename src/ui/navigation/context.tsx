import { createContext, type PropsWithChildren, useContext } from 'react'
import type { NavigationController } from './controller.ts'

// Keep routing code in the controller and blocker. Runtime dependencies here
// could replace the provider and discard open forms on a shared module update
const NavigationContext = createContext<NavigationController | undefined>(undefined)

export function NavigationProvider({ controller, children }: PropsWithChildren<{ readonly controller: NavigationController }>) {
  return <NavigationContext.Provider value={controller}>{children}</NavigationContext.Provider>
}

export function useNavigation(): NavigationController {
  const value = useContext(NavigationContext)
  if (!value) throw new Error('NavigationProvider is required')
  return value
}
