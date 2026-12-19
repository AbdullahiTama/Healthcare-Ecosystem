// Sales performance on the dashboard: the last 7 or 30 complete business days
// against the same number of days just before them.
//
// No arithmetic of its own: every figure comes from the Sales & Accounts rules
// (salesReport.reportView → summarise), applied to each period's rows, so a
// total here is the total Sales & Accounts shows for the same dates. Only
// completed sales count (held, resumed and deleted rows never do), money
// received is the payment ledger by the day it was received, and days are
// business days (Africa/Lagos, lib/businessDay.js).
//
// Complete days only, ending yesterday: today is still being sold, and a part
// day compared with a whole one would read as a fall every morning. Today has
// its own card ("Sales today") above.
import { periodRange, reportView, parseItems, isCompletedSale } from '../pos/salesReport'
import { businessDateOf } from '../../lib/businessDay'
import { addDays, datesBetween, isIsoDay } from '../../lib/datePeriods'

export const TREND_RANGES = Object.freeze([
  { key: '7', days: 7, label: '7 days' },
  { key: '30', days: 30, label: '30 days' },
])

// The two periods for `days` complete days ending the day before `today`:
//   current  [today − days, today − 1]
//   previous [today − 2·days, today − days − 1]
// and the one [start, end) read that covers both (so one query, not two).
export function trendWindows(today, days) {
  const n = Math.max(1, Math.floor(Number(days) || 0))
  if (!isIsoDay(today)) return { days: n, current: null, previous: null, range: null }
  const current = { from: addDays(today, -n), to: addDays(today, -1) }
  const previous = { from: addDays(today, -2 * n), to: addDays(today, -n - 1) }
  const range = periodRange('custom', { from: previous.from, to: current.to })
  return { days: n, current, previous, range }
}

const inDates = (date, { from, to }) => !!date && date >= from && date <= to

// The rows of `data` (useSalesReportData) that belong to one period: sales by
// the day they were made, ledger payments by the day the money came in.
export function periodData(data, window) {
  if (!data) return null
  return {
    ...data,
    sales: (data.sales || []).filter((s) => inDates(businessDateOf(s.created_at), window)),
    payments: (data.payments || []).filter((p) => inDates(businessDateOf(p.received_at), window)),
  }
}

const round2 = (v) => Math.round(v * 100) / 100

// Percentage change from `previous` to `current`, one decimal. null when there
// is nothing to compare with (a rise from zero has no percentage).
export function percentChange(current, previous) {
  const c = Number(current)
  const p = Number(previous)
  if (!Number.isFinite(c) || !Number.isFinite(p) || p === 0) return null
  return Math.round(((c - p) / Math.abs(p)) * 1000) / 10
}

// Daily total sales (the summary's gross "Total sales") for each date of a
// period, zero on a day with no sale so the line does not skip days.
export function dailyTotals(sales, window) {
  const byDay = {}
  for (const s of sales || []) {
    if (!isCompletedSale(s)) continue
    const d = businessDateOf(s.created_at)
    if (!inDates(d, window)) continue
    byDay[d] = (byDay[d] || 0) + (Number(s.total) || 0)
  }
  return datesBetween(window.from, window.to).map((date) => ({ date, value: round2(byDay[date] || 0) }))
}

// What each product sold for in a set of completed sales: unit price × quantity,
// with the sale's discount shared across its lines in proportion (the same rule
// a refund uses, refundReturns.suggestedRefund), so the lines of a sale add up
// to its total. Highest first; `limit` rows.
export function topProducts(sales, limit = 5) {
  const byKey = new Map()
  for (const s of sales || []) {
    if (!isCompletedSale(s)) continue
    const lines = parseItems(s.items)
    const subtotal = lines.reduce((n, it) => n + (Number(it?.price) || 0) * (Number(it?.qty) || 0), 0)
    const total = Number(s.total) || 0
    const factor = subtotal > 0 ? Math.min(1, Math.max(0, total / subtotal)) : 0
    for (const it of lines) {
      const qty = Number(it?.qty) || 0
      if (qty <= 0) continue
      const key = String(it.id ?? it.product_id ?? 'name:' + String(it.name || '').trim().toLowerCase())
      const row = byKey.get(key) || { id: key, label: String(it.name || 'Item'), value: 0, qty: 0 }
      row.value += (Number(it.price) || 0) * qty * factor
      row.qty += qty
      byKey.set(key, row)
    }
  }
  return [...byKey.values()]
    .map((r) => ({ ...r, value: round2(r.value) }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .slice(0, limit)
}

// Everything the Sales performance section shows, from one read covering both
// periods. `filters` scopes it like Sales & Accounts (a cashier's own sales).
export function salesTrend(data, { current, previous }, filters) {
  if (!data || !current) return null
  const now = reportView(periodData(data, current), filters)
  const before = reportView(periodData(data, previous), filters)
  const avg = (sum) => (sum.transactions > 0 ? round2(sum.totalSales / sum.transactions) : 0)
  const kpis = {
    sales: { value: now.summary.totalSales, previous: before.summary.totalSales },
    transactions: { value: now.summary.transactions, previous: before.summary.transactions },
    average: { value: avg(now.summary), previous: avg(before.summary) },
    received: { value: now.summary.netReceived, previous: before.summary.netReceived },
  }
  for (const k of Object.values(kpis)) k.change = percentChange(k.value, k.previous)
  return {
    kpis,
    refunds: now.summary.refunds.total,
    estimated: now.summary.estimated,
    current: dailyTotals(now.sales, current),
    previous: dailyTotals(before.sales, previous),
    received: now.summary.received,
    topProducts: topProducts(now.sales),
    empty: now.summary.transactions === 0 && before.summary.transactions === 0 && now.summary.received.total === 0,
  }
}
