import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { density, scenes, viewportWidth } from './showcase/scenes.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const project = resolve(root, '..')
const require = createRequire(import.meta.url)
const destination = 'docs/screenshots'
const maxFileBytes = 8 * 1024 * 1024
export const playwrightImage = 'mcr.microsoft.com/playwright:v1.63.0-noble@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7'
const usage = [
  'Usage: npm run showcase -- [-u | -c] [-h]',
  'Build CryKit, render synthetic screenshots, and check the README and tracked PNGs.',
  '  -u, --update  Replace changed screenshots locally after all scenes pass validation.',
  '  -c, --ci      Use dist from the GitHub Actions build. Requires GITHUB_ACTIONS=true.',
  '                SHOWCASE_BASE is the optional full base commit for pull_request or push.',
  '  -h, --help    Print this help.',
  'Requires npm ci and a local Docker engine supporting linux/amd64.',
  'Exit: 0 current or updated, 1 stale or failed, 2 invalid usage, 3 missing dependencies.',
].join('\n')

// Skip only known unrelated paths. New rendering inputs must default to review
export function shouldCapture(paths) {
  return !paths || paths.some(path => {
    if (path.startsWith(destination + '/') || path === 'README.md') return true
    return !/^(?:docs\/.*\.md$|e2e\/|worker\/|AGENTS\.md$|LICENSE$|NOTICE\.md$)/.test(path)
  })
}

export function changedPaths(base, event, git = execFileSync) {
  if (!['pull_request', 'push'].includes(event) || !/^[0-9a-f]{40}$/.test(base ?? '')) return
  try {
    // Keep rename sources so moving an asset into a docs directory cannot hide its deletion
    return git('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD', '--'], { encoding: 'utf8' })
      .split('\0').filter(Boolean)
  } catch {
    console.error('Comparison history unavailable. Rendering all showcase images.')
  }
}

export function validateReadme(readme, gallery) {
  // Match rendered Markdown blocks so commented examples and images under the wrong heading cannot pass
  const { lexer } = require('marked')
  const links = lexer(readme).filter(block => block.type === 'paragraph')
    .flatMap(block => block.tokens.filter(token => token.type === 'link'))
  const [cover, ...details] = scenes
  const map = 'https://crykit.lasers.app/' + cover.route
  const imageMatches = (token, file, alt) => token.type === 'image' && token.href === file && token.text === alt
  if (!links.some(link => link.href === destination + '/README.md')) throw new Error('README lacks the showcase link')
  if (!links.some(link => link.href === map && link.tokens.some(token => imageMatches(token, destination + '/' + cover.file, cover.alt)))
    || !links.some(link => link.href === map && link.text === 'Explore this location')) {
    throw new Error('README must link the cover and location text to ' + map)
  }
  const blocks = lexer(gallery).filter(block => block.type !== 'space')
  for (const { section, mentions, file, alt } of details) {
    const index = blocks.findIndex(block => block.type === 'heading' && block.depth === 2 && block.text === section)
    const caption = blocks[index + 1]
    const image = blocks[index + 2]
    if (index < 0 || caption?.type !== 'paragraph' || !mentions.every(term => caption.text.includes(term))
      || image?.type !== 'paragraph' || !image.tokens.some(token => imageMatches(token, file, alt))) {
      throw new Error('Gallery README needs the matching heading, caption, and image for ' + file)
    }
  }
}

async function decode(bytes) {
  const { default: sharp } = await import('sharp')
  const image = sharp(bytes, { limitInputPixels: 40_000_000 })
  if ((await image.metadata()).format !== 'png') throw new Error('Expected PNG')
  return image.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
}

export async function compareScreens(previous, current) {
  if (!previous) return { reason: 'missing' }
  if (previous.length > maxFileBytes) return { reason: 'oversized PNG' }
  const before = await decode(previous).catch(() => null)
  if (!before) return { reason: 'invalid PNG' }
  const after = await decode(current)
  const { width, height } = after.info
  if (before.info.width !== width || before.info.height !== height) return { reason: 'resized' }
  if (before.data.equals(after.data)) return null

  const { default: sharp } = await import('sharp')
  const pixels = Buffer.alloc(width * height * 4)
  let count = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if (before.data.readUInt32BE(i) === after.data.readUInt32BE(i)) continue
    pixels.writeUInt32BE(0xff3366ff, i)
    count++
  }
  const diff = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
  return { reason: count + ' changed pixels', count, diff }
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: ['ignore', 2, 'inherit'] })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(command + ' failed (' + (result.signal ?? result.status) + ')')
}

async function review(update) {
  const output = 'test-results/showcase'
  await mkdir(output, { recursive: true })
  const report = await mkdtemp(output + '/run-')
  const fresh = join(report, 'new')
  await mkdir(fresh)
  console.error('Screenshot review: ' + report)
  // The renderer has no checkout, host credentials, or network. Only the output directory is writable on the host
  run('docker', [
    'run', '--rm', '--platform', 'linux/amd64', '--network', 'none', '--shm-size=1g',
    '--user', process.getuid() + ':' + process.getgid(), '-e', 'HOME=/tmp',
    '-v', resolve('node_modules/playwright-core') + ':/app/node_modules/playwright-core:ro',
    '-v', resolve('dist') + ':/app/dist:ro',
    '-v', resolve('scripts/showcase') + ':/app/showcase:ro',
    '-v', resolve(fresh) + ':/images', '-w', '/app', playwrightImage, 'node', 'showcase/render.mjs',
  ])

  const { default: sharp } = await import('sharp')
  const changed = []
  for (const { file, height: sceneHeight } of scenes) {
    const current = await readFile(join(fresh, file))
    const { format, width, height } = await sharp(current).metadata()
    if (format !== 'png' || width !== viewportWidth * density || height !== sceneHeight * density || current.length > maxFileBytes) {
      throw new Error('Unexpected image format, dimensions, or size for ' + file)
    }
    const previous = await readFile(join(destination, file)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    const change = await compareScreens(previous, current)
    if (!change) continue
    changed.push(file)
    console.error(file + ': ' + change.reason)
    if (previous) await writeFile(join(report, 'old-' + file), previous)
    if (change.diff) await writeFile(join(report, 'diff-' + file), change.diff)
  }
  if (!changed.length) return console.log('Showcase is current.')
  if (!update) throw new Error('Review the images and use npm run showcase -- --update to accept intended changes.')
  await mkdir(destination, { recursive: true })
  for (const file of changed) {
    const staged = join(report, 'accepted-' + file)
    await copyFile(join(fresh, file), staged)
    await rename(staged, join(destination, file))
    console.log('Updated ' + file)
  }
}

async function main() {
  let options
  try {
    options = parseArgs({ options: {
      help: { type: 'boolean', short: 'h' },
      update: { type: 'boolean', short: 'u' },
      ci: { type: 'boolean', short: 'c' },
    } }).values
    if (options.help) return console.log(usage)
    if (options.update && process.env.GITHUB_ACTIONS === 'true') throw new Error('Screenshot review in GitHub Actions is read-only')
    if (options.ci && (options.update || process.env.GITHUB_ACTIONS !== 'true')) throw new Error('Invalid CI mode')
  } catch (error) {
    console.error(error.message + '\n' + usage)
    process.exitCode = 2
    return
  }
  process.chdir(project)
  if (options.ci && !shouldCapture(changedPaths(process.env.SHOWCASE_BASE, process.env.GITHUB_EVENT_NAME))) {
    return console.log('No showcase inputs changed.')
  }
  validateReadme(await readFile('README.md', 'utf8'), await readFile(join(destination, 'README.md'), 'utf8'))
  for (const dependency of ['sharp', 'playwright-core', 'vite']) require.resolve(dependency)
  run('docker', ['version', '--format', '{{.Server.Version}}'])
  if (!options.ci) run('npm', ['run', 'build:assets'])
  await review(options.update)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = ['ENOENT', 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'].includes(error.code) ? 3 : 1
  })
}
