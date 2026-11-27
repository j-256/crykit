import { ACCOUNT_RUNTIME_START_TIMEOUT_MS, startAccountRuntime, test as accountTest } from './test-fixture'

export { expect, type Page } from './test-fixture'

export const test = accountTest.extend<{ qualificationOrigin: string }>({
  // One synthetic service per case keeps real authentication limits independent across the matrix
  // All devices within a case still use the same service and the same frozen input snapshot
  qualificationOrigin: [async ({}, use) => {
    const runtime = await startAccountRuntime()
    try { await use(runtime.origin) }
    finally { await runtime.dispose() }
  }, { timeout: ACCOUNT_RUNTIME_START_TIMEOUT_MS }],
  baseURL: async ({ qualificationOrigin }, use) => { await use(qualificationOrigin) },
})
