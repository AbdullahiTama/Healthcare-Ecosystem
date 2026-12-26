// The one-time link CareHub e-mails (affiliate sign-up, password reset, owner / staff / support setup), on the page
// that uses it. Supabase Auth alone accepts or refuses the token; this reads it, explains it and asks for a new one.

// The token arrives as ?token_hash=&type=. It is moved to the URL fragment: a fragment is never sent to a server or in
// a Referer header, and it stays in the address so a reload (a phone reclaiming a background tab, the "CareHub has
// been updated" reload, "Open in Chrome") still has it. Dropping it on load made every reload look like an expired link.
export function readEmailedLink(win = window) {
  const url = new URL(win.location.href)
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''))
  const tokenHash = url.searchParams.get('token_hash') || hash.get('token_hash')
  const type = url.searchParams.get('type') || hash.get('type')
  return tokenHash && type ? { tokenHash, type } : null
}

export function keepEmailedLinkInFragment(link, win = window) {
  const url = new URL(win.location.href)
  url.searchParams.delete('token_hash'); url.searchParams.delete('type')
  const fragment = link ? `#${new URLSearchParams({ token_hash: link.tokenHash, type: link.type })}` : ''
  win.history.replaceState(win.history.state, '', url.pathname + url.search + fragment)
}

const post = async (url, body, timeoutMs) => {
  const abort = typeof AbortController === 'function' ? new AbortController() : null
  const timer = abort && setTimeout(() => abort.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: abort?.signal })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, httpStatus: res.status, data }
  } finally { if (timer) clearTimeout(timer) }
}

// -> { status: valid | expired | superseded | used | unknown, newerIssuedAt } or null when it could not be found out.
// Does not use the link up.
export async function checkEmailedLink(link) {
  try {
    const { ok, data } = await post('/api/auth-link', { token_hash: link.tokenHash }, 6000)
    return ok && data?.status ? data : null
  } catch { return null }
}

// A new affiliate sign-up link, to the address the old one was sent to.
export async function resendAffiliateLink(link) {
  const { ok, httpStatus, data } = await post('/api/affiliate-signup', { token_hash: link.tokenHash }, 30000)
  if (httpStatus === 429) return { status: 'limited' }
  return ok ? data : { status: 'failed' }
}

const time = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
}

export function linkProblem(status, { newerIssuedAt } = {}) {
  const at = time(newerIssuedAt)
  return {
    superseded: ['A newer link was sent', `This link was replaced by a newer one${at ? ` sent at ${at}` : ''}. Open the most recent email from CareHub. Links in earlier emails no longer work.`],
    used: ['This link was already used', 'Each link works once. If you chose your password, sign in with it.'],
    expired: ['This link has expired', 'Links work for 60 minutes. Request a new one and open it when it arrives.'],
    missing: ['Open the link from your email', 'This page needs the complete link from your most recent CareHub email. Open that email and tap the button in it.'],
    unknown: ['This link can’t be used', 'It may have been used already, replaced by a newer link, or be more than 60 minutes old. Open your most recent CareHub email, or request a new link.'],
  }[status] || linkProblem('unknown')
}

// What to tell someone who asked for an affiliate link. tone matches the affiliate Banner.
export function sendOutcome({ status, retryAfter } = {}) {
  if (status === 'sent') return { tone: 'success', text: 'We have sent the link. Open the newest email from CareHub within 60 minutes. Earlier links no longer work.', wait: 60 }
  if (status === 'queued') return { tone: 'info', text: 'Your email is delayed. It should arrive within a few minutes; use the newest email you receive.', wait: 60 }
  if (status === 'cooldown') return { tone: 'info', text: 'We sent a link less than a minute ago and it still works. Check your inbox and spam folder before asking for another.', wait: Math.max(1, Math.ceil(retryAfter || 60)) }
  if (status === 'limited') return { tone: 'warn', text: 'You have asked for several links. The newest one we sent works for 60 minutes; check your spam folder. You can ask again in an hour.', wait: 0 }
  if (status === 'unknown_link') return { tone: 'warn', text: 'We could not match this link to a sign-up. Enter your email address on the affiliate page to get a new one.', wait: 0 }
  return { tone: 'danger', text: 'We could not send the email. Check the address and try again in a few minutes.', wait: 0 }
}
