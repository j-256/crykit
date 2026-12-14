import { useEffect, useMemo, useState } from 'react'
import { BUNDLED_CATALOGS, CURRENT_CATALOG, preferredStarterCatalog } from '../catalog/bundled'
import { STARTER_CATALOG_ID } from '../catalog/catalog-ids'
import { SHARED_VANILLA_ARCHIVE_START } from '../catalog/shared-vanilla-archive'
import { SOURCE_REVISION_RECEIPTS, type BundledSourceRevisionReceipt } from '../catalog/source-revisions'
import { parseSourceRevision } from '../domain/source-identity'
import type { CatalogSnapshot } from '../domain/types'
import type { AppRoute } from './navigation'

const EMPTY: readonly CatalogSnapshot[] = []
type ArchiveResult = { receipt: BundledSourceRevisionReceipt; catalog?: CatalogSnapshot }

export function useReferenceCatalogs(route: AppRoute, workspace: readonly CatalogSnapshot[] | undefined, onRouteCatalogsChange: (catalogs: readonly CatalogSnapshot[]) => void) {
  const { page } = route
  const ref = !route.query['library-mod']?.[0] && page.page === 'reference' && page.view === 'detail' && page.ref.kind === 'catalog' ? page.ref : undefined
  // Older account workspaces can contain only retired sources. Offer the packaged vanilla
  // catalog while browsing or searching without adding it to a stored setup or its checkpoints
  const searching = page.page === 'reference' && page.view === 'list' || route.overlays.some(overlay => overlay.kind === 'search')
  const local = useMemo(() => workspace && searching && !preferredStarterCatalog(workspace)
    ? [...workspace, CURRENT_CATALOG] : workspace ?? EMPTY, [workspace, searching])
  const missing = workspace && ref && !local.some(catalog => catalog.id === ref.catalogId && catalog.revisionId === ref.catalogRevisionId) ? ref : undefined
  const packaged = missing && BUNDLED_CATALOGS.find(catalog => catalog.id === missing.catalogId && catalog.revisionId === missing.catalogRevisionId)
  // A public URL can select a released vanilla revision, never supply an asset path or checksum
  const revision = !packaged && missing?.catalogId === STARTER_CATALOG_ID && parseSourceRevision('vanilla', missing.catalogRevisionId)
  const receipt = revision && revision.kind === 'bundled' && revision.version >= SHARED_VANILLA_ARCHIVE_START
    ? SOURCE_REVISION_RECEIPTS.find(entry => entry.id === STARTER_CATALOG_ID && entry.revisionId === missing?.catalogRevisionId)
    : undefined
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<ArchiveResult>()
  useEffect(() => {
    if (!receipt) return
    let active = true
    void import('../workspace/shared-vanilla-catalog').then(module => module.readReleasedVanillaCatalog(receipt)).then(catalog => {
      if (active) setResult({ receipt, catalog })
    }, () => {
      if (active) setResult({ receipt })
    })
    return () => { active = false; setResult(undefined) }
  }, [receipt, attempt])
  // Keep this visit out of the workspace and ignore stale responses even before effect cleanup
  const archive = result?.receipt === receipt ? result?.catalog : undefined
  useEffect(() => {
    if (!archive) return
    onRouteCatalogsChange([archive])
    return () => onRouteCatalogsChange(EMPTY)
  }, [archive, onRouteCatalogsChange])
  const extra = packaged ?? archive
  const catalogs = useMemo(() => extra ? [...local, extra] : local, [extra, local])
  const retryArchive = receipt && result?.receipt === receipt && !archive ? () => {
    setResult(undefined)
    setAttempt(previous => previous + 1)
  } : undefined
  return { catalogs, loadingArchive: Boolean(receipt && result?.receipt !== receipt), retryArchive }
}
