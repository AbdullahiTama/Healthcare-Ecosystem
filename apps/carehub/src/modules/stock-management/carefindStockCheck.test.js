// @vitest-environment node
// Which CareFind listings need a stock check (CODE_AUDIT A147 follow-up). The rule must stay CareFind's own.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STOCK_FRESH_DAYS, needsStockCheck, listingsToCheckPath, createCarefindStockCheckRepository, freshSince } from './carefindStockCheck'

const NOW = new Date('2026-12-20T12:00:00Z')
const daysAgo = (d) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

describe('needsStockCheck', () => {
  it('a figure with stock checked within 7 days is confirmed; older or never is not', () => {
    expect(needsStockCheck({ stock: 5, stock_checked_at: daysAgo(1) }, NOW)).toBe(false)
    expect(needsStockCheck({ stock: 5, stock_checked_at: daysAgo(7) }, NOW)).toBe(false)
    expect(needsStockCheck({ stock: 5, stock_checked_at: daysAgo(7.01) }, NOW)).toBe(true)
    expect(needsStockCheck({ stock: 5, stock_checked_at: null }, NOW)).toBe(true)
    expect(needsStockCheck({ stock: 5, stock_checked_at: 'not a date' }, NOW)).toBe(true)
  })
  it('out of stock never needs the prompt (CareFind says "Out of stock" whatever its date); unknown stock does', () => {
    expect(needsStockCheck({ stock: 0, stock_checked_at: null }, NOW)).toBe(false)
    expect(needsStockCheck({ stock: -2, stock_checked_at: daysAgo(40) }, NOW)).toBe(false)
    expect(needsStockCheck({ stock: null, stock_checked_at: null }, NOW)).toBe(true)
    expect(needsStockCheck(null, NOW)).toBe(false)
  })
})

describe('parity with CareFind', () => {
  it('uses the same number of days as CareFind (apps/carefind/src/lib/stockAvailability.js)', () => {
    const file = fileURLToPath(new URL('../../../../carefind/src/lib/stockAvailability.js', import.meta.url))
    const m = /export const STOCK_FRESH_DAYS = (\d+)/.exec(readFileSync(file, 'utf8'))
    expect(m && Number(m[1])).toBe(STOCK_FRESH_DAYS)
  })
  it('and the same interval as medicine search ranking (carefind_20270325)', () => {
    const file = fileURLToPath(new URL('../../../../../supabase/migrations/carefind_20270325_search_stock_freshness.sql', import.meta.url))
    expect(readFileSync(file, 'utf8')).toContain(`interval '${STOCK_FRESH_DAYS} days'`)
  })
})

describe('listingsToCheckPath', () => {
  it('asks the public listing view for this business only, with the same rule as a filter', () => {
    const path = listingsToCheckPath('biz-1', NOW)
    expect(path.startsWith('carefind_products?select=id,stock,stock_checked_at&business_id=eq.biz-1&and=')).toBe(true)
    expect(path.endsWith('&order=id.asc')).toBe(true)
    const rule = decodeURIComponent(/&and=([^&]+)/.exec(path)[1])
    expect(rule).toBe(`(or(stock.is.null,stock.gt.0),or(stock_checked_at.is.null,stock_checked_at.lt."${freshSince(NOW).toISOString()}"))`)
  })
})

describe('repository', () => {
  it('pages through every listing and keeps only those that need a check', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ id: `a${i}`, stock: 3, stock_checked_at: null }))
    const request = vi.fn()
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce([{ id: 'z1', stock: 3, stock_checked_at: daysAgo(30) }, { id: 'z2', stock: 3, stock_checked_at: daysAgo(1) }])
    const rows = await createCarefindStockCheckRepository(request).getListingsToCheck('biz-1', NOW)
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][0]).toContain('limit=1000&offset=1000')
    expect(rows).toHaveLength(1001)
    expect(rows.some((r) => r.id === 'z2')).toBe(false)
  })
  it('no business: no request', async () => {
    const request = vi.fn()
    expect(await createCarefindStockCheckRepository(request).getListingsToCheck(null)).toEqual([])
    expect(request).not.toHaveBeenCalled()
  })
})
