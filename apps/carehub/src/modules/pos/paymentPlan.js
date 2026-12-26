// POS payment collection (owner review 2026-12-01, item 7; docs/architecture/POS-Payment-Collection.md). Pure: what
// the cashier entered → what the sale records. The screen shows these figures and saves them as they are; nothing
// recomputes a payment on its own.
//
// Methods: Cash, Transfer, POS (Bank Transfer and POS card terminal), Split (several of them) and Credit (pay later,
// with an optional deposit now).
//
//   Amount received   what the customer handed over. Blank means the full amount (the quick path stays one tap).
//   Cash              more than the total gives change; the sale stores the cash tendered (salesReport reads
//                     least(amount_paid, total), so change is never counted as money in).
//   Transfer / POS    more than the total is refused: no change is given on a transfer or a card.
//   Less than the total, with any method: a part payment. The outstanding balance is a debt, so the sale must name
//                     its customer (CREDIT_NEEDS_CUSTOMER) and is recorded as a credit sale.
//   Credit            the deposit paid now (0 or more, below the total) and how it was paid.
//
// Returns { received, amountPaid, balance, change, isCredit, paymentMethod, paymentSplit, problems[] }:
//   received       money taken now (never more than the total)
//   amountPaid     what sales.amount_paid stores (the cash tendered for Cash, else `received`)
//   balance        what the customer still owes
//   change         cash to hand back
//   paymentSplit   sales.payment_split, or null
// `tenders` is what money can be received by: the three built-in methods, then the business's own (paymentMethods.js),
// which follow the rules of Transfer: no change is given.
//   problems       sentences the cashier must resolve before charging (empty when it can be charged)

export const METHODS = ['Cash', 'Transfer', 'POS', 'Split', 'Credit']
export const RECEIVE_METHODS = ['Cash', 'Transfer', 'POS']

const kobo = (n) => Math.round(n * 100)
const money = (n) => kobo(n) / 100
// A typed amount: null when blank, NaN when not a number.
function amount(v) {
  if (v === '' || v == null) return null
  const n = Number(String(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : NaN
}

export function planPayment({ method, total, received = '', splitAmounts = {}, creditPaid = '', creditMethod = 'Cash', tenders = RECEIVE_METHODS }) {
  const t = money(Number(total) || 0)
  const problems = []
  let receivedNow = t
  let amountPaid = t
  let paymentSplit = null
  let paymentMethod = method

  if (tenders.includes(method)) {
    const r = amount(received)
    if (Number.isNaN(r) || (r != null && r < 0)) problems.push('Enter the amount received as a number.')
    else if (r != null) {
      if (method !== 'Cash' && kobo(r) > kobo(t)) problems.push('The amount received is more than the total. No change is given on a ' + (method === 'POS' ? 'POS payment' : method === 'Transfer' ? 'transfer' : method + ' payment') + '.')
      receivedNow = Math.min(money(r), t)
      amountPaid = method === 'Cash' ? money(r) : receivedNow
    }
  } else if (method === 'Split') {
    let sum = 0
    const split = {}
    for (const m of tenders) {
      const a = amount(splitAmounts?.[m])
      if (Number.isNaN(a) || (a != null && a < 0)) { problems.push('Enter each split amount as a number.'); break }
      if (a) { split[m] = money(a); sum += a }
    }
    const gone = Object.keys(splitAmounts || {}).find((m) => !tenders.includes(m) && amount(splitAmounts[m]))
    if (gone) problems.push(gone + ' is no longer available. Clear its amount and use another method.')
    if (sum === 0 && !problems.length) problems.push('Enter how much was paid by each method.')
    if (kobo(sum) > kobo(t)) problems.push('The split amounts add up to more than the total.')
    receivedNow = Math.min(money(sum), t)
    amountPaid = receivedNow
    paymentSplit = split
  } else if (method === 'Credit') {
    const d = amount(creditPaid)
    if (Number.isNaN(d) || (d != null && d < 0)) problems.push('Enter the amount paid now as a number.')
    const dep = Number.isNaN(d) || d == null ? 0 : money(d)
    if (t > 0 && kobo(dep) >= kobo(t)) problems.push('That pays the whole amount: choose how it was paid instead of Credit.')
    receivedNow = Math.min(dep, t)
    amountPaid = receivedNow
    // Never quietly recorded as Cash: a method that is no longer offered has to be chosen again.
    if (dep > 0 && !tenders.includes(creditMethod)) problems.push(creditMethod + ' is no longer available. Choose how the deposit was paid.')
    paymentSplit = receivedNow > 0 ? { [creditMethod]: receivedNow } : null
    paymentMethod = 'Credit'
  } else {
    problems.push('Choose how the customer is paying.')
  }

  const balance = money(Math.max(t - receivedNow, 0))
  const change = method === 'Cash' ? money(Math.max(amountPaid - t, 0)) : 0
  return {
    received: money(receivedNow),
    amountPaid: money(amountPaid),
    balance,
    change,
    isCredit: method === 'Credit' || balance > 0,
    paymentMethod,
    paymentSplit,
    problems,
  }
}

// The sentence for a sale that leaves money owing but names no customer.
export const CREDIT_NEEDS_CUSTOMER = 'Choose the customer: the balance owed is recorded against their account.'
