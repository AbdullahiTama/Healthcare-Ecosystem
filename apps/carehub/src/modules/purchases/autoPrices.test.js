import { describe, it, expect } from 'vitest'
import { withAutoPrices, suggestedPrice } from './autoPrices'
import { autoSellingPrice } from '../../lib/pricingMath'

const defaults = { retail: 40, wholesale: 20 }
const product = { id: 'p', category: 'Medicines', cost_price: 100, price: 150, wholesale_price: 130 }
const line = (x) => ({ id: 'l', productId: null, name: 'X', qty: '1', cost: '', sell: '', wholesale: '', ...x })
const linked = (x) => line({ productId: 'p', cost: '200', sell: '150', wholesale: '130', ...x })
const go = (origins, extra) => ({ defaults, origins, canReprice: true, ...extra })

describe('autoSellingPrice', () => {
  it('is cost plus markup, up to the whole naira', () => {
    expect(autoSellingPrice(333.33, 40)).toBe(467)
    expect(autoSellingPrice(1000, 50)).toBe(1500)
    expect(autoSellingPrice(100, 10)).toBe(110)
    expect(autoSellingPrice(100, 0)).toBe(100)
  })
  it('is nothing without a cost or a markup', () => {
    expect([autoSellingPrice(0, 40), autoSellingPrice('', 40), autoSellingPrice(100, null)]).toEqual([null, null, null])
  })
})

describe('new product', () => {
  it('fills both tiers from the defaults', () => {
    expect(withAutoPrices(line({ cost: '100' }), null, go({}))).toMatchObject({ sell: '140', wholesale: '120', sellAuto: true, wholesaleAuto: true })
  })
  it('without defaults: retail at 50%, wholesale left blank', () => {
    expect(withAutoPrices(line({ cost: '100' }), null, { defaults: { retail: null, wholesale: null } })).toMatchObject({ sell: '150', wholesale: '' })
  })
  it('a typed tier is kept while the other follows the cost', () => {
    const r = withAutoPrices(line({ cost: '200', sell: '999', sellAuto: false, wholesale: '120', wholesaleAuto: true }), null, go({}))
    expect(r).toMatchObject({ sell: '999', sellAuto: false, wholesale: '240' })
  })
  it('clearing the cost clears only automatic prices', () => {
    expect(withAutoPrices(line({ cost: '', sell: '140', sellAuto: true, wholesale: '90', wholesaleAuto: false }), null, go({}))).toMatchObject({ sell: '', wholesale: '90' })
  })
  it('bought by the carton: prices are per tablet', () => {
    expect(withAutoPrices(line({ cost: '1000', unit: { factor: 100 } }), null, go({}))).toMatchObject({ sell: '14', wholesale: '12' })
  })
})

describe('existing product', () => {
  it('a changed cost reprices what was not set by hand', () => {
    expect(withAutoPrices(linked(), product, go({ p: { retail: 'auto', wholesale: 'manual' } }))).toMatchObject({ sell: '280', sellAuto: true, wholesale: '130' })
  })
  it('the same cost, no default, no permission, or an origin not read yet: nothing moves', () => {
    const item = linked()
    expect(withAutoPrices(linked({ cost: '100' }), product, go({ p: {} }))).toMatchObject({ sell: '150' })
    expect(withAutoPrices(item, product, { defaults: {}, origins: { p: {} }, canReprice: true })).toBe(item)
    expect(withAutoPrices(item, product, go({ p: {} }, { canReprice: false }))).toBe(item)
    expect(withAutoPrices(item, product, go({}))).toBe(item)
  })
  it('going back to the old cost brings the old price back', () => {
    const up = withAutoPrices(linked(), product, go({ p: { retail: 'auto', wholesale: 'auto' } }))
    expect(withAutoPrices({ ...up, cost: '100' }, product, go({ p: { retail: 'auto', wholesale: 'auto' } }))).toMatchObject({ sell: '150', wholesale: '130', sellAuto: undefined })
  })
  it('a hand-set price is kept and the automatic one offered', () => {
    const o = go({ p: { retail: 'manual', wholesale: 'auto' } })
    expect(suggestedPrice(linked(), product, 'retail', o)).toBe(280)
    expect(suggestedPrice(linked(), product, 'wholesale', o)).toBeNull()
  })
})
