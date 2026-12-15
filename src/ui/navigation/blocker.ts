import { useEffect, useRef } from 'react'
import type { AppRoute } from './types.ts'
import { formatAppRoute } from './routes.ts'
import { useNavigation } from './context.tsx'

export function useNavigationBlocker(scope: AppRoute, dirty: boolean | (() => boolean), onBlocked?: (to: AppRoute) => void, allows?: (to: AppRoute) => boolean, matchQuery = false, owner?: symbol): void {
  const { registerBlocker } = useNavigation()
  const dirtyRef = useRef(dirty)
  const blockedRef = useRef(onBlocked)
  const allowsRef = useRef(allows)
  dirtyRef.current = dirty
  blockedRef.current = onBlocked
  allowsRef.current = allows
  const scopeHash = formatAppRoute(scope)
  // Keep the guard registered for a stable route while callbacks read the latest draft state
  useEffect(() => registerBlocker({ scope, matchQuery, owner, blocked: () => typeof dirtyRef.current === 'function' ? dirtyRef.current() : dirtyRef.current, onBlocked: to => blockedRef.current?.(to), allows: (to) => allowsRef.current?.(to) ?? false }), [registerBlocker, scopeHash, matchQuery, owner])
}
