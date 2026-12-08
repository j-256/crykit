import { useId, useState, type FormEvent } from 'react'
import { validatePassword } from '../../account/password-policy'
import { EmailSchema, hasEmailTag, UsernameSchema, usernamePattern } from '../../account/protocol'
import { PrivacyTermsLink } from '../PrivacyTermsLink'
import { AccountFormField, type AccountFieldError } from './AccountFormField'

export const emailNotAllowedMessage = 'Try a different email address.'
const screenNameHint = 'Use 3 to 24 lowercase letters, numbers, underscores, or hyphens for your screen name.'

interface AccessInput { email: string; password: string; username: string; remember: boolean }

function validateEmail(email: string, newAddress: boolean): AccountFieldError | undefined {
  if (!EmailSchema.safeParse(email).success) return { field: 'email', message: 'Enter a valid email address.' }
  if (newAddress && hasEmailTag(email)) return { field: 'email', message: emailNotAllowedMessage }
}

function validateAccess(input: AccessInput, signup: boolean): AccountFieldError | undefined {
  const emailError = validateEmail(input.email, signup)
  if (emailError) return emailError
  if (signup && !UsernameSchema.safeParse(input.username).success) return { field: 'username', message: screenNameHint }
  if (!validatePassword(input.password).valid) return { field: 'password', message: 'Use at least 15 characters and at most 1024 UTF-8 bytes for your password.' }
}

function emailRejectionHandler(form: HTMLFormElement, email: string, report: (error: AccountFieldError) => void) {
  return () => {
    // A delayed refusal belongs to the submitted address, even if the player has started correcting it
    const field = form.elements.namedItem('email') as HTMLInputElement
    if (form.isConnected && field.value === email) report({ field: 'email', message: emailNotAllowedMessage })
  }
}

export function AccountAccessForm({ mode, busy, onSubmit }: { mode: 'signup' | 'signin'; busy: boolean; onSubmit: (input: AccessInput, onEmailRejected: () => void) => Promise<void> }) {
  const signup = mode === 'signup'
  const headingId = useId()
  const emailLabel = signup ? 'Email for new account' : 'Email'
  const passwordLabel = signup ? 'Create password' : 'Password'
  const [error, setError] = useState<AccountFieldError>()
  const clearError = () => setError(undefined)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget, data = new FormData(form)
    const input = { email: String(data.get('email')), password: String(data.get('password')), username: String(data.get('username') ?? ''), remember: data.get('remember') === 'on' }
    const failure = validateAccess(input, signup)
    setError(failure)
    if (failure) return
    // Uncontrolled password inputs are read once and cleared before asynchronous work
    const password = form.elements.namedItem('password') as HTMLInputElement
    password.value = ''
    await onSubmit(input, emailRejectionHandler(form, input.email, setError))
  }
  return <section><h2 id={headingId}>{signup ? 'Create account' : 'Sign in'}</h2><form aria-labelledby={headingId} onSubmit={event => void submit(event)} noValidate>
    <AccountFormField name="email" type="email" label={emailLabel} autoComplete={signup ? 'section-signup email' : 'section-signin username'} hint="Your email stays private." error={error} onClearError={clearError}/>
    {signup && <AccountFormField name="username" label="Public screen name" autoComplete="section-signup nickname" pattern={usernamePattern.source} hint={`${screenNameHint} This name is public.`} error={error} onClearError={clearError}/>}
    <AccountFormField name="password" type="password" label={passwordLabel} autoComplete={signup ? 'section-signup new-password' : 'section-signin current-password'} hint="At least 15 characters. Spaces and Unicode are welcome." error={error} onClearError={clearError}/>
    <label className="account-check"><input name="remember" type="checkbox"/>Remember this device</label><p>Only remember a device you trust.</p>
    {signup && <p>Before creating an account, read the <PrivacyTermsLink/>.</p>}
    <button disabled={busy} type="submit">{signup ? 'Create account and send email' : 'Sign in'}</button>
  </form></section>
}

export function AccountEmailChangeForm({ busy, onSubmit }: { busy: boolean; onSubmit: (email: string, onEmailRejected: () => void) => Promise<void> }) {
  const [error, setError] = useState<AccountFieldError>()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const email = String(new FormData(form).get('email'))
    const failure = validateEmail(email, true)
    setError(failure)
    if (!failure) await onSubmit(email, emailRejectionHandler(form, email, setError))
  }
  return <form onSubmit={event => void submit(event)} noValidate>
    <AccountFormField name="email" type="email" label="New email" autoComplete="email" error={error} onClearError={() => setError(undefined)}/>
    <button disabled={busy}>Send email confirmation</button>
  </form>
}
