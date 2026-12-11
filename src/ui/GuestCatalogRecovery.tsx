import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { BUNDLED_CATALOGS } from '../catalog/bundled'
import { createBlankLocalData } from '../domain/local-data'
import { Button, InlineNotice } from './components'
import { DefinitionProvider } from './definitions'
import { NavigationLink } from './NavigationLink'
import { routeForDestination, useNavigation } from './navigation'
import { ReferenceView } from './ReferenceView'

const WorldMapView = lazy(() => import('./WorldMapView'))

export function GuestCatalogRecovery({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  const navigation = useNavigation()
  const mainRef = useRef<HTMLElement>(null)
  const { registerMainScroller } = navigation
  useLayoutEffect(() => {
    if (mainRef.current) return registerMainScroller(mainRef.current)
  }, [registerMainScroller])
  const { page, query, overlays } = navigation.route
  // This supplies empty lookup indexes only to bundled catalog views. It must never become planner state
  const [catalogIndexes] = useState(() => createBlankLocalData())
  const ref = page.page === 'reference' && page.view === 'detail' ? page.ref : undefined
  const reference = page.page === 'reference' && !query['library-mod'] && (
    page.view === 'list' || (ref?.kind === 'catalog' &&
      BUNDLED_CATALOGS.some(catalog => catalog.id === ref.catalogId && catalog.revisionId === ref.catalogRevisionId))
  )
  const baseMap = page.page === 'map' && !query.gameSetup && (!query.mods || query.mods.every(mod => mod === 'none'))
  const browsingOverlay = overlays.every(overlay => overlay.kind === 'definition-picker')

  return <main className="workspace-entry content stack" ref={mainRef}>
    <InlineNotice title="Playthrough data unavailable" tone="warning">
      <p>CryKit couldn't check your saved records. You can browse the base-game Reference and World Map while saving is paused.</p>
      <Button disabled={retrying} onClick={onRetry}>{retrying ? 'Checking records...' : 'Retry'}</Button>
    </InlineNotice>
    <nav aria-label="Base-game browsing" className="cluster">
      <NavigationLink className="button button--quiet" route={routeForDestination('reference')} onNavigate={navigation.navigate}>Reference</NavigationLink>
      <NavigationLink className="button button--quiet" route={{ ...routeForDestination('map'), query: { mods: ['none'] } }} onNavigate={navigation.navigate}>World Map</NavigationLink>
    </nav>
    {(!browsingOverlay || (!reference && !baseMap)) && <h1>This page needs your saved records</h1>}
    <DefinitionProvider catalogs={BUNDLED_CATALOGS} localData={catalogIndexes}>
      {browsingOverlay && reference && <ReferenceView catalogs={BUNDLED_CATALOGS} localData={catalogIndexes}/>}
      {browsingOverlay && baseMap && <Suspense fallback={<p role="status">Opening world map...</p>}><WorldMapView catalogs={BUNDLED_CATALOGS}/></Suspense>}
    </DefinitionProvider>
  </main>
}
