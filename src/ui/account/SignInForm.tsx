import { useEffect, useState, type FormEvent } from 'react'
import { validatePassword } from '../../account/password-policy'
import { EmailSchema, hasEmailTag, UsernameSchema, usernamePattern } from '../../account/protocol'
import { PrivacyTermsLink } from '../PrivacyTermsLink'

export const newAccountEmailHint = 'Use a permanent email address without a +tag.'
const screenNameHint = 'Use 3 to 24 lowercase letters, numbers, underscores, or hyphens for your screen name.'

export interface AccessInput { email: string; password: string; username: string; remember: boolean }
export function SignInForm({ busy, signupAvailable, onSubmit }: { busy: boolean; signupAvailable: boolean; onSubmit: (input: AccessInput, signup: boolean) => Promise<void> }) {
  const [signupRequested, setSignup] = useState(false)
  const signup = signupAvailable && signupRequested
  useEffect(() => { if (!signupAvailable) setSignup(false) }, [signupAvailable])
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget, data = new FormData(form)
    const input = { email: String(data.get('email')), password: String(data.get('password')), username: String(data.get('username') ?? ''), remember: data.get('remember') === 'on' }
    const message = !EmailSchema.safeParse(input.email).success ? 'Enter a valid email address.' : signup && hasEmailTag(input.email) ? newAccountEmailHint : !validatePassword(input.password).valid ? 'Use at least 15 characters and at most 1024 UTF-8 bytes for your password.' : signup && !UsernameSchema.safeParse(input.username).success ? screenNameHint : ''
    setError(message)
    if (message) { requestAnimationFrame(() => form.querySelector<HTMLElement>('[role="alert"]')?.focus()); return }
    // Uncontrolled password inputs are read once and cleared before asynchronous work
    const password = form.elements.namedItem('password') as HTMLInputElement
    password.value = ''
    await onSubmit(input, signup)
  }
  return <section><h2>{signup ? 'Create account' : 'Sign in'}</h2><form onSubmit={event => void submit(event)} noValidate>
    {error && <div role="alert" tabIndex={-1}>{error}</div>}
    <label>Email<input aria-label="Email" aria-describedby="account-email-hint" autoComplete="email" name="email" type="email" required/></label><p id="account-email-hint">Your email stays private.{signup && ` ${newAccountEmailHint}`}</p>
    {signup && <label>Public screen name<input aria-label="Public screen name" autoComplete="username" name="username" pattern={usernamePattern.source} required/><small>{screenNameHint} This name is public.</small></label>}
    <label>Password<input aria-label="Password" autoComplete={signup ? 'new-password' : 'current-password'} name="password" type="password" required/><small>At least 15 characters. Spaces and Unicode are welcome.</small></label>
    <label className="account-check"><input name="remember" type="checkbox"/>Remember this device</label><p>Only remember a device you trust.</p>
    {signup && <p>Before creating an account, read the <PrivacyTermsLink/>.</p>}
    <button disabled={busy} type="submit">{signup ? 'Create account and send email' : 'Sign in'}</button>
    {signupAvailable && <button disabled={busy} type="button" onClick={() => { setSignup(!signup); setError('') }}>{signup ? 'Back to sign in' : 'Create account'}</button>}
  </form></section>
}
