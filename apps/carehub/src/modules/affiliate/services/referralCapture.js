// Records an affiliate referral link visit (?ref=CODE) once per code per tab.
//
// The browser only reports the visit. The server validates the code, rate
// limits, stores the click and sets the first-party attribution cookie; the
// referral itself is attributed server-side at registration. A failure here
// must never disturb the page, so every error is swallowed and logged.
//
// Kept free of the affiliate repository on purpose: App.jsx imports this
// eagerly, and the repository would pull the Supabase client into every page.
import { isReferralCode } from './affiliate'

const defaultTracker = {
  trackReferral: async (code, path, referrer) => {
    const res = await fetch('/api/affiliate-referrals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ code, path, referrer }),
    })
    if (!res.ok) throw new Error(`Request failed (${res.status})`)
  },
}

const SEEN_KEY = 'carehub_ref_tracked'

export function captureReferralFromUrl({
  location = typeof window !== 'undefined' ? window.location : null,
  storage = typeof window !== 'undefined' ? window.sessionStorage : null,
  referrer = typeof document !== 'undefined' ? document.referrer : '',
  repository = defaultTracker,
} = {}) {
  if (!location) return null
  let code
  try { code = new URLSearchParams(location.search || '').get('ref') } catch (e) { return null }
  if (!isReferralCode(code)) return null
  code = code.trim().toUpperCase()
  try {
    if (storage?.getItem(SEEN_KEY) === code) return null
    storage?.setItem(SEEN_KEY, code)
  } catch (e) { /* private mode: track anyway, the server de-duplicates */ }
  return Promise.resolve()
    .then(() => repository.trackReferral(code, location.pathname, referrer || ''))
    .catch((e) => { console.warn('[affiliate] referral visit not recorded', e?.message) })
}
