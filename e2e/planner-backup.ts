import { readFile } from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { LAUNCH_DATA_GENERATION } from '../src/domain/data-generation'
import type { NativeBackupPayload } from '../src/interchange/types'

export type EmbeddedPlannerFixture = Pick<NativeBackupPayload, 'localData' | 'catalogs'> & { readonly exportedAt: string }

// Build import fixtures independently of the exporter and include complete catalogs even for bundled sources
export function plannerFixtureZip({ localData, catalogs, exportedAt }: EmbeddedPlannerFixture) {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  return zipSync({
    'manifest.json': encode({ format: 'crykit-backup', formatVersion: '3.0.0', dataGeneration: LAUNCH_DATA_GENERATION, exportedAt, payload: 'bundle.json', sources: [] }),
    'bundle.json': encode({ localData, lineage: { rootLocalDataId: localData.id }, catalogs, evidence: [], history: [] }),
  })
}

export async function openDataSettings(page: Page) {
  await page.getByRole('link', { name: /^(Data & Settings|Open data and settings)$/ }).filter({ visible: true }).click()
  return page.getByRole('region', { name: 'Data & Settings', exact: true })
}

export async function downloadPlannerZip(panel: Locator) {
  const button = panel.getByRole('button', { name: 'Export planner ZIP', exact: true })
  if (!await button.isVisible()) await panel.getByText("What's included in a backup?", { exact: true }).click()
  const pending = panel.page().waitForEvent('download')
  await button.click()
  const download = await pending
  expect(download.suggestedFilename()).toMatch(/\.zip$/)
  const path = await download.path()
  if (!path) throw new Error('The planner backup download did not finish')
  return readFile(path)
}

// Read the actual download, including any recovery draft that has not reached storage
export async function readPlannerArchive(panel: Locator) {
  const bytes = await downloadPlannerZip(panel)
  const files = unzipSync(bytes)
  const payload = JSON.parse(strFromU8(files['bundle.json']!)) as NativeBackupPayload
  return { bytes, files, payload }
}

export async function exportPlannerBackup(page: Page) {
  const panel = await openDataSettings(page)
  await panel.getByRole('button', { name: 'Import & Backup', exact: true }).click()
  const backup = await readPlannerArchive(panel)
  await panel.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  return backup
}

export async function exportLocalData(page: Page) {
  return (await exportPlannerBackup(page)).payload.localData
}
