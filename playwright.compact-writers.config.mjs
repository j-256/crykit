import { defineConfig, devices } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { CHROMIUM_ONLY_STARTUP, expectedQualificationCases } from './scripts/compact-writer-cases.mjs'
import {
  applyQualificationEnvironment, qualificationEvidenceDirectory, qualificationOptions,
} from './scripts/compact-writer-qualification.mjs'

if (!process.env.CRYKIT_COMPACT_SELECTION) throw new Error('Use npm run test:e2e:accounts:compact to run qualification')
const selection = JSON.parse(process.env.CRYKIT_COMPACT_SELECTION)
const { variant, gates, evidence } = qualificationOptions(process.env)
applyQualificationEnvironment(process.env, gates)
const listOnly = selection.mode === 'inventory'
let attempt = process.env.CRYKIT_COMPACT_ATTEMPT
// Playwright reloads this config in each test worker, which must inherit the runner's attempt
if (!listOnly && process.env.TEST_WORKER_INDEX === undefined) {
  const destination = qualificationEvidenceDirectory(evidence)
  mkdirSync(destination, { recursive: true })
  attempt = mkdtempSync(resolve(destination, variant + '-'))
  process.env.CRYKIT_COMPACT_ATTEMPT = attempt
  console.log('Compact writer qualification evidence: ' + attempt)
}

const expected = expectedQualificationCases(gates)
const testMatch = [...new Set(expected.map(test => test.file))]
const chromiumStartup = new RegExp(CHROMIUM_ONLY_STARTUP + '$')

export default defineConfig({
  globalSetup: './e2e/accounts/compact-writer-setup.mjs',
  testDir: './e2e/accounts', testMatch, workers: 1, forbidOnly: true, retries: 0,
  outputDir: attempt ? resolve(attempt, 'artifacts') : undefined,
  reporter: listOnly ? [['list']] : [
    ['list'], ['json', { outputFile: resolve(attempt, 'results.json') }],
    ['./e2e/accounts/compact-writer-reporter.mjs', { attempt, variant, selection, expected }],
  ],
  use: { ignoreHTTPSErrors: true, serviceWorkers: 'block', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    // Restrict certificate overrides to the dedicated synthetic browser process
    { name: 'desktop', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--ignore-certificate-errors'] } } },
    { name: 'firefox', grepInvert: chromiumStartup, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', grepInvert: chromiumStartup, use: { ...devices['Desktop Safari'] } },
  ],
})
