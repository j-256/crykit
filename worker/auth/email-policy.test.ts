import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import snapshot from './disposable-email-domains/blocklist.json'
import { isAllowedNewAccountEmail } from './email-policy'
import { domains as fastmailDomains } from './fastmail-domains.json'

const fixtureLocal = 'crykit-policy-' + createHash('sha256').update('synthetic new mailbox fixture').digest('hex').slice(0, 24)
const fixtureAddress = (domain: string, local = fixtureLocal) => `${local}@${domain}`

it('rejects listed mail domains, nested subdomains and mailbox aliases used by 10 Minute Mail', () => {
  const blocked = ['10minutemail.com', '10minutemail.net', 'mailinator.com', 'one.two.MaIlInAtOr.CoM', 'inbox.10minutemail.co.uk', 'jbsze.com', 'vtmpj.com', 'kjkpc.net', 'vtmpj.net', 'gonrr.net', 'jbsze.net', 'onldm.net']
  for (const domain of blocked) expect(isAllowedNewAccountEmail(fixtureAddress(domain)), domain).toBe(false)
})

it('matches complete DNS labels and retains common providers, private relays and unrelated domains', () => {
  for (const domain of ['gmail.com', 'outlook.com', 'icloud.com', 'yahoo.com', 'proton.me', 'privaterelay.appleid.com', 'fastmail.com', 'crykit-fixture-mailinator.com', 'mailinator.com.example.org', 'example.co.uk']) {
    expect(isAllowedNewAccountEmail(fixtureAddress(domain)), domain).toBe(true)
  }
  expect(isAllowedNewAccountEmail(`  ${fixtureAddress('Example.ORG', `${fixtureLocal}'case`)} `)).toBe(true)
})

it('rejects a single alias subdomain on Fastmail consumer domains but keeps their base addresses', () => {
  expect(fastmailDomains).toEqual(expect.arrayContaining(['fastmail.com', 'fastmail.com.au', 'fastmail.co.uk', 'fmail.co.uk', 'fastmail.de', 'bestmail.us', 'pobox.com', 'mm.st', '123mail.org']))
  for (const base of fastmailDomains) {
    expect(isAllowedNewAccountEmail(fixtureAddress(base)), base).toBe(true)
    expect(isAllowedNewAccountEmail(fixtureAddress(`${fixtureLocal}.${base.toUpperCase()}`)), base).toBe(false)
  }
  for (const domain of ['team.example.org', 'team.fastmail.com.example.org', 'team.crykit-fixture-fastmail.com', `nested.${fixtureLocal}.fastmail.com`]) {
    expect(isAllowedNewAccountEmail(fixtureAddress(domain)), domain).toBe(true)
  }
})

it('verifies the sorted snapshot offline using the digest of the stored order', () => {
  expect(snapshot.revision).toMatch(/^[a-f0-9]{40}$/)
  expect(snapshot.sourceSha256).toMatch(/^[a-f0-9]{64}$/)
  expect(snapshot.domains).toEqual([...new Set(snapshot.domains)].sort())
  const { normalizedSha256, sourceSha256 }: { normalizedSha256?: string, sourceSha256: string } = snapshot
  expect(createHash('sha256').update(snapshot.domains.join('\n') + '\n').digest('hex')).toBe(normalizedSha256 ?? sourceSha256)
})

it('rejects any plus tag on a new address and fails safely on malformed local parts or domains', () => {
  for (const email of [
    ...[`${fixtureLocal}+tag`, `+${fixtureLocal}`, `${fixtureLocal}+`, 'fixture..label', ''].map(local => fixtureAddress('example.org', local)),
    ...['bad+tag.org', '@example.org', 'example.org.', 'example-.org', `${'a'.repeat(64)}.org`].map(domain => fixtureAddress(domain)), '',
  ]) {
    expect(isAllowedNewAccountEmail(email), email).toBe(false)
  }
})

it('decides both allowed and denied addresses without sending a lookup request', () => {
  const fetch = vi.fn(() => { throw new Error('Unexpected network request') })
  vi.stubGlobal('fetch', fetch)
  try {
    expect(isAllowedNewAccountEmail(fixtureAddress('example.org'))).toBe(true)
    expect(isAllowedNewAccountEmail(fixtureAddress('mailinator.com'))).toBe(false)
    expect(isAllowedNewAccountEmail(fixtureAddress(`${fixtureLocal}.fastmail.com`))).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})
