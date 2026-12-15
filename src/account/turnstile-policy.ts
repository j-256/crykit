import { previewAccountOrigin } from './preview-signup'

export const turnstileHeader = 'x-crykit-turnstile'
export const maxTurnstileLength = 2048
export const turnstileHosts = [
  { account: 'https://crykit.lasers.app', widget: 'https://check.crykit.lasers.app' },
  { account: previewAccountOrigin, widget: 'https://check-preview.crykit.lasers.app' },
] as const

// Only these interactive commands may prompt or retry, never background account requests
const actions = {
  'auth/signup/start': 'signup',
  'auth/resend': 'resend',
  'auth/devices/start': 'device',
  'auth/login/start': 'login',
  'account/email/start': 'email',
} as const
export type TurnstileAction = (typeof actions)[keyof typeof actions]
export const turnstileActions = Object.values(actions)
export function turnstileAction(path: string): TurnstileAction | undefined {
  return Object.hasOwn(actions, path) ? actions[path as keyof typeof actions] : undefined
}
