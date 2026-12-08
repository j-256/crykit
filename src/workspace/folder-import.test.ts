import { afterEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { normalizeProjectPath, previewModFolder } from './folder-import'

const project = (id: string, version = '1') => new File([JSON.stringify({ ID: id, Title: id, Version: version, EditorVersion: 34, Items: [{ ID: 1, Name: 'Synthetic item' }] })], `${id}.json`, { type: 'application/json' })
const png = new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137])], 'icon.png', { type: 'image/png' })
afterEach(() => { vi.unstubAllGlobals() })

it('previewsOnlyRecognizedProjectsAndSelectedAssets', async () => {
  const decode = vi.fn(async () => ({ width: 1, height: 1, close: () => {} }))
  vi.stubGlobal('createImageBitmap', decode)
  const secretFile = { relativePath: 'private/notes.txt', file: new File(['secret'], 'notes.txt') }
  const request = vi.spyOn(globalThis, 'fetch')
  const preview = await previewModFolder([
    { relativePath: 'mods/a.json', file: project('project-a') },
    { relativePath: 'mods/b.json', file: project('project-b') },
    { relativePath: 'mods/a/Icon/icon.png', file: png },
    { relativePath: 'mods/a/Icon/invalid.png', file: new File(['not an image'], 'invalid.png') },
    secretFile,
  ])
  expect(preview.projects.map(p => p.projectId)).toEqual(['project-a', 'project-b'])
  expect(preview.uploadCandidates).not.toContain(secretFile)
  expect(preview.uploadCandidates).toHaveLength(1)
  expect(preview.excludedFiles.map(file => file.relativePath)).toContain('private/notes.txt')
  expect(preview.excludedFiles.map(file => file.relativePath)).toContain('mods/a/Icon/invalid.png')
  expect(preview.uploadCandidates[0]?.projectRelativePath).toBe('mods/a.json')
  expect(preview.projects[0]?.originalRelativePath).toBe('mods/a.json')
  expect(request).not.toHaveBeenCalled()
  expect(decode).toHaveBeenCalledOnce()
})

it('rejectsTraversalAbsoluteUrlsAndCaseAmbiguity', async () => {
  for (const path of ['../private.json', '/root.json', 'C:\\game\\file.png', '\\\\server\\file.png', 'https://example.test/a.png', 'a/%2e%2e/b.png', 'a/%2f/b.png', 'a/\0b.png', 'a//b.png', 'a/./b.png']) expect(() => normalizeProjectPath(path)).toThrow()
  expect(normalizeProjectPath('mods\\art\\icon.png')).toBe('mods/art/icon.png')
  await expect(previewModFolder([{ relativePath: 'A.json', file: project('a') }, { relativePath: 'a.json', file: project('b') }])).rejects.toThrow(/ambiguous|collision|duplicate/i)
  await expect(previewModFolder([{ relativePath: 'same.json', file: project('a') }, { relativePath: 'same.json', file: project('b') }])).rejects.toThrow(/ambiguous|collision|duplicate/i)
  const revisions = await previewModFolder([{ relativePath: 'v1.json', file: project('a', '1') }, { relativePath: 'v2.json', file: project('a', '2') }])
  expect(revisions.projects).toHaveLength(2)
  expect(revisions.projects[0]?.sourceId).not.toBe(revisions.projects[1]?.sourceId)
  const separated = await previewModFolder([{ relativePath: 'mods\\a.json', file: project('a') }])
  expect(separated.projects[0]?.relativePath).toBe('mods/a.json')
  expect(separated.projects[0]?.importPreview.proposed.sources[0]?.filename).toBe('mods\\a.json')
})

it('rejects an oversized image header before decode while keeping valid JSON', async () => {
  const decode = vi.fn(async () => ({ width: 1, height: 1, close: () => {} }))
  vi.stubGlobal('createImageBitmap', decode)
  const bytes = new Uint8Array(await png.arrayBuffer())
  new DataView(bytes.buffer).setUint32(16, 9000)
  const preview = await previewModFolder([{ relativePath: 'project.json', file: project('bounded') }, { relativePath: 'project/Icon/huge.png', file: new File([bytes], 'huge.png') }])
  expect(preview.projects).toHaveLength(1)
  expect(preview.uploadCandidates).toEqual([])
  expect(preview.excludedFiles[0]?.reason).toMatch(/dimensions exceed/)
  expect(decode).not.toHaveBeenCalled()
})

it('admits both JPEG extensions and excludes WebP from new packages', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 20, height: 16, close: () => {} }))
  const image = sharp({ create: { width: 20, height: 16, channels: 3, background: '#99ccff' } })
  const jpeg = new File([new Uint8Array(await image.jpeg().toBuffer())], 'preview.jpg')
  const webp = new File([new Uint8Array(await image.webp().toBuffer())], 'preview.webp')
  const preview = await previewModFolder([{ relativePath: 'pack.json', file: project('pack') }, { relativePath: 'pack/Icon/preview.jpg', file: jpeg }, { relativePath: 'pack/Icon/other.jpeg', file: new File([jpeg], 'other.jpeg') }, { relativePath: 'pack/Icon/preview.webp', file: webp }])
  expect(preview.uploadCandidates.map(candidate => candidate.mediaType)).toEqual(['image/jpeg', 'image/jpeg'])
  expect(preview.excludedFiles.map(file => file.relativePath)).toEqual(['pack/Icon/preview.webp'])
})

it('associates textures by companion directory even when images precede sources', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }))
  const preview = await previewModFolder([
    { relativePath: 'pack/mod/Actor/icon.png', file: png },
    { relativePath: 'pack/mod/Other/icon.png', file: png },
    { relativePath: 'pack/mod/Actor/deeper/icon.png', file: png },
    { relativePath: 'pack/mod.json', file: project('one') },
  ])
  expect(preview.uploadCandidates.map(candidate => candidate.relativePath)).toEqual(['pack/mod/Actor/icon.png'])
  expect(preview.uploadCandidates[0]).toMatchObject({ projectRelativePath: 'pack/mod.json', references: [] })
})

it('excludes a future editor version from new library imports', async () => {
  const file = new File([JSON.stringify({ ID: 'future', EditorVersion: 99, Items: [] })], 'future.json')
  const preview = await previewModFolder([{ relativePath: file.name, file }])
  expect(preview.projects).toHaveLength(0)
  expect(preview.excludedFiles[0]?.reason).toMatch(/editor format/i)
})

it('rejects ambiguous keys across different image extensions', async () => {
  await expect(previewModFolder([{ relativePath: 'mod.json', file: project('mod') }, { relativePath: 'mod/Icon/icon.png', file: png }, { relativePath: 'mod/Icon/Icon.jpeg', file: png }])).rejects.toThrow(/ambiguous game texture/)
})

it('accepts legacy projects with no declared editor version', async () => {
  const file = new File(['{"ID":"legacy","Items":[]}'], 'legacy.json')
  const preview = await previewModFolder([{ file, relativePath: file.name }])
  expect(preview.projects.map(project => project.projectId)).toEqual(['legacy'])
})

it('reports signature disagreement with the selected path before decoding', async () => {
  const decode = vi.fn()
  vi.stubGlobal('createImageBitmap', decode)
  const preview = await previewModFolder([{ relativePath: 'pack.json', file: project('pack') }, { relativePath: 'pack/Member/icon.jpeg', file: png }])
  expect(preview.uploadCandidates).toEqual([])
  expect(preview.excludedFiles[0]?.reason).toMatch(/signature/i)
  expect(decode).not.toHaveBeenCalled()
})
