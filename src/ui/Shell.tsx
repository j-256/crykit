import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import crystalCricketUrl from '../assets/crystal-cricket.svg'
import { APP_TAGLINE } from '../branding'
import type { CatalogSnapshot, LocalData, PlaythroughId, ScenarioId } from '../domain/types'
import { ContextSelectors } from './ContextSelectors'
import { DevelopmentRefresh } from './DevelopmentRefresh'
import { Icon, type IconName } from './icons'
import { IconButton } from './components'
import { Sheet } from './Sheet'
import { UniversalSearch, type UniversalSearchHandle } from './UniversalSearch'
import { NavigationLink } from './NavigationLink'
import { ProgressBoards } from './ProgressBoards'
import { modEditorView } from './mod-workspace'
import { ModWorkspaceLinks } from './ModWorkspaceLinks'
import type { useWorkspace } from './workspace-context'
import { SyncStatus } from './account/SyncStatus'
import { CloudServiceNotice } from './CloudServiceNotice'
import { PreviewNotice } from './PreviewNotice'
import { WorkspaceHeaderContext } from './WorkspaceHeader'
import { parseAppRoute, routeDestination, routeForDestination, routeWithOverlay, useNavigation, type AppRoute, type Destination } from './navigation'

export type { Destination } from './navigation'

interface MenuDestination { readonly id: Destination | 'party-plans'; readonly label: string; readonly icon: IconName }

const ACCOUNT_ROUTE: AppRoute = { page: { page: 'settings', section: 'account' }, overlays: [], query: {} }
const DATA_ROUTE: AppRoute = { page: { page: 'settings', section: 'data' }, overlays: [], query: {} }
const SCROLL_EDGE_TOLERANCE_PX = 1
const MAX_PINNED_HEADER_SHARE = 0.5

const MAIN_DESTINATIONS: readonly MenuDestination[] = [
  { id: 'builds', label: 'Builds', icon: 'sword' },
  { id: 'teams', label: 'Teams', icon: 'team' },
  { id: 'reference', label: 'Reference', icon: 'tome' },
  { id: 'map', label: 'World Map', icon: 'compass' },
  { id: 'mods', label: 'Mods', icon: 'edit' },
  { id: 'save-editor', label: 'Save Editor', icon: 'archive' },
]
const TRACKING_DESTINATIONS: readonly MenuDestination[] = [
  { id: 'characters', label: 'Characters', icon: 'character' },
  { id: 'party-plans', label: 'Party plans', icon: 'team' },
  { id: 'inventory', label: 'Inventory', icon: 'chest' },
  { id: 'progress', label: 'Progress', icon: 'crystal' },
]

function positionSidebarLabels(rail: HTMLElement, includeInactive = false) {
  for (const control of rail.querySelectorAll<HTMLElement>(includeInactive ? '.nav-link' : '.nav-link:hover, .nav-link:focus')) {
    const bounds = control.getBoundingClientRect()
    const menu = control.closest('.menu-window')?.getBoundingClientRect()
    const visible = !menu || (bounds.bottom > menu.top && bounds.top < menu.bottom)
    control.style.setProperty('--rail-label-center-y', `${bounds.top + bounds.height / 2}px`)
    control.style.setProperty('--rail-label-visibility', visible ? 'visible' : 'hidden')
  }
}

function SidebarNavigation({ children }: { children: ReactNode }) {
  const menuRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ above: false, below: false })
  useEffect(() => {
    const menu = menuRef.current
    const content = contentRef.current
    if (!menu || !content) return
    const measure = () => {
      const above = menu.clientHeight > 0 && menu.scrollTop > SCROLL_EDGE_TOLERANCE_PX
      const below = menu.clientHeight > 0 && menu.scrollHeight - menu.clientHeight - menu.scrollTop > SCROLL_EDGE_TOLERANCE_PX
      setEdges(previous => previous.above === above && previous.below === below ? previous : { above, below })
    }
    measure()
    // Group expansion changes content height without resizing the scroll viewport
    const observer = new ResizeObserver(measure)
    observer.observe(menu)
    observer.observe(content)
    menu.addEventListener('scroll', measure, { passive: true })
    return () => { observer.disconnect(); menu.removeEventListener('scroll', measure) }
  }, [])
  // Decorative cues expose overflow when platform scrollbars hide without adding keyboard stops
  return <div className="rail__navigation">
    <nav aria-label="Primary navigation" className="menu-window" ref={menuRef}><div ref={contentRef}>{children}</div></nav>
    {edges.above && <span aria-hidden="true" className="rail__scroll-cue rail__scroll-cue--above"><Icon name="arrow-up"/><span>More above</span></span>}
    {edges.below && <span aria-hidden="true" className="rail__scroll-cue rail__scroll-cue--below"><Icon name="arrow-down"/><span>More below</span></span>}
  </div>
}

function SidebarGroup({ item, activeSection, railExpanded, expandRail, children }: { item: MenuDestination; activeSection?: string; railExpanded: boolean; expandRail: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(Boolean(activeSection))
  const [previousSection, setPreviousSection] = useState(activeSection)
  if (activeSection !== previousSection) {
    // Reveal the current link on direct navigation and history changes, preserving the focused DOM node
    setPreviousSection(activeSection)
    setOpen(Boolean(activeSection))
  }
  const expanded = railExpanded && open
  const listId = `sidebar-${item.id}-pages`
  return <li>
    <button aria-controls={listId} aria-expanded={expanded} className="nav-link nav-group" onClick={() => {
      if (!railExpanded) expandRail()
      setOpen(!expanded)
    }} title={item.label} type="button"><Icon name={item.icon}/><span>{item.label}</span><Icon className="nav-group__chevron" name="chevron-down"/></button>
    <div hidden={!expanded} id={listId}>{children}</div>
  </li>
}

function Brand() {
  return <div className="brand">
    <span className="brand__mark"><Icon name="crystal" /></span>
    <span>
      <strong className="brand__name">
        <span>Crystal </span>
        <span className="brand__kit"><span>Kit</span><img alt="" className="brand__cricket" src={crystalCricketUrl}/></span>
      </strong>
      <span className="brand__tagline">{APP_TAGLINE}</span>
    </span>
  </div>
}

interface LoadedShellProps {
  accountPending?: false
  localData: LocalData
  catalogs: readonly CatalogSnapshot[]
  destination: Destination
  saveState: 'saved' | 'saving' | 'unsaved' | 'error'
  pendingLocalChanges?: boolean
  contextBusy: boolean
  developmentRefreshBlocked: boolean
  onDevelopmentRefresh: () => void
  onSelectPlaythrough: (id: PlaythroughId) => Promise<void>
  onSelectScenario: (id: ScenarioId | null) => Promise<void>
  workspace: Pick<ReturnType<typeof useWorkspace>, 'notices' | 'token' | 'syncState' | 'retrySync'>
}

export function Shell({ children, ...props }: { children: ReactNode } & (LoadedShellProps | { accountPending: true })) {
  const navigation = useNavigation()
  const { registerMainScroller } = navigation
  const loaded = props.accountPending ? undefined : props
  const workspace = loaded?.workspace
  const destination = loaded?.destination ?? navigation.destination
  const [sidebarExpanded, setSidebarExpanded] = useState(true)
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false)
  const [headerTarget, setHeaderTarget] = useState<HTMLElement | null>(null)
  const [unsavedObject, setUnsavedObject] = useState(false)
  const [primaryTarget, setPrimaryTarget] = useState<HTMLElement | null>(null)
  const [titleTarget, setTitleTarget] = useState<HTMLElement | null>(null)
  const contextRef = useRef<HTMLElement>(null)
  const mobileHeaderRef = useRef<HTMLElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const pendingDestinationFocus = useRef<Element | null | undefined>(undefined)
  const bottomNavRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => { if (mainRef.current) return registerMainScroller(mainRef.current) }, [registerMainScroller])
  const partyPage = navigation.route.page.page === 'builds' && ['teams', 'scenario', 'scenario-new'].includes(navigation.route.page.view)
  const tracking = (navigation.route.page.page === 'teams' && navigation.route.page.view === 'adopt') || partyPage || TRACKING_DESTINATIONS.some(item => item.id === destination)
  const headerSlots = useMemo(() => props.accountPending || tracking ? null : { active: true, target: headerTarget, primaryTarget, setPrimaryTarget, titleTarget, setTitleTarget, setUnsavedObject }, [props.accountPending, tracking, headerTarget, primaryTarget, titleTarget])
  const activeDestination = navigation.route.page.page === 'settings' ? undefined : partyPage ? 'party-plans' : destination
  const searchOpen = navigation.route.overlays.some((overlay) => overlay.kind === 'search')
  const searchRef = useRef<UniversalSearchHandle>(null)
  const page = navigation.route.page
  const accountPage = page.page === 'settings' && page.section === 'account'
  const focusPage = useCallback((preventScroll: boolean) => {
    const heading = Array.from(mainRef.current?.querySelectorAll<HTMLElement>('h1') ?? []).find(element => element.getClientRects().length > 0)
    const target = heading ?? contentRef.current
    if (!target) return
    target.tabIndex = -1
    target.focus({ preventScroll })
  }, [])
  useEffect(() => {
    if (pendingDestinationFocus.current === undefined) return
    let observer: MutationObserver | undefined
    // More must release native dialog focus before the destination can take it
    const frame = window.requestAnimationFrame(() => {
      const previousFocus = pendingDestinationFocus.current
      pendingDestinationFocus.current = undefined
      const active = document.activeElement
      // A destination control can receive focus before the scheduled handoff
      if (active !== previousFocus && mainRef.current?.contains(active)) return
      focusPage(true)
      const content = contentRef.current
      // A deferred destination can have only a loading message at the first frame
      // Transfer focus once its heading mounts, unless the user already moved elsewhere
      if (content && document.activeElement === content && content.querySelector('[data-screen-loading]')) {
        observer = new MutationObserver(() => {
          if (content.querySelector('[data-screen-loading]')) return
          observer?.disconnect()
          if (document.activeElement === content) focusPage(true)
        })
        observer.observe(content, { childList: true, subtree: true })
      }
    })
    return () => { window.cancelAnimationFrame(frame); observer?.disconnect() }
  }, [focusPage, navigation.route])
  const chooseDestination = (next: AppRoute) => {
    const changesDestination = page.page !== next.page.page ||
      (page.page === 'settings' && next.page.page === 'settings' && page.section !== next.page.section)
    const previousFocus = document.activeElement
    if (navigation.navigate(next, { scrollToStart: true }) && changesDestination) pendingDestinationFocus.current = previousFocus
    // Close even when a draft guard keeps the page so its recovery choices remain visible
    setMobileNavigationOpen(false)
  }
  const openAccount = () => chooseDestination(ACCOUNT_ROUTE)
  const referenceEntry = page.page === 'reference' && page.view === 'detail'
  const sharedSnapshot = page.page === 'share' || page.page === 'hosted-share'
  const newPlan = unsavedObject || (page.page === 'builds' && page.view === 'build-new') || (page.page === 'teams' && page.view === 'new')
  const saveLabel = sharedSnapshot ? 'Read-only snapshot' : loaded?.saveState === 'saved' ? newPlan ? 'Not yet saved' : 'Saved locally' : loaded?.saveState === 'saving' ? 'Saving locally' : loaded?.saveState === 'error' ? 'Save failed' : 'Unsaved changes'
  const saveExplanation = sharedSnapshot ? 'Choose Save a copy to keep this snapshot in your browser.' : newPlan && loaded?.saveState === 'saved' ? 'Save this plan to keep it in your browser.' : saveLabel
  const statusState = sharedSnapshot || (newPlan && loaded?.saveState === 'saved') ? 'unsaved' : loaded?.saveState
  const showSaveStatus = !accountPage && destination !== 'mods' && destination !== 'map' && destination !== 'save-editor'
  const saveStatus = showSaveStatus && <div aria-live="polite" className={`context-status context-status--${statusState}`} title={saveExplanation}><span className="context-status__dot"/>{saveLabel}</div>
  const entrySaved = referenceEntry && statusState === 'saved'
  const developmentControls = loaded && <DevelopmentRefresh blocked={loaded.developmentRefreshBlocked} onRefresh={loaded.onDevelopmentRefresh}/>
  const destinationLink = (item: MenuDestination) => <NavigationLink aria-current={activeDestination === item.id ? 'page' : undefined} className="nav-link" key={item.id} onNavigate={chooseDestination} route={item.id === 'party-plans' ? { page: { page: 'builds', view: 'teams' }, overlays: [], query: {} } : routeForDestination(item.id)} title={item.label}><Icon name={item.icon}/><span>{item.label}</span></NavigationLink>
  const dataLink = <NavigationLink aria-current={page.page === 'settings' && !accountPage ? 'page' : undefined} className="nav-link rail__data" route={DATA_ROUTE} onNavigate={chooseDestination}><Icon name="settings"/><span>Data &amp; Settings</span></NavigationLink>
  const accountLink = <NavigationLink aria-current={accountPage ? 'page' : undefined} className="nav-link rail__account" route={ACCOUNT_ROUTE} onNavigate={chooseDestination}><Icon name="user"/><span>Account</span></NavigationLink>
  const sidebarItem = (item: MenuDestination) => {
    if (item.id !== 'mods' && item.id !== 'progress') return <li key={item.id}>{destinationLink(item)}</li>
    let section: string | undefined
    if (item.id === 'mods' && page.page === 'mods') section = page.view === 'editor' ? modEditorView(navigation.route.query) : page.view
    if (item.id === 'progress' && page.page === 'progress') section = page.view
    return <SidebarGroup key={item.id} item={item} activeSection={section} railExpanded={sidebarExpanded} expandRail={() => setSidebarExpanded(true)}>
      {item.id === 'mods' ? <ModWorkspaceLinks onNavigate={chooseDestination}/> : <ProgressBoards sidebar onNavigate={chooseDestination}/>}
    </SidebarGroup>
  }
  const openSearch = (invoker?: HTMLElement) => {
    // Navigation has no draft to preserve when the search shortcut replaces its menu
    setMobileNavigationOpen(false)
    if (searchOpen) {
      // A nested definition editor owns focus until the player leaves it
      if (navigation.route.overlays.at(-1)?.kind === 'search') searchRef.current?.selectQuery()
      return
    }
    // Pointer activation may leave focus elsewhere, but the Sheet needs its actual invoker
    invoker?.focus({ preventScroll: true })
    navigation.navigate(routeWithOverlay(navigation.route, { kind: 'search', query: '' }))
  }
  useEffect(() => {
    if (props.accountPending) return
    const handleSearchShortcut = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key.toLocaleLowerCase() !== 'k' || (!event.metaKey && !event.ctrlKey) || event.altKey) return
      event.preventDefault()
      openSearch()
    }
    window.addEventListener('keydown', handleSearchShortcut)
    return () => window.removeEventListener('keydown', handleSearchShortcut)
  })
  useEffect(() => {
    const context = contextRef.current
    const header = mobileHeaderRef.current
    const main = mainRef.current
    if (!context || !header || !main) return
    const measure = () => {
      // Long titles and enlarged text can fill a short phone with pinned controls
      // Keep at least half of the scroll area for content. Only pinned bars count
      // toward the insets used by keyboard focus and other sticky controls
      const headerHeight = header.getBoundingClientRect().height
      const contextHeight = context.getBoundingClientRect().height
      const limit = main.clientHeight * MAX_PINNED_HEADER_SHARE
      const scrollHeader = headerHeight > limit
      const scrollContext = headerHeight > 0 && headerHeight + contextHeight > limit
      const pinningChanged = scrollHeader !== main.hasAttribute('data-scroll-header') || scrollContext !== main.hasAttribute('data-scroll-context')
      main.toggleAttribute('data-scroll-header', scrollHeader)
      main.toggleAttribute('data-scroll-context', scrollContext)
      if (headerHeight) main.style.setProperty('--mobile-header-height', `${scrollHeader ? 0 : headerHeight}px`)
      else main.style.removeProperty('--mobile-header-height')
      main.style.setProperty('--mobile-context-region-height', `${scrollContext ? 0 : contextHeight}px`)

      // Repinning a bar can cover an already focused field without a new focus event
      // Leave dialog, menu and page-heading focus to their own scroll owners
      const focused = document.activeElement
      if (pinningChanged && headerHeight && focused instanceof HTMLElement && main.contains(focused)
        && focused.tabIndex >= 0 && focused.matches(':focus-visible') && !focused.closest('dialog, [popover]')) {
        focused.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(context)
    observer.observe(header)
    observer.observe(main)
    return () => observer.disconnect()
  }, [props.accountPending])

  useEffect(() => {
    const nav = bottomNavRef.current
    const selected = nav?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!nav || !selected) return
    const reveal = () => {
      if (!selected.getClientRects().length) return
      const viewport = nav.getBoundingClientRect()
      const bounds = selected.getBoundingClientRect()
      // scrollIntoView also moves the browser's starting point for Tab
      if (bounds.left < viewport.left) nav.scrollBy({ left: bounds.left - viewport.left })
      else if (bounds.right > viewport.right) nav.scrollBy({ left: bounds.right - viewport.right })
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(nav)
    observer.observe(selected)
    return () => observer.disconnect()
  }, [activeDestination])

  useEffect(() => {
    const reposition = () => {
      if (railRef.current) positionSidebarLabels(railRef.current)
    }
    window.addEventListener('resize', reposition)
    return () => window.removeEventListener('resize', reposition)
  }, [])

  const sidebarToggleLabel = sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'
  const toggleSidebar = () => {
    if (railRef.current) positionSidebarLabels(railRef.current, true)
    setSidebarExpanded(expanded => !expanded)
  }

  return <div className={`app-shell${sidebarExpanded ? '' : ' app-shell--sidebar-collapsed'}`}>
    <a className="skip-to-content" href="#workspace-content" onClick={event => { event.preventDefault(); focusPage(false) }}>Skip to main content</a>
    <header className="desktop-brand-header"><Brand/></header>
    <aside aria-label="CryKit sidebar" className="rail" ref={railRef} onFocusCapture={event => positionSidebarLabels(event.currentTarget)} onPointerOver={event => positionSidebarLabels(event.currentTarget)} onScrollCapture={event => positionSidebarLabels(event.currentTarget)}>
      <SidebarNavigation>
        <p className="nav-section__label">Toolkit</p>
        <ul aria-label="Toolkit" className="nav-list">{MAIN_DESTINATIONS.map(sidebarItem)}</ul>
        <div aria-label="Tracking" className="nav-tracking" role="group"><p className="nav-section__label">Tracking</p><ul className="nav-list">{TRACKING_DESTINATIONS.map(sidebarItem)}</ul></div>
      </SidebarNavigation>
      <div className="rail__footer">
        {loaded && <button className="nav-link rail__search" onClick={event => openSearch(event.currentTarget)} type="button"><Icon name="search"/><span>Search</span><kbd aria-hidden="true">⌘/Ctrl K</kbd></button>}
        {dataLink}{accountLink}
        <button aria-expanded={sidebarExpanded} aria-label={sidebarToggleLabel} className="nav-link rail__toggle" onClick={toggleSidebar} title={sidebarToggleLabel} type="button"><Icon name="arrow-left"/></button>
      </div>
    </aside>
    <main className="main-shell" ref={mainRef}>
      <header className="mobile-header" ref={mobileHeaderRef}><Brand/><div className="mobile-header__actions">{loaded && <IconButton icon="search" label="Search CryKit" onClick={event => openSearch(event.currentTarget)}/>}<NavigationLink aria-label="Open data and settings" className="icon-button" onNavigate={chooseDestination} route={DATA_ROUTE} title="Open data and settings"><Icon name="settings"/></NavigationLink></div></header>
      <header className={`context-bar${tracking ? '' : ' context-bar--planning'}${destination === 'map' ? ' context-bar--map' : ''}`} ref={contextRef}>
        {loaded ? tracking ? <ContextSelectors busy={loaded.contextBusy} onSelectPlaythrough={loaded.onSelectPlaythrough} onSelectScenario={loaded.onSelectScenario} localData={loaded.localData}/> : <div className="context-bar__page" ref={setHeaderTarget}/> : <span className="context-status">Account workspace</span>}
        {loaded && !entrySaved && <div className="context-bar__meta">
          {saveStatus}
          {!referenceEntry && developmentControls}
        </div>}
      </header>
      <WorkspaceHeaderContext value={headerSlots}><div className="content" id="workspace-content" ref={contentRef} tabIndex={-1}>{workspace?.notices}<PreviewNotice/>{loaded && !accountPage && <CloudServiceNotice/>}{loaded?.workspace.token && !sharedSnapshot && <SyncStatus localSaveState={(newPlan || loaded.pendingLocalChanges) && loaded.saveState === 'saved' ? 'unsaved' : loaded.saveState} syncState={loaded.workspace.syncState} onRetry={loaded.workspace.retrySync} onReview={openAccount}/>}{children}{loaded && referenceEntry && <footer className="reference-entry-status">{entrySaved && saveStatus}{developmentControls}</footer>}</div></WorkspaceHeaderContext>
    </main>
    <nav aria-label="Primary navigation" className="bottom-nav"><div className="bottom-nav__scroll" ref={bottomNavRef}><div aria-label="Toolkit" className="bottom-nav__main" role="group">{MAIN_DESTINATIONS.map(destinationLink)}</div><div aria-label="Tracking" className="bottom-nav__tracking" role="group">{TRACKING_DESTINATIONS.map(destinationLink)}</div></div><button aria-label="More destinations" aria-expanded={mobileNavigationOpen} aria-haspopup="dialog" className="bottom-nav__more" onClick={event => { event.currentTarget.focus({ preventScroll: true }); setMobileNavigationOpen(true) }} type="button"><Icon name="menu"/><span>More</span></button></nav>
    <Sheet description="Choose a tool or track your Playthrough." onClose={() => setMobileNavigationOpen(false)} open={mobileNavigationOpen} title="Navigate CryKit"><nav aria-label="All destinations" className="mobile-destinations"><section><h3>Toolkit</h3>{MAIN_DESTINATIONS.map(destinationLink)}</section><section><h3>Tracking</h3>{TRACKING_DESTINATIONS.map(destinationLink)}</section>{dataLink}{accountLink}</nav></Sheet>
    {loaded && <UniversalSearch catalogs={loaded.catalogs} open={searchOpen} ref={searchRef}/>}
  </div>
}

export function parseDestination() {
  return routeDestination(parseAppRoute(window.location.hash))
}
