import { describe, it, expect } from 'vitest'
import { computeInventoryStats, availableQuantity, unavailableReason, stockStatus } from './inventoryStats.js'

const NOW = Date.parse('2026-12-06T09:00:00Z')
const stats = (rows) => computeInventoryStats(rows, { now: NOW })
const product = (over = {}) => ({ name: 'Item', category: 'Medicines', price: 0, cost_price: 0, stock: 0, ...over })

describe('computeInventoryStats: the six indicators', () => {
  it('stock value at cost, potential sales at the selling price, gross profit and margin as specified', () => {
    const s = stats([
      product({ price: 1500, cost_price: 900, stock: 10 }), // sales 15,000, cost 9,000
      product({ price: 500, cost_price: 400, stock: 20 }),  // sales 10,000, cost 8,000
    ])
    expect(s.productCount).toBe(2)
    expect(s.stockQuantity).toBe(30)
    expect(s.costValue).toBe(17000)                 // Total Stock Value (Cost Price)
    expect(s.salesValue).toBe(25000)                // Potential Sales Value
    expect(s.grossProfit).toBe(8000)                // = Potential Sales Value − Total Stock Value
    expect(s.margin).toBe(32)                       // = 8,000 ÷ 25,000 × 100
    expect(s.markup).toBe(47.06)                    // on cost, shown as a sub-figure (Markup-and-Margin.md)
  })

  it("the owner's example: ₦1,350 cost sold at ₦1,800 is a 25% margin (33.33% markup)", () => {
    const s = stats([product({ price: 1800, cost_price: 1350, stock: 1 })])
    expect(s.grossProfit).toBe(450)
    expect(s.margin).toBe(25)
    expect(s.markup).toBe(33.33)
  })

  it('values a product sold only wholesale at its wholesale price', () => {
    const s = stats([product({ price: 0, wholesale_price: 800, cost_price: 600, stock: 5 })])
    expect(s.salesValue).toBe(4000)
    expect(s.grossProfit).toBe(1000)
  })

  it('reports a negative profit and margin when stock is priced below cost', () => {
    const s = stats([product({ price: 400, cost_price: 500, stock: 10 })])
    expect(s.grossProfit).toBe(-1000)
    expect(s.margin).toBe(-25)
  })

  it('leaves margin undefined rather than dividing by zero when nothing is available', () => {
    const s = stats([product({ price: 1500, cost_price: 900, stock: 0 })])
    expect(s.salesValue).toBe(0)
    expect(s.grossProfit).toBe(0)
    expect(s.margin).toBeNull()
    expect(s.markup).toBeNull()
  })

  it('rounds money to the kobo, so thousands of lines do not drift', () => {
    const rows = Array.from({ length: 3 }, () => product({ price: 0.1, cost_price: 0.1, stock: 1 }))
    const s = stats([...rows, product({ price: 0.2, cost_price: 0.2, stock: 1 })])
    expect(s.salesValue).toBe(0.5)
    expect(s.costValue).toBe(0.5)
    expect(s.grossProfit).toBe(0)
  })

  it('counts available products with no cost price or no selling price, so the screen can qualify the figures', () => {
    const s = stats([
      product({ price: 1000, cost_price: 0, stock: 5 }),
      product({ price: 1000, cost_price: null, stock: 5 }),
      product({ price: 1000, stock: 5, cost_price: undefined }), // cost not loaded for this row
      product({ price: 1000, cost_price: 600, stock: 5 }),
      product({ price: 0, cost_price: 300, stock: 2 }),         // no selling price
      product({ price: 1000, cost_price: 0, stock: 0 }),        // out of stock: contributes nothing
    ])
    expect(s.missingCost).toBe(3)
    expect(s.missingPrice).toBe(1)
    expect(s.costValue).toBe(3600)
    expect(s.salesValue).toBe(20000)
    expect(s.grossProfit).toBe(16400)
  })

  it('counts every product in Total Products, and CareFind listings', () => {
    const s = stats([
      product({ name: 'Listed', stock: 3 }),
      product({ name: 'Out', stock: 0 }),
      product({ name: 'Hidden', stock: 10, list_on_carefind: false }),
      product({ name: 'Consult', category: 'Services', stock: 999 }),
    ])
    expect(s.productCount).toBe(4)
    expect(s.onCareFind).toBe(2) // Listed, Consult
  })

  it('handles an empty list', () => {
    expect(stats([])).toMatchObject({ productCount: 0, stockQuantity: 0, costValue: 0, salesValue: 0, grossProfit: 0, margin: null, missingCost: 0, missingPrice: 0, onCareFind: 0 })
    expect(computeInventoryStats().productCount).toBe(0)
  })
})

describe('computeInventoryStats: unavailable stock is left out of the valuation', () => {
  it('stock below zero counts as 0; it used to be multiplied in and reduce the value', () => {
    const s = stats([
      product({ price: 1000, cost_price: 600, stock: 10 }),
      product({ price: 1000, cost_price: 600, stock: -4 }),
    ])
    expect(s.stockQuantity).toBe(10)
    expect(s.salesValue).toBe(10000)
    expect(s.costValue).toBe(6000)
    expect(s.unavailable.negativeProducts).toBe(1)
  })

  it('expired products are not counted, and what they hold is reported', () => {
    const s = stats([
      product({ price: 1000, cost_price: 600, stock: 10, expiry_date: '2027-06-30' }),
      product({ price: 500, cost_price: 200, stock: 4, expiry_date: '2026-11-30' }), // expired
      product({ price: 500, cost_price: 200, stock: 4, expiry_date: '2026-12-06' }), // expires today: still in date
    ])
    expect(s.stockQuantity).toBe(14)
    expect(s.salesValue).toBe(12000)
    expect(s.costValue).toBe(6800)
    expect(s.unavailable).toMatchObject({ expiredProducts: 1, expiredUnits: 4, expiredCostValue: 800, expiredSalesValue: 2000 })
  })

  it('products on a moderation hold are not counted', () => {
    const s = stats([
      product({ price: 1000, cost_price: 600, stock: 10, is_quarantined: true }),
      product({ price: 1000, cost_price: 600, stock: 1, is_quarantined: false }),
    ])
    expect(s.stockQuantity).toBe(1)
    expect(s.salesValue).toBe(1000)
    expect(s.unavailable).toMatchObject({ quarantinedProducts: 1, quarantinedUnits: 10 })
  })

  it('excludes services from every stock figure (legacy `cat` field included)', () => {
    const s = stats([
      product({ category: 'Services', price: 5000, cost_price: 0, stock: 999 }),
      { name: 'Consult', cat: 'Services', price: 5000, stock: 999 },
      product({ price: 1000, cost_price: 600, stock: 10 }),
    ])
    expect(s.stockQuantity).toBe(10)
    expect(s.salesValue).toBe(10000)
    expect(s.costValue).toBe(6000)
    expect(s.missingCost).toBe(0)
  })

  it('a product with an unreadable expiry date is valued (nothing says it expired)', () => {
    expect(stats([product({ price: 100, stock: 1, expiry_date: 'soon' })]).salesValue).toBe(100)
  })
})

describe('availability of one product', () => {
  it('names why units are not available', () => {
    expect(unavailableReason(product({ stock: 5 }), NOW)).toBeNull()
    expect(unavailableReason(product({ category: 'Services', stock: 999 }), NOW)).toBe('service')
    expect(unavailableReason(product({ stock: 0 }), NOW)).toBe('none')
    expect(unavailableReason(product({ stock: -2 }), NOW)).toBe('none')
    expect(unavailableReason(product({ stock: 5, is_quarantined: true }), NOW)).toBe('quarantined')
    expect(unavailableReason(product({ stock: 5, expiry_date: '2026-01-01' }), NOW)).toBe('expired')
    expect(availableQuantity(product({ stock: 7 }), NOW)).toBe(7)
    expect(availableQuantity(product({ stock: 7, expiry_date: '2026-01-01' }), NOW)).toBe(0)
  })

  it('stockStatus is unchanged: the reorder level decides low stock, services are services', () => {
    expect(stockStatus(product({ stock: 0 }))).toBe('Out of stock')
    expect(stockStatus(product({ stock: 3, reorder_level: 5 }))).toBe('Low stock')
    expect(stockStatus(product({ stock: 3, reorder_level: 0 }))).toBe('In stock')
    expect(stockStatus(product({ category: 'Services', stock: 999 }))).toBe('Service')
  })
})
