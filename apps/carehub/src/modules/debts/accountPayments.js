// Consolidated accounts (CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md): one row per customer (receivables) or supplier
// (payables), and one payment shared across the transactions a person chooses. Pure: no React, no network.
//
// Money is handled in kobo (whole numbers) so that sums and comparisons are exact; naira with 2 decimals are sent to
// the database, which checks every amount again (record_account_payment) and is the only authority on balances.
import { lineQty, lineUnitPrice, lineQtyText } from '../../lib/productUnits.js'

const MONEY_RE = /^\d+(\.\d{1,2})?$/

// Kobo from what a person typed ("1,500", "1500.5", "₦2,000.00"), or null when it is not an amount (more than 2
// decimals, negative, words).
export function toKobo(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null
  const s = String(value ?? '').replace(/[₦,\s]/g, '')
  if (!MONEY_RE.test(s)) return null
  const [whole, frac = ''] = s.split('.')
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2))
}

// Naira (a number with at most 2 decimals) from kobo.
export const fromKobo = (kobo) => Math.round(kobo) / 100

// A database amount (numeric, sent as a number or a string) in kobo.
export const amountKobo = (v) => toKobo(Number(v) || 0) ?? 0

export const ACCOUNT_SORTS = [
  ['outstanding_desc', 'Highest outstanding'],
  ['outstanding_asc', 'Lowest outstanding'],
  ['recent', 'Most recent activity'],
  ['name', 'Name (A–Z)'],
]
export const ACCOUNT_STATUSES = [
  ['all', 'All accounts'],
  ['owing', 'Owing'],
  ['settled', 'Settled'],
]

const lower = (s) => String(s || '').toLowerCase()
const time = (v) => {
  const t = Date.parse(v || '')
  return Number.isFinite(t) ? t : 0
}

/**
 * Receivable accounts (get_receivable_accounts rows) searched, filtered and sorted.
 * Search matches the name or phone. Two customers with the same name are two rows (different client records); a
 * name with no client record is one row per exact name, marked unlinked. Nothing is merged here.
 */
export function receivableAccountsView(rows, { query = '', status = 'all', sort = 'outstanding_desc' } = {}) {
  const q = lower(query).trim()
  const digits = q.replace(/\D/g, '')
  const list = (rows || []).filter((r) => {
    const owing = amountKobo(r.outstanding) > 0
    if (status === 'owing' && !owing) return false
    if (status === 'settled' && owing) return false
    if (!q) return true
    return lower(r.name).includes(q) || (digits.length >= 3 && String(r.phone || '').replace(/\D/g, '').includes(digits))
  })
  const byName = (a, b) => lower(a.name).localeCompare(lower(b.name)) || String(a.account_key).localeCompare(String(b.account_key))
  const cmp = {
    outstanding_desc: (a, b) => amountKobo(b.outstanding) - amountKobo(a.outstanding) || byName(a, b),
    outstanding_asc: (a, b) => amountKobo(a.outstanding) - amountKobo(b.outstanding) || byName(a, b),
    recent: (a, b) => time(b.last_activity_at) - time(a.last_activity_at) || byName(a, b),
    name: byName,
  }[sort] || byName
  return [...list].sort(cmp)
}

// Totals of the accounts shown (kobo-exact, returned in naira).
export function accountTotals(rows, { credit = 'credit_total', paid = 'paid_total', outstanding = 'outstanding' } = {}) {
  let c = 0
  let p = 0
  let o = 0
  let owing = 0
  for (const r of rows || []) {
    c += amountKobo(r[credit])
    p += amountKobo(r[paid])
    const k = amountKobo(r[outstanding])
    o += k
    if (k > 0) owing++
  }
  return { credit: fromKobo(c), paid: fromKobo(p), outstanding: fromKobo(o), owing, count: (rows || []).length }
}

// The transactions that can take a payment: those with a balance, oldest first.
export function openTransactions(transactions) {
  return (transactions || [])
    .filter((t) => amountKobo(t.balance) > 0)
    .sort((a, b) => time(a.date || a.created_at) - time(b.date || b.created_at) || String(a.id).localeCompare(String(b.id)))
}

/**
 * Shares a total over open transactions, oldest first, never more than each one's balance.
 * → { [id]: kobo }   (the remainder, if the total is more than everything owed, is left unallocated)
 */
export function allocateOldestFirst(open, totalKobo) {
  const out = {}
  let left = Math.max(0, Math.round(totalKobo || 0))
  for (const t of open || []) {
    if (left <= 0) break
    const take = Math.min(left, amountKobo(t.balance))
    if (take > 0) { out[t.id] = take; left -= take }
  }
  return out
}

/**
 * Checks a payment before it is sent. `picks`: { [id]: typed amount }; only ticked ids are passed.
 * → { ok, errors: [sentence], allocations: [{ id, amount }], totalKobo }
 * The database checks all of it again under lock; this only stops a mistake before the round trip.
 */
export function validateAccountPayment({ open, picks, method, paidOn, today, reference = '', note = '', methods, hasCreditSale = false }) {
  const errors = []
  const byId = new Map((open || []).map((t) => [String(t.id), t]))
  const allocations = []
  let totalKobo = 0
  // In the order of the open list (oldest first), whatever order they were ticked in; an id no longer open last.
  const ids = Object.keys(picks || {})
  const order = new Map((open || []).map((t, i) => [String(t.id), i]))
  ids.sort((a, b) => (order.get(String(a)) ?? Infinity) - (order.get(String(b)) ?? Infinity))
  if (!ids.length) errors.push('Choose at least one transaction to pay.')
  if (ids.length > 200) errors.push('One payment covers at most 200 transactions.')
  for (const id of ids) {
    const t = byId.get(String(id))
    if (!t) { errors.push('A chosen transaction is no longer open. Refresh and try again.'); continue }
    const k = toKobo(picks[id])
    const label = t.label || t.txn_no || t.description || 'a transaction'
    if (k == null || k <= 0) { errors.push(`Enter an amount above zero for ${label} (at most 2 decimals).`); continue }
    if (k > amountKobo(t.balance)) { errors.push(`The amount for ${label} is more than its balance.`); continue }
    allocations.push({ id: t.id, amount: fromKobo(k) })
    totalKobo += k
  }
  if (!methods.includes(method)) errors.push(`Choose how it was paid: ${methods.join(', ')}.`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(paidOn || ''))) errors.push('Choose the payment date.')
  else if (paidOn > today) errors.push('The payment date cannot be in the future.')
  else if (hasCreditSale && paidOn !== today) errors.push('A credit sale payment is recorded on the day it is received: use today\'s date, or pay only the other transactions.')
  if (String(reference).trim().length > 100) errors.push('The reference is at most 100 characters.')
  if (String(note).trim().length > 300) errors.push('The note is at most 300 characters.')
  return { ok: errors.length === 0, errors, allocations, totalKobo }
}

// The fixed payment methods each side takes. Credit sales are paid into the till ledger: Cash, Transfer or POS. A customer can
// also pay by the business's own methods, added by repaymentMethods (pos/paymentMethods.js).
export const RECEIVABLE_METHODS = ['Cash', 'Transfer', 'POS', 'Cheque', 'Other']
export const CREDIT_SALE_METHODS = ['Cash', 'Transfer', 'POS']
export const PAYABLE_METHODS = ['Transfer', 'Cash', 'POS', 'Cheque', 'Other']

// A transaction's lines for the profile (sale_lines rows or purchase items), in one shape.
// → [{ name, qty, qtyText, unitPrice, discount, total }]   (unknown figures are null, never 0). A line sold in a larger
// unit reads as it was sold: "2 Packs" at the pack's price.
export function transactionLines(t) {
  const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
  const items = Array.isArray(t?.items) ? t.items : []
  return items.map((l) => {
    const sold = l.unit && typeof l.unit === 'object' && Number(l.unit.qty) > 0 && l.unit.label
    const qty = sold ? lineQty(l) : n(l.qty ?? l.quantity)
    const unitPrice = sold ? lineUnitPrice(l) : n(l.price ?? l.unit_price ?? l.cost ?? l.unit_cost)
    const discount = n(l.discount ?? l.line_discount)
    const given = n(l.total ?? l.line_total)
    const total = given ?? (qty != null && unitPrice != null ? fromKobo(amountKobo(qty * unitPrice) - amountKobo(discount || 0)) : null)
    return { name: l.name || l.product_name || 'Item', qty, ...(sold ? { qtyText: lineQtyText(l) } : {}), unitPrice, discount, total }
  })
}

// Payments of an account, newest first, each with the transaction it went to.
export function paymentHistory(payments, transactions) {
  const label = new Map((transactions || []).map((t) => [String(t.id), t.txn_no ? `Sale ${t.txn_no}` : (t.description || 'Debt')]))
  const bySale = new Map((transactions || []).filter((t) => t.sale_id).map((t) => [String(t.sale_id), t.txn_no ? `Sale ${t.txn_no}` : 'Credit sale']))
  return [...(payments || [])]
    .sort((a, b) => time(b.at || b.created_at) - time(a.at || a.created_at) || String(b.id).localeCompare(String(a.id)))
    .map((p) => ({
      ...p,
      for: (p.sale_id && bySale.get(String(p.sale_id))) || label.get(String(p.debt_id ?? p.item_id)) || (p.txn_no ? `Sale ${p.txn_no}` : 'Transaction'),
    }))
}
