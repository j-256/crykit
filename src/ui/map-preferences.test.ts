import { afterEach, expect, it, vi } from 'vitest'
import { selectAccountPreferences } from '../workspace/profile-selection'
import { PREVIEW_SETUP, readMapPreferences, saveMapPreferences } from './map-preferences'

const bundled = JSON.stringify(['crystal-project/mod/a', 'v1'])
const imported = JSON.stringify(['crystal-project/imported/ce1-' + 'a'.repeat(64), 'j1-' + 'b'.repeat(64) + '-p3'])
const guest = { setupId: 'guest-revision', previewKeys: [imported, bundled] }
function storage() {
  const rows = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => rows.get(key), setItem: (key: string, value: string) => rows.set(key, value) } })
  return rows
}

afterEach(() => { selectAccountPreferences(false); vi.unstubAllGlobals() })

it('restores the guest setup and ordered preview independently of volatile account selections', () => {
  const rows = storage()
  expect(readMapPreferences()).toBeUndefined()
  expect(saveMapPreferences(guest)).toBe(true)
  expect(readMapPreferences()).toEqual(guest)
  const saved = new Map(rows)
  selectAccountPreferences(true)
  expect(readMapPreferences()).toBeUndefined()
  const account = { setupId: 'private-setup', previewKeys: [bundled] }
  expect(saveMapPreferences(account)).toBe(true)
  expect(readMapPreferences()).toEqual(account)
  expect(rows).toEqual(saved)
  selectAccountPreferences(true)
  expect(readMapPreferences()).toBeUndefined()
  selectAccountPreferences(false)
  expect(readMapPreferences()).toEqual(guest)
  const vanilla = { setupId: PREVIEW_SETUP, previewKeys: [] }
  expect(saveMapPreferences(vanilla)).toBe(true)
  expect(readMapPreferences()).toEqual(vanilla)
})

it('leaves corrupt or ambiguous load orders untouched and never restores a partial list', () => {
  const rows = storage()
  saveMapPreferences(guest)
  const key = [...rows.keys()][0]!
  for (const raw of ['{', '{}', ...['invalid', bundled, JSON.stringify(['crystal-project/mod/a', 'v2']), JSON.stringify(['crystal-project/mod/b', 'latest'])].map(pin => JSON.stringify({ ...guest, previewKeys: [bundled, pin] }))]) {
    rows.set(key, raw)
    expect(readMapPreferences()).toBeUndefined()
    expect(rows.get(key)).toBe(raw)
  }
})

it('reports a failed write when the browser denies access', () => {
  vi.stubGlobal('window', { get localStorage() { throw new Error('Unavailable') } })
  expect(readMapPreferences()).toBeUndefined()
  expect(saveMapPreferences(guest)).toBe(false)
})
