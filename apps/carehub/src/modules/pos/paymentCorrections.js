// ── Correcting how a sale's payments were made: the form's arithmetic ────────
// Pure, pinned by paymentCorrections.test.js. The database (edit_sale, carehub_20270411) validates and records every
// correction and is the authority; this is the form's draft, its first line of validation and the request it sends.
//
// The model (docs/architecture/Sales-Corrections.md): a payment row is never rewritten and its AMOUNT never changes.
// A correction says how that amount was paid: one of Cash / Transfer / POS, or a split of the amount across them.
// Credit is not a payment method (it is money NOT received) and "not recorded" can be corrected but never chosen.
// Each payment of the sale (paid at the till, a repayment, a refund) is corrected on its own.
import { PAYMENT_METHODS, methodName } from '../../lib/paymentLedger'

export const CORRECTION_CHOICES = Object.freeze([...PAYMENT_METHODS, 'Split'])
// What a draft can be corrected to: the built-in methods, the business's own (`tenders`), and any it is already recorded by.
const tendersOf = (draft) => draft.tenders || PAYMENT_METHODS
export const correctionChoices = (draft) => [...tendersOf(draft), 'Split']

const kobo = (v) => Math.round((Number(v) || 0) * 100)
const naira = (k) => k / 100
const nairaText = (n) => '₦' + (Number(n) || 0).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
const KIND = { sale: 'payment', collection: 'repayment', refund: 'refund' }

// A grouped payment's current allocation, as [{ method, amount }] in Cash / Transfer / POS order.
const currentOf = (p) => (Array.isArray(p.allocations) && p.allocations.length
  ? p.allocations.map((a) => ({ method: a.method, amount: naira(kobo(a.amount)) }))
  : [{ method: p.method, amount: naira(kobo(p.amount)) }])

// What the database calls a payment's current method (sale_payment_method_summary): its one method, or 'Split'.
export const methodSummary = (allocations) => (allocations.length === 1 ? allocations[0].method : 'Split')

// "payment of ₦1,500" / "refund of ₦300", as the database names it in its messages.
export const paymentLabel = (p) => `${KIND[p.kind] || 'payment'} of ${nairaText(p.amount)}`

// One editable draft per payment (grouped rows from paymentRepository.getForSale).
export function draftPaymentMethods(payments = [], own = PAYMENT_METHODS) {
  return (payments || []).map((p) => {
    const current = currentOf(p)
    const summary = methodSummary(current)
    const tenders = [...new Set([...PAYMENT_METHODS, ...own, ...current.map((a) => a.method).filter((m) => m !== 'Unspecified')])]
    const choice = correctionChoices({ tenders }).includes(summary) ? summary : '' // 'Unspecified': nothing chosen yet
    return {
      paymentId: p.id,
      kind: p.kind,
      amount: naira(kobo(p.amount)),
      receivedAt: p.received_at,
      staffName: p.staff_name || '',
      shiftId: p.shift_id || null,
      originalMethod: p.original_method || p.method,
      corrected: !!p.method_corrected,
      current,
      expected: summary,
      choice,
      tenders,
      split: splitFrom(current, tenders),
    }
  })
}

const splitFrom = (allocations, tenders) => Object.fromEntries(tenders.map((m) => {
  const a = allocations.find((x) => x.method === m)
  return [m, a ? String(a.amount) : '']
}))

// Adds the business's own methods to a draft's choices, keeping what the person already entered.
export function withTenders(draft, own) {
  const tenders = [...new Set([...tendersOf(draft), ...own])]
  return tenders.length === tendersOf(draft).length ? draft : { ...draft, tenders, split: { ...Object.fromEntries(tenders.map((m) => [m, ''])), ...draft.split } }
}

// Choosing a method. Choosing Split starts from the current allocation (or the whole amount on the current method),
// so the person only moves part of it.
export function chooseMethod(draft, choice) {
  if (choice !== 'Split') return { ...draft, choice }
  const known = draft.current.filter((a) => tendersOf(draft).includes(a.method))
  const split = splitFrom(known.length ? known : [{ method: 'Cash', amount: draft.amount }], tendersOf(draft))
  return { ...draft, choice, split }
}

export const setSplitAmount = (draft, method, value) => ({ ...draft, split: { ...draft.split, [method]: value } })

// The allocation the draft asks for, [{ method, amount }] in order, or null while nothing valid is chosen.
export function draftAllocations(draft) {
  if (!draft.choice) return null
  if (draft.choice !== 'Split') return [{ method: draft.choice, amount: draft.amount }]
  return tendersOf(draft)
    .filter((m) => String(draft.split[m] ?? '').trim() !== '' && Number(draft.split[m]) !== 0)
    .map((m) => ({ method: m, amount: Number(draft.split[m]) }))
}

const sameAllocations = (a, b) => a.length === b.length && a.every((x) => b.some((y) => x.method === y.method && kobo(x.amount) === kobo(y.amount)))

export function draftChanged(draft) {
  const next = draftAllocations(draft)
  return !!next && next.length > 0 && !sameAllocations(next, draft.current)
}

// What is left to place in a split (positive: still to place; negative: placed too much).
export function splitRemaining(draft) {
  const placed = tendersOf(draft).reduce((k, m) => k + kobo(draft.split[m]), 0)
  return naira(kobo(draft.amount) - placed)
}

// A plain sentence when the draft cannot be sent, else null. Mirrors sale_payment_normalize_allocations.
export function draftError(draft) {
  if (!draft.choice) return null // left as it is (a payment with no recorded method may stay so)
  if (draft.choice !== 'Split') return null
  for (const m of tendersOf(draft)) {
    const raw = String(draft.split[m] ?? '').trim()
    if (raw === '') continue
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0) return `Enter the ${m} part of the ${paymentLabel(draft)} as an amount of zero or more.`
    if (kobo(n) / 100 !== n) return `The ${m} part of the ${paymentLabel(draft)} can have at most two decimal places (kobo).`
  }
  const parts = draftAllocations(draft)
  if (!parts.length) return `Enter how the ${paymentLabel(draft)} was split.`
  const left = splitRemaining(draft)
  if (left !== 0) {
    return left > 0
      ? `The split of the ${paymentLabel(draft)} is ${nairaText(left)} short. The parts must add up to exactly ${nairaText(draft.amount)}: the amount itself cannot change.`
      : `The split of the ${paymentLabel(draft)} is ${nairaText(-left)} too much. The parts must add up to exactly ${nairaText(draft.amount)}: the amount itself cannot change.`
  }
  return null
}

export const firstDraftError = (drafts = []) => drafts.map(draftError).find(Boolean) || null

// The p_payment_methods edit_sale takes: only the payments whose method changes, each with the method the person
// saw (`expected`), so a correction made on a stale screen is refused instead of overwriting someone else's.
export function paymentMethodsPayload(drafts = []) {
  return drafts.filter(draftChanged).map((d) => {
    const next = draftAllocations(d)
    return next.length === 1
      ? { payment_id: d.paymentId, method: next[0].method, expected: d.expected }
      : { payment_id: d.paymentId, allocations: next, expected: d.expected }
  })
}

// "Cash", "Cash ₦900 + Bank Transfer ₦600", "Not recorded".
export function allocationText(allocations = []) {
  if (allocations.length === 1) return methodName(allocations[0].method)
  return allocations.map((a) => `${methodName(a.method)} ${nairaText(a.amount)}`).join(' + ')
}

// "Cash → Transfer" for a draft that changes, else ''.
export function describeMethodChange(draft) {
  if (!draftChanged(draft)) return ''
  return `${allocationText(draft.current)} → ${allocationText(draftAllocations(draft))}`
}
