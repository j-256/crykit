import { useSyncExternalStore } from 'react'

const COMPACT_BUILD_QUERY = '(max-width: 820px)'

function subscribe(listener: () => void) {
  const query = window.matchMedia?.(COMPACT_BUILD_QUERY)
  query?.addEventListener('change', listener)
  return () => query?.removeEventListener('change', listener)
}

export function useCompactBuildLayout() {
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(COMPACT_BUILD_QUERY).matches ?? false, () => false)
}
