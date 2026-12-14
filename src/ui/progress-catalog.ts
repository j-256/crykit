import { preferredStarterCatalog } from '../catalog/bundled'
import { STARTER_CATALOG_ID } from '../catalog/catalog-ids'
import { SOURCE_REVISION_RECEIPTS } from '../catalog/source-revisions'
import { requirePlaythrough } from '../domain/core'
import { parseSourceRevision } from '../domain/source-identity'
import type { CatalogSnapshot, LocalData } from '../domain/types'

// The board rosters use native IDs introduced with the vanilla v3 baseline
const FIRST_NATIVE_REVISION = 3
const nativeReceipts = SOURCE_REVISION_RECEIPTS.filter(receipt => {
  if (receipt.id !== STARTER_CATALOG_ID) return false
  const revision = parseSourceRevision('vanilla', receipt.revisionId)
  return revision?.kind === 'bundled' && revision.version >= FIRST_NATIVE_REVISION
})

export function progressCatalog(localData: LocalData, catalogs: readonly CatalogSnapshot[]): CatalogSnapshot | undefined {
  const setupId = requirePlaythrough(localData).currentGameSetupRevisionId
  const setup = setupId && localData.gameSetups[setupId]
  // A modded lock points at the composition, but these checklists track vanilla subjects
  const baseline = setup?.modComposition?.baseline
  const revision = baseline?.catalogId === STARTER_CATALOG_ID ? baseline.catalogRevisionId : setup?.catalogLock[STARTER_CATALOG_ID]
  // Managed workspaces can retain only the older body after an app update
  // A receipt identifies an admitted body but cannot replace a missing Playthrough pin
  const available = catalogs.filter(catalog => catalog.id === STARTER_CATALOG_ID && nativeReceipts.some(receipt =>
    receipt.revisionId === catalog.revisionId && receipt.checksum === catalog.checksum))
  if (revision !== undefined) return available.find(catalog => catalog.revisionId === revision)
  return available.length === 1 ? available[0] : preferredStarterCatalog(available)
}
