// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubPopovers, stubScrollIntoView } from './test/popovers'
import { CURRENT_CATALOG } from '../catalog/bundled'
import { ReferenceDescription } from './ReferenceDescription'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  stubPopovers()
  stubScrollIntoView()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the effect concise and opens its original field attribution and license from Sources', async () => {
  const shard = CURRENT_CATALOG.entities['base:item:22']!
  await act(async () => root.render(<ReferenceDescription catalog={CURRENT_CATALOG} entity={shard} hideGeneratedSummary/>))
  expect(container.textContent).not.toMatch(/CC-BY-SA|reviewed native|assumption|Applicability/)
  expect(container.textContent?.match(/The roof of the Gaea Shrine/g)).toHaveLength(1)
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Sources for Arrival location"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const popup = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Sources for Arrival location"]')!
  expect(popup.querySelector('a[href="https://crystal-project.fandom.com/wiki/Gaea_Shard?oldid=7599"]')).not.toBeNull()
  expect(popup.textContent).toContain('Gaea Shard')
  expect(popup.textContent).toContain('revision 7599')
  expect(popup.textContent).toContain('Crystal Project Wiki contributors')
  expect(popup.textContent).toContain('CC-BY-SA')
  expect(popup.querySelector('a[href="https://www.fandom.com/licensing"]')).not.toBeNull()
})
