// One place that names every commerce status a merchant sees, so the same word never means two things. Each kind has
// its own labels (and, in CommerceBadge, its own icon and spoken prefix):
//   listing     ecommerce_products.status as the Online Store shows it (mergeInventoryStatus)
//   stock       the inventory product's stock against its reorder level
//   payment     shop_orders.payment_status: was the customer's money confirmed by the settlement engine
//   fulfilment  shop_orders.status read as the stage of preparing and handing over the order
//   order       the order as a whole: awaiting payment, open, completed, cancelled, returned
//   refund      refunds.status
//   intent      payment_intents.status (one payment attempt as the settlement engine saw it)
//   attempt     shop_payments.status (the mirrored attempt)
//   credit      shop_vendor_credits.status (the merchant's share of a paid order)
//   return      shop_order_returns.status
//   payout      business_withdrawal_requests.status
// Payment and fulfilment are deliberately separate: an order can be paid and not yet accepted, or delivered and then
// refunded. Nothing here changes a status; every change goes through the database functions.

import { isLowStock, isService } from '../../../lib/reorderLevel'

export const PAYMENT_STATUSES = {
  pending: { label: 'Awaiting payment', tone: 'amber' },
  paid: { label: 'Paid', tone: 'green' },
  failed: { label: 'Payment failed', tone: 'red' },
  refunded: { label: 'Refunded', tone: 'gray' },
}

export const FULFILMENT_STAGES = {
  pending_payment: { label: 'Not started', tone: 'gray' },
  delivery_quote_pending: { label: 'Quote delivery', tone: 'amber' },
  paid: { label: 'To accept', tone: 'blue' },
  accepted: { label: 'Accepted', tone: 'teal' },
  processing: { label: 'Preparing', tone: 'teal' },
  packed: { label: 'Packed', tone: 'teal' },
  ready_for_pickup: { label: 'Ready', tone: 'teal' },
  at_pickup_station: { label: 'At pickup station', tone: 'teal' },
  in_transit: { label: 'In transit', tone: 'blue' },
  delivered: { label: 'Delivered', tone: 'green' },
  cancelled: { label: 'Stopped', tone: 'gray' },
  refund_requested: { label: 'Return requested', tone: 'amber' },
  refunded: { label: 'Returned', tone: 'gray' },
  disputed: { label: 'Disputed', tone: 'red' },
}

export const ORDER_STATES = {
  awaiting_payment: { label: 'Awaiting payment', tone: 'amber' },
  open: { label: 'Open', tone: 'blue' },
  completed: { label: 'Completed', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'red' },
  returned: { label: 'Returned', tone: 'gray' },
  disputed: { label: 'Disputed', tone: 'red' },
}

// The order as a whole, from its lifecycle status.
export function orderState(order) {
  const s = order?.status
  if (s === 'pending_payment' || s === 'delivery_quote_pending') return 'awaiting_payment'
  if (s === 'delivered') return 'completed'
  if (s === 'cancelled') return 'cancelled'
  if (s === 'refunded' || s === 'refund_requested') return 'returned'
  if (s === 'disputed') return 'disputed'
  return 'open'
}

// A pickup order that is delivered was collected by the customer.
export function fulfilmentLabel(order) {
  if (order?.status === 'delivered' && order?.delivery_preference === 'pickup') return 'Collected'
  if (order?.status === 'ready_for_pickup') return order?.delivery_preference === 'pickup' ? 'Ready for pickup' : 'Ready to dispatch'
  return FULFILMENT_STAGES[order?.status]?.label || order?.status || 'Not set'
}

export const LISTING_STATUSES = {
  Active: { label: 'Active', tone: 'green' },
  Paused: { label: 'Paused', tone: 'amber' },
  'Not Activated': { label: 'Not activated', tone: 'gray' },
  Incomplete: { label: 'Incomplete', tone: 'red' },
  'Out of Stock': { label: 'Out of stock', tone: 'gray' },
  Restricted: { label: 'Restricted', tone: 'red' },
}

export const REFUND_STATUSES = {
  requested: { label: 'Refund requested', tone: 'amber' },
  processing: { label: 'Refund processing', tone: 'blue' },
  completed: { label: 'Refunded', tone: 'gray' },
  failed: { label: 'Refund failed', tone: 'red' },
}

export const INTENT_STATUSES = {
  created: { label: 'Started', tone: 'gray' },
  pending: { label: 'With Paystack', tone: 'amber' },
  verified: { label: 'Verified', tone: 'blue' },
  settled: { label: 'Settled', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  expired: { label: 'Expired', tone: 'gray' },
  needs_refund: { label: 'Paid late, refund due', tone: 'red' },
  refunded: { label: 'Refunded', tone: 'gray' },
}

export const ATTEMPT_STATUSES = {
  pending: { label: 'Pending', tone: 'amber' },
  success: { label: 'Successful', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  refunded: { label: 'Refunded', tone: 'gray' },
}

export const CREDIT_STATUSES = {
  held: { label: 'Held until delivery', tone: 'amber' },
  released: { label: 'In your wallet', tone: 'green' },
  reversed: { label: 'Reversed', tone: 'red' },
}

export const RETURN_STATUSES = {
  requested: { label: 'Return requested', tone: 'amber' },
  approved: { label: 'Return approved', tone: 'teal' },
  rejected: { label: 'Return rejected', tone: 'red' },
  completed: { label: 'Return completed', tone: 'gray' },
  cancelled: { label: 'Return withdrawn', tone: 'gray' },
}

export const PAYOUT_STATUSES = {
  reserved: { label: 'Requested', tone: 'amber' },
  pending: { label: 'Requested', tone: 'amber' },
  processing: { label: 'Processing', tone: 'blue' },
  completed: { label: 'Paid out', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  reversed: { label: 'Reversed', tone: 'red' },
  refunded: { label: 'Returned to wallet', tone: 'gray' },
}

// Why a refund was started (refunds.cause).
export const REFUND_CAUSES = {
  order_cancelled: 'Order cancelled after payment',
  shop_return: 'Return approved',
  needs_refund_intent: 'Payment that could not be applied',
  admin_refund: 'Refund by CareHub support',
}

// Why a payment that arrived could not be applied to its order (payment_intents.metadata.refund_reason, set by the
// settlement engine). The money is refunded to the customer; it never becomes a sale.
export const LATE_PAYMENT_REASONS = {
  order_not_payable: 'the order was no longer waiting for payment (cancelled or expired)',
  already_paid: 'the order had already been paid',
  amount_changed: 'the amount paid did not match the order total',
  customer_mismatch: 'it was paid from a different customer account',
  business_mismatch: 'it was made out to a different business',
}

// What each reconciliation finding means for the merchant, and what happens next. Platform findings keep their own
// detail text; an unknown kind shows its detail as it is.
export const RECONCILIATION_KINDS = {
  multiple_successful_attempts: { title: 'Paid more than once', next: 'CareHub support reviews duplicate payments and refunds the extra one.' },
  payment_awaiting_confirmation: { title: 'Payment not confirmed yet', next: 'Paystack and CareHub confirm it automatically, usually within minutes. Do not prepare the order until it shows Paid.' },
  late_payment_refund_due: { title: 'Payment refunded instead of applied', next: 'The customer is refunded automatically; it does not count as a sale.' },
  refund_failed: { title: 'Refund failed', next: 'CareHub support retries failed refunds. Contact support if the customer asks.' },
  refund_waiting: { title: 'Refund taking longer than usual', next: 'The refund is with Paystack. Contact support if it does not complete.' },
  refund_shortfall: { title: 'Refund not fully covered by your balance', next: 'The difference is recovered from your future earnings.' },
  return_awaiting_decision: { title: 'Return waiting for a decision', next: 'The business owner approves or rejects it from the order.' },
  shop_order_settled_but_unpaid: { title: 'Payment settled but order not marked paid', next: 'CareHub support is alerted and corrects the order.' },
  paid_order_without_credit: { title: 'Your share of a paid order is missing', next: 'CareHub support is alerted and credits it.' },
  legacy_paid_order_without_credit: { title: 'Older paid order without a recorded share', next: 'CareHub support reviews older orders.' },
  credit_amount_mismatch: { title: 'Your share does not match the order', next: 'CareHub support is alerted.' },
  release_shortfall: { title: 'Release smaller than your share', next: 'CareHub support is alerted.' },
  approved_return_without_refund: { title: 'Approved return without a refund', next: 'CareHub support is alerted and starts the refund.' },
}

// Stock against the reorder level, by the inventory's own rule (lib/reorderLevel.js).
export function stockState(product) {
  const stock = Number(product?.stock ?? 0)
  if (isService(product)) return { key: 'service', label: 'Service', tone: 'gray' }
  if (stock <= 0) return { key: 'out', label: 'Out of stock', tone: 'red' }
  if (isLowStock(product)) return { key: 'low', label: `Low · ${stock}`, tone: 'amber' }
  return { key: 'in', label: `In stock · ${stock}`, tone: 'green' }
}

const REGISTRY = {
  payment: PAYMENT_STATUSES, fulfilment: FULFILMENT_STAGES, order: ORDER_STATES, listing: LISTING_STATUSES, refund: REFUND_STATUSES,
  intent: INTENT_STATUSES, attempt: ATTEMPT_STATUSES, credit: CREDIT_STATUSES, return: RETURN_STATUSES, payout: PAYOUT_STATUSES,
}

export const KIND_PREFIX = {
  payment: 'Payment', fulfilment: 'Fulfilment', order: 'Order', listing: 'Listing', refund: 'Refund', intent: 'Payment attempt',
  attempt: 'Payment attempt', credit: 'Your share', return: 'Return', payout: 'Payout', stock: 'Stock', channel: 'Channel', severity: 'Importance',
}

// { label, tone } for a value of a kind; an unknown value shows as itself, grey, never as a guess.
export function statusInfo(kind, value) {
  const hit = REGISTRY[kind]?.[value]
  if (hit) return hit
  return { label: value == null || value === '' ? 'Not set' : String(value).replace(/_/g, ' '), tone: 'gray' }
}

export const formatNaira = (kobo) => (kobo == null || !Number.isFinite(Number(kobo)) ? 'Not set' : `₦${(Number(kobo) / 100).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`)
