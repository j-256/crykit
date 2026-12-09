import type { AnchorHTMLAttributes, PropsWithChildren } from 'react'
import type { EntityRef } from '../domain/types'
import { useNavigation, type AppRoute } from './navigation'
import { routeForSearchTarget } from './search-navigation'

export function NavigationLink({ route, onNavigate, children, ...props }: PropsWithChildren<Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'> & { route: AppRoute; onNavigate: (route: AppRoute) => void }>) {
  const { href } = useNavigation()
  return <a {...props} href={href(route)} onClick={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || props.target && props.target !== '_self') return
    event.preventDefault()
    onNavigate(route)
  }}>{children}</a>
}

export function DefinitionLink({ definitionRef, onOpenDefinition, preserveQuery = false, className = '', ...props }: PropsWithChildren<Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'> & { definitionRef: EntityRef; preserveQuery?: boolean; onOpenDefinition: (ref: EntityRef) => void }>) {
  const navigation = useNavigation()
  const route = routeForSearchTarget({ kind: 'definition', ref: definitionRef })
  return <NavigationLink {...props} className={`button button--quiet ${className}`} route={preserveQuery ? { ...route, query: navigation.route.query } : route} onNavigate={() => onOpenDefinition(definitionRef)}/>
}
