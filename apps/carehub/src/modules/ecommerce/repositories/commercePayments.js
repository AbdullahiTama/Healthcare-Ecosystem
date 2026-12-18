// The Commerce centre's read-only money and activity views (carehub_20270409_commerce_management). Every call is a
// database function that checks the caller may manage this business's online orders (or is a platform admin); the
// tables behind them stay server-only. Nothing here can change a payment, a refund or a payout.
//
// Until the migration is applied the functions do not exist: each call then resolves { available: false } instead of
// throwing, so the screens can say the view is not switched on yet rather than show an error or invented numbers.
import { sbFetch } from '../../../services/supabase'

export const MIGRATION = 'carehub_20270409_commerce_management'

export function isMissingFunction(e) {
  return /PGRST202|Could not find the function|\(404\)/i.test(String(e?.message || ''))
}

export function isNotAllowed(e) {
  return /42501|Not authorized|\(403\)/i.test(String(e?.message || ''))
}

const iso = (d) => (d ? new Date(d).toISOString() : null)

export function createCommercePaymentsRepository({ request = sbFetch } = {}) {
  async function rpc(name, args) {
    try {
      const data = await request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args) })
      return { available: true, data }
    } catch (e) {
      if (isMissingFunction(e)) {
        console.warn(`[commerce] ${name} is not available yet (apply ${MIGRATION})`)
        return { available: false, data: null }
      }
      if (isNotAllowed(e)) throw new Error('Your role cannot see payments for this business. Ask the owner for "Manage online orders".')
      throw e
    }
  }

  return {
    summary(businessId, { from, to } = {}) {
      return rpc('commerce_payment_summary', { p_business_id: businessId, p_from: iso(from), p_to: iso(to) })
    },
    // { available, data: { rows, total } }
    ledger(businessId, { from, to, channel, paymentStatus, search, page = 1, pageSize = 25 } = {}) {
      const size = Math.min(Math.max(Number(pageSize) || 25, 1), 200)
      return rpc('commerce_payment_ledger', {
        p_business_id: businessId, p_from: iso(from), p_to: iso(to), p_channel: channel || null, p_payment_status: paymentStatus || null,
        p_search: search?.trim() || null, p_limit: size, p_offset: (Math.max(Number(page) || 1, 1) - 1) * size,
      })
    },
    orderDetail(orderId) {
      return rpc('commerce_order_payment_detail', { p_order_id: orderId })
    },
    reconciliation(businessId) {
      return rpc('commerce_reconciliation', { p_business_id: businessId })
    },
    // { available, data: { events, next } }; pass `next` back as the cursor for the page after
    activity(businessId, { limit = 50, cursor = null } = {}) {
      return rpc('commerce_activity', { p_business_id: businessId, p_limit: limit, p_before: cursor?.before || null, p_before_key: cursor?.before_key || null })
    },
  }
}

export const commercePaymentsRepository = createCommercePaymentsRepository()
