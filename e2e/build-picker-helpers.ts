import type { Page } from '@playwright/test'

export function buildPickerPanel(page: Page, label: string) {
  return page.getByRole('group', { name: `Choose ${label}`, exact: true })
}

export async function openBuildPickerFilters(page: Page) {
  const filters = page.getByRole('group', { name: /^Choose / }).getByRole('button', { name: /^Search filters/ })
  if (await filters.getAttribute('aria-expanded') === 'false') await filters.click()
}
