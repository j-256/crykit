import type { Page } from '@playwright/test'

export async function openBuildPickerFilters(page: Page) {
  const filters = page.getByRole('listbox').getByRole('button', { name: /^Search filters/ })
  if (await filters.getAttribute('aria-expanded') === 'false') await filters.click()
}
