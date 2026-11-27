import 'fake-indexeddb/auto'
import { expect, test } from './compact-writer-test-fixture'
import { loadAccountUpdate } from './workspace-updates'
import { smallMergeOriginalsFixture } from './signin-merge-originals-fixture'
import { originalPublicationBodies } from './signin-originals-publication'
import { beginSeededAccount, mountSeededAccount, finishAccountSignin, ACCOUNT_PREPARATION_TIMEOUT_MS } from './signin-helpers'
import { accountTableDigests, mergeInstallationBoundary } from './signin-qualification-storage'

const app = '/__accounts-proof/account-workspace.html'
const password = 'synthetic complete original merge qualification password'

test('small retained-source Merge preserves originals across devices and checks old nested Progress admission', async ({ page, browser, qualificationOrigin: accountOrigin }, testInfo) => {
  test.skip(process.env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION !== '1', 'Requires explicit synthetic comparison capability')
  test.setTimeout(180_000)
  expect(process.env.CRYKIT_OLD_MAPPING_WORKER_PATH, 'The original preservation journey also requires the immutable old reader assets').toBeTruthy()
  const { backup, metadata, bodies, sizes } = await smallMergeOriginalsFixture()
  expect(sizes.catalogs.some(catalog => catalog.id === 'crystal-project/vanilla')).toBe(false)
  await testInfo.attach('small-originals-fixture-sizes', { body: JSON.stringify(sizes), contentType: 'application/json' })
  await page.goto('/__accounts-proof/')
  await page.waitForFunction(() => !!(window as any).accountAuth)
  const username = `original_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`, email = `${username}@example.org`
  await page.evaluate(input => (window as any).accountAuth.registerAccount(input), { email, username, password, remember: false })
  await page.request.post('/__accounts/jobs')
  const emails = await (await page.request.get('/__accounts/emails')).json()
  await page.evaluate(capability => fetch('/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability }) }), emails.find((value: { recipient: string }) => value.recipient === email).capability)
  let destinationEvidence: any, destinationPublication: { status: number; heads: number } | undefined
  const destination = await browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  try {
    const account = await destination.newPage()
    await beginSeededAccount(account, app, email, password)
    await account.evaluate(() => (window as any).accountBootstrapProof.seedManagedComparisonDestination())
    // An empty settled remote is not proof that the seeded destination ever published
    const publication = account.waitForResponse(response => response.url().endsWith('/sync/commits') && response.ok() && response.request().postDataJSON().heads.length > 0)
    await mountSeededAccount(account)
    const accepted = await publication
    destinationPublication = { status: accepted.status(), heads: accepted.request().postDataJSON().heads.length }
    await expect(account.getByRole('complementary', { name: 'Account sync' }).getByRole('status')).toHaveText('Synced', { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
    await expect.poll(() => account.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
    if (await account.getByRole('button', { name: 'Load updated data', exact: true }).isVisible()) await loadAccountUpdate(account)
    destinationEvidence = await account.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
    expect(destinationEvidence.progress).toContainEqual(expect.objectContaining({ id: 'account', unlocked: { state: 'known', value: true } }))
    expect(destinationEvidence.editors).toContainEqual(expect.objectContaining({ id: 'editor-1', revision: 0 }))
  } finally { await destination.close() }
  await page.goto(`${app}?fixture-setup=1#/settings/account`)
  await page.waitForFunction(() => !!(window as any).accountBootstrapProof)
  await page.evaluate(() => (window as any).accountBootstrapProof.seedEmptyGuestControl())
  await page.getByRole('button', { name: 'Continue using this device', exact: true }).click()
  await page.waitForFunction(() => !!(window as any).workspaceProof)
  expect(await page.evaluate(() => typeof (window as any).accountBootstrapProof?.qualificationScan)).toBe('function')
  expect(await page.evaluate(() => typeof (window as any).workspaceProof?.qualifyOldPublishedProgress)).toBe('function')
  await page.evaluate(() => { location.hash = '#/settings/data' })
  const panel = page.getByRole('region', { name: 'Data & Settings', exact: true })
  await panel.getByLabel('Choose complete workspace backup').setInputFiles({ name: 'synthetic-originals.crykit', mimeType: 'application/octet-stream', buffer: backup })
  await expect(panel.getByText('Complete workspace preview', { exact: true })).toBeVisible()
  await panel.getByLabel('Confirm complete workspace replacement').check()
  const restored = page.waitForEvent('load')
  await panel.getByRole('button', { name: 'Replace saved workspace', exact: true }).click()
  await restored
  await page.waitForFunction(() => !!(window as any).workspaceProof)
  await page.evaluate(() => (window as any).workspaceProof.editConflictFile('Synthetic source draft.json', false, 0xd802))
  await page.reload()
  await page.waitForFunction(() => !!(window as any).workspaceProof)
  const source = await page.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
  expect(source.metadata).toContainEqual({ id: metadata.id, digest: metadata.metadataStreamDigest })
  for (const body of bodies) expect(source.bodies).toContainEqual(body)
  expect(source.setups).toHaveLength(1)
  expect(source.progress).toContainEqual(expect.objectContaining({ unlocked: { state: 'unknown', reason: 'Check later' } }))
  console.info('Qualification source originals and retained legacy stream verified')
  const workers: string[] = []
  page.on('worker', worker => workers.push(new URL(worker.url()).pathname))
  await page.getByRole('button', { name: 'Account', exact: true }).first().click()
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByLabel('Remember this device', { exact: true }).first().check()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Choose what to keep', exact: true })).toBeVisible({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  await expect(page.getByRole('region', { name: `Account: ${username}`, exact: true })).toContainText('1 Progress record')
  const beforeReview = await mergeInstallationBoundary(page), beforeScan = await page.evaluate(() => (window as any).accountBootstrapProof.qualificationScan())
  expect(beforeReview.counts.preparationPayloads).toBe(0)
  await page.getByRole('button', { name: 'Merge (recommended)', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Confirm merge', exact: true })).toBeEnabled({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  const afterReview = await mergeInstallationBoundary(page), afterScan = await page.evaluate(() => (window as any).accountBootstrapProof.qualificationScan())
  expect(afterReview.counts.preparationPayloads).toBe(0)
  // Authenticated discovery can refresh only its scan cursor before explicit Confirm
  // Selected heads, projection, decisions, journal, and outbox remain byte-for-byte unchanged
  const withoutScan = (boundary: typeof beforeReview) => ({ ...boundary.protected, syncState: (boundary.protected.syncState as { id: string }[]).filter(row => row.id !== 'scan') })
  expect(withoutScan(afterReview)).toEqual(withoutScan(beforeReview))
  expect(afterScan.state).toEqual(beforeScan.state)
  expect(afterScan.heads).toEqual(beforeScan.heads)
  await testInfo.attach('review-discovery-boundary', { body: JSON.stringify({ beforeReview, afterReview, beforeScan, afterScan }), contentType: 'application/json' })
  expect(workers.some(path => path.includes('signin-merge-worker-'))).toBe(true)
  console.info('Qualification review is interactive; selected state and discovery authority preserved')
  await page.getByRole('button', { name: 'Confirm merge', exact: true }).click()
  await expect(page.getByRole('complementary', { name: 'Account sync' })).toBeVisible({ timeout: ACCOUNT_PREPARATION_TIMEOUT_MS })
  await expect.poll(() => page.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
  console.info('Qualification Merge opened and sync was accepted')
  await expect(page.getByRole('button', { name: 'Load updated data', exact: true })).toBeVisible()
  await loadAccountUpdate(page)
  const installed = await mergeInstallationBoundary(page)
  const merged = await page.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
  for (const value of source.metadata) expect(merged.metadata).toContainEqual(value)
  for (const value of source.bodies) expect(merged.bodies).toContainEqual(value)
  expect(merged.setups).toEqual(source.setups)
  for (const catalog of source.catalogs) expect(merged.catalogs).toContainEqual(catalog)
  const progress = merged.conflicts.find((entry: any) => entry.key === '["progress","play","account"]')
  expect(progress.branches.map((value: any) => value.unlocked)).toEqual([{ state: 'unknown', reason: 'Check later' }, { state: 'known', value: true }])
  const editor = merged.conflicts.find((entry: any) => entry.key === '["editor","editor-1"]')
  expect(editor.branches.map((value: any) => value.unfinished.text.sha256)).toContain(source.editors.find((file: any) => file.id === 'editor-1').unfinished.text.sha256)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).workspaceProof)
  const reopened = await page.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
  expect(reopened.metadata).toEqual(merged.metadata)
  expect(reopened.bodies).toEqual(merged.bodies)
  expect(reopened.conflicts).toEqual(merged.conflicts)
  const other = await browser.newContext({ baseURL: accountOrigin, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  try {
    const second = await other.newPage()
    await second.goto(`${app}#/settings/account`)
    await second.getByLabel('Email', { exact: true }).fill(email)
    await second.getByLabel('Password', { exact: true }).fill(password)
    await second.getByRole('button', { name: 'Sign in', exact: true }).click()
    await finishAccountSignin(second)
    await expect.poll(() => second.evaluate(() => (window as any).workspaceProof.signinMergeAcceptance()), { timeout: ACCOUNT_PREPARATION_TIMEOUT_MS }).toMatchObject({ accepted: true })
    if (await second.getByRole('button', { name: 'Load updated data', exact: true }).isVisible()) await loadAccountUpdate(second)
    const downloaded = await second.evaluate(() => (window as any).workspaceProof.qualificationEvidence())
    await testInfo.attach('independent-original-body-roles', { body: JSON.stringify({ source, destinationEvidence, merged, downloaded }), contentType: 'application/json' })
    const publication = originalPublicationBodies(merged)
    for (const body of [...source.bodies, ...destinationEvidence.bodies]) expect(downloaded.bodies).toContainEqual(body)
    for (const ref of [...merged.bodyRoles.requiredRefs, ...merged.bodyRoles.historicalMembers.flatMap((member: any) => [...member.nativeRefs, ...member.catalogRefs])]) expect(downloaded.bodies).toContainEqual({ ref, digest: ref.sha256 })
    expect(downloaded.metadata).toEqual(merged.metadata)
    expect(downloaded.bodies).toEqual(publication.published)
    await testInfo.attach('verified-local-pending-wrappers', { body: JSON.stringify(publication.omitted), contentType: 'application/json' })
    expect(downloaded.conflicts).toEqual(merged.conflicts)
    expect(downloaded.setups).toEqual(source.setups)
    expect(downloaded.catalogs).toEqual(merged.catalogs)
    expect(downloaded.saves).toEqual(merged.saves)
    expect(downloaded.editors).toEqual(merged.editors)
    expect(downloaded.assets).toEqual(merged.assets)
    expect(downloaded.sources).toEqual(merged.sources)
    // Drain ordinary sync after the independent readback so bookkeeping cannot race the read-only parser check
    await second.evaluate(() => (window as any).workspaceProof.drainQualificationSync())
    const oldBefore = await accountTableDigests(second)
    const oldProgress = await second.evaluate(privateKey => (window as any).workspaceProof.qualifyOldPublishedProgress(privateKey), progress.key)
    const compact = process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION === '1'
    expect(oldProgress).toMatchObject({
      candidateAccepted: true, compatibleControlAccepted: true, oldAccepted: !compact, bodyAssociationsPreserved: true,
      identity: { version: compact ? 2 : 1, destinationKey: progress.key },
    })
    expect(oldProgress.issues).toEqual(compact ? [
      { code: 'invalid_value', path: ['progressIdentity', 'version'] },
      { code: 'unrecognized_keys', path: ['progressIdentity'], keys: ['catalogBodies', 'sourceFormat'] },
    ] : [])
    expect(await accountTableDigests(second)).toEqual(oldBefore)
    await testInfo.attach('old-nested-progress-admission', { body: JSON.stringify({ ...oldProgress, allAccountTablesUnchanged: true, scope: 'frozen conflict schema on the untouched downloaded record and a separate structural V1 control' }), contentType: 'application/json' })
  } finally { await other.close() }
  await testInfo.attach('actual-merge-original-preservation', { body: JSON.stringify({ metadata, bodies, sizes, source, merged, workers, destinationEvidence, destinationPublication, selectedAfterPublication: installed.protected.profileMeta, localReloadPreserved: true, independentDevicePreserved: true }), contentType: 'application/json' })
})
