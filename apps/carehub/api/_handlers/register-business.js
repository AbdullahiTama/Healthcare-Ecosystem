// POST /api/register-business
// The only way to register a CareHub business. The database function that does the work is service-role only, so
// this handler is the enforcement point: the owner's account is created UNCONFIRMED and they must open the emailed
// link (which also lets them choose a password) before they can sign in or be reviewed.
//
// Only the columns in BUSINESS_FIELDS are forwarded, so a caller cannot set status, plan or admin flags. No password
// is accepted: one is never typed before ownership of the address is proven.

import { createClient } from '@supabase/supabase-js'
import { readAffiliateToken, clearAffiliateCookie } from '../_lib/affiliateAttribution.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const BUSINESS_FIELDS = [
  'name', 'owner', 'email', 'phone', 'whatsapp', 'address', 'state', 'city', 'business_type', 'hours',
  'maps_link', 'lat', 'lng', 'website', 'visible_on_carefind', 'referral_code_used',
]
// Text columns must be strings when present. Lengths: TEXT_MAX where listed, DEFAULT_TEXT_MAX otherwise.
const TEXT_FIELDS = [
  'name', 'owner', 'email', 'phone', 'whatsapp', 'address', 'state', 'city', 'business_type', 'hours',
  'maps_link', 'website', 'referral_code_used',
]
const TEXT_MAX = { name: 160, owner: 120, email: 254 }
const DEFAULT_TEXT_MAX = 500
const COORD_RANGE = { lat: 90, lng: 180 }
// Importers and manufacturers choose an operating model (carehub_20270102_importer_operating_models). It is not a
// businesses column the registration function accepts: it is recorded by set_registration_operating_model, which
// only touches a pending, top-level importer that has never had a model chosen.
const OPERATING_MODELS = ['centralised', 'decentralised']

// Returns the field name of the first invalid value, or null. Coerces lat/lng in place to numbers.
function invalidField(business) {
  for (const key of TEXT_FIELDS) {
    if (business[key] === undefined) continue
    if (typeof business[key] !== 'string' || business[key].length > (TEXT_MAX[key] ?? DEFAULT_TEXT_MAX)) return key
  }
  for (const [key, limit] of Object.entries(COORD_RANGE)) {
    if (business[key] === undefined) continue
    const raw = business[key]
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
    if (!Number.isFinite(n) || n < -limit || n > limit) return key
    business[key] = n
  }
  if (business.visible_on_carefind !== undefined && typeof business.visible_on_carefind !== 'boolean') {
    return 'visible_on_carefind'
  }
  return null
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Server misconfigured: missing Supabase env vars' })
  }
  // Checked before anything is created: without it the emailed link cannot reach /reset-password, so the owner
  // would be left with an account they cannot finish setting up.
  const appBase = process.env.CAREHUB_APP_URL || process.env.APP_URL
  if (!appBase) return res.status(500).json({ error: 'Server misconfigured: CAREHUB_APP_URL is not set' })

  const raw = req.body
  // A string, array or null body has no usable fields; it falls through to the missing-email error below.
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const business = {}
  for (const key of BUSINESS_FIELDS) if (body[key] !== undefined && body[key] !== null) business[key] = body[key]

  const bad = invalidField(business)
  if (bad) return res.status(400).json({ error: `Invalid ${bad}` })
  const isImporter = business.business_type === 'manufacturer_importer'
  const operatingModel = body.operating_model
  if (isImporter && operatingModel !== undefined && !OPERATING_MODELS.includes(operatingModel)) {
    return res.status(400).json({ error: 'Invalid operating_model' })
  }

  const email = String(business.email || '').trim().toLowerCase()
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'A valid email is required.' })
  if (!String(business.name || '').trim()) return res.status(400).json({ error: 'Business name is required.' })
  if (!String(business.owner || '').trim()) return res.status(400).json({ error: 'Owner name is required.' })
  business.email = email

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

  const { error } = await supabase.rpc('register_business_unconfirmed', { p_business: business })
  if (error) {
    // `raise exception` in the function (P0001) carries a message written for the owner. Anything else is an
    // internal failure and must not leak table or function names.
    if (error.code === 'P0001') return res.status(400).json({ error: error.message })
    console.error('[register-business] rpc failed:', error.code)
    return res.status(500).json({ error: 'Registration failed. Please try again.' })
  }

  // Registration has succeeded. The database already defaulted an importer to Centralised; record the owner's choice.
  // A failure here leaves that safe default (the owner can switch in Settings), so it is logged, not returned.
  if (isImporter && operatingModel) {
    const { error: modelError } = await supabase.rpc('set_registration_operating_model', { p_email: email, p_model: operatingModel })
    if (modelError) console.error('[register-business] operating model not recorded:', modelError.code)
  }

  // Affiliate attribution (carehub_20270325). The server reads the HttpOnly cookie set by /api/affiliate-referrals and
  // the database binds the business to the affiliate once; a typed code is used only when there is no valid tracked
  // visit, and a code that belongs to a legacy referral agent was already resolved by the businesses trigger above.
  // Registration has succeeded either way, so a failure here is logged, never returned.
  const affiliateToken = readAffiliateToken(req)
  const typedCode = typeof business.referral_code_used === 'string' ? business.referral_code_used.trim() : ''
  if (affiliateToken || typedCode) {
    try {
      const { data: attribution, error: attributionError } = await supabase.rpc('affiliate_attribute_registration', {
        p_business_email: email,
        p_token: affiliateToken,
        p_typed_code: typedCode || null,
      })
      if (attributionError) console.error('[register-business] affiliate attribution failed:', attributionError.code)
      else if (attribution?.attributed || attribution?.reason === 'self_referral') res.setHeader?.('Set-Cookie', clearAffiliateCookie())
    } catch (err) {
      console.error('[register-business] affiliate attribution error:', err?.message)
    }
  }

  // Best effort: registration has succeeded. If the email cannot be sent, the owner recovers through
  // "Forgot password", which sends the same kind of link and also confirms the address.
  // The owner's and business's names are NOT passed: this is a public endpoint, so they are text a stranger chose,
  // and they must not appear in a branded email sent to whatever address was typed. The template uses neutral copy.
  try {
    const { sendAuthEmail } = await import('@care-ecosystem/shared-email')
    await sendAuthEmail({
      action: 'owner_setup',
      email,
      redirectTo: `${appBase}/reset-password?welcome=1`,
      app: 'carehub',
      supabase,
    })
  } catch (err) {
    console.error('[register-business] setup email failed:', err?.message)
  }

  return res.status(200).json({ ok: true })
}
