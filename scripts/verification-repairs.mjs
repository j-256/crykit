import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'

const SPEC = /^e2e\/(?:accounts\/)?[\w-]+\.spec\.ts$/
const HELPER = /^e2e\/[\w-]+\.ts$/
const UI_TEST = /^src\/ui\/(?:[\w-]+\/)*[\w-]+\.test\.tsx?$/
const TREE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

function paths(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').slice(0, -1)
}

// Test entry points are leaves. Browser helpers may also feed Vitest or setup code, so follow
// literal references transitively and reject any consumer outside the browser test boundary
// Match whole source files by substring to overestimate dependencies even for extensionless imports
function consumers(cwd, tree, files) {
  const patterns = [...files].flatMap(file => ['-e', basename(file).replace(/\.tsx?$/, '')])
  try {
    return paths(cwd, ['grep', '-l', '-z', '-F', ...patterns, tree, '--', '*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.mts', '*.cts'])
      .map(match => match.slice(tree.length + 1))
  } catch (error) {
    if (error.status === 1) return []
    throw error
  }
}

export function repairScope(cwd, previous, tree) {
  if (!TREE.test(previous) || !TREE.test(tree) || previous === tree) return
  // Replacements of ordinary files only. Adding or removing entries can change discovery or resolution
  const entries = paths(cwd, ['diff-tree', '--raw', '-r', '-z', '--no-renames', '--ignore-submodules=none', previous, tree])
  if (!entries.length || entries.length % 2) return
  const specs = new Set()
  const helpers = new Set()
  let nodeChanged = false
  for (let i = 0; i < entries.length; i += 2) {
    if (!/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(entries[i])) return
    const file = entries[i + 1]
    if (SPEC.test(file)) specs.add(file)
    else if (UI_TEST.test(file)) {
      if (consumers(cwd, tree, [file]).length) return
      nodeChanged = true
    } else if (HELPER.test(file)) helpers.add(file)
    else return
  }
  // Set iteration visits newly found helpers once, including cycles
  for (const file of helpers) {
    const references = consumers(cwd, tree, [file])
    if (!references.length) return
    for (const path of references) {
      if (SPEC.test(path)) specs.add(path)
      else if (HELPER.test(path)) helpers.add(path)
      else if (path.startsWith('scripts/') && path.endsWith('.spec.ts')) continue
      else return
    }
  }
  if (helpers.size && !specs.size) return
  // Playwright selects files by name in testMatch. Discovery and deterministic script checks
  // run on every repaired tree, including route checks that refer to specific filenames
  if (specs.size && consumers(cwd, tree, specs).some(path =>
    path !== 'playwright.acceptance.config.ts' && path !== 'scripts/check-e2e-contracts.mjs' &&
    !(path.startsWith('scripts/') && path.endsWith('.test.mjs')))) return
  return (id, files) => {
    if (id === 'vitest:node') return !nodeChanged
    if (/^vitest:native-\d+$/.test(id)) return true
    if (!/^(?:guest|accounts|saves):/.test(id) || !files?.length) return false
    return files.every(file => SPEC.test(file) && !specs.has(file))
  }
}
