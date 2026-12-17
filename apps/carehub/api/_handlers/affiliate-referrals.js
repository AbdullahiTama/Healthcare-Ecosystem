// POST /api/affiliate-referrals   { code, path?, referrer? }
//
// Public. Records a visit through an affiliate referral link and, when the database issues a token, sets the HttpOnly
// attribution cookie (see _lib/affiliateAttribution.js). The response never says whose code it is.
//
// Abuse controls: a per-instance rate limit per visitor, a strict code format, and the database's own validation (only
// an active code of an active affiliate records anything; repeated clicks from one visitor are flagged for review).

import { createRateLimiter } from '@care-ecosystem/shared-payments'
import { supabase } from '../_lib/supabase.js'
import {
  readAffiliateToken, affiliateCookie, visitorHash, clientIp, referrerHost, landingPath, isReferralCode,
} from '../_lib/affiliateAttribution.js'

const allow = createRateLimiter({ windowMs: 60_000, max: 20 })

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const ip = clientIp(req)
  const ipHash = visitorHash(ip)
  if (!allow(ipHash || 'unknown')) return res.status(429).json({ error: 'Too many requests' })

  if (!isReferralCode(body.code)) return res.status(200).json({ tracked: false })

  const { data, error } = await supabase.rpc('affiliate_track_click', {
    p_code: body.code.trim().toUpperCase(),
    p_existing_token: readAffiliateToken(req),
    p_landing_path: landingPath(body.path),
    p_referrer_host: referrerHost(body.referrer),
    p_ip_hash: ipHash,
    p_ua_hash: visitorHash(req.headers?.['user-agent']),
  })
  if (error) {
    console.error('[affiliate-referrals] track failed:', error.code)
    // A tracking failure must never break the page the visitor is looking at.
    return res.status(200).json({ tracked: false })
  }
  if (!data?.valid) return res.status(200).json({ tracked: false })
  if (data.token) res.setHeader('Set-Cookie', affiliateCookie(data.token, data.max_age_seconds))
  return res.status(200).json({ tracked: true, keptExisting: !!data.kept_existing, expiresAt: data.expires_at || null })
}
