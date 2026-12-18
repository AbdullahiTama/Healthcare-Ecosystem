import { describe, it, expect } from 'vitest'
import { trendWindows, periodData, percentChange, dailyTotals, topProducts, salesTrend } from '../salesTrend'
import { reportView } from '../../pos/salesReport'
import { addDays, datesBetween } from '../../../lib/datePeriods'

const TODAY = '2026-12-17'

function sale(id, createdAt, total, extra = {}) {
  return { id, created_at: createdAt, total, amount_paid: total, status: 'completed', is_on_hold: false, payment_method: 'Cash', items: [], ...extra }
}
function payment(id, saleId, receivedAt, amount, extra = {}) {
  return { id, sale_id: saleId, received_at: receivedAt, amount, method: 'Cash', kind: 'sale', ...extra }
}
function data(sales, payments = []) {
  return { sales, payments, salesById: Object.fromEntries(sales.map((s) => [s.id, s])), shifts: [], ledgerAvailable: true, shiftsAvailable: true }
}

describe('salesTrend: periods', () => {
  it('lists every date of a range across a year end, and nothing for an unreadable one', () => {
    expect(datesBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
    expect(datesBetween('2026-12-30', '2026-12-29')).toEqual([])
    expect(datesBetween('nope', '2026-12-29')).toEqual([])
    expect(trendWindows('', 7).range).toBeNull()
  })

  it('compares N complete days ending yesterday with the N days just before, in one business-day read', () => {
    const w = trendWindows(TODAY, 7)
    expect(w.current).toEqual({ from: '2026-12-10', to: '2026-12-16' })
    expect(w.previous).toEqual({ from: '2026-12-03', to: '2026-12-09' })
    // Lagos midnight (UTC+1): the read starts at the first day of the previous period and ends where today starts,
    // so today's part-day is never compared with a whole day.
    expect(w.range.start.toISOString()).toBe('2026-12-02T23:00:00.000Z')
    expect(w.range.end.toISOString()).toBe('2026-12-16T23:00:00.000Z')
    const w30 = trendWindows(TODAY, 30)
    expect(datesBetween(w30.current.from, w30.current.to)).toHaveLength(30)
    expect(datesBetween(w30.previous.from, w30.previous.to)).toHaveLength(30)
    expect(addDays(w30.previous.to, 1)).toBe(w30.current.from)
  })

  it('puts a sale on its business day, not its UTC day', () => {
    const w = trendWindows(TODAY, 7)
    // 23:30 UTC on the 9th is 00:30 on the 10th in Lagos: the first day of the current period.
    const d = data([sale('a', '2026-12-09T23:30:00Z', 100), sale('b', '2026-12-09T22:30:00Z', 50)])
    expect(periodData(d, w.current).sales.map((s) => s.id)).toEqual(['a'])
    expect(periodData(d, w.previous).sales.map((s) => s.id)).toEqual(['b'])
  })
})

describe('salesTrend: figures', () => {
  it('works out a percentage only when there is something to compare with', () => {
    expect(percentChange(150, 100)).toBe(50)
    expect(percentChange(50, 200)).toBe(-75)
    expect(percentChange(1, 3)).toBe(-66.7)
    expect(percentChange(100, 0)).toBeNull()
    expect(percentChange(0, 0)).toBeNull()
  })

  it('totals each day of the period, with zero on days with no sale and only completed sales counted', () => {
    const w = { from: '2026-12-14', to: '2026-12-16' }
    const rows = dailyTotals([
      sale('a', '2026-12-14T09:00:00Z', 1000),
      sale('b', '2026-12-14T10:00:00Z', 250.5),
      sale('held', '2026-12-16T10:00:00Z', 999, { is_on_hold: true }),
      sale('deleted', '2026-12-16T11:00:00Z', 999, { status: 'deleted' }),
      sale('late', '2026-12-16T23:30:00Z', 70), // the 17th in Lagos: outside the period
    ], w)
    expect(rows).toEqual([
      { date: '2026-12-14', value: 1250.5 },
      { date: '2026-12-15', value: 0 },
      { date: '2026-12-16', value: 0 },
    ])
  })

  it('values products at price × quantity with the sale discount shared across its lines', () => {
    const items = JSON.stringify([
      { id: 'p1', name: 'Amoxil', price: 1000, qty: 2 },
      { id: 'p2', name: 'Panadol', price: 500, qty: 4 },
    ])
    // Subtotal 4000, discounted to 3000: each line keeps 75% of its value.
    const rows = topProducts([
      sale('a', '2026-12-14T09:00:00Z', 3000, { subtotal: 4000, items }),
      sale('b', '2026-12-14T10:00:00Z', 500, { items: [{ id: 'p2', name: 'Panadol', price: 500, qty: 1 }] }),
      sale('held', '2026-12-14T11:00:00Z', 9000, { is_on_hold: true, items: [{ id: 'p3', name: 'Held item', price: 9000, qty: 1 }] }),
    ])
    expect(rows).toEqual([
      { id: 'p2', label: 'Panadol', value: 2000, qty: 5 },
      { id: 'p1', label: 'Amoxil', value: 1500, qty: 2 },
    ])
    // The lines add up to the sales' totals.
    expect(rows.reduce((n, r) => n + r.value, 0)).toBe(3500)
  })

  it('matches Sales & Accounts for each period and compares them', () => {
    const w = trendWindows(TODAY, 7)
    const sales = [
      sale('c1', '2026-12-15T09:00:00Z', 3000),
      sale('c2', '2026-12-16T09:00:00Z', 1000, { refunded_amount: 200 }),
      sale('p1', '2026-12-05T09:00:00Z', 2000),
      sale('h', '2026-12-15T10:00:00Z', 5000, { is_on_hold: true }),
    ]
    const payments = [
      payment('x1', 'c1', '2026-12-15T09:00:00Z', 3000),
      payment('x2', 'c2', '2026-12-16T09:00:00Z', 1000, { method: 'Transfer' }),
      payment('r2', 'c2', '2026-12-16T12:00:00Z', 200, { kind: 'refund' }),
      payment('x3', 'p1', '2026-12-05T09:00:00Z', 2000),
    ]
    const d = data(sales, payments)
    const t = salesTrend(d, w)
    // The same numbers Sales & Accounts shows for a custom range of those days.
    expect(t.kpis.sales.value).toBe(reportView(periodData(d, w.current)).summary.totalSales)
    expect(t.kpis.sales).toEqual({ value: 4000, previous: 2000, change: 100 })
    expect(t.kpis.transactions).toEqual({ value: 2, previous: 1, change: 100 })
    expect(t.kpis.average).toEqual({ value: 2000, previous: 2000, change: 0 })
    expect(t.kpis.received).toEqual({ value: 3800, previous: 2000, change: 90 })
    expect(t.refunds).toBe(200)
    expect(t.received).toMatchObject({ total: 4000, Cash: 3000, Transfer: 1000 })
    expect(t.current).toHaveLength(7)
    expect(t.current.find((p) => p.date === '2026-12-15').value).toBe(3000)
    expect(t.previous.find((p) => p.date === '2026-12-05').value).toBe(2000)
    expect(t.empty).toBe(false)
  })

  it('reports an empty pair of periods as empty, and nothing at all before the data arrives', () => {
    expect(salesTrend(null, trendWindows(TODAY, 7))).toBeNull()
    const t = salesTrend(data([]), trendWindows(TODAY, 7))
    expect(t.empty).toBe(true)
    expect(t.kpis.sales.change).toBeNull()
    expect(t.current.every((p) => p.value === 0)).toBe(true)
  })
})
