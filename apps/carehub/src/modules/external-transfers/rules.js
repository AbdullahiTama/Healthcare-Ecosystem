// Words and checks for external stock transfers. The database repeats every check (carehub_20270457).
export const STATUS = {
  draft: { label: 'Draft', pill: 'gray' },
  pending_dispatch: { label: 'Pending dispatch', pill: 'amber' },
  dispatched: { label: 'Dispatched', pill: 'blue' },
  awaiting_receipt: { label: 'Awaiting receipt', pill: 'amber' },
  received: { label: 'Received', pill: 'teal' },
  partially_reconciled: { label: 'Partially reconciled', pill: 'amber' },
  fully_reconciled: { label: 'Fully reconciled', pill: 'green' },
  cancelled: { label: 'Cancelled', pill: 'red' },
}
export const PAYMENT = {
  nothing_due: { label: 'Nothing due', pill: 'gray' },
  unpaid: { label: 'Unpaid', pill: 'red' },
  part_paid: { label: 'Part paid', pill: 'amber' },
  paid: { label: 'Paid', pill: 'green' },
  overpaid: { label: 'Overpaid', pill: 'blue' },
}
export const CONDITIONS = [
  { value: 'good', label: 'Good, sealed' }, { value: 'opened', label: 'Opened' }, { value: 'damaged', label: 'Damaged' }, { value: 'expired', label: 'Expired' },
]
export const PAYMENT_METHODS = ['Cash', 'Transfer', 'POS / card', 'Cheque', 'Other']
const STATE = { available: 'our stock', in_transit: 'in transit', held: 'held there', sold: 'sold', returned: 'returned', return_pending: 'on the way back', damaged: 'damaged', missing: 'missing', disputed: 'disputed' }
export const CORRECTIONS = [
  { value: 'held>damaged', label: 'Held there, now damaged' }, { value: 'held>missing', label: 'Held there, now missing' }, { value: 'held>disputed', label: 'Held there, now disputed' },
  { value: 'disputed>held', label: 'Dispute settled: they have it' }, { value: 'disputed>missing', label: 'Dispute settled: missing' }, { value: 'disputed>damaged', label: 'Dispute settled: damaged' },
  { value: 'missing>held', label: 'Missing units found' }, { value: 'damaged>held', label: 'Marked damaged by mistake' }, { value: 'sold>held', label: 'Sale recorded by mistake' },
]
const KIND = {
  created: 'Created', edited: 'Edited', submitted: 'Submitted for dispatch', dispatched: 'Approved and dispatched', delivered: 'Marked as delivered', acknowledged: 'Receipt confirmed', cancelled: 'Cancelled',
  sold: 'Sale recorded', corrected: 'Quantity corrected', return_started: 'Return started', returned_to_stock: 'Return checked in: back in our stock', returned_written_off: 'Return checked in: written off',
  return_not_received: 'Return checked in: did not arrive', payment: 'Payment recorded', payment_voided: 'Payment removed', amount_adjusted: 'Amount adjusted', receiver_invited: 'Receiver invited',
  receiver_linked: 'Receiver linked', receiver_unlinked: 'Receiver unlinked', moved: 'Moved',
}
export const naira = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: Number(n || 0) % 1 ? 2 : 0, maximumFractionDigits: 2 })
export function eventText(e) {
  const what = e.qty ? `${e.qty} × ${e.product_name}: ${STATE[e.from_state]} to ${STATE[e.to_state]}` : e.amount != null ? (e.amount < 0 ? '−' : '') + naira(Math.abs(e.amount)) : ''
  return [KIND[e.kind] || e.kind, what].filter(Boolean).join(' · ')
}
export const isOpen = (t) => ['received', 'partially_reconciled', 'fully_reconciled'].includes(t.status)
export const outstanding = (t) => Math.round((Number(t.amount_due) - Number(t.amount_paid)) * 100) / 100
export const sum = (rows, key) => rows.reduce((n, r) => n + (Number(r[key]) || 0), 0)

const whole = (v) => /^\d{1,7}$/.test(String(v).trim())
const money = (v) => /^\d{1,10}(\.\d{1,2})?$/.test(String(v).trim())
export const lineProblem = (l) => {
  if (!whole(l.qty) || Number(l.qty) < 1) return 'Enter a whole number of 1 or more.'
  if (Number(l.qty) > l.available) return `Only ${Math.max(0, l.available)} available.`
  if (!money(l.settlement_price)) return 'Enter the agreed settlement price.'
  return l.needsBatch && !l.batch_id ? 'Choose the batch.' : ''
}
export function formProblem(form) {
  if (!form.party.name.trim()) return 'Enter the name of the receiving business.'
  if (!form.lines.length) return 'Add at least one product.'
  const bad = form.lines.find(lineProblem)
  return bad ? `${bad.name}: ${lineProblem(bad)}` : ''
}
export const formPayload = (form) => ({
  party: form.party, transfer_date: form.transfer_date, notes: form.notes,
  lines: form.lines.map((l) => ({ product_id: l.product_id, qty: String(l.qty).trim(), settlement_price: String(l.settlement_price).trim(), ...(l.batch_id ? { batch_id: l.batch_id } : {}) })),
})
// Receipt: what is not damaged, missing or disputed arrived.
export function receiptLines(lines, off) {
  const out = []
  for (const l of lines) {
    const o = off[l.id] || {}
    const [damaged, missing, disputed] = ['damaged', 'missing', 'disputed'].map((k) => (String(o[k] ?? '').trim() === '' ? 0 : whole(o[k]) ? Number(o[k]) : NaN))
    const received = l.qty - damaged - missing - disputed
    if (!(received >= 0)) return { problem: `${l.product_name}: the units not in order must be whole numbers, up to ${l.qty} in all.` }
    out.push({ line_id: l.id, received, damaged, missing, disputed })
  }
  return { lines: out }
}
