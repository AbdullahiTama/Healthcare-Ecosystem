// A147: one availability rule, dated. "In stock" only for a recently confirmed figure.
import { STOCK_FRESH_DAYS, isConfirmedAvailable, stockAgeLabel, stockAvailability } from './stockAvailability'

const NOW = new Date('2027-01-20T15:00:00')
const ago = (days, hours = 0) => new Date(NOW.getTime() - days * 86400e3 - hours * 3600e3).toISOString()

describe('stockAvailability', () => {
  it('unknown stock says nothing', () => {
    expect(stockAvailability({ stock: null }, NOW)).toBeNull()
    expect(stockAvailability({}, NOW)).toBeNull()
  })

  it('a recent positive figure is In stock, or Low at the seller\'s own reorder level, with its date', () => {
    expect(stockAvailability({ stock: 25, reorder_level: 10, stock_checked_at: ago(2) }, NOW)).toEqual({ key: 'in', label: 'In stock', detail: 'Updated 2 days ago', tone: 'success' })
    expect(stockAvailability({ stock: 10, reorder_level: 10, stock_checked_at: ago(0, 1) }, NOW)).toMatchObject({ key: 'low', label: 'Low stock', detail: 'Updated today' })
    expect(stockAvailability({ stock: 3, stock_checked_at: ago(1) }, NOW)).toMatchObject({ key: 'in', detail: 'Updated yesterday' })
  })

  it(`past ${STOCK_FRESH_DAYS} days a positive figure is never "In stock": it is shown as old, with a prompt to confirm`, () => {
    expect(stockAvailability({ stock: 40, stock_checked_at: ago(STOCK_FRESH_DAYS, 1) }, NOW)).toMatchObject({ key: 'stale', label: 'Last recorded in stock', tone: 'warning' })
    expect(stockAvailability({ stock: 40, stock_checked_at: ago(21) }, NOW).detail).toBe('Updated 3 weeks ago · confirm with the seller')
  })

  it('a positive figure with no stock history says it is not confirmed', () => {
    expect(stockAvailability({ stock: 40, stock_checked_at: null }, NOW)).toEqual({ key: 'unconfirmed', label: 'Stock not confirmed', detail: 'Confirm with the seller', tone: 'neutral' })
    expect(stockAvailability({ stock: 40, stock_checked_at: 'garbage' }, NOW).key).toBe('unconfirmed')
  })

  it('zero or less is Out of stock, dated when known', () => {
    expect(stockAvailability({ stock: 0, stock_checked_at: ago(4) }, NOW)).toMatchObject({ key: 'out', label: 'Out of stock', detail: 'Updated 4 days ago' })
    expect(stockAvailability({ stock: -1 }, NOW)).toMatchObject({ key: 'out', detail: null })
  })

  it('only a recent positive figure counts as confirmed available', () => {
    expect(isConfirmedAvailable({ stock: 2, stock_checked_at: ago(1) }, NOW)).toBe(true)
    expect(isConfirmedAvailable({ stock: 2, stock_checked_at: ago(30) }, NOW)).toBe(false)
    expect(isConfirmedAvailable({ stock: 2 }, NOW)).toBe(false)
    expect(isConfirmedAvailable({ stock: 0, stock_checked_at: ago(1) }, NOW)).toBe(false)
  })
})

describe('stockAgeLabel', () => {
  it('counts calendar days, then weeks, then gives the date', () => {
    expect(stockAgeLabel(new Date('2027-01-20T01:00:00'), NOW)).toBe('today')
    expect(stockAgeLabel(new Date('2027-01-19T23:00:00'), NOW)).toBe('yesterday')
    expect(stockAgeLabel(new Date('2027-01-07T12:00:00'), NOW)).toBe('13 days ago')
    expect(stockAgeLabel(new Date('2027-01-06T12:00:00'), NOW)).toBe('2 weeks ago')
    expect(stockAgeLabel(new Date('2026-10-12T12:00:00'), NOW)).toMatch(/^on 12 Oct 2026$/)
    expect(stockAgeLabel(null, NOW)).toBeNull()
  })
})
