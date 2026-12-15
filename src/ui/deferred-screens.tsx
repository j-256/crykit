import { lazy, Suspense, useState, type ComponentType } from 'react'
import { InlineNotice } from './components'

// A top-level component lets Fast Refresh register these factory exports as screens
function OpeningScreen({ label }: { label: string }) {
  return <p role="status" data-screen-loading>Opening {label}...</p>
}

// Keep the boundary inside each screen so waiting for research never hides the retained Build editor
// A failed import must leave that draft mounted and must never trigger an automatic page reload
function deferredScreen<Props extends object>(label: string, load: () => Promise<ComponentType<Props>>) {
  const LazyScreen = lazy(async () => {
    try { return { default: await load() } }
    catch {
      console.error('crykit_screen_failure', { code: 'SCREEN_IMPORT_FAILED', screen: label })
      return { default: () => <InlineNotice title={`Could not open ${label}`} tone="warning">Check your connection. Save any open edits before reloading CryKit.</InlineNotice> }
    }
  })
  return function DeferredScreen(props: Props) {
    // Re-evaluating this module creates another lazy type. Replacing it would
    // unmount an open form and its draft guard even when its module can refresh
    const [Screen] = useState(() => LazyScreen)
    return <Suspense fallback={<OpeningScreen label={label}/>}><Screen {...props}/></Suspense>
  }
}

export const BuildsView = deferredScreen('Builds', () => import('./BuildsView').then(module => module.BuildsView))
export const TeamsView = deferredScreen('Teams', () => import('./TeamsView').then(module => module.TeamsView))
export const GearFinder = deferredScreen('gear sources', () => import('./GearFinder').then(module => module.GearFinder))
export const CharactersView = deferredScreen('Characters', () => import('./CharactersView').then(module => module.CharactersView))
export const GearCountSheet = deferredScreen('gear counts', () => import('./InventoryView').then(module => module.GearCountSheet))
export const StockObservationSheet = deferredScreen('inventory observation', () => import('./InventoryView').then(module => module.StockObservationSheet))
export const InventoryView = deferredScreen('Inventory', () => import('./InventoryView').then(module => module.InventoryView))
export const ReferenceView = deferredScreen('Reference', () => import('./ReferenceView').then(module => module.ReferenceView))
export const DataPanel = deferredScreen('Data & Settings', () => import('./DataPanel').then(module => module.DataPanel))
export const QuintarBreedingView = deferredScreen('Quintar breeding', () => import('./QuintarBreedingView').then(module => module.QuintarBreedingView))
export const HostedSharedView = deferredScreen('shared content', () => import('./PublicSharedView').then(module => module.HostedSharedView))
export const PublicSharedView = deferredScreen('shared content', () => import('./PublicSharedView').then(module => module.PublicSharedView))
export const AccountView = deferredScreen('Account', () => import('./account/AccountView').then(module => module.AccountView))
export const SigninReconciliation = deferredScreen('account review', () => import('./account/SigninReconciliation').then(module => module.SigninReconciliation))
export const ConflictPanel = deferredScreen('conflicts', () => import('./account/ConflictPanel').then(module => module.ConflictPanel))
