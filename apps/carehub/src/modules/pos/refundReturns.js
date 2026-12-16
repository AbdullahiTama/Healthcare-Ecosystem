// Which items of a sale can come back to stock on a refund, and the refund the
// returned items suggest. Pure: SaleDetailModal renders it, refund_sale
// (carehub_20270301_refund_returns_stock) enforces the same rules on the server.
//
// Rules mirrored from the server:
//   * returns are counted per PRODUCT (two lines of one product are one item);
//   * only lines whose id is a product uuid move stock (sale_stock_lines);
//   * services have no stock;
//   * a product can come back at most (sold on this sale - already returned), whatever its condition;
//   * (carehub_20270319) each returned item has a condition: saleable goes back to stock, damaged and expired are
//     recorded as written off and never re-enter stock. The condition is sent only when the database records it
//     (conditionsSupported): an older refund_sale would ignore it and restock a damaged item.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const round2 = (n) => Math.round(n * 100) / 100
const isService = (line) => (line?.cat || line?.category) === 'Services'
const lineProductId = (line) => String(line?.id ?? line?.product_id ?? '')

export const RETURN_CONDITIONS = [
  { value: 'saleable', label: 'Saleable', effect: 'back to stock' },
  { value: 'damaged', label: 'Damaged', effect: 'written off, not restocked' },
  { value: 'expired', label: 'Expired', effect: 'written off, not restocked' },
]
const CONDITION_VALUES = new Set(RETURN_CONDITIONS.map((c) => c.value))
export const isRestocked = (condition) => (condition || 'saleable') === 'saleable'

// Earlier refunds' returns → { [productId]: units returned }. Accepts sale_return_lines rows ({ qty }) and, before
// that table exists, stock_movements rows ({ quantity }).
export function returnedByProduct(rows) {
  const out = {}
  for (const r of rows || []) {
    if (!r?.product_id) continue
    out[r.product_id] = (out[r.product_id] || 0) + (Number(r.qty ?? r.quantity) || 0)
  }
  return out
}

// sale_return_lines rows → { [productId]: { saleable, damaged, expired } } for the detail view.
export function returnedByCondition(rows) {
  const out = {}
  for (const r of rows || []) {
    if (!r?.product_id) continue
    const c = CONDITION_VALUES.has(r.condition) ? r.condition : 'saleable'
    const cur = out[r.product_id] || { saleable: 0, damaged: 0, expired: 0 }
    cur[c] += Number(r.qty ?? r.quantity) || 0
    out[r.product_id] = cur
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

// The p_returns payload: [{ product_id, qty }] for every picked item, plus { condition } when the database records
// conditions and the item is not saleable (saleable is the server's default).
export function returnsPayload(picks, conditions = {}, { conditionsSupported = false } = {}) {
  return Object.entries(picks || {})
    .filter(([id, q]) => UUID.test(id) && Number.isInteger(q) && q > 0)
    .map(([product_id, qty]) => {
      const c = conditions?.[product_id]
      return conditionsSupported && CONDITION_VALUES.has(c) && c !== 'saleable' ? { product_id, qty, condition: c } : { product_id, qty }
    })
}

// "Back to stock with this refund: 2 × Amoxil. Written off, not restocked: 1 × Panadol (damaged)".
export function describeReturnPlan(returnable, picks, conditions = {}) {
  const restock = []
  const writeOff = []
  for (const it of returnable || []) {
    const q = picks?.[it.productId] || 0
    if (q <= 0) continue
    const c = conditions?.[it.productId] || 'saleable'
    if (isRestocked(c)) restock.push(`${q} × ${it.name}`)
    else writeOff.push(`${q} × ${it.name} (${c})`)
  }
  return [restock.length ? `Back to stock with this refund: ${restock.join(', ')}` : '',
    writeOff.length ? `Written off, not restocked: ${writeOff.join(', ')}` : ''].filter(Boolean).join('. ')
}

// One-line summary for a toast or the change history: "2 × Amoxil, 1 × Panadol".
// After a refund: { restocked: "2 × Amoxil", writtenOff: "1 × Panadol (damaged)" } (either may be '').
export function splitReturned(returned) {
  const ok = (returned || []).filter((r) => Number(r?.qty) > 0)
  const fmtOne = (r) => `${r.qty} × ${r.name || 'item'}`
  return {
    restocked: ok.filter((r) => isRestocked(r.condition)).map(fmtOne).join(', '),
    writtenOff: ok.filter((r) => !isRestocked(r.condition)).map((r) => `${fmtOne(r)} (${r.condition})`).join(', '),
  }
}

export function describeReturned(returned) {
  return (returned || []).filter((r) => Number(r?.qty) > 0)
    .map((r) => `${r.qty} × ${r.name || 'item'}${r.condition && r.condition !== 'saleable' ? ` (${r.condition}, written off)` : ''}`).join(', ')
}
