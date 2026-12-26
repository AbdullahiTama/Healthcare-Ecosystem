// ── Edit Payment Method: the form's arithmetic ───────────────────────────────
// Pure, pinned by paymentEdit.test.js. correct_sale_payment() in the database (carehub_20270429) validates and records
// the correction and is the authority; this is the draft, the live reconciliation and the request it sends.
//
// Only money taken AT THE TILL is edited. Money collected later is a fact of its own: it stays, and counts.
//     paid = received at the till + collected later;   outstanding = total - paid (customer credit, never a tender)
// The rules for a method and its amounts are the till's own (planPayment), applied to what was due at the till.
import { planPayment, METHODS, RECEIVE_METHODS, CREDIT_NEEDS_CUSTOMER } from './paymentPlan'
import { saleReceived, saleOutstanding } from './salesReport'
import { methodName } from '../../lib/paymentLedger'

export const PAYMENT_CHOICES = Object.freeze(METHODS.map((value) => ({ value, label: methodName(value) })))
// With the business's own methods: Cash, Transfer, POS, its own, then Split and Credit.
export const paymentChoices = (tenders = RECEIVE_METHODS) => [...tenders, 'Split', 'Credit'].map((value) => ({ value, label: methodName(value) }))
// Every method this sale can be edited with: those offered now, and any it is already recorded by.
export const tendersFor = (now, tenders = RECEIVE_METHODS) => [...new Set([...RECEIVE_METHODS, ...tenders, ...Object.keys(now.till).filter((m) => m !== 'Unspecified')])]

const kobo = (v) => Math.round((Number(v) || 0) * 100)
const money = (v) => kobo(v) / 100
const naira = (n) => '₦' + (Number(n) || 0).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
const text = (n) => (n > 0 ? String(n) : '')
const isBlank = (v) => String(v ?? '').trim() === ''

// What is recorded now, from the sale and its payments (paymentRepository.getForSale).
export function currentPayment(sale, payments = []) {
  const till = { Cash: 0, Transfer: 0, POS: 0, Unspecified: 0 }
  let collected = 0
  let refunded = 0
  for (const p of payments || []) {
    if (p.kind === 'collection') collected += kobo(p.amount)
    else if (p.kind === 'refund') refunded += kobo(p.amount)
    else for (const a of p.allocations || [{ method: p.method, amount: p.amount }]) {
      const m = a.method || 'Unspecified'
      till[m] = (Object.hasOwn(till, m) ? till[m] : 0) + kobo(a.amount)
    }
  }
  const tillTotal = Object.values(till).reduce((n, k) => n + k, 0)
  return {
    method: sale?.payment_method || '',
    till: Object.fromEntries(Object.entries(till).map(([m, k]) => [m, k / 100])),
    tillTotal: tillTotal / 100,
    collected: collected / 100,
    refunded: refunded / 100,
    total: money(sale?.total),
    paid: saleReceived(sale || {}),
    balance: saleOutstanding(sale || {}),
  }
}

// What could have been paid at the till: the total less what was collected later. A sale whose total was edited down
// may hold more than that already (a refund is due); its method can still be corrected at the amount it holds.
export const dueAtTill = (now) => Math.max(money(now.total - now.collected), now.tillTotal, 0)

export function draftPayment(sale, payments, own = RECEIVE_METHODS) {
  const now = currentPayment(sale, payments)
  const tenders = tendersFor(now, own)
  const used = tenders.filter((m) => now.till[m] > 0)
  // A credit sale with more than one deposit method is edited as the split it is.
  const method = now.method === 'Credit' && used.length > 1 ? 'Split' : [...METHODS, ...tenders].includes(now.method) ? now.method : ''
  return {
    method,
    received: text(now.tillTotal) || text(dueAtTill(now)),
    tenders,
    split: Object.fromEntries(tenders.map((m) => [m, text(now.till[m])])),
    deposit: now.method === 'Credit' ? text(now.tillTotal) : '',
    depositMethod: used[0] || 'Cash',
  }
}

// Choosing a method starts from sensible amounts, keeping whatever was typed for that method before.
export function choosePaymentMethod(draft, method, now) {
  const next = { ...draft, method }
  const tenders = draft.tenders || RECEIVE_METHODS
  if (tenders.includes(method) && isBlank(next.received)) next.received = text(dueAtTill(now))
  if (method === 'Split' && tenders.every((m) => isBlank(next.split[m])) && tenders.includes(draft.method)) {
    next.split = { ...next.split, [draft.method]: draft.received }
  }
  return next
}

const badAmount = (v) => {
  if (isBlank(v)) return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return 'Enter each amount as a number of zero or more.'
  return Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 ? 'Amounts can have at most two decimal places (kobo).' : null
}

// The draft as it would be stored: { method, allocations, tenders, till, paid, balance, credit, changed, problems }.
export function planPaymentEdit(draft, now, { hasCustomer = false } = {}) {
  const due = dueAtTill(now)
  const tenders = draft.tenders || RECEIVE_METHODS
  const problems = []
  const typed = draft.method === 'Split' ? tenders.map((m) => draft.split[m]) : draft.method === 'Credit' ? [draft.deposit] : [draft.received]
  const bad = typed.map(badAmount).find(Boolean)
  const plan = planPayment({ method: draft.method, total: due, received: draft.received, splitAmounts: draft.split, creditPaid: draft.deposit, creditMethod: draft.depositMethod, tenders })

  let allocations = []
  if (draft.method === 'Split' || draft.method === 'Credit') {
    allocations = tenders.filter((m) => plan.paymentSplit?.[m] > 0).map((m) => ({ method: m, amount: plan.paymentSplit[m] }))
  } else if (tenders.includes(draft.method) && Number(draft.received) > 0) {
    // As typed, never capped: planPayment reads more than the total as cash tendered (change) or cuts it to the total.
    allocations = [{ method: draft.method, amount: money(draft.received) }]
  }
  const till = money(allocations.reduce((n, a) => n + a.amount, 0))
  const paid = money(till + now.collected)
  const balance = Math.max(money(now.total - paid), 0)
  const over = kobo(till) > kobo(due)
  const collectedNote = now.collected > 0 ? ` ${naira(now.collected)} was collected later, so at most ${naira(due)} was received at the till.` : ''

  if (!draft.method) problems.push('Choose how this sale was paid.')
  else if (bad) problems.push(bad)
  else if (over) problems.push(`The amount received is ${naira(till - due)} more than ${now.collected > 0 ? 'was still due' : 'the sale total'}.${collectedNote}`)
  else if (tenders.includes(draft.method) && till === 0) problems.push(`Enter the amount received${due > 0 ? '' : ' at the till'}, or choose Credit if nothing was paid.`)
  else if (draft.method === 'Split' && (allocations.length === 0 || (allocations.length === 1 && balance === 0))) {
    problems.push(allocations.length ? `One method paid all of it: choose ${methodName(allocations[0].method)} instead of Split Payment.` : 'Enter how much was paid by each method.')
  } else if (draft.method === 'Credit' && kobo(till) >= kobo(now.total)) problems.push('That pays the whole amount: choose how it was paid instead of Credit.')
  if (!problems.length && kobo(paid) < kobo(now.refunded)) problems.push(`${naira(now.refunded)} was already refunded on this sale, so the amount received cannot be less than that.`)
  if (!problems.length && balance > now.balance && !hasCustomer) {
    problems.push(`${CREDIT_NEEDS_CUSTOMER} Use Edit to add the customer to this sale, then correct the payment.`)
  }

  const byTender = Object.fromEntries(tenders.map((m) => [m, allocations.find((a) => a.method === m)?.amount || 0]))
  const changed = draft.method !== now.method || now.till.Unspecified > 0 || tenders.some((m) => kobo(byTender[m]) !== kobo(now.till[m]))
  return { method: draft.method, allocations, tenders: byTender, till, paid, balance, credit: creditEffect(now.balance, balance), changed, problems }
}

// What the correction does to the customer's credit: { kind, before, after } with kind
// none | unchanged | created | increased | reduced | settled.
export function creditEffect(before, after) {
  const [b, a] = [kobo(before), kobo(after)]
  const kind = b === 0 && a === 0 ? 'none' : a === b ? 'unchanged' : b === 0 ? 'created' : a === 0 ? 'settled' : a > b ? 'increased' : 'reduced'
  return { kind, before: b / 100, after: a / 100 }
}

export function creditSentence({ kind, before, after }, customer) {
  const who = customer || 'the customer'
  return {
    created: `This records ${naira(after)} of credit: ${who} will owe it, and it appears in Debts.`,
    increased: `This increases what ${who} owes on this sale from ${naira(before)} to ${naira(after)}.`,
    reduced: `This reduces what ${who} owes on this sale from ${naira(before)} to ${naira(after)}.`,
    settled: `This settles the ${naira(before)} ${who} owes on this sale: the debt is marked as paid.`,
  }[kind] || ''
}

export const paymentEditPayload = (plan, now, reason) => ({
  method: plan.method,
  allocations: plan.allocations,
  reason: String(reason || '').trim(),
  expected: { method: now.method, amount_paid: now.paid, balance: now.balance },
})

export function reasonProblem(reason) {
  const n = String(reason || '').trim().length
  return n < 3 ? 'Give a reason for the change (at least 3 characters).' : n > 300 ? 'The reason is too long (300 characters at most).' : null
}

// What the database stored, in one sentence.
export function paymentEditMessage(r) {
  if (r?.unchanged) return 'Nothing to save: the payment already reads like this.'
  return `Payment changed to ${methodName(r?.payment_method)}: ${naira(r?.amount_paid)} paid${Number(r?.balance) > 0 ? `, ${naira(r.balance)} owed` : ', nothing owed'}. Reports, credit and the audit trail are updated.`
}
