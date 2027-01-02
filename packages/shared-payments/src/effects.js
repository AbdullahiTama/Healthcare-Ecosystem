// What happens AFTER a payment has been settled: confirmation emails and the business's in-app notice, for
// every purpose of both apps. Only the call that actually settled the intent gets outcome 'settled' - the
// redirect handler and the webhook both route here, and whichever loses the race sees 'already_settled'
// and does nothing, so the effects run exactly once. Nothing here moves money and nothing here may fail a
// settlement: every effect is best-effort and swallows its own errors.
//
// The app supplies `send(message)` (enqueue the email and flush the outbox with ITS email service), so this
// module depends on neither app's email wiring.

/**
 * Drain the outbox NOW, but only for as long as a customer should wait for it.
 *
 * A serverless function is frozen the moment it returns its response, so a fire-and-forget flush does not
 * run: the email sits in the outbox until the next cron, and in production that is once a day (packages/
 * shared-email authEmail.js documents the same trap). So the effects wait for the flush - bounded, so a slow
 * provider cannot hold the "payment confirmed" screen hostage - and never throw: a row that misses the
 * deadline is simply picked up by the next drain.
 *
 * @param {() => Promise<unknown>} flush   e.g. () => emailService.processBatch()
 * @param {{timeoutMs?: number, logger?: {error: Function}}} [opts]
 */
export async function flushBounded(flush, { timeoutMs = 4000, logger = { error() {} } } = {}) {
  let timer
  try {
    const flushing = Promise.resolve().then(flush)
    flushing.catch(() => {}) // a rejection that lands after the deadline must not become an unhandled one
    await Promise.race([flushing, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs) })])
  } catch (err) {
    logger.error('settlement.flush.failed', { message: err?.message })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * @param {object} deps
 * @param {object} deps.supabase                       service-role client
 * @param {(message: object) => Promise<void>} deps.send   enqueue + flush one email; may throw
 * @param {{error: Function}} [deps.logger]
 * @returns {(result: {outcome: string, purpose?: string, intent?: object}) => Promise<void>}
 */
export function createSettlementEffects({ supabase, send, logger = { error() {} } }) {
  async function emailOf(userId) {
    try {
      const { data } = await supabase.auth.admin.getUserById(userId)
      return data?.user || null
    } catch {
      return null
    }
  }
  async function safeSend(message) {
    try {
      await send(message)
    } catch (err) {
      logger.error('settlement.email.failed', { template: message.templateKey, message: err.message })
      await recordEnqueueFailure(message, err)
    }
  }

  // A confirmation that could not even be QUEUED used to leave a trace only in the serverless function's log,
  // which is gone in hours: payments settled, no confirmation went out, and nothing in the database said so.
  // Writing it to email_logs (event_type 'failed', no outbox row, stage 'enqueue') makes
  // "settled but never queued" a query instead of a mystery. email_logs.event_type is CHECK-constrained, which
  // is why this reuses 'failed' rather than inventing a value. Best effort: it must never throw into a
  // settlement that already committed, and it never records the recipient's address.
  async function recordEnqueueFailure(message, err) {
    try {
      // supabase-js reports a rejected insert in `error` instead of throwing, so both outcomes are handled.
      const { error } = await supabase.from('email_logs').insert({
        outbox_id: null,
        event_type: 'failed',
        detail: `Could not queue ${message.templateKey}: ${String(err?.message || err).slice(0, 200)}`,
        metadata: { stage: 'enqueue', template_key: message.templateKey, idempotency_key: message.idempotencyKey || null },
      }) || {}
      if (error) logger.error('settlement.email.failure_not_recorded', { template: message.templateKey, message: error.message })
    } catch (logErr) {
      logger.error('settlement.email.failure_not_recorded', { template: message.templateKey, message: logErr?.message })
    }
  }

  const effects = {
    async wallet_topup({ intent }) {
      const user = await emailOf(intent.customer_id)
      if (!user?.email) return
      await safeSend({
        templateKey: 'payment_success',
        toEmail: user.email,
        payload: {
          fullName: user.user_metadata?.full_name || 'there',
          // What the card was charged (price + processing fee); the fee is named so the receipt adds up.
          amount: (intent.expected_amount / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
          reference: intent.reference,
          purpose: Number(intent.metadata?.fee_kobo) > 0
            ? `CareCoin deposit (includes ${(Number(intent.metadata.fee_kobo) / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' })} processing fee)`
            : 'CareCoin deposit',
        },
        subject: 'CareFind: payment received',
        idempotencyKey: `payment-success:${intent.reference}`,
      })
    },

    async creator_subscription({ intent }) {
      const user = await emailOf(intent.customer_id)
      if (!user?.email) return
      const { data: creator } = await supabase.from('profiles').select('display_name, full_name').eq('id', intent.entity_id).maybeSingle()
      const { data: subscriber } = await supabase.from('profiles').select('full_name').eq('id', intent.customer_id).maybeSingle()
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      await safeSend({
        templateKey: 'subscription_created',
        toEmail: user.email,
        payload: {
          fullName: subscriber?.full_name || 'There',
          plan: `${Number(intent.metadata?.coins)} CareCoins`,
          businessName: creator?.display_name || creator?.full_name || 'Creator',
          expiryDate: expiresAt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        },
        subject: `You are subscribed: ${creator?.display_name || 'your subscription'} is active`,
        idempotencyKey: `subscription-started:${intent.reference}`,
      })
    },

    async consultation({ intent }) {
      const user = await emailOf(intent.customer_id)
      if (!user?.email) return
      await safeSend({
        templateKey: 'consultation_confirmed',
        toEmail: user.email,
        payload: { fullName: user.user_metadata?.full_name || 'there', service: 'Consultation' },
        subject: 'Your CareFind consultation is confirmed',
        idempotencyKey: `consultation-confirmed:${intent.reference}`,
      })
    },

    // A CareFind booking and a CareHub appointment: tell the business, confirm to the client.
    async booking({ intent }) {
      const { data: appt } = await supabase
        .from('appointments')
        .select('id, business_id, client_name, date, time, fee_amount, client_email, client_id, service, source')
        .eq('id', intent.entity_id)
        .maybeSingle()
      if (!appt) return

      await supabase.from('staff_notifications').insert({
        business_id: appt.business_id,
        staff_id: null,
        is_owner: true,
        kind: 'booking_paid',
        title: `Payment received from ${appt.client_name}`,
        body: `${appt.date} at ${appt.time}. Fee: ₦${(appt.fee_amount / 100).toLocaleString()}`,
        link: '/dashboard/appointments',
        read_at: null,
      })

      let clientEmail = appt.client_email
      if (!clientEmail && appt.client_id) {
        const { data: client } = await supabase.from('clients').select('email').eq('id', appt.client_id).maybeSingle()
        clientEmail = client?.email || null
      }
      if (!clientEmail || !clientEmail.includes('@')) return

      const { data: business } = await supabase.from('businesses').select('name').eq('id', appt.business_id).maybeSingle()
      const isCareHub = appt.source === 'carehub'
      await safeSend({
        templateKey: isCareHub ? 'appointment_confirmed' : 'booking_confirmed',
        toEmail: clientEmail,
        payload: {
          fullName: appt.client_name,
          businessName: business?.name || '',
          service: appt.service || 'Consultation',
          date: appt.date,
          time: appt.time,
          ...(isCareHub ? { staffName: '' } : {}),
        },
        subject: isCareHub ? 'Your appointment is confirmed' : 'Your booking is confirmed',
        sourceId: appt.id,
        idempotencyKey: `${isCareHub ? 'appointment-confirmed' : 'booking-confirmed'}:${appt.id}`,
      })
    },

    // A CareHub business wallet top-up (the carehub verify-wallet-topup handler settles it): tell the owner the
    // money landed, with the balance as it now stands. A wallet row that cannot be read only costs the balance line.
    async business_wallet_topup({ intent }) {
      const { data: biz } = await supabase.from('businesses').select('name, owner_name, owner_email, email').eq('id', intent.business_id).maybeSingle()
      const ownerEmail = biz?.owner_email || biz?.email
      if (!biz || !ownerEmail) return
      let newBalance = ''
      try {
        // Since carehub_20270465 top-ups are kept apart from earnings (spendable_balance), once the switch-over has been run.
        const { data: cutover } = await supabase.from('financial_config').select('value').eq('key', 'business_wallet_cutover_epoch').maybeSingle()
        const column = Number(cutover?.value) > 0 ? 'spendable_balance' : 'available_balance'
        const { data: wallet } = await supabase.from('business_wallets').select(column).eq('business_id', intent.business_id).maybeSingle()
        if (wallet?.[column] != null) newBalance = (wallet[column] / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' })
      } catch {
        // best-effort: the confirmation still goes out without the balance line
      }
      await safeSend({
        templateKey: 'business_wallet_topup',
        toEmail: ownerEmail,
        payload: {
          fullName: biz.owner_name || 'Business Owner',
          businessName: biz.name || '',
          // The amount CREDITED to the wallet (the card was charged this plus the processing fee).
          amount: ((Number(intent.metadata?.base_amount_kobo) || intent.expected_amount || 0) / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
          reference: intent.reference,
          newBalance,
        },
        subject: 'CareHub: wallet topped up',
        idempotencyKey: `wallet-topped-up:${intent.reference}`,
      })
    },

    async plan_renewal({ intent }) {
      const { data: biz } = await supabase
        .from('businesses')
        .select('name, plan, plan_expires_at, owner_name, owner_email, email')
        .eq('id', intent.business_id)
        .maybeSingle()
      const ownerEmail = biz?.owner_email || biz?.email
      if (!biz || !ownerEmail) return
      await safeSend({
        templateKey: 'subscription_created',
        toEmail: ownerEmail,
        payload: {
          fullName: biz.owner_name || 'Business Owner',
          plan: biz.plan || 'Standard',
          businessName: biz.name,
          expiryDate: biz.plan_expires_at ? new Date(biz.plan_expires_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '',
        },
        subject: 'Your CareHub subscription is active',
        idempotencyKey: `subscription-started:${intent.reference}`,
      })
    },

    // A paid shop order: tell the vendor, record the purchase pattern, confirm to the customer. Every step is best-effort
    // and independent: one failing never blocks the others (and nothing here can fail the settlement).
    async shop_order({ order_id, order_ref, vendor_business_id, total_kobo }) {
      const step = async (name, fn) => {
        try { await fn() } catch (err) { logger.error('settlement.effects.step_failed', { purpose: 'shop_order', step: name, message: err.message }) }
      }
      await step('vendor_notice', async () => {
        await supabase.from('staff_notifications').insert({
          business_id: vendor_business_id,
          staff_id: null,
          is_owner: true,
          kind: 'shop_order_paid',
          title: `Shop order paid: ${order_ref}`,
          body: `Order ${order_ref} - ${'\u20a6'}${(total_kobo / 100).toLocaleString()} via Paystack`,
          link: `/dashboard/ecommerce/orders/${order_id}`,
          read_at: null,
        })
      })
      await step('purchase_pattern', async () => { await supabase.rpc('track_purchase_pattern', { p_order_id: order_id }) })
      await step('customer_email', async () => {
        const { data: order } = await supabase
          .from('shop_orders')
          .select('id, order_ref, total_kobo, delivery_address, delivery_email, customer_name, source_channel, vendor_business_id')
          .eq('id', order_id)
          .maybeSingle()
        const email = order?.delivery_email
        if (!order || !email || !email.includes('@')) return
        const { data: items } = await supabase.from('shop_order_items').select('product_name, quantity, unit_price_kobo').eq('order_id', order_id)
        // A business website order is the business's sale (its name, not CareFind's); a guest's has no CareFind order page, so the
        // email links to their order page on the website (carehub_20270415).
        let businessName = 'CareFind'
        let orderPath
        if (order.source_channel === 'business_website') {
          const { data: biz } = await supabase.from('businesses').select('name').eq('id', order.vendor_business_id).maybeSingle()
          if (biz?.name) businessName = biz.name
          const { data: guest } = await supabase.from('shop_order_guest_access').select('reference, website_id').eq('order_id', order_id).maybeSingle()
          if (guest?.reference && guest.website_id) {
            const { data: site } = await supabase.from('business_websites').select('slug').eq('id', guest.website_id).maybeSingle()
            if (site?.slug) orderPath = `/site/${site.slug}/order-success/${guest.reference}`
          }
        }
        await safeSend({
          templateKey: 'order_confirmation',
          toEmail: email,
          payload: {
            fullName: order.customer_name || 'Valued Customer',
            orderId: order.id,
            orderRef: order.order_ref,
            items: (items || []).map((it) => ({ name: it.product_name, quantity: it.quantity, price: Math.round((it.unit_price_kobo || 0) / 100) })),
            totalNaira: Math.round((order.total_kobo || 0) / 100),
            businessName,
            deliveryAddress: order.delivery_address || '',
            ...(orderPath ? { orderPath } : {}),
          },
          subject: `Order confirmed: ${order.order_ref}`,
          idempotencyKey: `order-confirmation:${order.id}`,
        })
      })
    },
  }
  effects.appointment = effects.booking

  // A payment the provider DECLINED (verify status 'failed'; an abandoned checkout is not announced): one "your payment did not go
  // through" email, only for the call that closed the intent (it was still created/pending when read), keyed by the reference so
  // the redirect, the sweep and a retry cannot send it twice.
  const PURPOSE_LABELS = {
    wallet_topup: 'CareCoin deposit', creator_subscription: 'Creator subscription', consultation: 'Consultation', booking: 'Appointment booking',
    appointment: 'Appointment fee', shop_order: 'Order', plan_renewal: 'Plan renewal', business_wallet_topup: 'Wallet deposit',
  }
  async function paymentFailed(result) {
    const intent = result?.intent
    if (result?.providerStatus !== 'failed' || !intent || !['created', 'pending'].includes(intent.status)) return
    const purpose = PURPOSE_LABELS[intent.purpose]
    if (!purpose) return
    let toEmail = null
    let fullName = 'there'
    let app = intent.application === 'carehub' ? 'carehub' : 'carefind'
    if (intent.customer_id) {
      const user = await emailOf(intent.customer_id)
      toEmail = user?.email || null
      fullName = user?.user_metadata?.full_name || 'there'
    } else if (intent.purpose === 'shop_order' && intent.entity_id) {
      // A business website's guest order (no CareFind account): the buyer is the email on the order. Never the seller,
      // whose business_id is also on the intent but who did not make the payment.
      const { data: order } = await supabase.from('shop_orders').select('delivery_email, customer_name').eq('id', intent.entity_id).maybeSingle()
      toEmail = order?.delivery_email && order.delivery_email.includes('@') ? order.delivery_email : null
      fullName = order?.customer_name || 'there'
    } else if (intent.business_id) {
      const { data: biz } = await supabase.from('businesses').select('name, owner_name, owner_email, email').eq('id', intent.business_id).maybeSingle()
      toEmail = biz?.owner_email || biz?.email || null
      fullName = biz?.owner_name || biz?.name || 'there'
      app = 'carehub'
    } else if (intent.entity_type === 'appointment' && intent.entity_id) {
      const { data: appt } = await supabase.from('appointments').select('client_email, client_name').eq('id', intent.entity_id).maybeSingle()
      toEmail = appt?.client_email || null
      fullName = appt?.client_name || 'there'
    }
    if (!toEmail) return
    await safeSend({
      templateKey: 'payment_failed',
      toEmail,
      app,
      payload: {
        fullName,
        amount: (intent.expected_amount / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
        reference: intent.reference,
        purpose,
      },
      subject: `${app === 'carehub' ? 'CareHub' : 'CareFind'}: your payment did not go through`,
      sourceId: intent.id,
      idempotencyKey: `payment-failed:${intent.reference}`,
    })
  }

  return async function runSettlementEffects(result) {
    if (result?.outcome === 'not_paid') {
      try {
        await paymentFailed(result)
      } catch (err) {
        logger.error('settlement.effects.failed', { purpose: result.purpose, message: err.message })
      }
      return
    }
    if (result?.outcome !== 'settled') return
    const run = effects[result.purpose]
    if (!run) return
    try {
      await run(result)
    } catch (err) {
      logger.error('settlement.effects.failed', { purpose: result.purpose, message: err.message })
    }
  }
}
