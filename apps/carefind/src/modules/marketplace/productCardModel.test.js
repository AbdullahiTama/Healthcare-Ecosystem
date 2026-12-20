import { businessTypeLabel, sellerLine } from './productCardModel'

describe('businessTypeLabel', () => {
  it('title-cases the stored type', () => {
    expect(businessTypeLabel('pharmacy')).toBe('Pharmacy')
    expect(businessTypeLabel('medical_supplier')).toBe('Medical supplier')
    expect(businessTypeLabel('DISTRIBUTOR')).toBe('Distributor')
  })

  it('returns null for a missing type', () => {
    expect(businessTypeLabel(null)).toBeNull()
    expect(businessTypeLabel('  ')).toBeNull()
  })
})

describe('sellerLine', () => {
  it('joins the type and the distance', () => {
    expect(sellerLine('pharmacy', '1.2km away')).toBe('Pharmacy • 1.2km away')
  })

  it('shows whichever part exists', () => {
    expect(sellerLine('pharmacy', null)).toBe('Pharmacy')
    expect(sellerLine(null, '850m away')).toBe('850m away')
  })

  it('is null when there is nothing to show', () => {
    expect(sellerLine(null, null)).toBeNull()
  })
})
