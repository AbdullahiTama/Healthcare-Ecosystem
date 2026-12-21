import { createPaymentIntent, markIntentPending, markIntentFailed, newReference, findIntent } from '@care-ecosystem/shared-payments'
import { getPaystackProvider, paymentLogger } from './payments.js'
import { settleIntentForRequest } from './intentSettlement.js'
import { runSettlementEffects } from './settlementEffects.js'

// Starting a Paystack payment for a shop order: one implementation for the CareFind Shop (initiate-shop-payment, the signed-in
// customer) and for a business website's guest checkout (website-checkout / website-order, no account).
//
// The amount is the order's own total_kobo, read by the caller from the database and recorded here as a payment intent BEFORE
// Paystack is contacted; settlement later accepts only a Paystack payment that matches it (amount, currency, provider) for this
// order and this payer (customerId: the account, or null for a guest whose order has no customer). Every attempt has its own
// intent and reference, mirrored in shop_payments (the order's attempt ledger).
//
// order       { id, vendor_business_id, total_kobo, payment_reference, order_ref, status, payment_status }  (from the database)
// payer       { id: <user id> | null, email }
// callbackUrl where Paystack sends the customer back (built by the caller from the order, never from the request body)
// user        the signed-in user, to authorise settling the previous attempt (null for a guest: the reference is the handle)
//
// -> { http, body }
export async function startShopOrderPayment({ supabase, order, payer, callbackUrl, user = null, provider = getPaystackProvider() }) {
  if (order.payment_status === 'paid' || order.status === 'paid') return { http: 400, body: { error: 'Already paid' } }
  if (!Number.isSafeInteger(order.total_kobo) || order.total_kobo <= 0) return { http: 400, body: { error: 'No amount to pay' } }
  // An order waiting for its delivery quote is not payable yet: its total does not include delivery until the seller quotes it.
  if (order.status === 'delivery_quote_pending') {
    return { http: 409, body: { error: 'The seller has not quoted delivery for this order yet. You can pay once it is quoted.' } }
  }
  if (order.status !== 'pending_payment') return { http: 400, body: { error: `Order status ${order.status} cannot be paid` } }

  // Before starting another attempt, the previous one is checked: if it was actually paid (the customer lost the callback) it is
  // settled now and the client is told, instead of paying twice; otherwise it is closed as failed. A late payment on a closed
  // attempt is still accepted by the redirect verify and the webhook because its intent remembers it.
  const { data: pending } = await supabase
    .from('shop_payments')
    .select('id, payment_reference')
    .eq('order_id', order.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const previousRef = pending?.payment_reference || order.payment_reference
  if (previousRef) {
    // A guest order's first ledger row carries its checkout key (wco_...): it was never sent to a payment provider, so there is
    // nothing to verify, only an attempt to close.
    const neverSent = previousRef.startsWith('wco_')
    const prior = neverSent ? { outcome: 'never_sent' } : await settleIntentForRequest({ supabase, reference: previousRef, purpose: 'shop_order', user, entityId: order.id })
    if (prior.outcome === 'settled') {
      await runSettlementEffects(supabase, prior.result)
      return { http: 200, body: { alreadyPaid: true, reference: previousRef } }
    }
    if (prior.outcome === 'already_settled') return { http: 200, body: { alreadyPaid: true, reference: previousRef } }
    if (prior.outcome === 'error') {
      // Cannot tell whether the earlier attempt was paid: starting another could make the customer pay twice.
      return { http: 502, body: { error: 'Could not check your earlier payment. Please try again in a moment.' } }
    }
    if (prior.outcome === 'unknown_reference') {
      // An attempt from before payment intents existed: it cannot be settled by the engine. If Paystack says it was paid, do NOT
      // take a second payment; it needs a human.
      let check
      try {
        check = await provider.verifyPayment({ reference: previousRef })
      } catch (err) {
        // A reference Paystack never saw can never be paid: the earlier attempt is definitively unpaid, so fall through and close
        // it instead of wedging this order behind a 502 that can never succeed.
        if (err?.code === 'not_found') check = { status: 'not_found' }
        else return { http: 502, body: { error: 'Could not check your earlier payment. Please try again in a moment.' } }
      }
      if (check?.status === 'success') {
        paymentLogger.error('payment.shop.legacy_attempt_paid', { order: order.id, reference: previousRef })
        return { http: 409, body: { error: 'An earlier payment for this order is being reviewed. Please contact support before paying again.' } }
      }
    }

    // not paid / could not be applied / legacy and unpaid / never sent: close the previous attempt (its intent too, if it has one)
    const closed = pending
      ? await supabase.from('shop_payments').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', pending.id)
      : await supabase.from('shop_payments').insert({ order_id: order.id, payment_reference: previousRef, amount_kobo: order.total_kobo, status: 'failed', gateway: 'paystack' })
    if (closed.error) return { http: 500, body: { error: 'Could not start payment' } }
    if (!neverSent) {
      try {
        const priorIntent = await findIntent(supabase, previousRef)
        if (priorIntent && ['created', 'pending'].includes(priorIntent.status)) await markIntentFailed(supabase, priorIntent.id)
      } catch (err) {
        paymentLogger.warn('payment.shop.close_previous_intent_failed', { reference: previousRef, message: err.message })
      }
    }
  }

  const reference = newReference('cf_shop', order.id)
  let intent
  try {
    intent = await createPaymentIntent(supabase, {
      reference,
      application: 'carefind',
      purpose: 'shop_order',
      customerId: payer.id || null,
      businessId: order.vendor_business_id,
      entityType: 'shop_order',
      entityId: order.id,
      expectedAmountKobo: order.total_kobo,
      metadata: { order_ref: order.order_ref, ...(payer.id ? {} : { guest: true }) },
    })
  } catch (err) {
    paymentLogger.error('payment.intent.create_failed', { purpose: 'shop_order', code: err.code, message: err.message })
    return { http: 500, body: { error: 'Could not start payment' } }
  }

  const { error: attemptErr } = await supabase.from('shop_payments').insert({
    order_id: order.id,
    payment_reference: reference,
    amount_kobo: order.total_kobo,
    status: 'pending',
    gateway: 'paystack',
  })
  if (attemptErr) {
    paymentLogger.error('payment.shop.attempt_not_recorded', { order: order.id, message: attemptErr.message })
    await markIntentFailed(supabase, intent.id).catch(() => {})
    return { http: 500, body: { error: 'Could not start payment' } }
  }
  const { error: refErr } = await supabase.from('shop_orders').update({ payment_reference: reference }).eq('id', order.id)
  if (refErr) {
    paymentLogger.error('payment.shop.reference_not_saved', { order: order.id, message: refErr.message })
    await markIntentFailed(supabase, intent.id).catch(() => {})
    return { http: 500, body: { error: 'Could not start payment' } }
  }

  try {
    const init = await provider.initializePayment({
      email: payer.email || `order+${order.id}@carefind.app`,
      amountKobo: intent.expected_amount,
      reference,
      callbackUrl: appendQuery(callbackUrl, 'reference', reference),
      metadata: { intent_id: intent.id, purpose: 'shop_order', order_id: order.id },
    })
    await markIntentPending(supabase, intent.id)
    return { http: 200, body: { authorization_url: init.authorizationUrl, reference, amount: order.total_kobo } }
  } catch (err) {
    // A definite refusal closes the intent; an ambiguous failure leaves it open to expire (the customer was never sent a checkout link).
    if (!err.ambiguous) await markIntentFailed(supabase, intent.id).catch(() => {})
    return { http: err.code === 'config' ? 500 : 502, body: { error: err.message || 'Could not start payment' } }
  }
}

function appendQuery(url, key, value) {
  return `${url}${url.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(value)}`
}

// Where a business website's own pages are, as seen from the host that served the request:
//   the site's verified custom domain, or <slug>.<WEBSITE_BASE_DOMAIN>   ''           (the site is the whole host)
//   anything else (CareFind itself)                                     '/site/<slug>'
// Decided from the website row (never from the request body), so a return link can only ever be this site's own page.
export function websiteBasePath(site, host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '')
  const base = String(process.env.WEBSITE_BASE_DOMAIN || '').toLowerCase().replace(/^\.+|\.+$/g, '')
  if (site.custom_domain && site.custom_domain_status === 'verified' && h === String(site.custom_domain).toLowerCase()) return ''
  if (base && h === `${site.slug}.${base}`) return ''
  return `/site/${encodeURIComponent(site.slug)}`
}

// The request's own origin, for return links. Only the forwarded host Vercel sets, and only http(s).
export function requestOrigin(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || ''
  const proto = req.headers['x-forwarded-proto'] === 'http' ? 'http' : 'https'
  return { host, origin: host ? `${proto}://${host}` : '' }
}
