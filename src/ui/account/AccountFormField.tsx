import { useEffect, useId, useRef } from 'react'
import { InlineNotice } from '../components'

const errorTitles = {
  email: 'Email address not accepted',
  username: 'Invalid screen name',
  password: 'Invalid password',
}

export interface AccountFieldError {
  field: keyof typeof errorTitles
  message: string
}

interface AccountFormFieldProps {
  name: AccountFieldError['field']
  label: string
  type?: 'email' | 'password'
  autoComplete: string
  pattern?: string
  hint?: string
  error?: AccountFieldError
  onClearError: () => void
}

export function AccountFormField({ name, label, type, autoComplete, pattern, hint, error, onClearError }: AccountFormFieldProps) {
  const input = useRef<HTMLInputElement>(null)
  const descriptionId = useId()
  const fieldError = error?.field === name ? error : undefined
  useEffect(() => {
    if (fieldError) input.current?.focus()
  }, [fieldError])

  return <div className="account-form-field">
    <label>{label}<input ref={input} name={name} type={type} aria-label={label} required autoComplete={autoComplete} pattern={pattern}
      aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError || hint ? descriptionId : undefined}
      onInput={fieldError ? onClearError : undefined}/></label>
    {fieldError
      ? <div id={descriptionId}><InlineNotice tone="danger" title={errorTitles[name]}>{fieldError.message}</InlineNotice></div>
      : hint && <small id={descriptionId}>{hint}</small>}
  </div>
}
