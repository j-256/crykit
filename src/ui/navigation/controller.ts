import { bundledEntityRouteName, type EntityRouteNameResolver } from '../entity-route-names'
import { entityDefinitionKey } from '../../domain/core'
import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { type AppRoute, type Destination, BUILDS_ROUTE } from './types.ts'
import { parseAppRoute, formatAppRoute, browserRouteHref, readBrowserRoute, isCurrentRouteHref } from './routes.ts'
import { routeTitle, isRouteWithin, parentRoute, routeDestination } from './hierarchy.ts'
import { navigationState, withNavigationState, NAVIGATION_EVENT, replaceCanonicalHref, writeRouteHistory } from './history.ts'
import { useDestinationScroll } from './destination-scroll.ts'

export interface NavigationBlocker {
  readonly owner?: symbol
  readonly scope: AppRoute
  readonly matchQuery?: boolean
  readonly blocked: () => boolean
  readonly onBlocked?: (to: AppRoute) => void
  readonly allows?: (to: AppRoute) => boolean
}

export interface NavigationController {
  readonly route: AppRoute
  readonly destination: Destination
  readonly navigate: (route: AppRoute, options?: { readonly replace?: boolean; readonly scrollToStart?: boolean }) => boolean
  readonly close: () => boolean
  readonly href: (route: AppRoute) => string
  readonly registerBlocker: (blocker: NavigationBlocker) => () => void
  readonly hasOpenDraft: (exceptOwner?: symbol) => boolean
  readonly registerMainScroller: (element: HTMLElement) => () => void
}

export function useNavigationController(options: { readonly resolvePersonalName?: (id: string) => string | undefined; readonly resolveEntityName?: EntityRouteNameResolver; readonly shouldBlock?: (from: AppRoute, to: AppRoute) => boolean; readonly onBlocked?: (to: AppRoute) => void } = {}): NavigationController {
  const [route, setRoute] = useState(() => typeof window === 'undefined' ? BUILDS_ROUTE : readBrowserRoute())
  const { registerMainScroller, trackDestinationScroll } = useDestinationScroll(route)
  const acceptedRef = useRef(route)
  const acceptedIndexRef = useRef(0)
  const pendingReversalRef = useRef<{ readonly index: number; readonly hash: string } | undefined>(undefined)
  const blockersRef = useRef(new Set<NavigationBlocker>())
  const optionsRef = useRef(options)
  optionsRef.current = options

  const detailRef = route.page.page === 'reference' && route.page.view === 'detail' ? route.page.ref : undefined
  const detailName = detailRef?.kind === 'catalog' ? (options.resolveEntityName ?? bundledEntityRouteName)(detailRef, 'title') : detailRef && options.resolvePersonalName?.(detailRef.definitionId)
  useEffect(() => {
    document.title = routeTitle(route, detailName)
  }, [route, detailName])

  const blocked = useCallback((from: AppRoute, to: AppRoute) => {
    if (optionsRef.current.shouldBlock?.(from, to)) { optionsRef.current.onBlocked?.(to); return true }
    for (const blocker of blockersRef.current) {
      if (!blocker.blocked() || isRouteWithin(to, blocker.scope, blocker.matchQuery) || blocker.allows?.(to)) continue
      blocker.onBlocked?.(to)
      return true
    }
    return false
  }, [])

  const href = useCallback((value: AppRoute) => formatAppRoute(value, optionsRef.current.resolveEntityName), [])

  const canCanonicalize = useCallback((value: AppRoute) => {
    // Only the validated public read can choose a hosted kind, including when an Update changes it
    if (value.page.page === 'hosted-share') return false
    const refs = [...('ref' in value.page ? [value.page.ref] : []), ...value.overlays.flatMap(overlay => 'ref' in overlay ? [overlay.ref] : [])]
    const resolve = optionsRef.current.resolveEntityName ?? bundledEntityRouteName
    // Missing exact sources keep the incoming descriptive slug until that source resolves
    return refs.every(ref => ref.kind === 'personal' || resolve(ref) !== undefined)
  }, [])

  const accept = useCallback((next: AppRoute) => {
    const sourceRef = next.page.page === 'reference' && next.page.view === 'detail' && next.page.ref.kind === 'catalog' ? optionsRef.current.resolveEntityName?.sourceRef?.(next.page.ref) : undefined
    const canonical = { ...next, ...(next.legacy ? { legacy: undefined } : {}), ...(sourceRef ? { page: { page: 'reference' as const, view: 'detail' as const, ref: sourceRef } } : {}) }
    acceptedRef.current = canonical
    setRoute(canonical)
    const canonicalHash = browserRouteHref(canonical, optionsRef.current.resolveEntityName)
    // Canonical slugs replace the current URL without adding a history entry or discarding state
    if (canonical.page.page !== 'unresolved' && canCanonicalize(canonical) && !isCurrentRouteHref(canonicalHash)) replaceCanonicalHref(canonical, canonicalHash)
  }, [href, canCanonicalize])

  useEffect(() => {
    const page = acceptedRef.current.page
    const sourceRef = page.page === 'reference' && page.view === 'detail' && page.ref.kind === 'catalog' ? optionsRef.current.resolveEntityName?.sourceRef?.(page.ref) : undefined
    if (sourceRef && 'ref' in page && entityDefinitionKey(sourceRef) !== entityDefinitionKey(page.ref)) { accept(acceptedRef.current); return }
    const canonicalHash = browserRouteHref(acceptedRef.current, optionsRef.current.resolveEntityName)
    if (acceptedRef.current.page.page !== 'unresolved' && canCanonicalize(acceptedRef.current) && !isCurrentRouteHref(canonicalHash)) replaceCanonicalHref(acceptedRef.current, canonicalHash)
  }, [accept, href, canCanonicalize, options.resolveEntityName])

  useEffect(() => {
    const existing = navigationState(window.history.state)
    const initialIndex = existing?.index ?? 0
    acceptedIndexRef.current = initialIndex
    if (!existing) window.history.replaceState(withNavigationState(window.history.state, { index: initialIndex }), '', window.location.href)
    if (acceptedRef.current.legacy) accept(acceptedRef.current)
    const restore = (event: Event) => {
      const next = readBrowserRoute()
      const nextHash = href(next)
      const state = navigationState(event instanceof PopStateEvent ? event.state : window.history.state)
      const pending = pendingReversalRef.current
      if (pending) {
        // A blocked traversal produces more events while reversing; accept only the original entry
        if ((state?.index === pending.index || !state) && nextHash === pending.hash) {
          pendingReversalRef.current = undefined
          if (state) acceptedIndexRef.current = state.index
          accept(next)
        }
        return
      }
      const previousIndex = acceptedIndexRef.current
      const traversal = event.type === 'popstate' && state !== undefined
      if (!next.legacy && nextHash === href(acceptedRef.current)) {
        if (state && state.index !== previousIndex) trackDestinationScroll(acceptedRef.current, next, previousIndex, state.index, traversal)
        // The same bare address can represent a restored search and an explicit reset in adjacent history entries
        const revisitList = traversal && state.index !== previousIndex && (next.page.page === 'reference' || next.page.page === 'inventory') && next.page.view === 'list' && !Object.keys(next.query).length
        if (revisitList || !isCurrentRouteHref(browserRouteHref(next, optionsRef.current.resolveEntityName))) accept(next)
        if (state) acceptedIndexRef.current = state.index
        return
      }
      if (blocked(acceptedRef.current, next)) {
        // Reverse traversal instead of replacing its URL, preserving the browser's forward/back stack
        const delta = state ? acceptedIndexRef.current - state.index : -1
        pendingReversalRef.current = { index: acceptedIndexRef.current, hash: href(acceptedRef.current) }
        window.history.go(delta || -1)
        return
      }
      const nextIndex = state?.index ?? previousIndex + 1
      trackDestinationScroll(acceptedRef.current, next, previousIndex, nextIndex, traversal)
      if (state) acceptedIndexRef.current = state.index
      else {
        // Manual hash writes have no app index, so mark the newly accepted entry before later reversal
        window.history.replaceState(withNavigationState(window.history.state, { index: nextIndex }), '', window.location.href)
        acceptedIndexRef.current = nextIndex
      }
      accept(next)
    }
    window.addEventListener('popstate', restore)
    window.addEventListener('hashchange', restore)
    window.addEventListener(NAVIGATION_EVENT, restore)
    return () => {
      window.removeEventListener('popstate', restore)
      window.removeEventListener('hashchange', restore)
      window.removeEventListener(NAVIGATION_EVENT, restore)
    }
  }, [accept, blocked, href, trackDestinationScroll])

  const navigate = useCallback<NavigationController['navigate']>((next, navigateOptions) => {
    if (blocked(acceptedRef.current, next)) return false
    const replace = navigateOptions?.replace === true
    const nextIndex = writeRouteHistory(next, replace, false, optionsRef.current.resolveEntityName)
    trackDestinationScroll(acceptedRef.current, next, acceptedIndexRef.current, nextIndex, false, navigateOptions?.scrollToStart)
    acceptedIndexRef.current = nextIndex
    accept(next)
    return true
  }, [accept, blocked, trackDestinationScroll])

  const close = useCallback(() => {
    const currentState = navigationState(window.history.state)
    if (acceptedRef.current.page.page === 'settings' && acceptedRef.current.overlays.length === 0) {
      const returnRoute = currentState?.returnHash ? parseAppRoute(currentState.returnHash) : BUILDS_ROUTE
      if (blocked(acceptedRef.current, returnRoute)) return false
      if (currentState?.returnIndex !== undefined && currentState.returnIndex !== acceptedIndexRef.current) {
        window.history.go(currentState.returnIndex - acceptedIndexRef.current)
        return true
      }
      return navigate(returnRoute, { replace: true })
    }
    const parent = parentRoute(acceptedRef.current)
    if (!parent || blocked(acceptedRef.current, parent)) return false
    if (currentState?.parentHash === href(parent)) { window.history.back(); return true }
    // Directly opened descendants may have no parent entry; replace rather than leave the application
    return navigate(parent, { replace: true })
  }, [blocked, navigate, href])

  const registerBlocker = useCallback((blocker: NavigationBlocker) => {
    blockersRef.current.add(blocker)
    return () => blockersRef.current.delete(blocker)
  }, [])

  const hasOpenDraft = useCallback((exceptOwner?: symbol) => [...blockersRef.current].some((blocker) => (!exceptOwner || blocker.owner !== exceptOwner) && blocker.blocked()), [])

  return useMemo(() => ({ route, destination: routeDestination(route), navigate, close, href, registerBlocker, hasOpenDraft, registerMainScroller }), [close, navigate, registerBlocker, hasOpenDraft, registerMainScroller, href, options.resolveEntityName, route])
}
