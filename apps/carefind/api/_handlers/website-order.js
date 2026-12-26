import { createClient } from '@supabase/supabase-js'
import { paymentLogger } from '../_lib/payments.js'
import { settleIntentForRequest } from '../_lib/intentSettlement.js'
import { runSettlementEffects } from '../_lib/settlementEffects.js'
import { startGuestPayment } from './website-checkout.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

// A business website guest's order page (carehub_20270415). The order is opened with its random reference (WO-...) AND the email
// it was placed with; either alone opens nothing, and a wrong email looks exactly like an unknown reference.
// POST (never GET: the email stays out of URLs and logs)
//   { reference, email }                                   -> the order
//   { reference, email, action: 'verify', payment_reference } -> back from Paystack: settle that payment on the server, then the order
//   { reference, email, action: 'pay' }                    -> start (or restart) the payment once the order is payable
//
// Paid means settled: only settle_payment_intent (after verifying with Paystack the reference, success, amount and currency for this
// order) marks the order paid, here or by the webhook, whichever comes first; the other is a no-op. Returning to the page proves
// nothing.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const { reference, email, action = 'view', payment_reference: paymentReference } = req.body || {}
  if (typeof reference !== 'string' || !/^WO-[A-Fa-f0-9]{20}$/.test(reference.trim()) || typeof email !== 'string' || !email.includes('@')) {
    return res.status(400).json({ error: 'Enter your order reference and the email you used' })
  }

  let order = await readOrder(reference, email)
  if (order === undefined) return res.status(500).json({ error: 'Could not load your order. Please try again.' })
  if (!order) return res.status(404).json({ error: 'We could not find an order with that reference and email' })

  if (action === 'verify') {
    if (typeof paymentReference !== 'string' || !/^[A-Za-z0-9_-]{6,100}$/.test(paymentReference)) return res.status(400).json({ error: 'Missing payment reference' })
    // the payment must be this order's: a reference can never settle a different order (entityId)
    const out = await settleIntentForRequest({ supabase, reference: paymentReference, purpose: 'shop_order', entityId: order.order_id })
    if (out.outcome === 'settled') await runSettlementEffects(supabase, out.result)
    else if (!['already_settled', 'not_paid'].includes(out.outcome)) paymentLogger.warn('website.order.verify', { order: order.order_id, outcome: out.outcome })
    order = (await readOrder(reference, email)) || order
    return res.status(200).json({ order: publicView(order), payment: { outcome: out.outcome } })
  }

  if (action === 'pay') {
    const out = await startGuestPayment({ orderId: order.order_id, reference: order.reference, req })
    if (out.http !== 200) return res.status(out.http).json({ error: out.body.error, order: publicView(order) })
    if (out.body.alreadyPaid) order = (await readOrder(reference, email)) || order
    return res.status(200).json({ order: publicView(order), authorization_url: out.body.authorization_url || null })
  }

  return res.status(200).json({ order: publicView(order) })
}

// undefined: could not read; null: no such order for this reference and email
async function readOrder(reference, email) {
  const { data, error } = await supabase.rpc('website_guest_order', { p_reference: reference.trim(), p_email: email.trim() })
  if (error) {
    paymentLogger.error('website.order.read_failed', { code: error.code, message: error.message })
    return undefined
  }
  return data || null
}

// The order as its buyer sees it: no internal ids.
function publicView(order) {
  const { order_id: _id, ...rest } = order
  return { ...rest, payable: order.status === 'pending_payment' && order.payment_status !== 'paid' }
}
