import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const MIGRATION_SQL = /^\d+[-\w]*\.sql$/
const SNAPSHOT_MIGRATIONS = 'migrations'

export async function readAccountMigrations(checkout, snapshot, frozen) {
  if (frozen && !snapshot) throw new Error('Frozen account SQL migrations require a prepared input snapshot')
  const directory = frozen ? resolve(snapshot, SNAPSHOT_MIGRATIONS) : resolve(checkout, 'worker/migrations')
  let entries
  try {
    if (frozen && !(await lstat(directory)).isDirectory()) throw new Error('Frozen account SQL migration path must be a directory')
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (frozen && error.code === 'ENOENT') throw new Error('Missing frozen account SQL migrations', { cause: error })
    throw error
  }
  const migrations = entries.filter(entry => MIGRATION_SQL.test(entry.name))
  if (frozen && (!migrations.length || migrations.some(entry => !entry.isFile()))) {
    throw new Error('Frozen account SQL migrations must contain regular SQL files')
  }
  const names = migrations.map(entry => entry.name).sort()
  return Promise.all(names.map(async name => ({ name, bytes: await readFile(resolve(directory, name)) })))
}

export async function freezeAccountMigrations(checkout, snapshot) {
  const migrations = await readAccountMigrations(checkout, undefined, false)
  if (!migrations.length) throw new Error('No account SQL migrations to freeze')
  const directory = resolve(snapshot, SNAPSHOT_MIGRATIONS)
  await mkdir(directory)
  for (const { name, bytes } of migrations) await writeFile(resolve(directory, name), bytes, { flag: 'wx' })
  return directory
}
