// POST /api/manual-plan-payments
// { business_id, submission_id?, months, amount, bank_reference, paid_on, override_reason?, note?, idempotency_key }
//
// A platform administrator confirms a bank transfer that has actually arrived. The handler:
//   1. verifies the caller's session and platform-admin status (requirePlatformAdmin: confirmed e-mail, exact match);
//   2. looks up the business's plan and its LIST PRICE here, on the server (src/lib/planLimits.js, the same table the
//      online checkout uses), never from the request;
//   3. calls confirm_manual_plan_payment (service role), which records the payment through renew_business_plan, the
//      function every online payment uses, so plan activation and referral/affiliate commission follow from the same
//      single, idempotent, transactional write.
// The amount is what the administrator says was RECEIVED. If it differs from the list price the database requires a
// written reason; both values are stored with the administrator's identity.

import { supabase } from '../_lib/supabase.js'
import { requirePlatformAdmin } from '../_lib/requirePlatformAdmin.js'
import { PLAN_MONTHLY_NAIRA, PLAN_YEARLY_NAIRA } from '../../src/lib/planLimits.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function listPriceFor(plan, months) {
  const price = months === 12 ? PLAN_YEARLY_NAIRA[plan] : months === 1 ? PLAN_MONTHLY_NAIRA[plan] : undefined
  return Number.isInteger(price) && price > 0 ? price : null
}

function validate(body) {
  if (!UUID_RE.test(String(body.business_id || ''))) return 'business_id'
  if (body.submission_id != null && !UUID_RE.test(String(body.submission_id))) return 'submission_id'
  if (body.months !== 1 && body.months !== 12) return 'months'
  if (!Number.isInteger(body.amount) || body.amount <= 0 || body.amount > 100_000_000) return 'amount'
  if (typeof body.bank_reference !== 'string' || body.bank_reference.trim().length < 3 || body.bank_reference.length > 80) return 'bank_reference'
  if (typeof body.paid_on !== 'string' || !DATE_RE.test(body.paid_on)) return 'paid_on'
  if (body.override_reason != null && (typeof body.override_reason !== 'string' || body.override_reason.length > 500)) return 'override_reason'
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > 1000)) return 'note'
  if (!UUID_RE.test(String(body.idempotency_key || ''))) return 'idempotency_key'
  return null
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const { user, status, error: authError } = await requirePlatformAdmin(req, supabase)
  if (authError) return res.status(status).json({ error: authError })

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const bad = validate(body)
  if (bad) return res.status(400).json({ error: `Invalid ${bad}` })

  // Billing belongs to the top-level business; the database resolves a branch id to it as well.
  // A branch's plan always equals its main business's (trigger businesses_branch_plan_follows_parent), so the row's own
  // plan is the billing plan.
  const { data: biz, error: bizError } = await supabase
    .from('businesses').select('id, plan').eq('id', body.business_id).maybeSingle()
  if (bizError) return res.status(500).json({ error: 'Could not read the business' })
  if (!biz) return res.status(404).json({ error: 'Business not found' })
  const expected = listPriceFor(biz.plan || 'basic', body.months)

  const { data, error } = await supabase.rpc('confirm_manual_plan_payment', {
    p_actor_user_id: user.id,
    p_actor_email: user.email,
    p_business_id: body.business_id,
    p_submission_id: body.submission_id || null,
    p_months: body.months,
    p_amount: body.amount,
    p_expected_amount: expected,
    p_bank_reference: body.bank_reference.trim(),
    p_paid_on: body.paid_on,
    p_override_reason: body.override_reason || null,
    p_note: body.note || null,
    p_idempotency_key: body.idempotency_key,
  })
  if (error) {
    // P0001 messages are written for the administrator; anything else must not leak internals.
    if (error.code === 'P0001') return res.status(400).json({ error: error.message, expectedAmount: expected })
    if (error.code === '42501') return res.status(403).json({ error: 'Platform admin access required' })
    if (error.code === '23505') return res.status(409).json({ error: 'This bank reference or payment has already been confirmed.' })
    console.error('[manual-plan-payments] confirm failed:', error.code)
    return res.status(500).json({ error: 'Could not confirm the payment. Nothing was recorded; try again.' })
  }
  console.info('[manual-plan-payments] confirmed', { manual_payment_id: data?.manual_payment_id, already: !!data?.already_processed })
  return res.status(200).json({ ...data, expectedAmount: expected })
}
