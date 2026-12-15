import { useEffect, useRef, useState } from 'react'
import { installTurnstilePrompt } from '../../account/turnstile'
import { maxTurnstileLength, turnstileHosts, type TurnstileAction } from '../../account/turnstile-policy'

const challengeTimeoutMs = 120_000
interface Challenge {
  origin: string
  action: TurnstileAction
  finish(token?: string, reason?: string): void
}

export function TurnstileDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [challenge, setChallenge] = useState<Challenge>()
  useEffect(() => {
    let pending: Challenge | undefined
    const origin = turnstileHosts.find(pair => pair.account === window.location.origin)?.widget
    const cancel = () => pending?.finish(undefined, 'CHALLENGE_CANCELLED')
    const uninstall = installTurnstilePrompt((action, signal) => new Promise<string>((resolve, reject) => {
      signal.throwIfAborted()
      if (!origin || pending) return reject(new Error('CHALLENGE_UNAVAILABLE'))
      const timeout = window.setTimeout(() => finish(), challengeTimeoutMs)
      function finish(token?: string, reason = 'CHALLENGE_UNAVAILABLE') {
        if (pending?.finish !== finish) return
        pending = undefined
        window.clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        dialog.current?.close()
        setChallenge(undefined)
        if (token) resolve(token)
        else reject(new Error(reason))
      }
      signal.addEventListener('abort', cancel, { once: true })
      pending = { origin, action, finish }
      setChallenge(pending)
    }))
    function receive(event: MessageEvent) {
      // The exact frame matters even with an authorized origin, including across retries
      if (!pending || !frame.current?.contentWindow || event.source !== frame.current.contentWindow || event.origin !== pending.origin || event.data?.action !== pending.action) return
      const token = event.data.token
      pending.finish(typeof token === 'string' && token.length <= maxTurnstileLength && /^[!-~]+$/.test(token) ? token : undefined)
    }
    window.addEventListener('message', receive)
    window.addEventListener('pagehide', cancel)
    return () => {
      uninstall()
      window.removeEventListener('message', receive)
      window.removeEventListener('pagehide', cancel)
      cancel()
    }
  }, [])
  useEffect(() => {
    if (challenge) dialog.current?.showModal()
  }, [challenge])
  if (!challenge) return null
  const cancel = () => challenge.finish(undefined, 'CHALLENGE_CANCELLED')
  return <dialog ref={dialog} className="account-challenge" aria-label="Security check" onCancel={cancel}>
    <h2>Security check</h2>
    <p>Cloudflare is checking your browser. Complete the check below if asked.</p>
    <iframe ref={frame} title="Cloudflare Turnstile" referrerPolicy="no-referrer" src={challenge.origin + '/' + challenge.action} onError={() => challenge.finish()}/>
    <button type="button" onClick={cancel}>Cancel</button>
  </dialog>
}
