// Which items of a sale can come back to stock on a refund, and the refund the
// returned items suggest. Pure: SaleDetailModal renders it, refund_sale
// (carehub_20270301_refund_returns_stock) enforces the same rules on the server.
//
// Rules mirrored from the server:
//   * returns are counted per PRODUCT (two lines of one product are one item);
//   * only lines whose id is a product uuid move stock (sale_stock_lines);
//   * services have no stock;
//   * a product can come back at most (sold on this sale - already returned).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const round2 = (n) => Math.round(n * 100) / 100
const isService = (line) => (line?.cat || line?.category) === 'Services'
const lineProductId = (line) => String(line?.id ?? line?.product_id ?? '')

// stock_movements rows of earlier refunds → { [productId]: units returned }.
export function returnedByProduct(rows) {
  const out = {}
  for (const r of rows || []) {
    if (!r?.product_id) continue
    out[r.product_id] = (out[r.product_id] || 0) + (Number(r.quantity) || 0)
  }
  return out
}

// The returnable items of a sale, one per product, in the order first sold:
// { productId, name, sold, returned, remaining, unitPrice }. unitPrice is what
// one unit was charged (line prices weighted by quantity), before discount.
export function returnableItems(items, returned = {}) {
  const byId = new Map()
  for (const line of items || []) {
    const id = lineProductId(line)
    const qty = Number(line?.qty)
    if (!UUID.test(id) || isService(line) || !Number.isInteger(qty) || qty <= 0) continue
    const cur = byId.get(id) || { productId: id, name: line.name || 'Item', sold: 0, value: 0 }
    cur.sold += qty
    cur.value += (Number(line.price) || 0) * qty
    byId.set(id, cur)
  }
  return [...byId.values()].map(({ value, ...it }) => {
    const back = Math.max(0, Number(returned[it.productId]) || 0)
    return { ...it, returned: back, remaining: Math.max(0, it.sold - back), unitPrice: it.sold ? round2(value / it.sold) : 0 }
  })
}

// A typed quantity as a whole number between 0 and what can still come back.
export function clampQty(value, remaining) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(n, Math.max(0, remaining))
}

// The refund the picked items are worth: unit price × quantity, less the sale's
// discount in proportion, never above what can still be refunded.
export function suggestedRefund(returnable, picks, sale, refundable) {
  const subtotal = Number(sale?.subtotal) || 0
  const total = Number(sale?.total) || 0
  const factor = subtotal > 0 ? Math.min(1, Math.max(0, total / subtotal)) : 1
  const value = returnable.reduce((s, it) => s + it.unitPrice * (picks[it.productId] || 0), 0) * factor
  return round2(Math.max(0, Math.min(value, Number(refundable) || 0)))
}

// The p_returns payload: [{ product_id, qty }] for every picked item.
export function returnsPayload(picks) {
  return Object.entries(picks || {})
    .filter(([id, q]) => UUID.test(id) && Number.isInteger(q) && q > 0)
    .map(([product_id, qty]) => ({ product_id, qty }))
}

// One-line summary for a toast or the change history: "2 × Amoxil, 1 × Panadol".
export function describeReturned(returned) {
  return (returned || []).filter((r) => Number(r?.qty) > 0).map((r) => `${r.qty} × ${r.name || 'item'}`).join(', ')
}
