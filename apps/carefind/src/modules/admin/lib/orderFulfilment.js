// Which status an admin may move a shop order to. Shared by the server (api/_handlers/admin-auth.js
// admin_update_shop_order_status) and the order drawer, so the screen offers exactly the moves the server accepts.
//
// An admin moves a PAID order forward through fulfilment — the same moves update_shop_order_status allows a vendor.
// Payment, refund, cancellation and dispute states represent money and are set by those flows, not relabelled here.
// Pickup and ready-for-pickup share a step: an order goes to one or the other.
export const FULFILMENT_RANK = { paid: 1, accepted: 2, processing: 3, packed: 4, at_pickup_station: 5, ready_for_pickup: 5, in_transit: 6, delivered: 7 }

export const FULFILMENT_LABELS = {
  accepted: 'Accepted', processing: 'Processing', packed: 'Packed', at_pickup_station: 'At pickup station',
  ready_for_pickup: 'Ready for pickup', in_transit: 'In transit', delivered: 'Delivered',
}

export function canAdvanceOrder({ status, payment_status: paymentStatus } = {}, to) {
  const from = FULFILMENT_RANK[status]
  const target = FULFILMENT_RANK[to]
  return paymentStatus === 'paid' && Boolean(from) && Boolean(target) && to !== 'paid' && target > from
}

export function nextFulfilmentSteps(order) {
  return Object.keys(FULFILMENT_LABELS).filter((to) => canAdvanceOrder(order, to))
}
