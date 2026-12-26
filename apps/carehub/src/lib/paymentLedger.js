// The POS payments ledger as every reader sees it (carehub_20270411_sale_payment_method_corrections).
//
// sale_payments is append-only: a payment row is never rewritten. When a payment's METHOD was recorded wrongly
// (Cash keyed for a transfer), edit_sale appends a correction to sale_payment_method_corrections, and the database
// view sale_payment_lines resolves each payment's EFFECTIVE method: one row per payment and method, `amount` being
// that method's share, `payment_amount` the payment's own amount, plus original_method / method_corrected.
// An uncorrected payment is exactly its sale_payments row.
//
// Two shapes leave this module:
//   * LINES (one row per payment and method): what every money figure sums (by-method totals, cash in hand,
//     expected cash). Each line's `amount` is real money of that method.
//   * PAYMENTS (groupPaymentLines: one row per payment): what lists and statements show, so a payment split across
//     two methods is still one payment, with `allocations` saying how it was paid.
//
// Before the migration is applied the view does not exist and no corrections can exist either, so the raw table IS
// the effective ledger: readers fall back to it (once per reader, remembered) and nothing else changes.
// carehub_20270429 (correct_sale_payment) can also correct the amount received at the till: `payment_amount` is then the
// amount in effect and `original_amount` what was first recorded; a payment corrected to nothing has no line.
// Docs: docs/architecture/Sales-Corrections.md (Payment method corrections).
import { isMissingObject } from './dbErrors'

export const LEDGER_VIEW = 'sale_payment_lines'
export const LEDGER_TABLE = 'sale_payments'
export const PAYMENT_METHODS = Object.freeze(['Cash', 'Transfer', 'POS'])

// readLedger((table, isView) => Promise<rows>): runs the query against the view, or against the raw table when the
// view is not deployed. Any other failure is the caller's.
export function createLedgerReader() {
  let viewMissing = false
  return async function readLedger(query) {
    if (!viewMissing) {
      try {
        return await query(LEDGER_VIEW, true)
      } catch (e) {
        if (!isMissingObject(e)) throw e
        viewMissing = true
        console.info('[payments] sale_payment_lines is not deployed yet; reading sale_payments (no method corrections exist)')
      }
    }
    return query(LEDGER_TABLE, false)
  }
}

const kobo = (n) => Math.round((Number(n) || 0) * 100)

// A stable React key for one ledger line (a split payment has several lines with the same payment id).
export const paymentLineKey = (p) => `${p.id}:${p.allocation ?? 1}`

// Lines -> one row per payment, in the order the payments first appear. Each payment keeps its own columns and gets
//   amount       the payment's amount (never a share)
//   method       its single effective method, or 'Split'
//   allocations  [{ method, amount }] in Cash / Transfer / POS order (Unspecified last)
//   original_method, method_corrected   as recorded at the till / whether it was corrected since
export function groupPaymentLines(rows = []) {
  const byId = new Map()
  for (const r of rows || []) {
    const id = String(r.id)
    let p = byId.get(id)
    if (!p) {
      p = { ...r, allocations: [], original_method: r.original_method ?? r.method, method_corrected: !!r.method_corrected, _k: 0, _pay: r.payment_amount }
      byId.set(id, p)
    }
    p.allocations.push({ method: r.method, amount: kobo(r.amount) / 100 })
    p._k += kobo(r.amount)
    if (r.method_corrected) p.method_corrected = true
  }
  const order = (m) => { const i = PAYMENT_METHODS.indexOf(m); return i < 0 ? 99 : i }
  return [...byId.values()].map(({ _k, _pay, allocation: _a, allocations: list, ...p }) => {
    const allocations = [...list].sort((a, b) => order(a.method) - order(b.method))
    return {
      ...p,
      amount: _pay != null ? kobo(_pay) / 100 : _k / 100,
      method: allocations.length === 1 ? allocations[0].method : 'Split',
      allocations,
    }
  })
}

const naira = (n) => '₦' + (Number(n) || 0).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
// What each stored method is called on screen and in exports. The stored values (Transfer, POS, Split) never change:
// the database, receipts already issued and every report key on them.
export const METHOD_LABELS = Object.freeze({
  Cash: 'Cash', Transfer: 'Bank Transfer', POS: 'POS (Card)', Credit: 'Credit', Split: 'Split Payment',
  Unspecified: 'Not recorded', None: 'Nothing received',
})
export const methodName = (m) => METHOD_LABELS[m] || m || 'Not recorded'

// How one payment (grouped) was paid, in words: "Bank Transfer", "Cash ₦900 + Bank Transfer ₦600".
export function paymentMethodText(p) {
  const a = p?.allocations
  if (Array.isArray(a) && a.length > 1) return a.map((x) => `${methodName(x.method)} ${naira(x.amount)}`).join(' + ')
  return methodName(Array.isArray(a) && a.length === 1 ? a[0].method : p?.method)
}

// "corrected from Cash" when the effective method differs from what the till recorded, else ''.
export function correctionNote(p) {
  if (!p?.method_corrected) return ''
  return `corrected from ${methodName(p.original_method)}`
}
