import { expect, type Page } from '@playwright/test'

const workspaceChanged = /^page\.evaluate: (?:Error: )?The managed account changed(?:\r?\n|$)/

// Remote publication never grants old callbacks authority over the newly selected root
// Exercise the same explicit admission as the user before inspecting or editing pulled content
export async function loadAccountUpdate(page: Page) {
  await expect(page.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText(/^(Synced|Conflicting versions)$/)
  // One accepted publication can leave a continuation queued, which still owns a later head activation
  await expect.poll(() => page.evaluate(async () => (await (window as unknown as { accountBootstrapProof: { accountStorage(): Promise<{ pending: unknown[] }> } }).accountBootstrapProof.accountStorage()).pending.length)).toBe(0)
  const load = page.getByRole('button', { name: 'Load updated data', exact: true })
  await load.click()
  await expect(load).toHaveCount(0)
}

export async function loadCurrentAccountWorkspace(page: Page) {
  await loadAccountUpdate(page)
  // The button can disappear before the new repository's proof hooks are installed
  await page.waitForFunction(() => {
    const proof = (window as unknown as { workspaceProof?: { saveDiagnostics(): { current: boolean } } }).workspaceProof
    return proof?.saveDiagnostics().current === true
  })
}

// Sync can settle before the asynchronous repository hint renders the reload control
// Only retry a read rejected by the stale fence, and use the UI to adopt the current root first
export async function readCurrentAccountWorkspace<T>(page: Page, read: () => Promise<T>): Promise<T> {
  const load = page.getByRole('button', { name: 'Load updated data', exact: true })
  if (await load.isVisible()) await loadCurrentAccountWorkspace(page)
  try {
    return await read()
  } catch (error) {
    if (!(error instanceof Error && workspaceChanged.test(error.message))) throw error
  }
  await loadCurrentAccountWorkspace(page)
  return read()
}
