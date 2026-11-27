import { assertQualificationResults } from './compact-writer-qualification.mjs'

const INPUT_SMOKE = 'compact-writer-inputs.spec.ts'
const CATALOG_WRITER = 'catalog-writer-qualification.spec.ts'
const COMPARISON_WRITER = 'managed-comparisons-qualification.spec.ts'
const COMBINED_RECOVERY = 'compact-writer-recovery.spec.ts'
const SIGNIN_ORIGINALS = 'signin-merge-originals.spec.ts'
const PROJECTS = ['desktop', 'firefox', 'webkit']

// Firefox and WebKit cannot run this legacy startup probe because its worker observation uses Chromium CDP
export const CHROMIUM_ONLY_STARTUP = 'qualifies full old startup and local operations around compact inherited evidence'

export function expectedQualificationCases(gates) {
  const cases = []
  for (const project of PROJECTS) {
    const add = (file, title) => cases.push({ project, file, title })
    add(INPUT_SMOKE, 'boots immutable qualification inputs with explicit writer capabilities')
    if (gates.catalog) {
      add(CATALOG_WRITER, 'fences an old same-profile save and refuses compact export after Dexie unversioned reopen')
      for (const boundary of ['before upload', 'before commit', 'after lost acknowledgment']) {
        add(CATALOG_WRITER, 'preserves compact evidence when old saved transport resumes ' + boundary)
      }
      for (const boundary of ['before upload', 'before commit']) {
        add(CATALOG_WRITER, 'preserves compact evidence while old live delivery is held ' + boundary)
      }
      if (project === 'desktop') add(CATALOG_WRITER, CHROMIUM_ONLY_STARTUP)
      add(CATALOG_WRITER, 'preserves competing edits to the same native document from old and new clients')
    }
    if (gates.comparison) {
      add(COMPARISON_WRITER, 'qualifies managed comparisons against an immutable old local reader')
      for (const boundary of ['before upload', 'before commit', 'after lost acknowledgment']) {
        add(COMPARISON_WRITER, 'preserves managed comparisons when old saved transport resumes ' + boundary)
      }
      add(COMPARISON_WRITER, 'publishes managed comparisons and preserves originals on an independent device')
      add(SIGNIN_ORIGINALS, 'small retained-source Merge preserves originals across devices and checks old nested Progress admission')
    }
    if (gates.catalog && gates.comparison) add(COMBINED_RECOVERY, 'restores combined writer originals durably and saves with both writers off')
  }
  return cases
}

export function qualificationRunVerdict(mode, expected, selected) {
  if (mode === 'matrix') {
    const key = ({ project, file, title }) => [project, file, title].join(' › ')
    const expectedKeys = new Set(expected.map(key))
    const selectedKeys = new Set(selected.map(key))
    const missing = [...expectedKeys].filter(value => !selectedKeys.has(value))
    const unexpected = [...selectedKeys].filter(value => !expectedKeys.has(value))
    if (missing.length || unexpected.length || selectedKeys.size !== selected.length) {
      throw new Error(`Incomplete compact qualification inventory (missing: ${missing.join(', ') || 'none'}; unexpected: ${unexpected.join(', ') || 'none'}; duplicate cases: ${selected.length - selectedKeys.size})`)
    }
  }
  assertQualificationResults(selected)
  return mode === 'matrix' ? 'qualified' : 'diagnostic-passed'
}
