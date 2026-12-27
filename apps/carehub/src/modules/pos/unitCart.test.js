import { describe, it, expect } from 'vitest'
import { refreshUnitPrices, newCartLine, withUnit, withQty, withPrice, withTier, applyPriceMode, catalogPriceOf, staleUnitLines } from './priceTiers'
import { limitLineQty, lineLimitMessage, cartStockProblems } from './stockLimit'
import { draftLines, editTotals, toPayload, addLine, changeUnit, otherUnitLine, lineErrors } from './saleEdit'
import { receiptContent } from './receiptPrint'
import { lineTotal } from '../../lib/productUnits'

const tablet = { id: 't', label: 'Tablet', factor: 1, is_base: true, base_label: 'Tablet', pack: '', for_retail: true }
const card = { id: 'c', label: 'Card', factor: 10, base_label: 'Tablet', pack: '10 Tablets per Card', for_retail: true, retail_price: 450, for_wholesale: true, wholesale_price: 400 }
const pack = { id: 'p', label: 'Pack', factor: 20, base_label: 'Tablet', pack: '2 Cards per Pack; 10 Tablets per Card', for_wholesale: true, wholesale_price: 799.99 }
const units = [tablet, card, pack]
const product = { id: 'x', name: 'Ciprotab', price: 50, wholesale_price: null, stock: 45 }

describe('a cart line sold in a unit', () => {
  it('starts in the smallest unit sold at the chosen price, and a product without units is unchanged', () => {
    expect(newCartLine(product, 'retail', units)).toMatchObject({ qty: 1, price: 50, unit: { id: 't', qty: 1, price: 50 } })
    expect(newCartLine(product, 'wholesale', units)).toMatchObject({ qty: 10, price_tier: 'wholesale', unit: { id: 'c', price: 400 } })
    expect(newCartLine(product, 'retail').unit).toBeUndefined()
  })
  it('holds stock units and charges the unit price', () => {
    const l = withQty(withUnit(newCartLine(product, 'retail', units), pack, product), 2)
    expect(l).toMatchObject({ qty: 40, price_tier: 'wholesale', unit: { qty: 2, price: 799.99, label: 'Pack' } })
    expect(lineTotal(l)).toBe(1599.98)
  })
  it('changes price and tier in the unit', () => {
    const l = withUnit(newCartLine(product, 'retail', units), card, product)
    expect(withPrice(l, 430)).toMatchObject({ price: 43, unit: { price: 430 } })
    expect(withTier(l, 'wholesale', product)).toMatchObject({ price_tier: 'wholesale', price: 40, unit: { price: 400 } })
    expect(catalogPriceOf(l, product)).toBe(450)
    expect(applyPriceMode([l], 'wholesale', new Map([[product.id, product]]))[0].unit.price).toBe(400)
  })
  it('sells only whole units that are in stock', () => {
    const l = withUnit(newCartLine(product, 'retail', units), pack, product)
    expect(limitLineQty(product, l, 3)).toMatchObject({ qty: 2, limited: true, available: 45 })
    expect(lineLimitMessage('Ciprotab', l, 45, 2)).toBe('Only 45 Tablets of Ciprotab in stock: up to 2 Packs.')
    expect(lineLimitMessage('Ciprotab', l, 15, 0)).toMatch(/not enough for 1 Pack/)
    expect(cartStockProblems([withQty(l, 3)], new Map([['x', product]]))).toHaveLength(1)
  })
  it('gives a line from a held sale its unit prices back, keeping the price charged', () => {
    const held = [{ id: 'x', qty: 10, price: 43, unit: { id: 'c', label: 'Card', qty: 1, factor: 10, price: 430 } }]
    const [l] = refreshUnitPrices(held, () => units)
    expect(l.unit).toMatchObject({ price: 430, prices: { price: 450, wholesale_price: 400 } })
    expect(refreshUnitPrices([l], () => units)[0]).toBe(l)
  })
  it('flags a line whose packaging was changed since', () => {
    const l = withUnit(newCartLine(product, 'retail', units), pack, product)
    expect(staleUnitLines([l], () => [tablet], true)).toEqual([l])
    expect(staleUnitLines([l], () => [], false)).toEqual([])
  })
})

describe('editing and printing a sale in a unit', () => {
  const sale = { total: 1599.98, items: [{ id: 'x', name: 'Ciprotab', qty: 40, price: 39.9995, price_tier: 'retail', unit: { id: 'p', label: 'Pack', qty: 2, factor: 20, price: 799.99, base: 'Tablet', pack: pack.pack } }] }
  it('edits it as sold and saves it in stock units', () => {
    const [l] = draftLines(sale)
    expect(l).toMatchObject({ qty: 2, price: 799.99 })
    expect(editTotals([l], 0, sale).total).toBe(1599.98)
    expect(toPayload([{ ...l, qty: '3' }])[0]).toMatchObject({ qty: 60, unit: { qty: 3, price: 799.99 } })
  })
  it('adds and switches units', () => {
    const [l] = addLine([], product, units)
    expect(l).toMatchObject({ qty: 1, price: 50, unit: { id: 't' } })
    expect(changeUnit(l, card, product)).toMatchObject({ qty: 1, price: 450, unit: { id: 'c' } })
  })
  it('prints "2 Packs (2 Cards per Pack; 10 Tablets per Card)"', () => {
    const c = receiptContent({ receipt: { items: sale.items, subtotal: 1599.98, total: 1599.98, method: 'Cash', id: 'T1', date: '2026-12-26' } })
    expect(c.items[0]).toMatchObject({ qtyPrice: '2 Packs × ₦799.99', total: '₦1,599.98', pack: '2 Cards per Pack; 10 Tablets per Card' })
  })
})

describe('one product in several units, and part of a unit', () => {
  const U = (id, label, factor, more = {}) => ({ id, label, factor, base_label: 'Tablet', pack: '', for_retail: true, retail_price: factor * 9, ...more })
  const two = [U('t', 'Tablet', 1, { retail_price: null, is_base: true }), U('c', 'Card', 10), U('p', 'Pack', 20, { allow_part: true })]
  const drug = { id: 'cip', name: 'Ciprotab', price: 10, stock: 100, cat: 'Drugs' }
  const sold = (unit, qty) => ({ id: 'cip', name: 'Ciprotab', price: 9, qty: qty * unit.factor, unit: { id: unit.id, label: unit.label, qty, factor: unit.factor, price: unit.factor * 9, base_label: 'Tablet' } })
  it('an edited sale gains another unit of a product, and one more goes to the last line', () => {
    let lines = draftLines({ items: [sold(two[2], 1)] })
    const next = otherUnitLine(lines, drug, two)
    expect(next.unit.label).toBe('Tablet')
    lines = addLine([...lines, next], drug, two)
    expect(lines.map((l) => [l.unit.label, Number(l.qty)])).toEqual([['Pack', 1], ['Tablet', 2]])
    expect(otherUnitLine([...lines, draftLines({ items: [sold(two[1], 1)] })[0]], drug, two)).toBeNull()
  })
  it('part of a pack is saved in tablets, and refused when it is not whole tablets', () => {
    const [l] = draftLines({ items: [sold(two[2], 1)] })
    const half = { ...l, qty: '1.25', unit: { ...l.unit, part: true } }
    expect(lineErrors(half)).toBeNull()
    expect(toPayload([half])[0]).toMatchObject({ qty: 25, unit: { qty: 1.25, price: 180 } })
    expect(editTotals([half], 0, {}).subtotal).toBe(225)
    expect(lineErrors({ ...half, qty: '1.01' })).toContain('whole number of Tablets')
    expect(lineErrors({ ...l, qty: '1.25' })).toBe('Quantity must be a whole number above zero')
  })
})
