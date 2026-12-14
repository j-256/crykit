import { skipInitialModSetup, waitForPlannerReady } from './local-data-helpers'
import { MOBILE_TEST_TAG } from './test-tags'
import { expect, test, type Page } from '@playwright/test'

test('home opens the build library and separates tracking on desktop and touch', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/')
  await skipInitialModSetup(page)
  await expect(page).toHaveURL(/#\/builds$/)
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
  const library = page.getByRole('region', { name: 'Build Library', exact: true })
  const warriorButton = page.getByRole('button', { name: 'Rowan', exact: true })
  const warrior = library.getByRole('article').filter({ has: warriorButton })
  await expect(warriorButton).toBeVisible()
  await expect(warrior.locator('.build-card__classes')).toContainText('Warrior')
  const equipment = warrior.locator('.build-card__summary-group').filter({ hasText: 'Equipment' })
  await expect(equipment).toContainText('Short Sword')
  await expect(equipment).toContainText('Buckler')
  await expect(equipment).toContainText('Breastplate')
  await expect(warrior.locator('.build-card__summary-group').filter({ hasText: 'Passives' })).toContainText('No passives selected')
  await expect(warrior.locator('.wiki-sprite img')).toHaveCount(4)
  await expect(page.getByRole('combobox', { name: 'Class', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Playthrough: Sample playthrough', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Party plan:/ })).toHaveCount(0)
  const menu = page.getByRole('navigation', { name: 'Primary navigation', exact: true }).filter({ visible: true })
  const destinations = ['Builds', 'Teams', 'Reference', 'World Map', 'Mods', 'Save Editor', 'Characters', 'Party plans', 'Inventory', 'Progress']
  const controls = menu.getByRole('link').or(menu.getByRole('button'))
  await expect(controls).toHaveText(isMobile ? [...destinations, 'More'] : destinations)
  await expect(menu.getByRole('group', { name: 'Tracking', exact: true }).locator('.nav-link')).toHaveText(['Characters', 'Party plans', 'Inventory', 'Progress'])
  await expect(menu.getByRole('link', { name: 'Builds', exact: true })).toHaveAttribute('aria-current', 'page')
  if (isMobile) {
    const mainBounds = (await page.locator('.main-shell').boundingBox())!
    const menuBounds = (await menu.boundingBox())!
    expect(mainBounds.y + mainBounds.height).toBeLessThanOrEqual(menuBounds.y)
    expect(menuBounds.height).toBeLessThanOrEqual(70)
    for (const button of await controls.all()) {
      await button.scrollIntoViewIfNeeded()
      const bounds = (await button.boundingBox())!
      expect(bounds.height).toBeGreaterThanOrEqual(44)
      expect(bounds.width).toBeGreaterThanOrEqual(44)
      expect(await button.evaluate((target) => {
        const bounds = target.getBoundingClientRect()
        const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
        return hit === target || target.contains(hit)
      })).toBe(true)
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('build-library-navigation.png'), fullPage: true })

  const reference = menu.getByRole('link', { name: 'Reference', exact: true })
  if (isMobile) await reference.tap()
  else await reference.press('Enter')
  await expect(page.getByRole('heading', { name: 'Reference', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Party plan:/ })).toHaveCount(0)
  const inventory = menu.getByRole('link', { name: 'Inventory', exact: true })
  if (isMobile) await inventory.tap()
  else await inventory.press('Enter')
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await expect(inventory).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: 'Party plan: Sample starter team', exact: true })).toBeVisible()
  await page.goBack()
  await expect(reference).toHaveAttribute('aria-current', 'page')
  await page.reload()
  await waitForPlannerReady(page)
  await expect(page.getByRole('heading', { name: 'Reference', exact: true })).toBeVisible()
  await expect(reference).toHaveAttribute('aria-current', 'page')
  const inspector = menu.getByRole(isMobile ? 'link' : 'button', { name: 'Mods', exact: true })
  if (isMobile) await inspector.tap()
  else {
    await expect(inspector).toHaveAttribute('aria-expanded', 'false')
    await inspector.press('Enter')
    await expect(reference).toHaveAttribute('aria-current', 'page')
    const library = menu.getByRole('link', { name: 'Mod Library', exact: true })
    await expect(library).toBeVisible()
    await inspector.press('Space')
    await expect(library).toBeHidden()
    await inspector.press('Enter')
    await library.press('Enter')
    await expect(library).toHaveAttribute('aria-current', 'page')
  }
  await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible()
  await expect(page.locator('.context-bar').getByRole('heading', { name: 'Mods', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Playthrough:/ })).toHaveCount(0)
})

for (const name of ['Reference', 'Mod Library', 'Account']) {
  test(`the ${name} sidebar link opens another tab while the original page stays in place`, async ({ page, context, isMobile }) => {
    test.skip(isMobile, 'The desktop sidebar is replaced by bottom navigation')
    await page.goto('/')
    await skipInitialModSetup(page)
    const rail = page.getByRole('complementary', { name: 'CryKit sidebar' })
    const original = page.url()
    if (name === 'Mod Library') await rail.getByRole('button', { name: 'Mods', exact: true }).click()
    const link = rail.getByRole('link', { name, exact: true })
    const destination = await link.evaluate((anchor: HTMLAnchorElement) => anchor.href)
    const opened = context.waitForEvent('page')
    await link.click({ modifiers: ['ControlOrMeta'] })
    const tab = await opened
    // Chromium can render the new tab while Playwright still tracks its initial navigation as pending
    await expect(tab).toHaveURL(url => url.href === destination)
    const heading = tab.getByRole('heading', { name: name === 'Mod Library' ? 'Mods' : name, exact: true }).first()
    await expect.poll(() => heading.isVisible()).toBe(true)
    await tab.close()
    await expect(page).toHaveURL(original)
  })
}

test('direct settings return to Builds and saved build tracking requires an explicit choice', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  await page.goto('/#/settings/data')
  const settings = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await expect(settings).toBeVisible()
  await settings.getByRole('link', { name: 'Back to previous page', exact: true }).click()
  await expect(page).toHaveURL(/#\/builds$/)
  await page.getByRole('region', { name: 'Build Library', exact: true }).getByRole('button', { name: 'Rowan', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Class', exact: true })).toHaveValue('Warrior')
  await expect(page.getByRole('button', { name: /^Record on / })).not.toBeVisible()
  const readiness = page.locator('.build-readiness')
  await expect(readiness).not.toHaveAttribute('open')
  if (isMobile) {
    await page.locator('.main-shell').evaluate((element) => element.scrollTo(0, 0))
    await expect(readiness).not.toBeInViewport()
  }
  await readiness.locator('summary').first().click()
  await expect(readiness.getByRole('heading', { name: 'Tracking and readiness', exact: true })).toBeVisible()
  await readiness.getByRole('combobox', { name: 'Tracked character', exact: true }).selectOption({ label: 'Tavi' })
  await readiness.getByRole('button', { name: 'Compare / record on a character', exact: true }).click()
  const recording = page.locator('dialog').filter({ has: page.getByRole('heading', { name: 'Compare and record Build', exact: true }) })
  await expect(recording.getByRole('button', { name: 'Record on Tavi', exact: true })).toBeDisabled()
  await recording.getByRole('checkbox', { name: 'I made these changes in game' }).check()
  await recording.getByRole('combobox', { name: 'Character', exact: true }).selectOption({ label: 'Mira' })
  await expect(recording.getByRole('button', { name: 'Record on Mira', exact: true })).toBeDisabled()
  await recording.getByRole('button', { name: 'Close comparison', exact: true }).click()
  await expect(recording).not.toBeVisible()
})

async function workspaceScroll(page: Page) {
  return page.locator('.main-shell').evaluate(async main => {
    // Let native focus and history scrolling settle before checking the visible position
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    return { main: main.scrollTop, document: window.scrollY }
  })
}

async function scrollWorkspace(page: Page, top: number) {
  await page.locator('.main-shell').evaluate((main, position) => {
    main.scrollTo({ top: position, behavior: 'instant' })
    window.scrollTo({ top: position, behavior: 'instant' })
  }, top)
  const position = await workspaceScroll(page)
  expect(position.main + position.document).toBeGreaterThan(100)
  return position
}

test('skip to main and primary navigation put the keyboard in the selected page', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile, browserName }) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/builds')
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeVisible()
  // WebKit's default Tab preference skips links. Option+Tab includes them
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  const skip = page.getByRole('link', { name: 'Skip to main content', exact: true })
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  const buildsUrl = page.url()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Builds', exact: true })).toBeFocused()
  await expect(page).toHaveURL(buildsUrl)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Game Setups', exact: true })).toBeFocused()

  const menu = page.getByRole('navigation', { name: 'Primary navigation', exact: true }).filter({ visible: true })
  if (isMobile) {
    const more = menu.getByRole('button', { name: 'More destinations', exact: true })
    await more.tap()
    const dialog = page.getByRole('dialog', { name: 'Navigate CryKit', exact: true })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
    await more.press('Enter')
    await dialog.getByRole('link', { name: 'Characters', exact: true }).press('Enter')
    await expect(dialog).not.toBeVisible()
    await expect(page.getByRole('heading', { name: 'Characters', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('main :focus')).toHaveCount(1)
  } else {
    await menu.getByRole('link', { name: 'Reference', exact: true }).press('Enter')
    await expect(page.getByRole('heading', { name: 'Reference', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('main :focus')).toHaveCount(1)
    const filter = page.getByRole('searchbox', { name: 'Search reference', exact: true })
    await filter.fill('Warrior')
    await expect(filter).toBeFocused()
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).press('Enter')
    await menu.getByRole('link', { name: 'Characters', exact: true }).press('Enter')
    await expect(page.getByRole('heading', { name: 'Characters', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('main :focus')).toHaveCount(1)
  }
  const search = page.getByRole('button', { name: /^(Search|Search CryKit)$/ }).filter({ visible: true })
  await search.press('Enter')
  const searchDialog = page.getByRole('dialog', { name: 'Search CryKit', exact: true })
  await expect(searchDialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(searchDialog).not.toBeVisible()
  await expect(search).toBeFocused()
})

test('primary destinations start at the heading from More and the bottom bar', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await scrollWorkspace(page, 600)

  const menu = page.getByRole('navigation', { name: 'Primary navigation', exact: true }).filter({ visible: true })
  if (isMobile) {
    await menu.getByRole('button', { name: 'More destinations', exact: true }).tap()
    const more = page.getByRole('dialog', { name: 'Navigate CryKit', exact: true })
    await more.getByRole('link', { name: 'Progress', exact: true }).tap()
    await expect(more).not.toBeVisible()
  } else {
    await menu.getByRole('button', { name: 'Progress', exact: true }).click()
    await menu.getByRole('link', { name: 'Class seals', exact: true }).click()
  }
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeInViewport()
  await expect(page.getByRole('navigation', { name: 'Progress guides' })).toBeInViewport()
  await expect.poll(() => workspaceScroll(page)).toEqual({ main: 0, document: 0 })

  await scrollWorkspace(page, 600)
  const reference = menu.getByRole('link', { name: 'Reference', exact: true })
  if (isMobile) await reference.tap()
  else await reference.click()
  await expect(page.getByRole('heading', { name: 'Reference', exact: true })).toBeInViewport()
  await expect(page.getByRole('searchbox', { name: 'Search reference', exact: true })).toBeInViewport()
  await expect.poll(() => workspaceScroll(page)).toEqual({ main: 0, document: 0 })
})

test('Back and Forward restore destination positions while tile saves and nested pickers preserve them', { tag: MOBILE_TEST_TAG }, async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/inventory')
  await waitForPlannerReady(page)
  const historySection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Acquisition & loss history' }) })
  const event = historySection.getByRole('button', { name: 'Record event', exact: true })
  await event.scrollIntoViewIfNeeded()
  await event.click()
  const form = page.getByRole('dialog', { name: 'Record acquisition or loss', exact: true })
  const beforePicker = await workspaceScroll(page)
  await form.getByRole('button', { name: 'Choose Item reference', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Choose Item reference', exact: true })).toBeVisible()
  await page.evaluate(() => history.back())
  await expect(page.getByRole('dialog', { name: 'Choose Item reference', exact: true })).not.toBeVisible()
  await expect.poll(() => workspaceScroll(page)).toEqual(beforePicker)
  await page.keyboard.press('Escape')
  await expect(form).not.toBeVisible()
  const inventory = await workspaceScroll(page)
  expect(inventory.main + inventory.document).toBeGreaterThan(100)

  const menu = page.getByRole('navigation', { name: 'Primary navigation', exact: true }).filter({ visible: true })
  await menu.getByRole(isMobile ? 'link' : 'button', { name: 'Progress', exact: true }).click()
  if (!isMobile) await menu.getByRole('link', { name: 'Class seals', exact: true }).click()
  const tile = page.locator('.class-seal-tile').nth(12)
  const advance = tile.locator('.class-seal-tile__advance')
  await advance.scrollIntoViewIfNeeded()
  const progress = await workspaceScroll(page)
  expect(progress.main + progress.document).toBeGreaterThan(100)
  const priorStage = await tile.getAttribute('data-stage')
  await advance.press('Enter')
  await expect(tile).not.toHaveAttribute('data-stage', priorStage!)
  await expect(tile).not.toHaveAttribute('aria-busy', 'true')
  await expect(advance).toBeFocused()
  await expect.poll(() => workspaceScroll(page)).toEqual(progress)

  await page.evaluate(() => history.back())
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await expect.poll(() => workspaceScroll(page)).toEqual(inventory)
  await page.evaluate(() => history.forward())
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible()
  await expect.poll(() => workspaceScroll(page)).toEqual(progress)

  const classLink = tile.locator('.class-seal-tile__links').getByRole('link').first()
  const className = await classLink.textContent()
  await classLink.scrollIntoViewIfNeeded()
  const beforeInspection = await workspaceScroll(page)
  await classLink.click()
  await expect(page.getByRole('heading', { name: className!, exact: true, level: 2 })).toBeVisible()
  await page.evaluate(() => history.back())
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible()
  await expect.poll(() => workspaceScroll(page)).toEqual(beforeInspection)
})
