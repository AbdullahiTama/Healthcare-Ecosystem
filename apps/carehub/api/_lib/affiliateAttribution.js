// Affiliate referral attribution: the first-party cookie and the privacy-preserving visitor hashes.
//
// The cookie holds a random token minted by the database (affiliate_track_click); only its SHA-256 is stored there.
// It is HttpOnly (page scripts cannot read or forge it), Secure, SameSite=Lax (sent on the top-level navigation back to
// CareHub and on same-origin API calls) and scoped to /api, the only place that reads it. It identifies nobody: it
// says "this browser arrived through a referral link", and the database decides what that is worth.
//
// IP address and user agent are never stored: they are HMAC'd with a server secret so the database can count clicks
// from the same visitor (fraud signal) without holding the raw values.

import { createHmac } from 'node:crypto'

export const AFFILIATE_COOKIE = 'ch_aff'
const TOKEN_RE = /^[0-9a-f]{64}$/

export function readAffiliateToken(req) {
  const header = req.headers?.cookie || req.headers?.Cookie || ''
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() !== AFFILIATE_COOKIE) continue
    const value = part.slice(i + 1).trim()
    return TOKEN_RE.test(value) ? value : null
  }
  return null
}

export function affiliateCookie(token, maxAgeSeconds) {
  const maxAge = Math.max(0, Math.floor(Number(maxAgeSeconds) || 0))
  return `${AFFILIATE_COOKIE}=${token}; Max-Age=${maxAge}; Path=/api; HttpOnly; Secure; SameSite=Lax`
}

export function clearAffiliateCookie() {
  return `${AFFILIATE_COOKIE}=; Max-Age=0; Path=/api; HttpOnly; Secure; SameSite=Lax`
}

// Keyed hash. AFFILIATE_HASH_SALT is preferred; the service-role key is a server-only fallback so the feature works
// before the new variable is set (the value never leaves the server either way).
export function visitorHash(value) {
  if (!value) return null
  const secret = process.env.AFFILIATE_HASH_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  if (!secret) return null
  return createHmac('sha256', secret).update(String(value)).digest('hex')
}

export function clientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'] || req.headers?.['x-real-ip'] || ''
  const first = String(forwarded).split(',')[0].trim()
  return first || req.socket?.remoteAddress || null
}

// Only the host of the referring page is kept (never its path or query, which can carry personal data).
export function referrerHost(value) {
  if (!value || typeof value !== 'string') return null
  try { return new URL(value).host.slice(0, 255) || null } catch { return null }
}

// Only a same-site path (no scheme, no host), trimmed.
export function landingPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null
  // the query string is dropped: it can carry personal data, and the code is recorded separately
  return value.split(/[?#]/)[0].slice(0, 300)
}

export function isReferralCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9]{6,20}$/.test(value.trim())
}
