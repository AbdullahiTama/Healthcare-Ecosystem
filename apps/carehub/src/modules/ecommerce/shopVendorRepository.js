import { sbFetch, sbFetchWithCount } from '../../services/supabase'
import { pagedQuery } from '../../lib/pagedQuery'
import { isOrderChannel } from './services/orderChannels'

// Columns of one row of the orders inbox (the drawer reads the whole order with getOrder).
const INBOX_SELECT = '*,shop_order_items(product_id,product_name,quantity,line_total_kobo)'
// What the Commerce overview needs to add up sales: amounts, statuses, channel, customer, and the lines for best sellers.
const PERIOD_SELECT = 'id,order_ref,status,payment_status,source_channel,customer_id,customer_name,delivery_email,subtotal_kobo,commission_kobo,total_kobo,created_at,updated_at,shop_order_items(product_id,product_name,quantity,line_total_kobo)'
const PAYMENT_FILTERS = ['pending', 'paid', 'failed', 'refunded']
const MAX_PAGE_SIZE = 100

// A search term safe to put inside a PostgREST or=() filter: no list separators, quotes, wildcards or escapes.
export function inboxSearchTerm(search) {
  return String(search || '').replace(/[,()*"\\%:._]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
}

// The PostgREST query for one page of the orders inbox. Every filter runs in the database, under RLS (a vendor reads
// only its own orders); the business id is also in the query so the count is this business's.
export function inboxQuery(businessId, { status, paymentStatus, channel, from, to, search, page = 1, pageSize = 25 } = {}) {
  const size = Math.min(Math.max(Number(pageSize) || 25, 1), MAX_PAGE_SIZE)
  const offset = (Math.max(Number(page) || 1, 1) - 1) * size
  let q = `shop_orders?vendor_business_id=eq.${encodeURIComponent(businessId)}&order=created_at.desc,id.desc&select=${INBOX_SELECT}`
  const statuses = (Array.isArray(status) ? status : status ? [status] : []).filter((s) => /^[a-z_]+$/.test(s))
  if (statuses.length === 1) q += `&status=eq.${statuses[0]}`
  else if (statuses.length > 1) q += `&status=in.(${statuses.join(',')})`
  if (paymentStatus && PAYMENT_FILTERS.includes(paymentStatus)) q += `&payment_status=eq.${paymentStatus}`
  if (channel && isOrderChannel(channel)) q += `&source_channel=eq.${channel}`
  if (from) q += `&created_at=gte.${encodeURIComponent(new Date(from).toISOString())}`
  if (to) q += `&created_at=lt.${encodeURIComponent(new Date(to).toISOString())}`
  const term = inboxSearchTerm(search)
  if (term) {
    const t = encodeURIComponent(`*${term}*`)
    q += `&or=(order_ref.ilike.${t},customer_name.ilike.${t},payment_reference.ilike.${t},delivery_phone.ilike.${t})`
  }
  return `${q}&limit=${size}&offset=${offset}`
}

export function createShopVendorRepository({ request = sbFetch, requestWithCount = sbFetchWithCount } = {}) {
  return {
    // One page of the orders inbox, filtered in the database: { rows, total }.
    async listOrdersPage(businessId, filters = {}) {
      const { data, total } = await requestWithCount(inboxQuery(businessId, filters))
      return { rows: data || [], total: total ?? (data || []).length }
    },
    // Every order placed in [from, to), for the overview's figures (read under RLS, paged past the 1000-row cap).
    async listOrdersForPeriod(businessId, { from, to } = {}) {
      let q = `shop_orders?vendor_business_id=eq.${encodeURIComponent(businessId)}&order=created_at.asc,id.asc&select=${PERIOD_SELECT}`
      if (from) q += `&created_at=gte.${encodeURIComponent(new Date(from).toISOString())}`
      if (to) q += `&created_at=lt.${encodeURIComponent(new Date(to).toISOString())}`
      return pagedQuery(request, q)
    },
    // Return requests for one order. The table's policy lets only the business owner read them; anyone else gets none.
    async listReturns(orderId) {
      return request(`shop_order_returns?order_id=eq.${encodeURIComponent(orderId)}&order=requested_at.desc&select=id,order_id,status,reason,description,refund_amount_kobo,requested_at,resolved_at,resolution_notes`).catch(() => [])
    },
    // Cancel through cancel_shop_order: a paid order becomes a refund request (the refund engine pays it back);
    // the shop_orders permission trigger refuses a team member without "Manage online orders".
    async cancelOrder(orderId, reason) {
      return request('rpc/cancel_shop_order', { method: 'POST', body: JSON.stringify({ p_order_id: orderId, p_reason: reason || null }) })
    },
    // Approve or reject a customer's return (process_shop_return; the database allows only the business owner).
    async processReturn(returnId, action, notes) {
      return request('rpc/process_shop_return', { method: 'POST', body: JSON.stringify({ p_return_id: returnId, p_action: action, p_notes: notes || null }) })
    },
    async getOrder(orderId) {
      const [o, items, history, msgs] = await Promise.all([
        request(`shop_orders?id=eq.${orderId}&select=*`).then(r=>r[0]||null),
        request(`shop_order_items?order_id=eq.${orderId}&select=*`).catch(()=>[]),
        request(`shop_order_status_history?order_id=eq.${orderId}&order=created_at.asc&select=*`).catch(()=>[]),
        request(`shop_order_messages?order_id=eq.${orderId}&order=created_at.asc&select=*`).catch(()=>[]),
      ])
      if (!o) return null
      return { ...o, items: items||[], history: history||[], messages: msgs||[] }
    },
    async updateStatus(orderId, toStatus, note) {
      // Use RPC via sbFetch
      return request('rpc/update_shop_order_status', {
        method: 'POST',
        body: JSON.stringify({ p_order_id: orderId, p_to_status: toStatus, p_changed_by: null, p_note: note || null })
      })
    },
    // Out-of-zone home delivery: the quote sets the delivery fee and the order total, then the customer can pay
    async quoteDelivery(orderId, deliveryKobo) {
      return request('rpc/quote_shop_order_delivery', {
        method: 'POST',
        body: JSON.stringify({ p_order_id: orderId, p_delivery_kobo: deliveryKobo })
      })
    },
    async sendMessage(orderId, message) {
      return request('rpc/shop_add_message', {
        method: 'POST',
        body: JSON.stringify({ p_order_id: orderId, p_message: message })
      })
    }
  }
}
export const shopVendorRepository = createShopVendorRepository()
