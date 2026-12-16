import { describe, it, expect } from 'vitest'
import { inPeriod, periodRange, periodDates, validatePeriod, periodLabel, periodSlug } from './periodFilter'

const now = new Date('2026-10-23T12:00:00Z')
const rows = [
  { id: 1, created_at: '2026-10-22T09:00:00Z' },
  { id: 2, created_at: '2026-09-05T09:00:00Z' },
  { id: 3, created_at: null },
]

describe('inPeriod', () => {
  it('works as an Array.filter callback wrapper for sales, purchases and ADR rows', () => {
    const opts = { period: 'month', month: '2026-10', now }
    expect(rows.filter(r => inPeriod(r, opts)).map(r => r.id)).toEqual([1])
  })
  it('uses a custom date accessor', () => {
    const opts = { period: 'month', month: '2026-09', now, dateOf: r => (r.id === 2 ? '2026-09-01' : '') }
    expect(rows.filter(r => inPeriod(r, opts)).map(r => r.id)).toEqual([2])
  })
  it('handles today, week, year and all', () => {
    // now is Friday 23 Oct; this week is Mon 19 to Sun 25 Oct.
    expect(inPeriod(rows[0], { period: 'today', now })).toBe(false)
    expect(inPeriod(rows[0], { period: 'week', now })).toBe(true)
    expect(inPeriod(rows[1], { period: 'week', now })).toBe(false)
    expect(inPeriod(rows[1], { period: 'year', now })).toBe(true)
    expect(inPeriod(rows[2], { period: 'all', now })).toBe(true)
  })
  it('does not throw on a missing date', () => {
    expect(() => inPeriod(rows[2], { period: 'month', month: '2026-10', now })).not.toThrow()
  })
})

describe('periodRange', () => {
  // 15:30 UTC = 16:30 Lagos, Monday 26 Oct 2026. Bounds are Lagos midnights as UTC instants.
  const now = new Date('2026-10-26T15:30:00Z')
  it('today is the Lagos business day', () => {
    expect(periodRange({ period: 'today', now })).toEqual({ from: '2026-10-25T23:00:00.000Z', to: '2026-10-26T23:00:00.000Z' })
  })
  it('month is the chosen month, December rolls the year', () => {
    expect(periodRange({ period: 'month', month: '2026-10', now })).toEqual({ from: '2026-09-30T23:00:00.000Z', to: '2026-10-31T23:00:00.000Z' })
    expect(periodRange({ period: 'month', month: '2026-12', now })).toEqual({ from: '2026-11-30T23:00:00.000Z', to: '2026-12-31T23:00:00.000Z' })
  })
  it('year is the current year; week runs Monday to Sunday, as in Sales & Accounts', () => {
    expect(periodRange({ period: 'year', now })).toEqual({ from: '2025-12-31T23:00:00.000Z', to: '2026-12-31T23:00:00.000Z' })
    expect(periodRange({ period: 'week', now })).toEqual({ from: '2026-10-25T23:00:00.000Z', to: '2026-11-01T23:00:00.000Z' })
  })
  it('all (or a bad month) has no bounds', () => {
    expect(periodRange({ period: 'all', now })).toEqual({ from: null, to: null })
    expect(periodRange({ period: 'month', month: 'oops', now })).toEqual({ from: null, to: null })
  })
  it('every row inPeriod accepts falls inside the range, at the Lagos midnight edges', () => {
    // Zone-less database times are UTC: 23:00 on 30 Sep is 00:00 on 1 Oct in Lagos.
    const rows = ['2026-09-30T22:59:59', '2026-09-30T23:00:00', '2026-10-31T22:59:59', '2026-10-31T23:00:00'].map((created_at) => ({ created_at }))
    const { from, to } = periodRange({ period: 'month', month: '2026-10', now })
    const accepted = rows.map((r) => inPeriod(r, { period: 'month', month: '2026-10', now }))
    expect(accepted).toEqual([false, true, true, false])
    for (const r of rows) {
      const t = new Date(r.created_at + 'Z').toISOString()
      expect(t >= from && t < to).toBe(inPeriod(r, { period: 'month', month: '2026-10', now }))
    }
  })
  it('a bare date (an expense date) is a business date as written', () => {
    expect(inPeriod({ date: '2026-10-26' }, { period: 'today', now, dateOf: (e) => e.date })).toBe(true)
    expect(inPeriod({ date: '2026-10-25' }, { period: 'today', now, dateOf: (e) => e.date })).toBe(false)
  })
})

// Day, chosen year and custom range (CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md): half-open [start, end) windows of
// Lagos midnights.
describe('day, year and custom periods', () => {
  const now = new Date('2026-10-26T15:30:00Z')   // Monday 26 Oct 2026, 16:30 in Lagos

  it('a day is one Lagos business day', () => {
    expect(periodRange({ period: 'day', day: '2026-10-01', now })).toEqual({ from: '2026-09-30T23:00:00.000Z', to: '2026-10-01T23:00:00.000Z' })
    expect(periodDates({ period: 'day', day: '2026-10-01', now })).toEqual({ from: '2026-10-01', to: '2026-10-02' })
  })

  it('a chosen year is 1 January to 1 January', () => {
    expect(periodRange({ period: 'year', year: '2025', now })).toEqual({ from: '2024-12-31T23:00:00.000Z', to: '2025-12-31T23:00:00.000Z' })
  })

  it('a custom range includes both dates; the end is the next day\'s midnight', () => {
    expect(periodRange({ period: 'custom', from: '2026-10-01', to: '2026-10-03', now })).toEqual({ from: '2026-09-30T23:00:00.000Z', to: '2026-10-03T23:00:00.000Z' })
    expect(periodDates({ period: 'custom', from: '2026-10-01', to: '2026-10-03', now })).toEqual({ from: '2026-10-01', to: '2026-10-04' })
  })

  it('rows at the Lagos midnight edges of a day', () => {
    const at = (t) => inPeriod({ created_at: t }, { period: 'day', day: '2026-10-01', now })
    expect([at('2026-09-30T22:59:59'), at('2026-09-30T23:00:00'), at('2026-10-01T22:59:59'), at('2026-10-01T23:00:00')]).toEqual([false, true, true, false])
  })

  it('an expense date is a business date as written', () => {
    const opts = { period: 'custom', from: '2026-10-01', to: '2026-10-03', now, dateOf: (e) => e.date }
    expect(['2026-09-30', '2026-10-01', '2026-10-03', '2026-10-04'].map((date) => inPeriod({ date }, opts))).toEqual([false, true, true, false])
  })

  it('unreadable choices have no window', () => {
    expect(periodRange({ period: 'day', day: '2026-02-30', now })).toEqual({ from: null, to: null })
    expect(periodRange({ period: 'year', year: '26', now })).toEqual({ from: null, to: null })
    expect(periodRange({ period: 'custom', from: '2026-10-05', to: '2026-10-01', now })).toEqual({ from: null, to: null })
  })
})

describe('validatePeriod', () => {
  const now = new Date('2026-10-26T15:30:00Z')
  const v = (sel) => validatePeriod(sel, { now })
  it('accepts the fixed periods and valid choices', () => {
    for (const sel of [{ period: 'today' }, { period: 'week' }, { period: 'all' }, { period: 'day', day: '2026-10-26' }, { period: 'month', month: '2026-10' },
      { period: 'year', year: '2026' }, { period: 'year' }, { period: 'custom', from: '2026-10-01', to: '2026-10-01' }, { period: 'custom', from: '2026-10-01', to: '2026-12-31' }]) {
      expect(v(sel)).toBeNull()
    }
  })
  it('says what to fix', () => {
    expect(v({ period: 'day', day: '' })).toBe('Choose a day.')
    expect(v({ period: 'day', day: '2026-02-30' })).toBe('That day is not a valid date.')
    expect(v({ period: 'day', day: '2026-10-27' })).toBe('Choose a day that is not in the future.')
    expect(v({ period: 'month', month: '' })).toBe('Choose a month.')
    expect(v({ period: 'month', month: '2026-13' })).toBe('That month is not valid.')
    expect(v({ period: 'month', month: '2026-11' })).toBe('Choose a month that is not in the future.')
    expect(v({ period: 'year', year: '26' })).toMatch(/four digits/)
    expect(v({ period: 'year', year: '1999' })).toBe('Choose a year from 2000.')
    expect(v({ period: 'year', year: '2027' })).toBe('Choose a year that is not in the future.')
    expect(v({ period: 'custom', from: '2026-10-01', to: '' })).toBe('Choose both a start date and an end date.')
    expect(v({ period: 'custom', from: '2026-10-05', to: '2026-10-01' })).toBe('The start date must be on or before the end date.')
    expect(v({ period: 'custom', from: '2026-10-27', to: '2026-10-30' })).toBe('The start date cannot be in the future.')
    expect(v({ period: 'nonsense' })).toBe('Choose a period.')
  })
  it('the business day decides "the future", not the device: 23:30 UTC on 26 Oct is 27 Oct in Lagos', () => {
    expect(validatePeriod({ period: 'day', day: '2026-10-27' }, { now: new Date('2026-10-26T23:30:00Z') })).toBeNull()
  })
})

describe('periodLabel / periodSlug', () => {
  const now = new Date('2026-10-26T15:30:00Z')
  it('names the period shown', () => {
    expect(periodLabel({ period: 'day', day: '2026-10-01' }, { now })).toBe('1 October 2026')
    expect(periodLabel({ period: 'month', month: '2026-10' }, { now })).toBe('October 2026')
    expect(periodLabel({ period: 'year', year: '2025' }, { now })).toBe('2025')
    expect(periodLabel({ period: 'custom', from: '2026-10-01', to: '2026-10-03' }, { now })).toBe('1 October 2026 to 3 October 2026')
    expect(periodLabel({ period: 'today' }, { now })).toBe('Today (26 October 2026)')
    expect(periodLabel({ period: 'week' }, { now })).toBe('This week (26 October 2026 to 1 November 2026)')
    expect(periodLabel({ period: 'all' }, { now })).toBe('All time')
    expect(periodLabel({ period: 'custom', from: '2026-10-05', to: '2026-10-01' }, { now })).toBe('')
  })
  it('gives a file-safe name', () => {
    expect(periodSlug({ period: 'month', month: '2026-10' }, { now })).toBe('2026-10')
    expect(periodSlug({ period: 'day', day: '2026-10-01' }, { now })).toBe('2026-10-01')
    expect(periodSlug({ period: 'custom', from: '2026-10-01', to: '2026-10-03' }, { now })).toBe('2026-10-01_to_2026-10-03')
    expect(periodSlug({ period: 'all' }, { now })).toBe('all')
  })
})
