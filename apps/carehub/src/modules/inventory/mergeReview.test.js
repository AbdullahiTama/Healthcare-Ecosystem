import { describe, it, expect } from 'vitest'
import { groupBarcodes, hasBarcodeConflict, describeForReview, groupMerges, describeRestore } from './mergeReview'

describe('barcodes in a duplicate group', () => {
  it('two different barcodes are two products (the 2026-11-30 diclofenac group)', () => {
    const group = [{ barcode: '8906009238524' }, { barcode: ' 6156000152769 ' }, { barcode: '' }]
    expect(groupBarcodes(group)).toEqual(['8906009238524', '6156000152769'])
    expect(hasBarcodeConflict(group)).toBe(true)
  })

  it('one barcode, the same barcode twice, or none is not a conflict', () => {
    expect(hasBarcodeConflict([{ barcode: '615' }, { barcode: null }])).toBe(false)
    expect(hasBarcodeConflict([{ barcode: '615' }, { barcode: '615 ' }])).toBe(false)
    expect(hasBarcodeConflict([{}, { barcode: '' }])).toBe(false)
  })
})

describe('describeForReview', () => {
  it('shows the strength the rule reads (name, else generic name) and the barcode', () => {
    expect(describeForReview({ name: 'Amoxil 0.5g', generic_name: 'amoxicillin', barcode: ' 123 ' })).toEqual({ strength: '500mg', barcode: '123' })
    expect(describeForReview({ name: 'Ciprotab', generic_name: 'Ciprofloxacin 500MG' })).toEqual({ strength: '500mg', barcode: null })
    expect(describeForReview({ name: 'Water for injection' })).toEqual({ strength: null, barcode: null })
  })
})

describe('groupMerges', () => {
  it('one entry per merge, newest first as given, with what came back', () => {
    const rows = [
      { merge_id: 'm2', merged_at: '2026-12-06T10:00:00Z', merged_by_name: 'Ada', keeper_name: 'Water for Injection', product_name: 'water for injection', product_barcode: '615', units_moved: 7, restored_at: null },
      { merge_id: 'm2', merged_at: '2026-12-06T10:00:00Z', merged_by_name: 'Ada', keeper_name: 'Water for Injection', product_name: 'WATER FOR INJECTION', product_barcode: null, units_moved: 0, restored_at: '2026-12-06T11:00:00Z' },
      { merge_id: 'm1', merged_at: '2026-12-05T10:00:00Z', merged_by_name: null, keeper_name: 'Ramitace 5mg', product_name: 'Ramitace 5 mg', product_barcode: null, units_moved: 3, restored_at: null },
    ]
    expect(groupMerges(rows)).toEqual([
      { merge_id: 'm2', merged_at: '2026-12-06T10:00:00Z', by: 'Ada', keeper_name: 'Water for Injection', count: 2, restored: 1, products: [
        { name: 'water for injection', barcode: '615', units_moved: 7, restored: false },
        { name: 'WATER FOR INJECTION', barcode: null, units_moved: 0, restored: true },
      ] },
      { merge_id: 'm1', merged_at: '2026-12-05T10:00:00Z', by: '', keeper_name: 'Ramitace 5mg', count: 1, restored: 0, products: [
        { name: 'Ramitace 5 mg', barcode: null, units_moved: 3, restored: false },
      ] },
    ])
    expect(groupMerges([])).toEqual([])
  })
})

describe('describeRestore', () => {
  it('says what came back', () => {
    expect(describeRestore({ restored: 2, units_returned: 7, units_not_returned: 0, skipped_plan_limit: 0, skipped_already_back: 0 }))
      .toBe('2 products restored, 7 units of stock moved back.')
    expect(describeRestore({ restored: 1, units_returned: 0 })).toBe('1 product restored.')
  })

  it('a restored product without a price kept no stock: the owner is told to price and count it', () => {
    expect(describeRestore({ restored: 1, units_returned: 0, units_unpriced: 7 }))
      .toBe('1 product restored. 7 units stayed on the product kept because a restored product has no selling price yet: set its price, then count it in Stock Validation.')
  })

  it('tells the owner to count what had already been sold, and names what was skipped', () => {
    expect(describeRestore({ restored: 1, units_returned: 3, units_not_returned: 4, skipped_plan_limit: 1, skipped_already_back: 1 }))
      .toBe('1 product restored, 3 units of stock moved back. 4 units had already been sold from the product kept, so they were not moved back: '
        + 'count the restored products in Stock Validation. 1 product not restored because your plan\'s product limit is reached. 1 product was already back.')
  })
})
