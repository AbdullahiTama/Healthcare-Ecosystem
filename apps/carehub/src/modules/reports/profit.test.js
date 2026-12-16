// Total Profit (owner review 2026-12-01, item 5): Σ[(selling price − cost price) × quantity sold], after discounts,
// refunds and returns; Total Sales is a different figure.
import { describe, it, expect } from 'vitest'
import { computeProfit, lineCost, productIdsOf, returnsBySale, refundedSaleIds, productSalesMetrics } from './profit'

const sale = (o) => ({ id: o.id || 's', status: 'completed', is_on_hold: false, discount: 0, refunded_amount: 0, ...o })
const items = (lines) => JSON.stringify(lines)   // live sales store a JSON string

describe('computeProfit', () => {
  it('the owner\'s example: sold at ₦1,800, cost ₦1,350, 1 unit → profit ₦450; sales ₦1,800', () => {
    const r = computeProfit([sale({ total: 1800, items: items([{ id: 'p', qty: 1, price: 1800, cost_price: 1350 }]) })])
    expect(r).toMatchObject({ totalSales: 1800, costOfSales: 1350, totalProfit: 450, salesWithoutCost: 0 })
  })

  it('profit is (selling − cost) × quantity across lines, not the sales total', () => {
    const r = computeProfit([sale({ total: 4500, items: items([{ id: 'a', qty: 3, price: 1000, cost_price: 600 }, { id: 'b', qty: 2, price: 750, cost_price: 500 }]) })])
    // (1000-600)*3 + (750-500)*2 = 1200 + 500
    expect(r.totalProfit).toBe(1700)
    expect(r.totalSales).toBe(4500)
    expect(r.totalProfit).not.toBe(r.totalSales)
  })

  it('a discount comes off the profit', () => {
    // 2 × ₦1,000 at cost ₦600, ₦200 discount: sales 1,800, profit 1,800 − 1,200 = 600
    const r = computeProfit([sale({ total: 1800, discount: 200, items: items([{ id: 'a', qty: 2, price: 1000, cost_price: 600 }]) })])
    expect(r).toMatchObject({ totalSales: 1800, totalProfit: 600 })
  })

  it('a refund comes off the sales and the profit (money only: the cost stays)', () => {
    const r = computeProfit([sale({ total: 2000, refunded_amount: 500, items: items([{ id: 'a', qty: 2, price: 1000, cost_price: 600 }]) })])
    expect(r).toMatchObject({ totalSales: 1500, totalProfit: 300 })
  })

  it('a return made by editing the sale down takes the units off value and cost alike', () => {
    const r = computeProfit([sale({ total: 1000, items: items([{ id: 'a', qty: 1, price: 1000, cost_price: 600 }]) })])
    expect(r.totalProfit).toBe(400)
  })

  it('the discount is spread over the lines by value', () => {
    // a: 3,000 value (cost 1,500), b: 1,000 value (no cost). ₦400 discount → a nets 2,700, b nets 900.
    const r = computeProfit([sale({ total: 3600, discount: 400, items: items([{ id: 'a', qty: 3, price: 1000, cost_price: 500 }, { id: 'b', qty: 1, price: 1000 }]) })])
    expect(r).toMatchObject({ totalSales: 3600, salesWithCost: 2700, salesWithoutCost: 900, totalProfit: 1200, linesWithoutCost: 1 })
  })

  it('a line with no cost price is never counted as profit', () => {
    const r = computeProfit([sale({ total: 1000, items: items([{ id: 'x', qty: 1, price: 1000 }]) })])
    expect(r).toMatchObject({ totalProfit: 0, salesWithoutCost: 1000, linesWithoutCost: 1, marginPct: null })
  })

  it('held, deleted and voided rows are not sales', () => {
    const lines = items([{ id: 'a', qty: 1, price: 1000, cost_price: 600 }])
    const r = computeProfit([
      sale({ id: 'h', total: 1000, is_on_hold: true, items: lines }),
      sale({ id: 'd', total: 1000, status: 'deleted', items: lines }),
      sale({ id: 'ok', total: 1000, items: lines }),
    ])
    expect(r).toMatchObject({ totalSales: 1000, totalProfit: 400 })
  })

  it('margin is profit over the sales it was worked out on', () => {
    const r = computeProfit([sale({ total: 1800, items: items([{ id: 'p', qty: 1, price: 1800, cost_price: 1350 }]) })])
    expect(r.marginPct).toBe(25)
  })

  it('a loss shows as negative profit', () => {
    const r = computeProfit([sale({ total: 500, items: items([{ id: 'p', qty: 1, price: 500, cost_price: 800 }]) })])
    expect(r.totalProfit).toBe(-300)
  })

  it('reads items stored as an array, a string, or a string of a string', () => {
    const lines = [{ id: 'p', qty: 1, price: 100, cost_price: 60 }]
    const r = computeProfit([sale({ id: '1', total: 100, items: lines }), sale({ id: '2', total: 100, items: JSON.stringify(lines) }), sale({ id: '3', total: 100, items: JSON.stringify(JSON.stringify(lines)) })])
    expect(r.totalProfit).toBe(120)
  })

  it('kobo-safe totals', () => {
    const r = computeProfit(Array.from({ length: 3 }, (_, i) => sale({ id: 'k' + i, total: 0.1, items: items([{ id: 'p', qty: 1, price: 0.1, cost_price: 0.05 }]) })))
    expect(r.totalSales).toBe(0.3)
    expect(r.totalProfit).toBe(0.15)
  })
})

describe('lineCost: the cost when it was sold first', () => {
  const s = { id: 's1' }
  it('the database record, then the line\'s own cost, then today\'s cost (an estimate)', () => {
    const recorded = { s1: { line_costs: { p: 700 }, estimated_ids: [] } }
    expect(lineCost(s, { id: 'p', cost_price: 650 }, { recorded, currentCost: { p: 900 } })).toEqual({ cost: 700, basis: 'sold' })
    expect(lineCost(s, { id: 'p', cost_price: 650 }, { currentCost: { p: 900 } })).toEqual({ cost: 650, basis: 'line' })
    expect(lineCost(s, { id: 'p' }, { currentCost: { p: 900 } })).toEqual({ cost: 900, basis: 'estimate' })
    expect(lineCost(s, { id: 'p' }, {})).toEqual({ cost: null, basis: null })
  })

  it('a backfilled cost from today\'s catalogue is an estimate', () => {
    const recorded = { s1: { line_costs: { p: 900 }, estimated_ids: ['p'] } }
    expect(lineCost(s, { id: 'p' }, { recorded })).toEqual({ cost: 900, basis: 'estimate' })
  })

  it('0 or blank is no cost', () => {
    expect(lineCost(s, { id: 'p', cost_price: 0 }, {})).toEqual({ cost: null, basis: null })
  })

  it('counts estimated lines', () => {
    const r = computeProfit([sale({ id: 's1', total: 1000, items: items([{ id: 'p', qty: 1, price: 1000 }]) })], { currentCost: { p: 600 } })
    expect(r).toMatchObject({ totalProfit: 400, estimatedLines: 1 })
  })
})

describe('productIdsOf', () => {
  it('lists each product once', () => {
    expect(productIdsOf([sale({ items: items([{ id: 'a' }, { id: 'b' }]) }), sale({ items: [{ id: 'a' }] })]).sort()).toEqual(['a', 'b'])
  })
})

// Refund accounting (CAREHUB_REFUND_ACCOUNTING.md): what came back decides whether the cost comes off.
describe('computeProfit: refunds and returned goods', () => {
  const one = (o = {}) => sale({ id: 's1', total: 5000, items: items([{ id: 'p', qty: 1, price: 5000, cost_price: 3500 }]), ...o })
  const back = (rows) => ({ returns: returnsBySale(rows.map((r) => ({ sale_id: 's1', product_id: 'p', ...r }))) })

  it('a sale with no refund: profit 1,500', () => {
    expect(computeProfit([one()]).totalProfit).toBe(1500)
  })

  it('full refund, saleable goods back on the shelf: cost reversed, profit 0', () => {
    const r = computeProfit([one({ refunded_amount: 5000 })], back([{ qty: 1, condition: 'saleable' }]))
    expect(r).toMatchObject({ totalSales: 0, costOfSales: 0, totalProfit: 0, costReversed: 3500, writtenOffCost: 0, returnedUnits: { restocked: 1, writtenOff: 0 } })
  })

  it('full refund, damaged goods written off: the cost stays, a loss of 3,500', () => {
    const r = computeProfit([one({ refunded_amount: 5000 })], back([{ qty: 1, condition: 'damaged' }]))
    expect(r).toMatchObject({ totalSales: 0, costOfSales: 3500, totalProfit: -3500, costReversed: 0, writtenOffCost: 3500, returnedUnits: { restocked: 0, writtenOff: 1 } })
  })

  it('full refund, expired goods: the same as damaged', () => {
    const r = computeProfit([one({ refunded_amount: 5000 })], back([{ qty: 1, condition: 'expired' }]))
    expect(r).toMatchObject({ totalProfit: -3500, writtenOffCost: 3500 })
  })

  it('full refund with nothing returned (money only): the cost stays', () => {
    const r = computeProfit([one({ refunded_amount: 5000 })], { returns: {} })
    expect(r).toMatchObject({ totalSales: 0, costOfSales: 3500, totalProfit: -3500, costReversed: 0 })
  })

  const three = (o = {}) => sale({ id: 's1', total: 3000, items: items([{ id: 'p', qty: 3, price: 1000, cost_price: 600 }]), ...o })

  it('partial refund: 1 of 3 back on the shelf reverses one unit of cost', () => {
    // sales 2,000; cost 2 × 600 = 1,200; profit 800 (as if the 2 sold alone)
    const r = computeProfit([three({ refunded_amount: 1000 })], back([{ qty: 1, condition: 'saleable' }]))
    expect(r).toMatchObject({ totalSales: 2000, costOfSales: 1200, totalProfit: 800, costReversed: 600 })
  })

  it('multiple refunds on one sale add up', () => {
    const r = computeProfit([three({ refunded_amount: 2000 })], back([{ qty: 1, condition: 'saleable' }, { qty: 1, condition: 'saleable' }]))
    expect(r).toMatchObject({ totalSales: 1000, costOfSales: 600, totalProfit: 400, costReversed: 1200 })
  })

  it('mixed conditions: saleable reverses, damaged stays', () => {
    const r = computeProfit([three({ refunded_amount: 2000 })], back([{ qty: 1, condition: 'saleable' }, { qty: 1, condition: 'damaged' }]))
    // sales 1,000; cost 2 × 600 = 1,200 (the sold unit and the written-off one); profit −200
    expect(r).toMatchObject({ totalSales: 1000, costOfSales: 1200, totalProfit: -200, costReversed: 600, writtenOffCost: 600, returnedUnits: { restocked: 1, writtenOff: 1 } })
  })

  it('the reversal uses the cost when sold (sale_costs), never today\'s cost', () => {
    const recorded = { s1: { line_costs: { p: 3000 }, estimated_ids: [] } }
    const r = computeProfit([one({ refunded_amount: 5000 })], { recorded, currentCost: { p: 9999 }, ...back([{ qty: 1, condition: 'saleable' }]) })
    expect(r).toMatchObject({ costReversed: 3000, costOfSales: 0, totalProfit: 0 })
  })

  it('never reverses more units than the line sold', () => {
    const r = computeProfit([one({ refunded_amount: 5000 })], back([{ qty: 5, condition: 'saleable' }]))
    expect(r).toMatchObject({ costReversed: 3500, costOfSales: 0, returnedUnits: { restocked: 1 } })
  })

  it('a product on two lines is reversed across both, capped by each', () => {
    const s = sale({ id: 's1', total: 3000, refunded_amount: 3000, items: items([{ id: 'p', qty: 1, price: 1000, cost_price: 500 }, { id: 'p', qty: 2, price: 1000, cost_price: 700 }]) })
    const r = computeProfit([s], back([{ qty: 3, condition: 'saleable' }]))
    expect(r).toMatchObject({ costReversed: 1900, costOfSales: 0, totalProfit: 0 })
  })

  it('returns on another sale do not touch this one', () => {
    const r = computeProfit([one({ refunded_amount: 5000 })], { returns: returnsBySale([{ sale_id: 'other', product_id: 'p', qty: 1, condition: 'saleable' }]) })
    expect(r.costReversed).toBe(0)
  })

  it('a returned line with no cost price stays out of profit', () => {
    const s = sale({ id: 's1', total: 1000, refunded_amount: 1000, items: items([{ id: 'p', qty: 1, price: 1000 }]) })
    const r = computeProfit([s], back([{ qty: 1, condition: 'saleable' }]))
    expect(r).toMatchObject({ totalProfit: 0, costReversed: 0, linesWithoutCost: 1 })
  })
})

describe('returnsBySale / refundedSaleIds', () => {
  it('groups by sale, product and condition; unknown conditions count as saleable; bad rows are skipped', () => {
    expect(returnsBySale([
      { sale_id: 's', product_id: 'p', qty: '2', condition: 'saleable' },
      { sale_id: 's', product_id: 'p', qty: 1, condition: 'damaged' },
      { sale_id: 's', product_id: 'p', qty: 1 },
      { sale_id: 's', product_id: null, qty: 1 },
      { sale_id: 's', product_id: 'q', qty: 0 },
    ])).toEqual({ s: { p: { saleable: 3, damaged: 1, expired: 0 } } })
  })

  it('only completed sales with money refunded', () => {
    expect(refundedSaleIds([
      sale({ id: 'a', refunded_amount: 100 }),
      sale({ id: 'b' }),
      sale({ id: 'c', refunded_amount: 100, status: 'deleted' }),
    ])).toEqual(['a'])
  })
})

describe('productSalesMetrics (Product Movement History)', () => {
  const s1 = sale({ id: 's1', total: 3600, discount: 400, items: items([{ id: 'p', qty: 2, price: 1000, cost_price: 600 }, { id: 'q', qty: 2, price: 1000, cost_price: 500 }]) })
  it('the product\'s lines only, with its share of the discount', () => {
    // p: 2,000 of 4,000 value; the sale nets 3,600 after a 400 discount → p nets 1,800; cost 1,200
    expect(productSalesMetrics([s1], 'p')).toMatchObject({ qtySold: 2, revenue: 1800, costOfSales: 1200, grossProfit: 600, saleCount: 1, costed: true })
  })
  it('returned units are not sold; saleable ones come off the cost too', () => {
    const s = sale({ id: 's2', total: 3000, refunded_amount: 2000, items: items([{ id: 'p', qty: 3, price: 1000, cost_price: 600 }]) })
    const returns = returnsBySale([{ sale_id: 's2', product_id: 'p', qty: 1, condition: 'saleable' }, { sale_id: 's2', product_id: 'p', qty: 1, condition: 'expired' }])
    expect(productSalesMetrics([s], 'p', { returns })).toMatchObject({ qtySold: 1, unitsReturned: 2, revenue: 1000, costOfSales: 1200, grossProfit: -200 })
  })
  it('no cost price: revenue known, cost and profit not claimed', () => {
    const s = sale({ id: 's3', total: 1000, items: items([{ id: 'p', qty: 1, price: 1000 }]) })
    expect(productSalesMetrics([s], 'p')).toMatchObject({ revenue: 1000, costed: false, linesWithoutCost: 1, revenueWithoutCost: 1000, grossProfit: 0 })
  })
  it('a product not sold', () => {
    expect(productSalesMetrics([s1], 'zzz')).toMatchObject({ qtySold: 0, revenue: 0, saleCount: 0, costed: false })
  })
})
