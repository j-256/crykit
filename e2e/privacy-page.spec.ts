import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('privacy terms introduce the purpose before section navigation on phones', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/privacy/')
  const title = page.getByRole('heading', { level: 1 })
  const scope = page.getByText('These terms explain', { exact: false })
  const index = page.getByRole('navigation', { name: 'On this page' })
  const scopeBottom = await scope.evaluate(element => element.getBoundingClientRect().bottom)
  expect(await index.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThan(scopeBottom)
  const titleBottom = await title.evaluate(element => element.getBoundingClientRect().bottom)
  expect(await scope.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThan(titleBottom)
  const contact = scope.getByRole('link')
  await contact.focus()
  await page.keyboard.press('Tab')
  await expect(index.getByRole('link').first()).toBeFocused()

  for (const link of await index.getByRole('link').all()) {
    const heading = page.getByRole('heading', { name: await link.innerText(), exact: true })
    await link.focus()
    await page.keyboard.press('Enter')
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport({ ratio: 1 })
  }

  const home = new URL('/', page.url()).href
  for (const landmark of ['banner', 'contentinfo'] as const) {
    await page.goto('/privacy/')
    await page.getByRole(landmark).getByRole('link', { name: 'Return to CryKit' }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(home)
  }
})

test('privacy terms keep the section navigation alongside the article on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/privacy/')
  const title = page.getByRole('heading', { level: 1 })
  const index = page.getByRole('navigation', { name: 'On this page' })
  expect(await index.evaluate(element => element.getBoundingClientRect().right)).toBeLessThan(await title.evaluate(element => element.getBoundingClientRect().left))
  expect(await index.evaluate(element => element.getBoundingClientRect().top)).toBe(await title.evaluate(element => element.getBoundingClientRect().top))
})
