import { createClient } from '@supabase/supabase-js'
import { paymentLogger } from '../_lib/payments.js'
import { startShopOrderPayment, websiteBasePath, requestOrigin } from '../_lib/shopOrderPayment.js'
import { verifyUser } from '../_lib/verifyUser.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

// Initiate Paystack payment for a signed-in customer's shop order (CareFind Shop, or a business website while signed in).
// Body: { order_id }
//
// The order is read here on the server and must be the caller's own; the payment itself (intent before Paystack, one intent per
// attempt, the previous attempt settled or closed first) is _lib/shopOrderPayment.js, shared with the website guest checkout.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const user = await verifyUser(supabase, req)
  if (!user) return res.status(401).json({ error: 'Sign in to pay' })

  const { order_id: orderId, orderId: orderIdAlt } = req.body || {}
  const oid = orderId || orderIdAlt
  if (!oid) return res.status(400).json({ error: 'Missing order_id' })

  const { data: order, error: orderErr } = await supabase
    .from('shop_orders')
    .select('id, customer_id, vendor_business_id, total_kobo, subtotal_kobo, payment_reference, paystack_reference, status, payment_status, order_ref, source_channel, website_id')
    .eq('id', oid)
    .maybeSingle()
  if (orderErr || !order) return res.status(404).json({ error: 'Order not found' })
  if (String(order.customer_id) !== String(user.id)) {
    // Vendor trying to pay own order? Forbid.
    return res.status(403).json({ error: 'Not your order' })
  }
  const { host, origin } = requestOrigin(req)
  const orderPath = await customerOrderPath(order, host)
  const out = await startShopOrderPayment({
    supabase,
    order,
    payer: { id: user.id, email: user.email },
    callbackUrl: `${origin}${orderPath}`,
    user,
  })
  return res.status(out.http).json(out.body)
}

// Where the customer comes back to after Paystack: the order's page on the channel that sold it. Decided from the
// order row (never from the request body), so the redirect can only ever be this site's own order page:
//   CareFind Shop order                      /orders/<id>
//   website order on its verified domain     /orders/<id>   (the site's own pages are at the root there)
//   website order on <slug>.<base domain>    /orders/<id>
//   website order on CareFind                /site/<slug>/orders/<id>
// Any lookup failure falls back to the CareFind order page, which shows every order of the customer.
export async function customerOrderPath(order, host) {
  const plain = `/orders/${order.id}`
  if (order.source_channel !== 'business_website' || !order.website_id) return plain
  try {
    const { data: site } = await supabase
      .from('business_websites')
      .select('slug, custom_domain, custom_domain_status')
      .eq('id', order.website_id)
      .maybeSingle()
    if (!site?.slug) return plain
    return `${websiteBasePath(site, host)}/orders/${order.id}`
  } catch (err) {
    paymentLogger.warn('payment.shop.website_return_path_failed', { order: order.id, message: err?.message })
    return plain
  }
}
