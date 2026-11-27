import { readFile, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { qualificationRunVerdict } from '../../scripts/compact-writer-cases.mjs'
import {
  qualificationSource, QUALIFICATION_INPUT_DIRECTORY, QUALIFICATION_INPUT_RECEIPT, snapshotFileHashes,
} from '../../scripts/compact-writer-qualification.mjs'

async function assertComposedInputsUnchanged(attempt) {
  const { files: expected } = JSON.parse(await readFile(resolve(attempt, QUALIFICATION_INPUT_RECEIPT), 'utf8'))
  if (!expected || typeof expected !== 'object' || Array.isArray(expected) || !Object.keys(expected).length) {
    throw new Error('Missing composed input file inventory in setup receipt')
  }
  const actual = await snapshotFileHashes(resolve(attempt, QUALIFICATION_INPUT_DIRECTORY))
  const expectedPaths = Object.keys(expected)
  const missing = expectedPaths.filter(path => !Object.hasOwn(actual, path))
  const changed = expectedPaths.filter(path => Object.hasOwn(actual, path) && actual[path] !== expected[path])
  const additional = Object.keys(actual).filter(path => !Object.hasOwn(expected, path))
  const differences = Object.entries({ missing, changed, additional }).filter(([, paths]) => paths.length)
  if (differences.length) {
    throw new Error(`Composed qualification inputs changed (${differences.map(([kind, paths]) => `${kind}: ${paths.join(', ')}`).join('; ')})`)
  }
}

export default class CompactWriterReporter {
  constructor({ attempt, variant, selection, expected }) {
    this.attempt = attempt
    this.variant = variant
    this.selection = selection
    this.expected = expected
    this.tests = []
  }

  onBegin(_config, suite) {
    this.tests = suite.allTests()
  }

  async onEnd(result) {
    const selected = this.tests.map(test => ({
      project: test.parent.project()?.name,
      file: basename(test.location.file),
      title: test.title,
      expectedStatus: test.expectedStatus,
      results: test.results.map(({ status }) => ({ status })),
    }))
    let verdict = 'failed'
    let error
    if (result.status === 'passed') {
      try {
        const source = JSON.parse(await readFile(resolve(this.attempt, 'source.json'), 'utf8'))
        if (JSON.stringify(await qualificationSource()) !== JSON.stringify(source)) {
          throw new Error('Candidate source changed during qualification')
        }
        // The owned runtimes use a snapshot outside Git, so source identity cannot attest those bytes
        await assertComposedInputsUnchanged(this.attempt)
        verdict = qualificationRunVerdict(this.selection.mode, this.expected, selected)
      } catch (failure) {
        error = failure.message
        console.error(error)
      }
    }
    // Keep the qualification verdict beside Playwright's native result and retain missing-case evidence
    try {
      await writeFile(resolve(this.attempt, 'qualification.json'), JSON.stringify({
        variant: this.variant, selection: this.selection, verdict, nativeStatus: result.status, error,
        expectedCases: this.expected, selectedCases: selected,
      }, null, 2) + '\n', { flag: 'wx' })
    } catch (failure) {
      console.error('Could not retain compact qualification verdict. ' + failure.message)
      return { status: 'failed' }
    }
    if (error) return { status: 'failed' }
    if (verdict === 'diagnostic-passed') console.log('Compact writer qualification diagnostic passed')
  }
}
