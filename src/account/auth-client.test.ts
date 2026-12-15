import { afterEach, expect, it, vi } from 'vitest'
import { accountRequest } from './auth-client'
import { installTurnstilePrompt } from './turnstile'
import { AccountMetadataSchema, EmailPendingSchema } from './protocol'

afterEach(() => { vi.unstubAllGlobals() })

it('retainsTheRateLimitReferenceAndServerRetryTime', async () => {
  const requestId = 'd679dff4-91ad-4e87-951a-d5198a772870'
  const before = Date.now()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Rate limited</html>', { status: 429, headers: { 'retry-after': '120', 'x-crykit-request-id': requestId } })))
  const error = await accountRequest('account', undefined, AccountMetadataSchema).catch(error => error)
  expect(error).toMatchObject({ message: 'RATE_LIMITED', requestId })
  expect(error.retryAt).toBeGreaterThanOrEqual(before + 120_000)
})

it.each(['<html>Rate limited</html>', '{"error":"Too many requests"}'])('reportsEdgeRateLimitingBeforeAccountJsonValidation: %s', async body => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 429 })))
  await expect(accountRequest('account', undefined, AccountMetadataSchema)).rejects.toThrow('RATE_LIMITED')
})

const challenge = () => Response.json({ error: { code: 'CHALLENGE_REQUIRED', requestId: 'synthetic' } }, { status: 403 })

it('preserves the email transaction and CSRF header when stepping up once', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(challenge()).mockResolvedValueOnce(Response.json({ pending: true }))
  vi.stubGlobal('fetch', send)
  const prompt = vi.fn(async () => 'synthetic-proof')
  const uninstall = installTurnstilePrompt(prompt)
  try {
    await expect(accountRequest('account/email/start', { transactionId: 'synthetic' }, EmailPendingSchema, 'csrf')).resolves.toEqual({ pending: true })
    expect(prompt).toHaveBeenCalledWith('email', expect.any(AbortSignal))
    const [first, next] = send.mock.calls
    expect(next[1]?.body).toBe(first[1]?.body)
    expect(next[1]?.headers).toMatchObject({ 'x-csrf-token': 'csrf', 'x-crykit-turnstile': 'synthetic-proof' })
  } finally { uninstall() }
})

it('never challenges background traffic or retries a cancelled operation', async () => {
  const controller = new AbortController()
  const send = vi.fn(async () => challenge())
  vi.stubGlobal('fetch', send)
  const prompt = vi.fn(async () => { controller.abort(); return 'late-proof' })
  const uninstall = installTurnstilePrompt(prompt)
  try {
    await expect(accountRequest('auth/renew', {}, AccountMetadataSchema)).rejects.toThrow('CHALLENGE_REQUIRED')
    expect(prompt).not.toHaveBeenCalled()
    await expect(accountRequest('auth/devices/start', {}, AccountMetadataSchema, undefined, 'POST', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(prompt).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledTimes(2)
  } finally { uninstall() }
})
