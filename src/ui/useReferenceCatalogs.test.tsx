import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { CURRENT_CATALOG } from '../catalog/bundled'
import { HISTORICAL_VANILLA } from '../catalog/source-collection.test-helpers'
import type { AppRoute } from './navigation'
import { useReferenceCatalogs } from './useReferenceCatalogs'

it('offers current vanilla for both searches even when the workspace only owns an older catalog', () => {
  const workspace = Object.freeze([HISTORICAL_VANILLA])
  function Probe({ route }: { route: AppRoute }) {
    const { catalogs } = useReferenceCatalogs(route, workspace, () => {})
    return <>{catalogs.map(entry => entry.revisionId).join(',')}</>
  }
  const original = HISTORICAL_VANILLA.revisionId
  const both = [original, CURRENT_CATALOG.revisionId].join(',')
  const map = { page: 'map' } as const
  expect(renderToStaticMarkup(<Probe route={{ page: map, overlays: [], query: {} }}/>)).toBe(original)
  expect(renderToStaticMarkup(<Probe route={{ page: map, overlays: [{ kind: 'search', query: 'Rogue' }], query: {} }}/>)).toBe(both)
  expect(renderToStaticMarkup(<Probe route={{ page: { page: 'reference', view: 'list' }, overlays: [], query: {} }}/>)).toBe(both)
  expect(renderToStaticMarkup(<Probe route={{ page: { page: 'reference', view: 'detail', ref: { kind: 'catalog', catalogId: HISTORICAL_VANILLA.id, catalogRevisionId: original, entityId: HISTORICAL_VANILLA.entities['base:job:2']!.id } }, overlays: [], query: {} }}/>)).toBe(original)
})
