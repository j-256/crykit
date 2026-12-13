import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { NATIVE_ENUM_TYPES } from '../src/domain/native-game.ts'
import * as nativeUpdater from './update-game-data.mjs'
import { canonicalJson, identityBindingsFor, enumLabels } from './update-game-data.mjs'

test('resolves PC extraction provenance from the installation layout independently of the host', () => {
  const app = resolve('Crystal Project.app')
  const content = resolve(app, 'Contents/Resources/Content')
  for (const input of [app, content]) assert.deepEqual(nativeUpdater.gameInput(input), { content, platform: 'macOS' })
  const windows = resolve('Crystal Project/Content')
  assert.deepEqual(nativeUpdater.gameInput(windows), { content: windows, platform: 'Windows' })
})

test('only accepts reviewed enum types and decimal codes for the exact executable', () => {
  const executableSha256 = 'a'.repeat(64)
  const enums = Object.fromEntries(NATIVE_ENUM_TYPES.map(type => [type, { '-1': 'None', 0: 'Zero' }]))
  const receipt = { schemaVersion: 1, executableSha256, enums }
  assert.deepEqual(enumLabels(receipt, executableSha256), enums)
  assert.throws(() => enumLabels(receipt, 'b'.repeat(64)), /executable/)
  assert.throws(() => enumLabels({ ...receipt, schemaVersion: 2 }, executableSha256), /receipt/)
  for (const invalid of [{}, { ...enums, extra: {} }, ...[[], {}, { '01': 'Alias' }, { 1: 'invalid label' }].map(values => ({ ...enums, ElementType: values }))]) {
    assert.throws(() => enumLabels({ ...receipt, enums: invalid }, executableSha256), /enum/)
  }
})

test('identity links use reviewed numeric IDs without matching display names', () => {
  const databases = { item: [{ ID: 7, Name: 'New label' }, { ID: 8, Name: 'Old label' }] }
  assert.deepEqual(identityBindingsFor({ mappings: { 'source:item:old-label': { database: 'item', databaseId: 7 } } }, databases), { 'item:7': 'source:item:old-label' })
  assert.throws(() => identityBindingsFor({ mappings: { a: { database: 'item', databaseId: 7 }, b: { database: 'item', databaseId: 7 } } }, databases))
  assert.equal(canonicalJson({ b: [0, null, false], a: '' }), '{"a":"","b":[0,null,false]}')
})

test('class-tree bindings require exact skill records and agree with other reviewed numeric links', () => {
  const databases = { ability: [{ ID: 8, Name: 'Spark' }], passive: [{ ID: 8, Name: 'Vitality' }] }
  const manifest = { mappings: { 'base:ability:spark': { database: 'ability', databaseId: 8 } } }
  const trees = { classes: { 'base:class:fixture': { nodes: [{ nodeType: 2, dataId: 8, name: 'Spark', entityId: 'base:ability:spark' }, { nodeType: 3, dataId: 8, name: 'Vitality', entityId: 'base:passive:vitality' }] } } }
  assert.deepEqual(identityBindingsFor(manifest, databases, trees), { 'ability:8': 'base:ability:spark', 'passive:8': 'base:passive:vitality' })
  assert.throws(() => identityBindingsFor({ mappings: { 'base:ability:other': { database: 'ability', databaseId: 8 } } }, databases, trees), /conflicts/)
  assert.throws(() => identityBindingsFor(manifest, { ...databases, passive: [{ ID: 8, Name: 'Changed passive' }] }, trees), /missing or changed/)
})

test('fresh extraction receipts hash actual projection bytes without inventing a source commit', () => {
  assert.equal(typeof nativeUpdater.extractionIdentitySourceFor, 'function')
  const source = nativeUpdater.extractionIdentitySourceFor(Buffer.from('identity projection'), Buffer.from('tree projection'))
  assert.match(source.sha256, /^[a-f0-9]{64}$/)
  assert.match(source.classTreesSha256, /^[a-f0-9]{64}$/)
  assert.notEqual(source.sha256, source.classTreesSha256)
  assert.equal(Object.hasOwn(source, 'commit'), false)
  const committed = nativeUpdater.extractionIdentitySourceFor(Buffer.from('identity projection'), Buffer.from('tree projection'), 'c'.repeat(40))
  assert.equal(committed.commit, 'c'.repeat(40))
  assert.throws(() => nativeUpdater.extractionIdentitySourceFor(Buffer.from('identity projection'), Buffer.from('tree projection'), 'unreviewed'), /source commit/)
})

test('CLI distinguishes help, usage errors, and offline integrity verification', () => {
  const script = new URL('./update-game-data.mjs', import.meta.url)
  assert.match(execFileSync(process.execPath, ['--experimental-strip-types', script.pathname, '--help'], { encoding: 'utf8' }), /Usage:/)
  for (const args of [[], ['--unknown'], ['-i', 'unused'], ['--check', '--enums', 'unused'], ['--check', '--input', 'unused']]) assert.equal(spawnSync(process.execPath, ['--experimental-strip-types', script.pathname, ...args]).status, 2)
  assert.match(execFileSync(process.execPath, ['--experimental-strip-types', script.pathname, '--check'], { encoding: 'utf8' }), /Verified Windows 1\.7\.0\.1/)
})
