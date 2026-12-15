import { turnstileActions, turnstileHosts } from '../src/account/turnstile-policy'

interface WidgetEnv { TURNSTILE_SITE_KEY: string; ACCOUNT_ORIGIN: string }

// This separate origin holds only the public site key. It has no account bindings
// and never receives a form, email, session credential or workspace from the parent
export default {
  fetch(request: Request, env: WidgetEnv) {
    const url = new URL(request.url)
    const pair = turnstileHosts.find(host => host.widget === url.origin && host.account === env.ACCOUNT_ORIGIN)
    const action = turnstileActions.find(value => url.pathname === '/' + value)
    if (!pair || !action || request.method !== 'GET' || url.search) return new Response(null, { status: 404 })
    const key = env.TURNSTILE_SITE_KEY
    if (!key || !/^[\w-]+$/.test(key)) return new Response(null, { status: 503 })
    const nonce = crypto.randomUUID()
    // Only allowlisted constants, a fresh nonce and the constrained site key enter HTML
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Security check</title><style nonce="${nonce}">body{margin:0;text-align:center}</style></head>
<body><div id="check"></div>
<script nonce="${nonce}">
const send = token => parent.postMessage({action:'${action}', token}, '${pair.account}')
const failed = () => { send(null); return true }
function ready() {
  turnstile.render('#check', {
    sitekey: '${key}', action: '${action}', size: innerWidth < 300 ? 'compact' : 'flexible', retry: 'never',
    callback: send, 'unsupported-callback': failed, 'error-callback': failed, 'expired-callback': failed, 'timeout-callback': failed
  })
}
window.addEventListener('error', failed, true)
</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ready&amp;render=explicit" defer></script></body></html>`, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}' https://challenges.cloudflare.com; style-src 'nonce-${nonce}'; frame-src https://challenges.cloudflare.com; frame-ancestors ${pair.account}; base-uri 'none'; form-action 'none'`,
      },
    })
  },
}
