// Sale lines are saved without cost prices (CODE_AUDIT A69).
import { describe, it, expect } from 'vitest'
import { withoutLineCosts } from './saleLines'

describe('withoutLineCosts', () => {
  const lines = [{ id: 'a', name: 'Amoxil', qty: 2, price: 1500, cost_price: 800, price_tier: 'retail' }, { id: 'b', qty: 1, price: 100 }]
  it('removes cost_price and nothing else, from an array', () => {
    expect(withoutLineCosts(lines)).toEqual([{ id: 'a', name: 'Amoxil', qty: 2, price: 1500, price_tier: 'retail' }, { id: 'b', qty: 1, price: 100 }])
    expect(lines[0].cost_price).toBe(800)   // the cart itself is not changed
  })
  it('keeps a JSON string a JSON string', () => {
    const out = withoutLineCosts(JSON.stringify(lines))
    expect(typeof out).toBe('string')
    expect(JSON.parse(out)[0]).not.toHaveProperty('cost_price')
    expect(JSON.parse(out)[0].price).toBe(1500)
  })
  it('leaves anything else as it was', () => {
    expect(withoutLineCosts('not json')).toBe('not json')
    expect(withoutLineCosts(null)).toBeNull()
    expect(withoutLineCosts(undefined)).toBeUndefined()
    expect(withoutLineCosts('{"a":1}')).toBe('{"a":1}')
  })
})
