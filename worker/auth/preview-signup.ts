import { previewAccountOrigin } from '../../src/account/preview-signup'
import { adminConfig, testerAudience, verifyAccessIdentity } from '../admin/auth'
import type { ServiceContext } from '../context'
import { normalizedEmail } from './identity'

function restricted(context: ServiceContext) {
  // The deployed preview stays restricted if its audience disappears during a release
  return context.env.SERVICE_ORIGIN === previewAccountOrigin || context.env.PREVIEW_SIGNUP_AUDIENCE !== undefined
}

export function signupAccessConfigured(context: ServiceContext): boolean {
  if (!restricted(context)) return true
  try { return !!testerAudience(adminConfig(context), context) } catch { return false }
}

export async function previewTester(request: Request, context: ServiceContext) {
  if (!restricted(context)) return null
  const identity = await verifyAccessIdentity(request, context, 'preview-signup')
  return normalizedEmail(identity.email)
}
