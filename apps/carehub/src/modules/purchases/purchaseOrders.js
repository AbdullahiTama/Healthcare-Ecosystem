// Purchases saved before the goods arrive (purchase_orders, carehub_20270419): what the screens send and show.
// Business rules live in the database (save_purchase_order, receive_purchase_order, cancel_purchase_order); these
// helpers only shape the request and check, before sending, what the database would refuse anyway.
import { purchaseFigures, recordItemsFromForm } from './recordPurchase'
import { isAmountOnly } from './purchaseInvoice'
import { intentKey } from '../../lib/intentKey'
import { lineQty, unitFactor, purchaseUnitFields, mostIn, toBase, qtyProblem, takesParts } from '../../lib/productUnits'

// A line ordered in a packaging unit is received in it, or loose in stock units when part of one arrives.
const receivesInUnit = (l, e) => unitFactor(l) > 1 && !e?.loose
export const outstandingIn = (l, e) => (receivesInUnit(l, e) ? mostIn(Number(l.outstanding) || 0, l.unit) : Number(l.outstanding) || 0)
export const orderLineCost = (l) => (l.unit ? l.unit.cost : l.cost)

// The person-facing status of an order. Its own words, so it is never mistaken for the payment status of a purchase.
export const ORDER_STATUS = {
  draft: { label: 'Awaiting delivery', type: 'amber' },
  partially_received: { label: 'Part received', type: 'blue' },
  received: { label: 'Received', type: 'green' },
  cancelled: { label: 'Cancelled', type: 'gray' },
}
export const orderStatus = (o) => ORDER_STATUS[o?.status] || { label: 'Unknown', type: 'gray' }

// One reference per delivery being received (8–50 characters): sending it again returns the receipt already recorded.
export const newReceiptKey = () => intentKey('rcv')
// The order's reference, derived from the Record Purchase draft's own request key, so pressing "Save as draft" twice
// (or again after a lost answer) keeps one draft.
export const orderRequestKey = (purchaseRequestKey) => String(purchaseRequestKey || intentKey('pr')) + '-order'

// The Record Purchase form's lines as an order takes them. An amount-only line (no quantity) cannot be received later,
// so it is refused here with the names, before anything is sent.
export function orderItemsFromForm(form, inventory = [], canReprice = false) {
  const { lines } = purchaseFigures(form)
  if (!lines.length) throw new Error('Enter at least one item with a name, quantity and unit cost.')
  const amountOnly = lines.filter(isAmountOnly).map((l) => String(l.name || '').trim() || 'a line')
  if (amountOnly.length) {
    throw new Error('A purchase saved before delivery needs a quantity and unit cost on every line. Add them for: ' + amountOnly.join(', ') + '.')
  }
  return recordItemsFromForm(lines, inventory, canReprice)
}

// The receive dialog's entries ({ [lineId]: { qty, batch, expiry } }) as receive_purchase_order takes them, with the
// problems per line. Only lines still outstanding are offered; a blank or 0 quantity receives nothing on that line;
// batch and expiry are sent only when they differ from the order's (the delivery's own batch).
export function receiveLines(order, entries = {}) {
  const errors = {}
  const lines = []
  for (const l of order?.lines || []) {
    const outstanding = Number(l.outstanding) || 0
    if (outstanding <= 0) continue
    const e = entries[l.id] || {}
    const raw = String(e.qty ?? '').trim()
    if (raw === '' || raw === '0') continue
    const unit = receivesInUnit(l, e) ? l.unit : null
    const qty = toBase(raw, unit)
    if (qty == null) { errors[l.id] = qtyProblem(raw, unit); continue }
    if (qty > outstanding) { errors[l.id] = `Only ${outstandingIn(l, e)} still to receive.`; continue }
    const out = { line_id: l.id, qty }
    const batch = String(e.batch ?? l.batch ?? '').trim()
    const expiry = String(e.expiry ?? l.expiry ?? '').trim()
    if (batch !== String(l.batch ?? '').trim()) out.batch = batch || null
    if (expiry !== String(l.expiry ?? '').trim()) out.expiry = expiry || null
    lines.push(out)
  }
  const problem = Object.keys(errors).length ? 'Check the highlighted quantities.' : lines.length === 0 ? 'Enter the quantity delivered for at least one item.' : ''
  return { lines, errors, problem }
}

// Entries the receive dialog starts with: everything outstanding, with the order's batch and expiry.
export const initialReceiveEntries = (order) => Object.fromEntries((order?.lines || [])
  .filter((l) => (Number(l.outstanding) || 0) > 0)
  .map((l) => {
    // Loose when what is left is not whole units (half a carton came earlier).
    const loose = unitFactor(l) > 1 && mostIn(Number(l.outstanding), l.unit) * unitFactor(l) !== Number(l.outstanding)
    return [l.id, { qty: String(outstandingIn(l, { loose })), batch: l.batch || '', expiry: l.expiry || '', ...(loose ? { loose } : {}) }]
  }))

// An order's lines as save_purchase_order takes them after an edit in the order dialog (qty, cost, batch, expiry
// changed; a line marked removed is dropped). The database refuses a received line removed or set below what came in.
export function editedOrderItems(order, edits = {}) {
  return (order?.lines || [])
    .filter((l) => !edits[l.id]?.removed)
    .map((l) => {
      const e = edits[l.id] || {}
      const pick = (k) => (e[k] !== undefined ? e[k] : k === 'qty' ? lineQty(l) : k === 'cost' ? orderLineCost(l) : l[k])
      return {
        id: l.id, product_id: l.product_id || null, name: l.name, ...purchaseUnitFields({ unit: l.unit, qty: pick('qty'), cost: pick('cost') }),
        sell: l.sell ?? null, wholesale: l.wholesale ?? null, apply_price: !!l.apply_price,
        batch: String(pick('batch') ?? '').trim() || null, expiry: String(pick('expiry') ?? '').trim() || null,
        barcode: l.barcode ?? null, cat: l.cat || 'Medicines',
      }
    })
}

// Problems in the order dialog's lines, per line id, before anything is sent.
export function orderEditProblems(order, edits = {}) {
  const errors = {}
  const kept = (order?.lines || []).filter((l) => !edits[l.id]?.removed)
  for (const l of order?.lines || []) {
    const e = edits[l.id] || {}
    const received = Number(l.received) || 0
    if (e.removed) { if (received > 0) errors[l.id] = `${received} already received: it cannot be removed.`; continue }
    const qty = String(e.qty ?? (l.qty == null ? '' : lineQty(l))).trim()
    const cost = Number(e.cost ?? orderLineCost(l))
    const base = toBase(qty, l.unit)
    if (!base) errors[l.id] = takesParts(l.unit) && Number(qty) > 0 ? qtyProblem(qty, l.unit) : 'Enter a whole quantity above zero.'
    else if (base < received) errors[l.id] = `Cannot be below the ${received} already received.`
    else if (!(cost > 0)) errors[l.id] = 'Enter the unit cost.'
  }
  return { errors, empty: kept.length === 0 }
}
