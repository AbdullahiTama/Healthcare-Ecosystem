// POST /api/auth-link   { token_hash }   -> { status, expiresAt?, newerIssuedAt? }
//
// Public. Tells the holder of an emailed link why it does or does not work: valid | expired | superseded | used |
// unknown (carehub_20270428). Supabase Auth answers all the failures with one "expired" error, which is why a replaced
// link used to be reported as expired. Reading the status never uses the link up and never accepts it: only Supabase's
// verifyOtp does that. Nothing about the account is returned, and an unrecognised token is just "unknown".

import { createClient } from '@supabase/supabase-js'
import { createRateLimiter } from '@care-ecosystem/shared-payments'
import { visitorHash, clientIp } from '../_lib/affiliateAttribution.js'

const allow = createRateLimiter({ windowMs: 10 * 60_000, max: 30 })

// Supabase's hashed tokens are hex, sometimes with a "pkce_" prefix.
export const isTokenHash = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{16,200}$/.test(value)

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  res.setHeader?.('Cache-Control', 'no-store')
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Server misconfigured' })
  }
  const token = req.body && typeof req.body === 'object' ? req.body.token_hash : undefined
  if (!isTokenHash(token)) return res.status(200).json({ status: 'unknown' })
  if (!allow(visitorHash(clientIp(req)) || 'unknown')) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' })

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await supabase.rpc('auth_link_status', { p_token_hash: token })
  if (error) {
    console.error('[auth-link] status unavailable:', error.code)
    return res.status(503).json({ error: 'Link status is unavailable' })
  }
  return res.status(200).json({
    status: data?.status || 'unknown',
    expiresAt: data?.expires_at || null,
    newerIssuedAt: data?.newer_issued_at || null,
  })
}
