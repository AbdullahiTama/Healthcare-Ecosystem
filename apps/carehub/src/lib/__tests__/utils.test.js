import { describe, it, expect, afterEach, vi } from 'vitest'
import { fmt, fmtDate, todayDate, currentMonth, genId, businessIcon, businessName } from '../utils.js'

describe('value formatting', () => {
  it('formats numbers as naira with thousands separators', () => {
    expect(fmt(1234)).toMatch(/^\u20A6/)
    expect(fmt(1234)).toContain('1,234')
  })

  it('treats zero, null and undefined as ₦0', () => {
    expect(fmt(0)).toBe('₦0')
    expect(fmt(null)).toBe('₦0')
    expect(fmt(undefined)).toBe('₦0')
  })

  it('renders a plain label for missing dates', () => {
    expect(fmtDate(null)).toBe('Not recorded')
    expect(fmtDate(undefined)).toBe('Not recorded')
  })
})

// todayDate() is the business date in Lagos (businessDay.js), not the machine's date: the clock is pinned so the
// test means the same at every hour (it used to fail between 23:00 and 24:00 UTC, 00:00–01:00 in Lagos).
describe('date helpers', () => {
  const at = (iso) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)) }
  afterEach(() => { vi.useRealTimers() })

  it('returns today as YYYY-MM-DD, the business date in Lagos', () => {
    at('2026-12-16T11:00:00Z') // 12:00 in Lagos
    expect(todayDate()).toBe('2026-12-16')
  })

  it('is already the next day in Lagos when it is still the evening before in UTC', () => {
    at('2026-12-16T23:30:00Z') // 00:30 on the 17th in Lagos
    expect(todayDate()).toBe('2026-12-17')
    at('2026-12-16T22:59:59Z') // 23:59:59 on the 16th in Lagos
    expect(todayDate()).toBe('2026-12-16')
  })

  it('returns the current month as YYYY-MM, in Lagos too', () => {
    at('2026-12-31T23:30:00Z') // 00:30 on 1 January in Lagos
    expect(currentMonth()).toBe('2027-01')
    at('2026-12-16T11:00:00Z')
    expect(currentMonth()).toBe('2026-12')
  })
})

describe('transaction ids', () => {
  it('generates a prefixed 6-digit id', () => {
    expect(genId('TXN')).toMatch(/^TXN\d{6}$/)
    expect(genId()).toMatch(/^TXN\d{6}$/) // defaults to the TXN prefix
    expect(genId('INV-')).toMatch(/^INV-\d{6}$/)
  })
})

describe('business taxonomy helpers', () => {
  it('resolves a known business type to its display name', () => {
    expect(businessName('pharmacy')).toBe('Pharmacies')
    expect(businessName('hospital')).toBe('Hospitals')
  })

  it('falls back gracefully for an unknown type', () => {
    expect(businessName('nope')).toBe('Healthcare')
    expect(businessIcon('nope')).toBeTruthy()
  })

  it('resolves an icon for known types', () => {
    expect(businessIcon('skincare')).toBeTruthy()
    expect(businessIcon('pharmacy')).toBeTruthy()
  })
})