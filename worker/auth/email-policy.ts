import { EmailSchema, hasEmailTag } from '../../src/account/protocol'
import { domains } from './disposable-email-domains/blocklist.json'
import { domains as fastmailDomains } from './fastmail-domains.json'

const maximumDnsLabelLength = 63
const blockedDomains = new Set(domains)
const fastmailConsumerDomains = new Set(fastmailDomains)

export function isAllowedNewAccountEmail(email: string): boolean {
  const parsed = EmailSchema.safeParse(email)
  if (!parsed.success || hasEmailTag(parsed.data)) return false
  let domain = parsed.data.slice(parsed.data.indexOf('@') + 1).toLowerCase()
  if (domain.split('.').some(label => label.length > maximumDnsLabelLength || label.endsWith('-'))) return false
  // Fastmail routes one extra DNS label to the corresponding alias on its own domains; custom domains choose their own routing
  const parentDomain = domain.slice(domain.indexOf('.') + 1)
  if (fastmailConsumerDomains.has(parentDomain)) return false
  // Only a whole DNS label can introduce a listed suffix, including entries beneath multi-label public suffixes
  for (;;) {
    if (blockedDomains.has(domain)) return false
    const dot = domain.indexOf('.')
    if (dot === -1) return true
    domain = domain.slice(dot + 1)
  }
}
