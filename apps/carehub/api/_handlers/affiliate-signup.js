// POST /api/affiliate-signup   { email }  |  { token_hash }   -> { ok, status, retryAfter? }
//
// { token_hash } is "send me a new link" from an affiliate link that no longer works: the address comes from the record
// of that link (auth_link_recipient, carehub_20270428), never from the caller, and no account is created.
//
// status: sent | queued (delayed, a retry is scheduled) | cooldown (a link went out under a minute ago; a new one would
//   kill it) | limited (hourly ceiling) | failed (the provider refused it) | unknown_link ({ token_hash } not recognised)
//
// Public. Starts an affiliate account the way /api/register-business starts a business owner's: the account is
// created UNCONFIRMED with no password, and CareHub e-mails a single-use link (affiliate_setup) that confirms the
// address and lets the person choose a password. No password is ever typed before ownership of the address is proven,
// and no Supabase built-in e-mail is used.
//
// The application itself (name, channels, audience) is submitted after sign-in through affiliate_apply, which requires
// a confirmed address. This endpoint therefore stores nothing the caller typed except the e-mail address.
//
// Enumeration: any valid address gets an account and a link here, so a new and an already registered address go through
// the same steps and give the same answers after the same minimum duration. The status therefore says what happened to
// the e-mail, not whether the address is registered. (/api/auth-email, where that would differ, stays silent.)

import { createClient } from '@supabase/supabase-js'
import { createRateLimiter } from '@care-ecosystem/shared-payments'
import { visitorHash, clientIp } from '../_lib/affiliateAttribution.js'
import { isTokenHash } from './auth-link.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const allow = createRateLimiter({ windowMs: 10 * 60_000, max: 5 })

function minResponseMs() {
  const n = Number(process.env.AUTH_EMAIL_MIN_RESPONSE_MS)
  return Number.isFinite(n) && n >= 0 ? n : 1500
}
async function padResponse(startedAt) {
  const wait = minResponseMs() - (Date.now() - startedAt)
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const startedAt = Date.now()

  const appUrl = (process.env.CAREHUB_APP_URL || process.env.APP_URL || '').replace(/\/+$/, '')
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || !appUrl) {
    return res.status(500).json({ error: 'Server misconfigured' })
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const byLink = body.email === undefined && body.token_hash !== undefined
  const raw = body.email
  if (byLink) {
    if (!isTokenHash(body.token_hash)) return res.status(400).json({ error: 'This link is not complete.' })
  } else if (typeof raw !== 'string' || raw.length > 254 || !EMAIL_RE.test(raw.trim())) {
    return res.status(400).json({ error: 'Enter a valid email address.' })
  }

  if (!allow(visitorHash(clientIp(req)) || 'unknown')) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' })
  }

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  let result = { status: 'failed' }
  try {
    let email
    if (byLink) {
      const { data, error } = await supabase.rpc('auth_link_recipient', { p_token_hash: body.token_hash })
      if (error) console.error('[affiliate-signup] link lookup failed:', error.code)
      if (!data) {
        await padResponse(startedAt)
        return res.status(200).json({ ok: true, status: 'unknown_link' })
      }
      email = String(data).trim().toLowerCase()
    } else {
      email = raw.trim().toLowerCase()
      // An existing account (business owner, staff, earlier sign-up) is not an error: the link below lets its owner in.
      const { error: createError } = await supabase.auth.admin.createUser({
        email,
        email_confirm: false,
        user_metadata: { signup_source: 'affiliate' },
      })
      if (createError && !/already|exists|registered/i.test(createError.message || '')) {
        console.error('[affiliate-signup] createUser failed:', createError.status || createError.code)
      }
    }

    const { sendAuthEmail } = await import('@care-ecosystem/shared-email')
    result = await sendAuthEmail({
      action: 'affiliate_setup',
      email,
      redirectTo: `${appUrl}/reset-password?welcome=1&portal=affiliate`,
      app: 'carehub',
      supabase,
    })
  } catch (err) {
    console.error('[affiliate-signup] dispatch failed:', err?.message)
  }

  await padResponse(startedAt)
  // 'unknown' (sent, but the outcome could not be read back) is not a failure we can point to.
  const status = { unknown: 'sent', no_account: 'failed' }[result?.status] || result?.status || 'failed'
  if (status === 'failed') console.error('[affiliate-signup] the link was not sent:', result?.status)
  return res.status(200).json({ ok: true, status, ...(result?.retryAfter ? { retryAfter: result.retryAfter } : {}) })
}
