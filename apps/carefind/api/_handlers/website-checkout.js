import { createClient } from '@supabase/supabase-js'
import { paymentLogger } from '../_lib/payments.js'
import { startShopOrderPayment, websiteBasePath, requestOrigin } from '../_lib/shopOrderPayment.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

// A business website's guest checkout: one-time purchase without a CareFind account (carehub_20270415).
// POST { slug, items: [{ listing_id, quantity }], customer: { name, email, phone },
//        fulfilment: { method: 'pickup' | 'home', address, city, state, instructions }, idempotency_key, pay_now? }
//
// The client sends WHAT it wants (listing ids, quantities) and WHO it is; never a price, fee or total. The database prices the
// cart from the site's own published catalogue, validates the details, reserves stock and creates the order
// (create_website_guest_order); a repeat with the same idempotency_key returns the same order. With pay_now, and if the order is
// payable now (pickup), a Paystack checkout is started for the order's own total and the customer is sent back to the site's
// /order-success/<reference> page, which only shows what the server verified. The website's own checkout does not ask for
// pay_now: it opens the order page first, so the buyer sees the server's complete total before paying (website-order 'pay').
//
// -> 200 { reference, order_ref, status, total_kobo, authorization_url? , payment_error? }
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const { slug, items, customer, fulfilment, idempotency_key: key, pay_now: payNow = false } = req.body || {}
  if (typeof slug !== 'string' || !slug || slug.length > 63) return res.status(400).json({ error: 'Unknown website' })
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) return res.status(400).json({ error: 'Your cart is empty' })
  if (!isObject(customer) || !isObject(fulfilment) || typeof key !== 'string') return res.status(400).json({ error: 'Missing checkout details' })

  // Only the fields the database reads are forwarded: nothing else the client sent can reach the order.
  const cart = items.map((i) => ({ listing_id: String(i?.listing_id || ''), quantity: Number.isInteger(i?.quantity) ? i.quantity : 0 }))
  const buyer = { name: str(customer.name, 120), email: str(customer.email, 254), phone: str(customer.phone, 32) }
  const where = {
    method: str(fulfilment.method, 10), address: str(fulfilment.address, 300), city: str(fulfilment.city, 80),
    state: str(fulfilment.state, 80), instructions: str(fulfilment.instructions, 500),
  }

  const { data: created, error } = await supabase.rpc('create_website_guest_order', {
    p_slug: slug, p_items: cart, p_customer: buyer, p_fulfilment: where, p_idempotency_key: key,
  })
  if (error || !created) {
    const out = checkoutError(error)
    if (out.http >= 500) paymentLogger.error('website.checkout.create_failed', { slug, code: error?.code, message: error?.message })
    return res.status(out.http).json({ error: out.message })
  }
  paymentLogger.info('website.checkout.order', { slug, order: created.order_id, status: created.status, created: created.created })

  const answer = { reference: created.reference, order_ref: created.order_ref, status: created.status, total_kobo: created.total_kobo }
  if (created.status !== 'pending_payment' || payNow !== true) return res.status(200).json(answer)

  const payment = await startGuestPayment({ orderId: created.order_id, reference: created.reference, req })
  if (payment.http !== 200) return res.status(200).json({ ...answer, payment_error: payment.body.error || 'Could not start payment' })
  if (payment.body.alreadyPaid) return res.status(200).json({ ...answer, status: 'paid' })
  return res.status(200).json({ ...answer, authorization_url: payment.body.authorization_url })
}

// Starts (or restarts) the Paystack payment of a guest's website order. Everything comes from the database: the order's own total,
// its buyer's email, and the return page on the site that sold it.
export async function startGuestPayment({ orderId, reference, req }) {
  const { data: order } = await supabase
    .from('shop_orders')
    .select('id, customer_id, vendor_business_id, total_kobo, payment_reference, status, payment_status, order_ref, source_channel, website_id, delivery_email')
    .eq('id', orderId)
    .maybeSingle()
  if (!order || order.customer_id != null || order.source_channel !== 'business_website') return { http: 404, body: { error: 'Order not found' } }
  const { data: site } = order.website_id
    ? await supabase.from('business_websites').select('slug, custom_domain, custom_domain_status').eq('id', order.website_id).maybeSingle()
    : { data: null }
  if (!site?.slug) return { http: 409, body: { error: 'This website is no longer available' } }
  const { host, origin } = requestOrigin(req)
  return startShopOrderPayment({
    supabase,
    order,
    payer: { id: null, email: order.delivery_email },
    callbackUrl: `${origin}${websiteBasePath(site, host)}/order-success/${encodeURIComponent(reference)}`,
  })
}

// The database's refusals carry a code before the customer-facing sentence ("ITEM_UNAVAILABLE: ...").
const CODES = {
  WEBSITE_UNAVAILABLE: 404, INVALID_REQUEST: 400, INVALID_CUSTOMER: 400, INVALID_FULFILMENT: 400, INVALID_CART: 400,
  ITEM_UNAVAILABLE: 409, INSUFFICIENT_STOCK: 409, RATE_LIMITED: 429,
}
export function checkoutError(error) {
  const text = String(error?.message || '')
  const m = text.match(/^([A-Z_]+): (.+)$/)
  if (m && CODES[m[1]]) return { http: CODES[m[1]], message: m[2] }
  if (/Insufficient stock/i.test(text)) return { http: 409, message: 'An item in your cart is out of stock' }
  if (/not available on this website|not active|restricted/i.test(text)) return { http: 409, message: 'An item in your cart is no longer sold on this website' }
  return { http: 500, message: 'We could not place your order. Please try again.' }
}

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
