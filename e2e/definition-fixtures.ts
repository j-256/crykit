import { retainFixtureCatalog } from './fixture-catalogs'
import { importPlannerFixture, readLocalData } from './local-data-helpers'
import { expect, type Page } from '@playwright/test'
import { BUNDLED_CATALOGS } from '../src/catalog/bundled'
import { savedCatalogVersion } from '../src/domain/legacy-definition.test-helpers'
import { createPersonalDefinition } from '../src/domain/local-data'
import { personalDefinitionRef } from '../src/domain/definitions'
import { formatEntityRefPath } from '../src/ui/navigation'
import type { CatalogSnapshot, EntityId, LocalData, PersonalDefinition, PersonalDefinitionId } from '../src/domain/types'

export async function readPlannerData(page: Page): Promise<LocalData> {
  await expect(page.getByText('Saved locally', { exact: true })).toBeAttached()
  return readLocalData(page)
}

async function storeFixture(page: Page, localData: LocalData, definition: PersonalDefinition, sourceCatalog?: CatalogSnapshot) {
  await importPlannerFixture(page, localData, 'synthetic-saved-definition.zip', exported => sourceCatalog ? retainFixtureCatalog(exported, sourceCatalog) : exported)
  await page.goto(`/#/reference/${formatEntityRefPath(personalDefinitionRef(definition))}`)
  await expect(page.getByRole('heading', { name: definition.name, exact: true })).toBeVisible()
  return definition
}

function pinnedBaseCatalog(source: LocalData) {
  const setup = source.planningGameSetupRevisionId ? source.gameSetups[source.planningGameSetupRevisionId] : undefined
  const baseline = setup?.modComposition?.baseline
  const catalog = BUNDLED_CATALOGS.find(candidate => baseline ? candidate.id === baseline.catalogId && candidate.revisionId === baseline.catalogRevisionId : setup?.catalogLock[candidate.id] === candidate.revisionId)
  if (!catalog) throw new Error('The fixture has no pinned bundled base catalog')
  return catalog
}

type SavedCatalogOptions = Pick<Parameters<typeof savedCatalogVersion>[2], 'fields' | 'aliases'> & { readonly catalog?: CatalogSnapshot }

export async function openSavedCatalogVersion(page: Page, entityId: string, name: string, options: SavedCatalogOptions = {}) {
  const source = await readPlannerData(page)
  const { catalog = pinnedBaseCatalog(source), ...values } = options
  const saved = savedCatalogVersion(source, [catalog], { sourceRef: { kind: 'catalog', catalogId: catalog.id, catalogRevisionId: catalog.revisionId, entityId: entityId as EntityId }, name, ...values })
  expect(saved.definition.name).toBe(name)
  return storeFixture(page, saved.localData, saved.definition, catalog)
}

export async function openCustomDefinition(page: Page, name = 'Synthetic custom sword') {
  const source = await readPlannerData(page)
  const id = 'synthetic-custom-sword' as PersonalDefinitionId
  const data = createPersonalDefinition(source, { id, name, kind: 'item', fields: { Attack: { state: 'known', value: 10 }, 'Cost (copper)': { state: 'known', value: 1000 } } })
  return storeFixture(page, data, data.personalDefinitions[id]!)
}
