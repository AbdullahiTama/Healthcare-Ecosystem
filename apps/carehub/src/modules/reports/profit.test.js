// Total Profit (owner review 2026-12-01, item 5): Σ[(selling price − cost price) × quantity sold], after discounts,
// refunds and returns; Total Sales is a different figure.
import { describe, it, expect } from 'vitest'
import { computeProfit, lineCost, productIdsOf } from './profit'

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
