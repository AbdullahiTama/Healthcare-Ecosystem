// ── Edit of a completed sale: the arithmetic ─────────────────────────────────
// Pure, so every figure shown before saving is pinned by a test (saleEdit.test.js). It MIRRORS edit_sale() in the
// database (carehub_20270411_sale_payment_method_corrections.sql), which recomputes everything on the server and is
// the figure of record; this is the live preview and the first line of validation.
import { parseItems, saleReceived, saleOutstanding } from './salesReport'
import { priceFor } from '../../lib/productPricing'
import { describeReturned } from './refundReturns'
import { allocationText, firstDraftError } from './paymentCorrections'
import { methodName } from '../../lib/paymentLedger'
import { amountOf, lineQty, lineUnitPrice, qtyProblem, sellingUnits, takesParts, toBase } from '../../lib/productUnits'
import { newCartLine, nextUnitLine, withUnit } from './priceTiers'

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const money = (v) => Math.round(num(v) * 100) / 100

// Editable copy of a sale's lines. Every other key on a line (id, batch_id, …)
// is kept untouched so stock and batches still reconcile; qty/price become
// strings only while being typed, so they are coerced back in toPayload().
export function draftLines(sale) {
  // A line sold in a packaging unit is edited as it was sold ("2 Packs"), and turned back into stock units on save.
  return parseItems(sale?.items).map((it) => (it.unit ? { ...it, qty: lineQty(it), price: lineUnitPrice(it) } : { ...it, qty: num(it.qty) || 1, price: num(it.price) }))
}

export function addLine(lines, product, units = []) {
  const i = lines.map((l) => l.id).lastIndexOf(product.id) // the line added last, when it is on several
  if (i >= 0) return lines.map((l, k) => (k === i ? { ...l, qty: num(l.qty) + 1 } : l))
  // At the retail price, or the wholesale price for a product sold only wholesale (lib/productPricing.js).
  if (sellingUnits(units, product).length) {
    const l = newCartLine(product, 'retail', units)
    return [...lines, { id: product.id, name: product.name, price: l.unit.price, price_tier: l.price_tier, qty: 1, unit: l.unit }]
  }
  const { price, tier } = priceFor(product, 'retail')
  return [...lines, { id: product.id, name: product.name, price, price_tier: tier, qty: 1 }]
}

// Another line of a product already on the sale, in a unit no other line has, or null.
export function otherUnitLine(lines, product, units = []) {
  const l = nextUnitLine(lines, product, units)
  return l && { id: product.id, name: product.name, price: l.unit.price, price_tier: l.price_tier, qty: 1, unit: l.unit }
}

// The line sold in another of its product's units, one of it, at that unit's own price.
export function changeUnit(line, unit, product) {
  const l = withUnit(line, unit, product)
  return { ...line, qty: 1, price: l.unit.price, price_tier: l.price_tier, unit: l.unit }
}

export function lineErrors(line) {
  if (!String(line.name || '').trim()) return 'Name is required'
  const q = Number(line.qty)
  if (takesParts(line.unit) && q > 0) { const problem = qtyProblem(line.qty, line.unit); if (problem) return problem }
  else if (!Number.isInteger(q) || q <= 0) return 'Quantity must be a whole number above zero'
  const p = Number(line.price)
  if (!Number.isFinite(p) || p < 0) return 'Price must be zero or more'
  return null
}

// What the sale becomes. `paid` is money actually received (never more than the
// old total: the cash path stores cash tendered), so a higher total leaves a
// balance (credit), and a lower one leaves `overpaid` for the Owner to refund.
export function editTotals(lines, discount, sale) {
  const subtotal = money(lines.reduce((n, l) => n + amountOf(l.qty, l.price), 0))
  const disc = money(discount)
  const total = money(subtotal - disc)
  const paid = saleReceived(sale)
  return {
    subtotal, discount: disc, total, paid,
    balance: money(Math.max(total - paid, 0)),
    overpaid: money(Math.max(paid - total, 0)),
    discountError: disc < 0 || disc > subtotal ? `Discount must be between ₦0 and ${subtotal}` : null,
  }
}

export function validateEdit(lines, discount, sale, reason) {
  if (!lines.length) return 'A sale needs at least one product. To remove the sale, delete it instead.'
  for (const l of lines) { const e = lineErrors(l); if (e) return `${l.name || 'A line'}: ${e}` }
  const t = editTotals(lines, discount, sale)
  if (t.discountError) return t.discountError
  if (String(reason || '').trim().length < 3) return 'Give a reason for the edit.'
  return null
}

// The whole edit form (SaleDetailModal): products, discount, customer name, note, payment methods and reason.
// `drafts` are paymentCorrections drafts. Returns the first problem as a sentence, or null.
export const NOTE_MAX = 500
export const CUSTOMER_NAME_MAX = 200
export function validateSaleEdit({ lines, discount, sale, reason, customerName = '', notes = '', drafts = [] }) {
  if (String(customerName).trim().length > CUSTOMER_NAME_MAX) return `The customer name is too long (${CUSTOMER_NAME_MAX} characters at most).`
  if (String(notes || '').length > NOTE_MAX) return `The note is too long (${NOTE_MAX} characters at most).`
  const paymentProblem = firstDraftError(drafts)
  if (paymentProblem) return paymentProblem
  if (String(reason || '').trim().length > 300) return 'The reason is too long (300 characters at most).'
  return validateEdit(lines, discount, sale, reason)
}

// Before and after, side by side, for the "Discount & totals" section. After = the preview of what edit_sale will
// store (editTotals); before = the sale as it is.
export function beforeAfter(lines, discount, sale) {
  const t = editTotals(lines, discount, sale)
  const before = {
    subtotal: money(sale?.subtotal ?? (num(sale?.total) + num(sale?.discount))),
    discount: money(sale?.discount),
    total: money(sale?.total),
    received: t.paid,
    balance: saleOutstanding(sale),
    overpaid: money(Math.max(t.paid - num(sale?.total), 0)),
  }
  const after = { subtotal: t.subtotal, discount: t.discount, total: t.total, received: t.paid, balance: t.balance, overpaid: t.overpaid }
  return { before, after, changed: before.total !== after.total || before.discount !== after.discount || before.subtotal !== after.subtotal }
}

export function toPayload(lines) {
  return lines.map((l) => {
    const qty = Number(l.qty)
    const price = Number(l.price)
    if (!l.unit) return { ...l, qty, price }
    return { ...l, qty: toBase(qty, l.unit) ?? qty * l.unit.factor, price: price / l.unit.factor, unit: { ...l.unit, qty, price } }
  })
}

// Human text for one audit_log row of a sale: { label, detail, reason, changes? }. An edit recorded by edit_sale since
// carehub_20270411 (metadata.changed) also lists each change: products, customer, note and payment methods.
const ACTIONS = { 'sale.edited': 'Edited', 'sale.payment_corrected': 'Payment method edited', 'sale.refunded': 'Refunded', 'sale.deleted': 'Deleted' }
const nairaText = (n) => '₦' + num(n).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
const KIND_NAME = { sale: 'Payment', collection: 'Repayment', refund: 'Refund' }

export function describeEditChanges(m = {}) {
  const changes = []
  for (const l of m.line_changes || []) {
    if (l.change === 'added') changes.push(`${l.name} added (${num(l.qty_after)} × ${nairaText(num(l.amount_after) / (num(l.qty_after) || 1))})`)
    else if (l.change === 'removed') changes.push(`${l.name} removed (was ${num(l.qty_before)})`)
    else changes.push(`${l.name}: ${num(l.qty_before) !== num(l.qty_after) ? `quantity ${num(l.qty_before)} → ${num(l.qty_after)}` : `amount ${nairaText(l.amount_before)} → ${nairaText(l.amount_after)}`}`)
  }
  if (m.before && m.after && num(m.before.discount) !== num(m.after.discount)) changes.push(`Discount ${nairaText(m.before.discount)} → ${nairaText(m.after.discount)}`)
  if (m.changed?.customer) {
    const was = m.before?.client_name || 'Walk-in'
    const now = m.after?.client_name || 'Walk-in'
    const link = (m.before?.client_id || null) !== (m.after?.client_id || null)
      ? (m.after?.client_id ? ' (linked to a customer record)' : ' (no customer record)') : ''
    changes.push(was === now ? `Customer record changed${link}` : `Customer ${was} → ${now}${link}`)
  }
  if (m.changed?.notes) changes.push(!m.after?.notes ? 'Note removed' : !m.before?.notes ? `Note added: ${m.after.notes}` : `Note changed: ${m.after.notes}`)
  for (const c of m.payment_corrections || []) {
    changes.push(`${KIND_NAME[c.kind] || 'Payment'} of ${nairaText(c.amount)}: ${allocationText(c.from_allocations || [{ method: c.from, amount: c.amount }])} → ${allocationText(c.to_allocations || [{ method: c.to, amount: c.amount }])}${c.after_shift_close ? ' (after its shift closed)' : ''}`)
  }
  return changes
}

export function describeCorrection(row) {
  const m = row?.metadata || {}
  const label = ACTIONS[row?.action] || row?.action || 'Changed'
  let detail = ''
  let changes
  if (row?.action === 'sale.edited' && m.changed) {
    const corrected = (m.payment_corrections || []).length
    detail = [
      num(m.before?.total) !== num(m.after?.total) ? `Total ${nairaText(m.before?.total)} → ${nairaText(m.after?.total)}` : '',
      corrected ? (corrected === 1 ? 'payment method corrected' : `${corrected} payment methods corrected`) : '',
      m.changed.customer ? 'customer changed' : '',
      m.changed.notes ? 'note changed' : '',
      m.changed.lines && num(m.before?.total) === num(m.after?.total) ? 'products changed' : '',
    ].filter(Boolean).join(' · ')
    changes = describeEditChanges(m)
  } else if (row?.action === 'sale.edited') detail = `Total ${m.before?.total ?? '?'} → ${m.after?.total ?? '?'}`
  else if (row?.action === 'sale.payment_corrected') {
    const [b, a] = [m.before || {}, m.after || {}]
    detail = b.payment_method !== a.payment_method ? `${methodName(b.payment_method)} → ${methodName(a.payment_method)}` : methodName(a.payment_method)
    const till = (x) => (x.received_at_till?.length ? allocationText(x.received_at_till) : methodName('None'))
    changes = [`Received at the till: ${till(b)} → ${till(a)}`]
    if (num(b.amount_paid) !== num(a.amount_paid)) changes.push(`Paid ${nairaText(b.amount_paid)} → ${nairaText(a.amount_paid)}`)
    if (num(b.balance) !== num(a.balance)) changes.push(`Owed by the customer ${nairaText(b.balance)} → ${nairaText(a.balance)}`)
    if ((m.payment_corrections || []).some((c) => c.after_shift_close)) changes.push('Made after the shift closed: shown beside its figures as an adjustment')
  }
  else if (row?.action === 'sale.refunded') {
    const back = describeReturned(m.returned)
    detail = `${m.amount ?? '?'} by ${m.method || 'unspecified'}` + (back ? ` · returned to stock: ${back}` : '')
  }
  else if (row?.action === 'sale.deleted') detail = m.reversed_payments ? `${m.reversed_payments} of payments reversed` : ''
  return { label, detail, reason: m.reason || '', changes, by: m.staff_name || (row?.actor_type === 'owner' ? 'Owner' : undefined) }
}

// What edit_sale answered, in one sentence for the confirmation: the database's own figures, not the preview.
export function editResultMessage(r) {
  if (!r) return 'Sale updated.'
  if (r.unchanged) return 'Nothing to save: the sale already reads like this.'
  const parts = []
  if (r.before && num(r.before.total) !== num(r.total)) parts.push(`total ${nairaText(r.before.total)} → ${nairaText(r.total)}`)
  const n = (r.corrections || []).length
  if (n === 1) {
    const c = r.corrections[0]
    parts.push(`${(KIND_NAME[c.kind] || 'Payment').toLowerCase()} of ${nairaText(c.amount)} corrected from ${allocationText(c.from_allocations || [])} to ${allocationText(c.to_allocations || [])}`)
  } else if (n > 1) parts.push(`${n} payment methods corrected`)
  if (r.before && (r.before.client_name || 'Walk-in') !== (r.after?.client_name || 'Walk-in')) parts.push(`customer now ${r.after?.client_name || 'Walk-in'}`)
  if (num(r.balance) > 0) parts.push(`${nairaText(r.balance)} now owed`)
  if (num(r.overpaid) > 0) parts.push(`${nairaText(r.overpaid)} received above the new total (refund due)`)
  return `Sale updated${parts.length ? ': ' + parts.join('; ') : ''}. Reports, cash and the audit trail are in step.`
}
