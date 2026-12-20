import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'
import { density, scenes, stableFrame, validateScene, viewportWidth } from './scenes.mjs'

const origin = 'http://localhost'
const root = resolve('dist')
const fixedTime = new Date('2026-01-15T12:00:00Z')
const browser = await chromium.launch({ args: ['--disable-skia-runtime-opts'] })

async function prepare(page, scene) {
  const button = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  const heading = page.getByRole('heading', { name: scene.heading, exact: true })
  await page.goto(origin)
  await button('Continue without mods').click()

  switch (scene.file) {
    case 'cover.png': {
      await page.goto(origin + '/' + scene.route)
      await heading.waitFor()
      const kinds = ['Bosses', 'Crystals']
      const filters = page.getByRole('group', { name: 'Map marker filters' })
      for (const filter of await filters.getByRole('button').all()) {
        const selected = kinds.includes((await filter.innerText()).trim())
        if (await filter.getAttribute('aria-pressed') !== String(selected)) await filter.click()
      }
      for (let i = 0; i < 3; i++) await button('Zoom out').click()
      await page.getByText('2.0×', { exact: true }).waitFor()
      await page.locator('.world-map-terrain img').first().waitFor()
      return [heading, page.getByRole('region', { name: 'Interactive world map' }), button('Copy location link'),
        button('Selected location: ' + scene.heading), ...kinds.map(name => filters.getByRole('button', { name, pressed: true }))]
    }
    case 'build.png': {
      await button('Rowan').click()
      const field = page.getByRole('combobox', { name: 'Class', exact: true })
      await field.click()
      await field.press('Escape')
      const growth = page.getByRole('region', { name: 'Warrior growth' })
      await growth.click()
      const weapon = page.getByRole('combobox', { name: 'Main hand', exact: true })
      if (await weapon.inputValue() !== 'Short Sword') throw new Error('Expected the equipped Short Sword')
      return [heading, growth, page.getByRole('complementary', { name: 'Selection details' }).filter({ hasText: 'Battle Skill' }),
        page.getByRole('heading', { name: 'Equipment', exact: true }), weapon]
    }
    case 'team.png':
      await link('Teams').click()
      await button('Open Team').click()
      await button('4 across').click()
      await page.getByRole('button', { name: /^Team gear/ }).click()
      return [heading, page.getByRole('group', { name: 'Team overview' }).getByText('4/4 members', { exact: true }),
        page.getByRole('button', { name: '4 across', pressed: true }),
        page.getByRole('region', { name: 'Team gear', exact: true })
        .getByRole('listitem').filter({ hasText: /Hemp Robe.*Mira.*Sol.*Need 2/s }),
        ...scene.members.map((_, index) => page.getByRole('region', { name: 'Team slot ' + (index + 1) + ' overview' })
          .filter({ has: page.getByRole('button', { name: /^Open Main hand:/ }) }))]
    case 'reference.png':
      await link('Reference').click()
      await page.getByRole('searchbox', { name: 'Search reference', exact: true }).fill(scene.heading)
      await page.locator('a.reference-card').filter({ has: heading }).click()
      return [heading, page.getByText('Artisan Merchant', { exact: true }), page.getByText('How to obtain', { exact: true }),
        page.getByText('Luxury Pass', { exact: true })]
    default:
      throw new Error('No capture for ' + scene.file)
  }
}

// Inspect the actual viewport so a covered panel or a scrolled-away landmark cannot pass on text alone
async function inFrame(locator) {
  return locator.evaluate(element => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect()
    return width > 0 && height > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight
      && element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  })
}

async function capture(scene) {
  const viewport = { width: viewportWidth, height: scene.height }
  const page = await browser.newPage({ viewport, deviceScaleFactor: density, colorScheme: 'dark', locale: 'en-US',
    reducedMotion: 'reduce', timezoneId: 'UTC', serviceWorkers: 'block' })
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push(error.message))
  page.on('requestfailed', request => errors.push('Request failed: ' + new URL(request.url()).pathname))
  // Fulfill only the built app. No account, network, or personal browser state enters the scene
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    // Main builds can include the optional analytics module. Keep its script tag for routing semantics
    if (url.href === 'https://static.cloudflareinsights.com/beacon.min.js') {
      return route.fulfill({ contentType: 'application/javascript', body: '', headers: { 'access-control-allow-origin': origin } })
    }
    try {
      const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)))
      if (url.origin === origin && file.startsWith(root + sep)) {
        await route.fulfill({ path: file })
        return
      }
    } catch {
      errors.push('Unable to load ' + url.pathname)
    }
    await route.abort('blockedbyclient')
  })
  try {
    await page.clock.setFixedTime(fixedTime)
    const targets = await prepare(page, scene)
    for (const target of targets) await target.waitFor()
    await page.mouse.move(0, 0)
    const imagesReady = await page.evaluate(async () => {
      await document.fonts.ready
      if ([...document.fonts].some(font => font.status === 'error')) throw new Error('Failed to load fonts')
      const visible = [...document.images].filter(image => {
        const rect = image.getBoundingClientRect()
        return image.getClientRects().length && rect.bottom > 0 && rect.top < innerHeight
      })
      return (await Promise.all(visible.map(image => image.decode().then(() => image.naturalWidth > 0, () => false)))).every(Boolean)
    })
    const frame = await stableFrame(async () => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      return page.screenshot({ animations: 'disabled', caret: 'hide' })
    })
    const checks = await Promise.all(targets.map(inFrame))
    validateScene(scene, {
      heading: (await targets[0].innerText()).trim(), imagesReady, errors,
      members: scene.members && await page.getByRole('region', { name: /^Team slot \d+ overview$/ })
        .getByRole('heading', { level: 2 }).allInnerTexts(),
      inFrame: checks.every(Boolean),
      overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    })
    await writeFile(join('/images', scene.file), frame)
    console.log('Captured ' + scene.file)
  } catch (error) {
    await page.screenshot({ path: join('/images', 'failed-' + scene.file) }).catch(() => {})
    if (error.message.startsWith(scene.file + ':')) throw error
    throw new Error([scene.file, ...errors, error.message].join(': '))
  } finally {
    await page.close()
  }
}

try {
  for (const scene of scenes) await capture(scene)
} finally {
  await browser.close()
}
