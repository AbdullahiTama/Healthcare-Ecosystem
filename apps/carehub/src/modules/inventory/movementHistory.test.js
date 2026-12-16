import { describe, it, expect } from 'vitest'
import { MOVEMENT_FILTERS, filterTypes, movementTypeLabel, summaryTiles, pageRange, ledgerStartNote } from './movementHistory'

describe('movement history words', () => {
  it('every ledger type the database allows is in exactly one filter', () => {
    const allowed = ['opening', 'purchase_receipt', 'sale', 'sale_reversal', 'return_restock', 'return_writeoff', 'adjustment', 'write_off', 'transfer', 'tracking_change', 'correction', 'dispense']
    const covered = MOVEMENT_FILTERS.flatMap((f) => f.types)
    expect([...covered].sort()).toEqual([...allowed].sort())
    expect(new Set(covered).size).toBe(covered.length)
  })
  it('all movements asks for no type filter; an unknown key falls back to all', () => {
    expect(filterTypes('all')).toEqual([])
    expect(filterTypes('nope')).toEqual([])
    expect(filterTypes('sold')).toEqual(['sale', 'sale_reversal'])
  })
  it('labels types, and shows an unknown one as written', () => {
    expect(movementTypeLabel('purchase_receipt')).toBe('Received')
    expect(movementTypeLabel('return_restock')).toBe('Returned to stock')
    expect(movementTypeLabel('new_kind')).toBe('New kind')
    expect(movementTypeLabel(null)).toBe('Movement')
  })
})

describe('summaryTiles', () => {
  const s = { current_stock: 40, opening_stock: null, closing_stock: 40, received: 50, sold: 12, returned: 2, adjustments: -1, written_off: 0, returned_damaged: 1, returned_expired: 0, transfer_in: 0, transfer_out: 0, dispensed: 0 }
  it('an unknown opening stock is shown as unknown (null), never 0', () => {
    const t = Object.fromEntries(summaryTiles(s).map((x) => [x.key, x.value]))
    expect(t.opening).toBeNull()
    expect(t).toMatchObject({ current: 40, received: 50, sold: 12, returned: 2, adjustments: -1, damaged: 1, closing: 40 })
  })
  it('transfers and dispensing appear only when they happened', () => {
    expect(summaryTiles(s).map((x) => x.key)).not.toContain('transfer_in')
    expect(summaryTiles({ ...s, transfer_in: 3, dispensed: 2 }).map((x) => x.key)).toEqual(expect.arrayContaining(['transfer_in', 'transfer_out', 'dispensed']))
  })
  it('no summary, no tiles', () => { expect(summaryTiles(null)).toEqual([]) })
})

describe('pageRange / ledgerStartNote', () => {
  it('describes the page', () => {
    expect(pageRange({ offset: 50, limit: 50, total: 120, shown: 50 })).toBe('Showing 51–100 of 120')
    expect(pageRange({ offset: 100, limit: 50, total: 120, shown: 20 })).toBe('Showing 101–120 of 120')
    expect(pageRange({ offset: 0, limit: 50, total: 0 })).toBe('No movements')
  })
  it('says when stock predates the ledger, without inventing a row', () => {
    expect(ledgerStartNote({ current_stock: 10, first_movement_at: null })).toMatch(/before CareHub kept a stock history/)
    expect(ledgerStartNote({ current_stock: 0, first_movement_at: null })).toBe('')
    expect(ledgerStartNote({ current_stock: 10, first_movement_at: '2026-01-01T00:00:00Z' })).toBe('')
  })
})
