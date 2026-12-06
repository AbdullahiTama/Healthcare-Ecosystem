// Pharmacy feedback 2026-12, item 3: the reorder level is the user's. A typed 0 used to become 5 (`parseInt(x) || 5`)
// and every screen read `p.reorder_level || 5`, so products still on the shelf showed as running low.
import { describe, it, expect } from 'vitest'
import { DEFAULT_REORDER_LEVEL, reorderLevelOf, parseReorderLevel, isLowStock } from './reorderLevel'
import { stockStatus } from '../modules/inventory/inventoryStats'
import { filterByAlerts } from '../modules/inventory/inventoryFilters'
import { toImportProduct } from '../modules/inventory/csvImport'
import { toInventoryExportRow } from '../modules/inventory/inventoryExport'

describe('reorder level', () => {
  it('keeps 0 and any whole number; uses 1 only when nothing is stored', () => {
    expect(DEFAULT_REORDER_LEVEL).toBe(1)
    expect(reorderLevelOf({ reorder_level: 0 })).toBe(0)
    expect(reorderLevelOf({ reorder_level: 12 })).toBe(12)
    expect(reorderLevelOf({ reorder_level: '3' })).toBe(3)
    expect(reorderLevelOf({ reorder_level: null })).toBe(1)
    expect(reorderLevelOf({})).toBe(1)
    expect(reorderLevelOf({ reorder_level: -2 })).toBe(1)
  })

  it('parses a form field: blank is 1, 0 stays 0, anything else not whole is refused (null)', () => {
    expect(parseReorderLevel('')).toBe(1)
    expect(parseReorderLevel('  ')).toBe(1)
    expect(parseReorderLevel(undefined)).toBe(1)
    expect(parseReorderLevel('0')).toBe(0)
    expect(parseReorderLevel(0)).toBe(0)
    expect(parseReorderLevel('7')).toBe(7)
    expect(parseReorderLevel('-1')).toBeNull()
    expect(parseReorderLevel('2.5')).toBeNull()
    expect(parseReorderLevel('abc')).toBeNull()
  })

  it('low stock: stock left and at or under the level; a level of 0 is never low; services never low', () => {
    expect(isLowStock({ stock: 3, reorder_level: 0 })).toBe(false)
    expect(isLowStock({ stock: 3, reorder_level: 3 })).toBe(true)
    expect(isLowStock({ stock: 4, reorder_level: 3 })).toBe(false)
    expect(isLowStock({ stock: 0, reorder_level: 3 })).toBe(false) // out of stock, not low
    // Nothing stored: the default 1, not 5.
    expect(isLowStock({ stock: 3 })).toBe(false)
    expect(isLowStock({ stock: 1 })).toBe(true)
    expect(isLowStock({ stock: 1, reorder_level: 5, category: 'Services' })).toBe(false)
  })

  it('Inventory figures follow the same rule', () => {
    const products = [{ id: 'a', stock: 3, reorder_level: 0 }, { id: 'b', stock: 2, reorder_level: 5 }, { id: 'c', stock: 4 }]
    // The Running low alert in Inventory's Filters (inventoryFilters.js).
    expect(filterByAlerts(products, ['low']).map(p => p.id)).toEqual(['b'])
    expect(stockStatus({ stock: 3, reorder_level: 0 })).toBe('In stock')
  })

  it('an uploaded row keeps 0; a blank column gives 1', () => {
    const row = (reorder) => toImportProduct({ name: 'Tonic', price: '100', stock: '10', reorder_level: reorder }).product.reorder_level
    expect(row('0')).toBe(0)
    expect(row('')).toBe(1)
  })

  it('the export shows the level as stored, 0 included', () => {
    const r = toInventoryExportRow({ name: 'Tonic', stock: 10, reorder_level: 0, category: 'Medicines' })
    expect(r.reorder_level).toBe(0)
  })
})
