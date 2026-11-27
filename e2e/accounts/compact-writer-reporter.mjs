import { readFile, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { qualificationRunVerdict } from '../../scripts/compact-writer-cases.mjs'
import { qualificationSource } from '../../scripts/compact-writer-qualification.mjs'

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
