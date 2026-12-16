import { describe, it, expect } from 'vitest'
import { saleCorrections, SALE_CORRECTION_FLAGS, getPerms } from './permissions'

// The three sale corrections are independent role switches. The database (can_correct_sales) is the boundary;
// this helper only decides which buttons to offer, so it must never offer more than the database allows.
describe('saleCorrections', () => {
  it('gives the Owner all three', () => {
    expect(saleCorrections({}, { isOwner: true })).toEqual({ refund: true, edit: true, delete: true })
  })

  it('gives nobody else anything by default', () => {
    expect(saleCorrections(undefined)).toEqual({ refund: false, edit: false, delete: false })
    expect(saleCorrections({})).toEqual({ refund: false, edit: false, delete: false })
  })

  it('reads each switch on its own', () => {
    expect(saleCorrections({ canProcessRefunds: true })).toEqual({ refund: true, edit: false, delete: false })
    expect(saleCorrections({ canEditSales: true })).toEqual({ refund: false, edit: true, delete: false })
    expect(saleCorrections({ canDeleteSales: true })).toEqual({ refund: false, edit: false, delete: true })
  })

  it('accepts only a real true, not a truthy string', () => {
    expect(saleCorrections({ canProcessRefunds: 'true', canEditSales: 1, canDeleteSales: 'yes' }))
      .toEqual({ refund: false, edit: false, delete: false })
  })

  it('does not derive a correction from a neighbouring permission', () => {
    expect(saleCorrections({ canDelete: true, canEditPrices: true, canViewReports: true }))
      .toEqual({ refund: false, edit: false, delete: false })
  })

  it('names the role keys the database reads', () => {
    expect(SALE_CORRECTION_FLAGS).toEqual({ refund: 'canProcessRefunds', edit: 'canEditSales', delete: 'canDeleteSales' })
  })

  it('grants none of the three to preset roles', () => {
    for (const role of ['Manager', 'Cashier', 'Pharmacist']) {
      expect(saleCorrections(getPerms(role))).toEqual({ refund: false, edit: false, delete: false })
    }
  })
})
