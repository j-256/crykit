#!/usr/bin/env node
import { readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from './game-assets.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUTPUT = join(ROOT, 'src/catalog/class-tree-identities.json')
const NATIVE = join(ROOT, 'src/catalog/native-game-data.json')
const DATABASE_NAMES = ['job', 'ability', 'passive']
// Native Draw divides JP by 100; localization changes only its decimal separator
const REVIEWED_BUILDS = new Map([
  ['bd1ad18037edaa96250c52446e83c4cbc44cff0e833edbeaf570ed328748cff4', ['Windows', '1.7.0.1']],
  ['12c4ec6813d65bac43eca34ad1605a2c6f0241b0d4312feaadbe7d99b9a5d589', ['macOS', '1.7.0.1']],
  ['bc08b8355b18cbf2290cac6399ab6220b38cb3ee98e15e635d6605dd67f1ea74', ['macOS', '1.7.1.3']],
])
const USAGE = `Usage: node scripts/update-class-tree-identities.mjs [-i|--input <Content>]
       node scripts/update-class-tree-identities.mjs --check
Project class-tree positions, numeric skill identities, and LP costs from the
bundled native snapshot. Optional input verifies original game file fingerprints.
LP conversion requires a reviewed PC executable matching the snapshot beside Content.
Requires Node.js and committed native gameplay data; no environment variables.
  -i, --input <Content>  Verify the owned game's Content directory while projecting
      --check            Verify the committed projection offline without writes
  -h, --help             Show help
Results go to stdout; errors go to stderr.
Exit: 0 success/help, 1 integrity or runtime failure, 2 invalid options.
`

export function buildClassTreeIdentities(snapshot) {
  const { platform, gameVersion, executable } = snapshot.source
  const reviewed = REVIEWED_BUILDS.get(executable.sha256)
  if (!reviewed || reviewed[0] !== platform || reviewed[1] !== gameVersion) throw new Error('Learning-cost display needs review for this game executable')
  const learningCostDisplay = { jpPerLp: 100, executableSha256: executable.sha256, locator: 'WindowLearnAbilitySelect.Draw; JP / 100', version: `PC ${gameVersion}` }
  const databaseSha256 = Object.fromEntries(DATABASE_NAMES.map(name => {
    const sha256 = snapshot.source.files.find(file => file.path === `Database/${name}.dat`)?.sha256
    if (!/^[a-f0-9]{64}$/.test(sha256 ?? '')) throw new Error(`Missing native ${name} fingerprint`)
    return [name, sha256]
  }))
  const classes = {}
  for (const job of snapshot.databases.job.filter(Boolean)) {
    const entityId = snapshot.identityBindings[`job:${job.ID}`]
    if (!entityId || classes[entityId]) throw new Error(`Missing or duplicated native class identity: ${job.ID}`)
    const nodes = job.LearnTree.flatMap((column, x) => column.flatMap((node, y) => {
      if (node.NodeType !== 2 && node.NodeType !== 3) return []
      const family = node.NodeType === 2 ? 'ability' : 'passive'
      const skill = snapshot.databases[family].find(record => record?.ID === node.DataID)
      const skillId = snapshot.identityBindings[`${family}:${node.DataID}`]
      if (!skill || !Number.isInteger(skill.JP) || skill.JP < 0 || !skillId) throw new Error(`Missing native skill, identity, or learning cost: ${job.ID} > ${family} ${node.DataID}`)
      const kind = family === 'passive' ? skill.IsInnate ? 'innate' : 'passive' : skill.IsSightLearned ? 'monsterMagic' : 'ability'
      return [{ row: y, column: x, nodeType: node.NodeType, dataId: node.DataID, name: skill.Name, kind, jp: skill.JP, entityId: skillId }]
    })).sort((a, b) => a.row - b.row || a.column - b.column)
    classes[entityId] = { nativeJobId: job.ID, nodes }
  }
  return { schemaVersion: 1, source: { sourceId: 'crystal-project:pc-class-tree-identities', snapshot: learningCostDisplay.version, applicability: `Native class learning trees for ${learningCostDisplay.version}; other versions and mod configurations require separate evidence` }, learningCostDisplay, databaseSha256, classes }
}

async function main() {
  let values
  try {
    values = parseArgs({ options: { input: { type: 'string', short: 'i' }, check: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, strict: true }).values
    if (values.help) { process.stdout.write(USAGE); return }
    if (values.check && values.input !== undefined || values.input !== undefined && !values.input.trim()) throw new Error('Use --check separately or a nonempty --input directory')
  } catch (error) { console.error(error.message); process.exitCode = 2; return }
  const snapshot = JSON.parse(await readFile(NATIVE, 'utf8'))
  const manifest = buildClassTreeIdentities(snapshot)
  if (values.input) {
    if (hash(await readFile(join(values.input, '..', 'Crystal Project.exe'))) !== manifest.learningCostDisplay.executableSha256) throw new Error('Installed executable differs from the reviewed learning-cost evidence')
    for (const name of DATABASE_NAMES) if (hash(await readFile(join(values.input, 'Database', `${name}.dat`))) !== manifest.databaseSha256[name]) throw new Error(`Installed ${name} database differs from the bundled snapshot`)
  }
  if (values.check) {
    if (JSON.stringify(JSON.parse(await readFile(OUTPUT, 'utf8'))) !== JSON.stringify(manifest)) throw new Error('Class-tree identities differ from the native snapshot; regenerate them')
    console.log('Verified bundled native class-tree identities and source pins')
  } else {
    await writeFile(`${OUTPUT}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`)
    await rename(`${OUTPUT}.tmp`, OUTPUT)
    console.log('Updated bundled native class-tree identities')
  }
}

if (process.argv[1] && await realpath(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1 })
