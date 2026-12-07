import { NavigationLink } from './NavigationLink'
import { type AppRoute, useNavigation } from './navigation'
import { MOD_WORKSPACE_PAGES, modEditorView, modWorkspaceRoute } from './mod-workspace'

export function ModWorkspaceLinks({ onNavigate }: { onNavigate: (route: AppRoute) => void }) {
  const navigation = useNavigation()
  const page = navigation.route.page
  const active = page.page === 'mods' ? page.view === 'library' ? 'library' : modEditorView(navigation.route.query) : undefined
  return <ul aria-label="Mods pages" className="nav-sublist">{MOD_WORKSPACE_PAGES.map(item => {
    const route = modWorkspaceRoute(item.id, page.page === 'mods' && page.view === 'editor' ? navigation.route.query : {})
    return <li key={item.id}><NavigationLink className="nav-sublink" route={route} aria-current={active === item.id ? 'page' : undefined} onNavigate={onNavigate}>{item.label}</NavigationLink></li>
  })}</ul>
}
