// POST /api/affiliate-signup   { email }
//
// Public. Starts an affiliate account the way /api/register-business starts a business owner's: the account is
// created UNCONFIRMED with no password, and CareHub e-mails a single-use link (affiliate_setup) that confirms the
// address and lets the person choose a password. No password is ever typed before ownership of the address is proven,
// and no Supabase built-in e-mail is used.
//
// The application itself (name, channels, audience) is submitted after sign-in through affiliate_apply, which requires
// a confirmed address. This endpoint therefore stores nothing the caller typed except the e-mail address.
//
// Enumeration: every outcome (new account, existing account, rate limited, failure) answers { ok: true } after a
// minimum duration, so the response says nothing about whether an address is registered.

import { createClient } from '@supabase/supabase-js'
import { createRateLimiter } from '@care-ecosystem/shared-payments'
import { visitorHash, clientIp } from '../_lib/affiliateAttribution.js'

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

  const raw = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body.email : undefined
  if (typeof raw !== 'string' || raw.length > 254 || !EMAIL_RE.test(raw.trim())) {
    return res.status(400).json({ error: 'Enter a valid email address.' })
  }
  const email = raw.trim().toLowerCase()

  if (!allow(visitorHash(clientIp(req)) || 'unknown')) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' })
  }

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  try {
    // An existing account (business owner, staff, earlier sign-up) is not an error: the link below lets its owner in.
    const { error: createError } = await supabase.auth.admin.createUser({
      email,
      email_confirm: false,
      user_metadata: { signup_source: 'affiliate' },
    })
    if (createError && !/already|exists|registered/i.test(createError.message || '')) {
      console.error('[affiliate-signup] createUser failed:', createError.status || createError.code)
    }

    const { sendAuthEmail } = await import('@care-ecosystem/shared-email')
    await sendAuthEmail({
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
  return res.status(200).json({ ok: true })
}
