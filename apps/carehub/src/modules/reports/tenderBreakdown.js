// ── Revenue by payment method: money received, by the method it came in ──────
// Pure, pinned by tenderBreakdown.test.js. A sale's revenue is split over what was actually received for it (the
// payment ledger: a split sale counts once under each of its tenders, a later repayment under the method it came by)
// and what is still owed. Credit is not a payment, so it is its own line. Nothing is counted twice and nothing is
// left out: for every sale the parts add up to exactly saleNet(sale), so the lines add up to total revenue.
//
// Refunds come off the method they were paid back by, when the sale has that much of it, else off its largest one:
// the lines say how the revenue that was KEPT was paid.
import { ownMethods, saleNet, saleOutstanding, saleReceived, tillByMethod } from '../pos/salesReport'
import { methodName } from '../../lib/paymentLedger'

export const TENDERS = Object.freeze(['Cash', 'Transfer', 'POS', 'Unspecified'])
export const CREDIT_LABEL = 'Credit outstanding'

const kobo = (v) => Math.round((Number(v) || 0) * 100)
// A business's own payment method is its own line, by the name it had when the money was received.
const known = (m) => (!m || m === 'credit' || m === 'total' ? 'Unspecified' : m)
const add = (o, m, k) => { o[m] = (Object.hasOwn(o, m) ? o[m] : 0) + k }

// Ledger lines (one per payment and method) by sale id.
export function linesBySale(lines = []) {
  const out = {}
  for (const l of lines || []) (out[l.sale_id] ||= []).push(l)
  return out
}

// Sales whose loaded lines do not explain what was received (paid off after the period ended): read on their own.
export const salesMissingLines = (sales = [], bySale = {}) => sales
  .filter((s) => kobo(saleReceived(s)) > (bySale[s.id] || []).reduce((n, l) => n + (l.kind === 'refund' ? 0 : kobo(l.amount)), 0))
  .map((s) => s.id)

// One sale: { Cash, Transfer, POS, Unspecified, credit } in naira, adding up to saleNet(sale). Without ledger lines the
// sale's own method and split are used.
export function saleTenders(sale, lines) {
  const held = { Cash: 0, Transfer: 0, POS: 0, Unspecified: 0 }
  const back = []
  if (lines?.length) {
    for (const l of lines) {
      if (l.kind === 'refund') back.push([known(l.method), kobo(l.amount)])
      else add(held, known(l.method), kobo(l.amount))
    }
  } else {
    const t = tillByMethod(sale)
    for (const m of [...TENDERS, ...ownMethods(t)]) held[m] = kobo(t[m])
  }
  const net = kobo(saleNet(sale))
  const credit = Math.min(kobo(saleOutstanding(sale)), net)
  const target = net - credit
  const all = Object.keys(held)
  let extra = all.reduce((n, m) => n + held[m], 0) - target
  const take = (m, most) => { const k = Math.max(Math.min(Object.hasOwn(held, m) ? held[m] : 0, most, extra), 0); if (k) held[m] -= k; extra -= k }
  for (const [m, k] of back) take(m, k)
  for (const m of [...all].sort((a, b) => held[b] - held[a])) take(m, Infinity)
  if (extra < 0) held.Unspecified -= extra // received, but not by any recorded payment
  return { ...Object.fromEntries(all.map((m) => [m, held[m] / 100])), credit: credit / 100 }
}

// The whole period: { lines: [{ id, label, value }], total }, largest first, credit last.
export function tenderBreakdown(sales = [], bySale = {}) {
  const sum = { Cash: 0, Transfer: 0, POS: 0, Unspecified: 0, credit: 0 }
  for (const s of sales) {
    const t = saleTenders(s, bySale[s.id])
    for (const k of Object.keys(t)) add(sum, k, kobo(t[k]))
  }
  const lines = Object.keys(sum).filter((m) => m !== 'credit' && sum[m] > 0).sort((a, b) => sum[b] - sum[a]).map((m) => ({ id: m, label: methodName(m), value: sum[m] / 100 }))
  if (sum.credit > 0) lines.push({ id: 'credit', label: CREDIT_LABEL, value: sum.credit / 100 })
  return { lines, total: Object.values(sum).reduce((n, k) => n + k, 0) / 100 }
}
