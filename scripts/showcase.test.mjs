import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import sharp from 'sharp'
import { changedPaths, compareScreens, playwrightImage, shouldCapture, validateReadme } from './showcase.mjs'
import { density, scenes, stableFrame, validateScene, viewportWidth } from './showcase/scenes.mjs'

test('changes to visual inputs and either side of a rename require review', () => {
  for (const path of ['src/ui/LoadoutSheet.tsx', 'src/theme.css', 'public/f.woff2', 'src/catalog/data.json',
    'scripts/showcase.mjs', 'scripts/showcase/scenes.mjs', 'vite.config.ts', 'package-lock.json',
    '.github/workflows/deploy.yml', 'README.md', 'docs/screenshots/cover.png', 'docs/shared.css', 'new-input']) {
    assert.ok(shouldCapture(['docs/development.md', path]), path)
  }
  assert.equal(shouldCapture(['docs/user-guide.md', 'AGENTS.md', 'worker/api.ts', 'e2e/test.spec.ts']), false)
  assert.equal(shouldCapture([]), false)
  assert.equal(shouldCapture(undefined), true)
})

test('automatic comparison uses the merged tree and defaults to rendering for invalid or missing bases', () => {
  const base = 'a'.repeat(40)
  const git = (name, args) => {
    assert.equal(name, 'git')
    assert.deepEqual(args, ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD', '--'])
    return 'docs/example.md\0public/old.png\0'
  }
  assert.ok(shouldCapture(changedPaths(base, 'pull_request', git)))
  assert.ok(shouldCapture(changedPaths(undefined, 'push', git)))
  assert.ok(shouldCapture(changedPaths('--help', 'push', git)))
  assert.ok(shouldCapture(changedPaths(base, 'workflow_dispatch', () => '')))
  assert.ok(shouldCapture(changedPaths(base, 'push', () => { throw new Error('shallow') })))
  assert.ok(!shouldCapture(changedPaths(base, 'push', () => 'docs/example.md\0')))
})

test('screen comparison ignores encoding differences and detects single-pixel and size changes', async () => {
  const pixels = Buffer.alloc(4 * 12 * 8, 255)
  function png(level, width = 12) {
    return sharp(pixels, { raw: { width, height: 8, channels: 4 } }).png({ compressionLevel: level }).toBuffer()
  }
  const base = await png(0)
  const same = await png(9)
  assert.notDeepEqual(base, same)
  assert.equal(await compareScreens(base, same), null)
  pixels[0]--
  const change = await compareScreens(base, await png(9))
  assert.equal(change.count, 1)
  assert.equal((await sharp(change.diff).metadata()).width, 12)
  assert.equal((await compareScreens(base, await png(9, 11))).reason, 'resized')
  assert.equal((await compareScreens(undefined, base)).reason, 'missing')
})

test('damaged or mislabeled tracked files can be replaced, including oversized encodings', async () => {
  const png = await sharp({ create: { width: 5, height: 2, channels: 3, background: 'white' } }).png().toBuffer()
  const gray = await sharp(png).toColourspace('b-w').png().toBuffer()
  assert.equal(await compareScreens(gray, png), null)
  for (const bad of [Buffer.from('broken'), await sharp(png).webp({ lossless: true }).toBuffer(),
    Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024)])]) {
    assert.match((await compareScreens(bad, png)).reason, /invalid|oversized/)
  }
})

test('the cover and gallery use 4x pixel density', async () => {
  assert.equal(density, 4)
  for (const scene of scenes) {
    const { width, height } = await sharp('docs/screenshots/' + scene.file).metadata()
    assert.equal(width, viewportWidth * density, scene.file)
    assert.equal(height, scene.height * density, scene.file)
  }
})

test('the showcase documents the actual set of scenes and descriptive text', async () => {
  const readme = await readFile('README.md', 'utf8')
  const gallery = await readFile('docs/screenshots/README.md', 'utf8')
  validateReadme(readme, gallery)
  for (const scene of scenes) {
    assert.throws(() => validateReadme(readme.replace(scene.alt, 'Wrong selection'), gallery.replace(scene.alt, 'Wrong selection')), /README/)
    assert.throws(() => validateReadme(readme.replace(scene.file, 'gone.png'), gallery.replace(scene.file, 'gone.png')), /README/)
  }
})

test('visible headings and captions stay with their image and both map links open the captured location', async () => {
  const readme = await readFile('README.md', 'utf8')
  const gallery = await readFile('docs/screenshots/README.md', 'utf8')
  const [build, team] = gallery.match(/^!\[.+$/gm)
  const swapped = gallery.replace(build, 'SWAP').replace(team, build).replace('SWAP', team)
  for (const wrong of [swapped, gallery.replace('Check a party', 'Explore the map'),
    gallery.replace('Mira and Sol', 'Mira and Tavi'), gallery.replace(build, '<!-- ' + build + ' -->')]) {
    assert.throws(() => validateReadme(readme, wrong), /README/)
  }
  const location = '#/map/base/630'
  const [before, between, after] = readme.split(location)
  for (const wrong of [before + '#/map/base/999' + between + location + after,
    before + location + between + '#/map/base/999' + after]) {
    assert.throws(() => validateReadme(wrong, gallery), /README/)
  }
})

test('a visible team slot must have the expected assigned member', () => {
  const scene = scenes.find(scene => scene.file === 'team.png')
  const ready = { heading: scene.heading, inFrame: true, imagesReady: true, overflow: false, errors: [] }
  const members = ['Rowan', 'Mira', 'Tavi', 'Sol']
  validateScene(scene, { ...ready, members })
  for (const wrong of [members.slice(1), members.with(0, 'Unassigned member'), members.with(2, 'Checkpoint unavailable')]) {
    assert.throws(() => validateScene(scene, { ...ready, members: wrong }), /team\.png/)
  }
})

test('broken art, unexpected content and clipped subjects cannot become baselines', () => {
  const ready = { heading: 'Nomad crystal', inFrame: true, imagesReady: true, overflow: false, errors: [] }
  const scene = scenes.find(scene => scene.file === 'cover.png')
  validateScene(scene, ready)
  for (const change of [{ heading: 'Inventory' }, { inFrame: false }, { imagesReady: false }, { overflow: true }, { errors: ['request failed'] }]) {
    assert.throws(() => validateScene(scene, { ...ready, ...change }), /cover\.png/)
  }
})

test('captures must settle on consecutive identical frames', async () => {
  const frames = ['a', 'b', 'c', 'c']
  assert.deepEqual(await stableFrame(async () => Buffer.from(frames.shift())), Buffer.from('c'))
  let n = 0
  await assert.rejects(stableFrame(async () => Buffer.from(String(n++))), /unstable/)
})

test('help needs no browser and invalid options never start a capture', () => {
  for (const arg of ['-h', '--help', '--typo', 'unknown', '--ci', '--update']) {
    const args = ['scripts/showcase.mjs', arg]
    if (arg === '--update') args.push('--ci')
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: { PATH: '' } })
    const help = arg.endsWith('h') || arg.endsWith('help')
    assert.equal(result.status, help ? 0 : 2, arg)
    assert.match(help ? result.stdout : result.stderr, /Usage:/)
  }
  const update = spawnSync(process.execPath, ['scripts/showcase.mjs', '--update'], {
    encoding: 'utf8', env: { PATH: '', GITHUB_ACTIONS: 'true' },
  })
  assert.equal(update.status, 2)
  assert.match(update.stderr, /read-only/)
})

test('the pinned Linux renderer matches the installed Playwright version', () => {
  const version = createRequire(import.meta.url)('playwright-core/package.json').version
  assert.ok(playwrightImage.startsWith('mcr.microsoft.com/playwright:v' + version + '-noble@'))
  assert.match(playwrightImage, /@sha256:[a-f0-9]{64}$/)
})

test('showcase checks run on Linux in the public build that gates release', async () => {
  const workflow = await readFile('.github/workflows/deploy.yml', 'utf8')
  const build = workflow.slice(workflow.indexOf('\n  build:'), workflow.indexOf('\n  browser:'))
  assert.match(build, /runs-on: ubuntu-24\.04/)
  assert.match(build, /github\.event\.repository\.private == false/)
  assert.match(build, /npm run build\s+[\s\S]*npm run showcase -- --ci/)
  assert.match(build, /fetch-depth: 2/)
  assert.match(build, /SHOWCASE_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}/)
  assert.match(build, /actions\/upload-artifact@\w+[\s\S]*test-results\/showcase/)
  assert.match(workflow, /BUILD_RESULT: \$\{\{ needs\.build\.result \}\}/)
  for (const line of workflow.matchAll(/^\s*runs-on:\s*(.+)$/gm)) assert.equal(line[1], 'ubuntu-24.04')
  const gate = workflow.split('\n  release-ready:')[1].split('\n  deploy:')[0]
  const script = gate.split('run: |\n')[1]
  for (const outcome of ['success', 'failure', 'skipped']) {
    const result = spawnSync('bash', ['-c', script], { env: {
      VERIFY_RESULT: 'success', BUILD_RESULT: outcome, BROWSER_RESULT: 'success', ACCOUNTS_RESULT: 'success',
    } })
    assert.equal(result.status, outcome === 'success' ? 0 : 1)
  }
})
