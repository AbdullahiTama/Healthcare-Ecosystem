// The Commerce overview's figures, worked out from the business's own orders (shop_orders, read under RLS) and its
// listings. Nothing is estimated or filled in: a figure with no orders behind it is 0, and every figure says what it
// counts. Money is kobo throughout, as stored.
//
// What counts as what:
//   confirmed sale   payment_status 'paid' (set only by the settlement engine) and the order not cancelled or returned
//   awaiting payment payment_status 'pending' on an order still waiting for the customer (or for a delivery quote)
//   being refunded   a paid order that was cancelled, or has a return requested (the refund engine pays it back)
//   refunded         payment_status 'refunded'
//   to fulfil        paid and not yet delivered
// The platform's own payment figures (collected, settled, payouts) are the Payments section's, from the database.
import { addDays } from '../../../lib/datePeriods'
import { orderChannel, ORDER_CHANNELS } from './orderChannels'
import { stockState } from './commerceStatus'

const OPEN_STAGES = ['paid', 'accepted', 'processing', 'packed', 'ready_for_pickup', 'at_pickup_station', 'in_transit']
const NOT_A_SALE = ['cancelled', 'refund_requested', 'refunded']

export const isConfirmedSale = (o) => o?.payment_status === 'paid' && !NOT_A_SALE.includes(o?.status)
export const isAwaitingPayment = (o) => o?.payment_status === 'pending' && ['pending_payment', 'delivery_quote_pending'].includes(o?.status)
export const isBeingRefunded = (o) => o?.payment_status === 'paid' && ['cancelled', 'refund_requested'].includes(o?.status)
export const isToFulfil = (o) => o?.payment_status === 'paid' && OPEN_STAGES.includes(o?.status)

const sum = (rows, key) => rows.reduce((t, r) => t + (Number(r?.[key]) || 0), 0)

// The local-time instants a period's inclusive days cover: [from, to). A null end is open.
export function periodRange({ from, to } = {}) {
  return {
    from: from ? new Date(`${from}T00:00:00`) : null,
    to: to ? new Date(`${addDays(to, 1)}T00:00:00`) : null,
  }
}

export function salesSummary(orders = []) {
  const sales = orders.filter(isConfirmedSale)
  const confirmedKobo = sum(sales, 'total_kobo')
  const refunding = orders.filter(isBeingRefunded)
  const refunded = orders.filter((o) => o?.payment_status === 'refunded')
  return {
    placed: orders.length,
    confirmedCount: sales.length,
    confirmedKobo,
    goodsKobo: sum(sales, 'subtotal_kobo'),
    commissionKobo: sum(sales, 'commission_kobo'),
    averageKobo: sales.length ? Math.round(confirmedKobo / sales.length) : null,
    awaitingCount: orders.filter(isAwaitingPayment).length,
    failedCount: orders.filter((o) => o?.payment_status === 'failed').length,
    toFulfilCount: orders.filter(isToFulfil).length,
    refundingCount: refunding.length,
    refundingKobo: sum(refunding, 'total_kobo'),
    refundedCount: refunded.length,
    refundedKobo: sum(refunded, 'total_kobo'),
    // an account is one customer; a website guest (no account, carehub_20270415) is one customer per email
    customers: new Set(orders.map(customerKey).filter(Boolean)).size,
  }
}

function customerKey(o) {
  if (o?.customer_id) return o.customer_id
  const email = String(o?.delivery_email || '').trim().toLowerCase()
  return email ? `guest:${email}` : null
}

const nextMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

const localDay = (iso) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Confirmed sales per day (per month past 92 days), every bucket present, empty ones 0, in order.
export function salesTrend(orders = [], { from, to } = {}) {
  const sales = orders.filter(isConfirmedSale)
  const days = sales.map((o) => localDay(o.created_at)).sort()
  const start = from || days[0]
  const end = to || days[days.length - 1]
  if (!start || !end) return { unit: 'day', points: [] }
  const spanDays = Math.round((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 864e5) + 1
  const unit = spanDays > 92 ? 'month' : 'day'
  const keyOf = (day) => (unit === 'month' ? day.slice(0, 7) : day)
  const buckets = new Map()
  if (unit === 'day') for (let d = start; d <= end; d = addDays(d, 1)) buckets.set(d, 0)
  else for (let m = start.slice(0, 7); m <= end.slice(0, 7); m = nextMonth(m)) buckets.set(m, 0)
  for (const o of sales) {
    const k = keyOf(localDay(o.created_at))
    if (buckets.has(k)) buckets.set(k, buckets.get(k) + (Number(o.total_kobo) || 0))
  }
  return { unit, points: [...buckets].map(([key, kobo]) => ({ key, kobo })) }
}

// Orders and confirmed sales per storefront (both channels always listed, so a 0 is visible).
export function ordersByChannel(orders = []) {
  return ORDER_CHANNELS.map(({ value, label }) => {
    const mine = orders.filter((o) => orderChannel(o) === value)
    const sales = mine.filter(isConfirmedSale)
    return { channel: value, label, orders: mine.length, confirmedCount: sales.length, confirmedKobo: sum(sales, 'total_kobo') }
  })
}

// Products by revenue on confirmed sales (the price each line was sold at, from the order snapshot).
export function bestSellers(orders = [], limit = 5) {
  const byProduct = new Map()
  for (const o of orders.filter(isConfirmedSale)) {
    for (const line of o.shop_order_items || []) {
      const key = line.product_id || line.product_name
      const prev = byProduct.get(key) || { productId: line.product_id || null, name: line.product_name, quantity: 0, kobo: 0 }
      prev.quantity += Number(line.quantity) || 0
      prev.kobo += Number(line.line_total_kobo) || 0
      byProduct.set(key, prev)
    }
  }
  return [...byProduct.values()].sort((a, b) => b.kobo - a.kobo || b.quantity - a.quantity).slice(0, limit)
}

// The order statuses that wait on the merchant, whatever the overview's period: each is counted across the whole inbox
// (ordersRepo.listOrdersPage with a page of one returns the total), so an old paid order is never missed.
export const ATTENTION_STATUSES = { accept: 'paid', quote: 'delivery_quote_pending', returns: 'refund_requested' }

// What needs the merchant's attention, each with the section that fixes it. `counts` holds the totals for
// ATTENTION_STATUSES; `listings` are mergeInventoryStatus rows.
export function commerceAlerts({ approved, counts = {}, listings = [], canOrders = true, canPublish = true }) {
  const alerts = []
  if (!approved) alerts.push({ key: 'apply', tone: 'warning', title: 'Your online store is not approved yet', meta: 'Apply in Settings to start selling.', section: 'settings' })
  if (canOrders) {
    const toAccept = Number(counts.accept) || 0
    if (toAccept) alerts.push({ key: 'accept', tone: 'warning', title: `${toAccept} paid order${toAccept === 1 ? '' : 's'} to accept`, meta: 'The customer has paid. Accept and prepare the order.', section: 'orders', filter: { status: ATTENTION_STATUSES.accept } })
    const quotes = Number(counts.quote) || 0
    if (quotes) alerts.push({ key: 'quote', tone: 'warning', title: `${quotes} order${quotes === 1 ? '' : 's'} waiting for a delivery quote`, meta: 'The customer cannot pay until you quote delivery.', section: 'orders', filter: { status: ATTENTION_STATUSES.quote } })
    const returns = Number(counts.returns) || 0
    if (returns) alerts.push({ key: 'returns', tone: 'danger', title: `${returns} return${returns === 1 ? '' : 's'} or refund${returns === 1 ? '' : 's'} in progress`, meta: 'Review them in Orders.', section: 'orders', filter: { status: ATTENTION_STATUSES.returns } })
  }
  if (canPublish) {
    const live = listings.filter((r) => r.ecommerce?.status === 'Active' && !r.ecommerce?.is_restricted)
    const out = live.filter((r) => stockState(r.product).key === 'out').length
    if (out) alerts.push({ key: 'out', tone: 'danger', title: `${out} active product${out === 1 ? ' is' : 's are'} out of stock`, meta: 'Customers see them as unavailable until you restock.', section: 'products', filter: { stock: 'out' } })
    const incomplete = listings.filter((r) => r.status === 'Incomplete').length
    if (incomplete) alerts.push({ key: 'incomplete', tone: 'warning', title: `${incomplete} listing${incomplete === 1 ? ' needs' : 's need'} details`, meta: 'A description, a category and a photo are needed before selling.', section: 'products', filter: { status: 'Incomplete' } })
  }
  return alerts
}
