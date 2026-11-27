import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const usage = `Usage: npm run test:e2e:accounts:compact -- [--list] [--project NAME] [-g|--grep PATTERN] [FILE ...]
Run all declared cases by default. Any project, title, or file filter runs a
diagnostic selection. --list inventories cases without building or running them.
Projects: desktop, firefox, webkit. Repeat --project to select several projects.
Requires Node.js, npm ci, OpenSSL, and pinned Playwright browsers.
Set CRYKIT_COMPACT_WRITER_VARIANT to catalog, comparison or combined.
Set CRYKIT_COMPACT_OLD_INPUT and CRYKIT_COMPACT_OLD_MANIFEST to absolute paths
for the retained snapshot and its original task-7-old-manifest.json. Catalog
modes also require CRYKIT_COMPACT_CATALOG_READER, the historical reader directory.
Set CRYKIT_COMPACT_EVIDENCE_DIR to an absolute path outside this checkout.
Exit: 0 successful run/list/help, 1 build/qualification/config failure,
2 invalid arguments, 3 missing Playwright dependency.
`

function main() {
  let arguments_
  try {
    arguments_ = parseArgs({
      options: {
        help: { type: 'boolean', short: 'h' }, list: { type: 'boolean' },
        project: { type: 'string', multiple: true }, grep: { type: 'string', short: 'g' },
      },
      allowPositionals: true,
    })
    const { values, positionals } = arguments_
    if (values.project?.some(project => !['desktop', 'firefox', 'webkit'].includes(project))) {
      throw new Error('Choose a project from desktop, firefox or webkit')
    }
    if (values.grep === '' || positionals.includes('')) throw new Error('Title and file filters must be nonempty')
  } catch (error) {
    console.error(error.message + '. See --help.')
    return 2
  }
  const { values, positionals: files } = arguments_
  if (values.help) {
    process.stdout.write(usage)
    return 0
  }
  const cli = fileURLToPath(new URL('../node_modules/@playwright/test/cli.js', import.meta.url))
  if (!existsSync(cli)) {
    console.error('Pinned Playwright dependency is missing. Run npm ci.')
    return 3
  }

  const projects = values.project ?? []
  const grep = values.grep
  const filtered = projects.length > 0 || grep !== undefined || files.length > 0
  const mode = values.list ? 'inventory' : filtered ? 'diagnostic' : 'matrix'
  // Forward only supported filters so Playwright cannot replace the qualification verdict reporter
  // Playwright gives its own -- tail to the browser, so keep file operands before its options
  const filePatterns = files.map(file => file.replace(/^-/, '[-]'))
  const parameters = ['test', ...filePatterns, '--config', 'playwright.compact-writers.config.mjs']
  if (values.list) parameters.push('--list')
  for (const project of projects) parameters.push(`--project=${project}`)
  if (grep) parameters.push(`--grep=${grep}`)
  const child = spawnSync(process.execPath, [cli, ...parameters], {
    env: { ...process.env, CRYKIT_COMPACT_SELECTION: JSON.stringify({ mode, projects, grep, files }) },
    stdio: 'inherit',
  })
  if (child.error) console.error(child.error.message)
  return child.status ?? 1
}

process.exitCode = main()
