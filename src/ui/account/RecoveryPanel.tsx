import { useId, useRef, useState } from 'react'
import { trackProfileUrl, type ProfileToken } from '../../account/profile'

export function RecoveryPanel({ token, recoveryRevision, code, busy, onIssue, onDismiss, onRecover }: {
  token?: ProfileToken
  recoveryRevision?: number | null
  code?: string
  busy: boolean
  onIssue?: (reviewedRevision: number | null) => void
  onDismiss?: () => void
  onRecover: (email: string, code: string, remember: boolean) => Promise<void>
}) {
  const [skipped, setSkipped] = useState(false)
  const [lost, setLost] = useState(false)
  const [reviewedRevision, setReviewedRevision] = useState<number>()
  const replaceButton = useRef<HTMLButtonElement>(null)
  const decisionId = useId()
  const consequenceId = useId()
  const confirming = reviewedRevision !== undefined && reviewedRevision === recoveryRevision
  function download() {
    if (!code || !token) return
    const url = URL.createObjectURL(new Blob([code + '\n'], { type: 'text/plain' }))
    trackProfileUrl(token, url)
    const link = document.createElement('a'); link.href = url; link.download = 'crykit-recovery-code.txt'; link.click()
    URL.revokeObjectURL(url)
  }
  return <section><h2>Recovery code</h2><p>Your email cannot unlock your saved data.</p><p>If you forget your password, use your recovery code or an approved device that is still signed in.</p>
    {token ? <>
      {code ? <>
        <p role="status">Recovery code ready. Choose Download recovery code to save it privately.</p>
        <p><code className="account-code">{code}</code></p>
        <button disabled={busy} onClick={download} type="button">Download recovery code</button>
        {onDismiss && <button onClick={onDismiss} type="button">Hide recovery code</button>}
      </> : onIssue && <>
        {recoveryRevision === undefined && <p role="status">Recovery code actions are available after account details load.</p>}
        {recoveryRevision === null && <>
          <p role="status">{skipped ? 'Recovery setup skipped. You still need a recovery code.' : 'You have not created a recovery code yet.'}</p>
          <button disabled={busy} onClick={() => onIssue(null)} type="button">Create recovery code</button>
          <button disabled={busy} onClick={() => setSkipped(true)} type="button">Skip for now</button>
        </>}
        {typeof recoveryRevision === 'number' && <>
          <button aria-controls={confirming ? decisionId : undefined} aria-expanded={confirming} disabled={busy} onClick={() => setReviewedRevision(confirming ? undefined : recoveryRevision)} ref={replaceButton} type="button">Replace recovery code</button>
          {confirming && <div aria-label="Replace recovery code" id={decisionId} role="group">
            <p id={consequenceId}>Your previous recovery code stops working when you replace it.</p>
            <button autoFocus onClick={() => { setReviewedRevision(undefined); replaceButton.current?.focus() }} type="button">Cancel replacement</button>
            <button aria-describedby={consequenceId} disabled={busy} onClick={() => { setReviewedRevision(undefined); onIssue(reviewedRevision) }} type="button">Confirm replacement</button>
          </div>}
        </>}
      </>}
    </> : <form onSubmit={event => { event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); const code = String(data.get('code')); (form.elements.namedItem('code') as HTMLInputElement).value = ''; void onRecover(String(data.get('email')), code, data.get('remember') === 'on') }}><label>Recovery email<input aria-label="Recovery email" name="email" type="email" required autoComplete="email"/></label><label>Recovery code<input aria-label="Recovery code" name="code" required autoComplete="off"/></label><label className="account-check"><input name="remember" type="checkbox"/>Remember this device</label><button disabled={busy}>Use recovery code</button></form>}
    <button onClick={() => setLost(!lost)} type="button" aria-expanded={lost}>Lost access?</button>
    {lost && <div><p>Without your password, recovery code or an approved signed-in device, your saved data cannot be unlocked. Email alone cannot recover it.</p><p>Your existing saved data stays in place.</p><button disabled>Start over</button><p>Account deletion and start-over are not available yet.</p></div>}
  </section>
}
