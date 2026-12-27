import { describe, it, expect } from 'vitest'
import * as U from './productUnits'

// The brief's product: 1 carton = 10 boxes, 1 box = 5 packs, 1 pack = 2 cards, 1 card = 10 tablets.
const base = { id: 't', label: 'Tablet', factor: 1, is_base: true, base_label: 'Tablet', pack: '', for_retail: true, for_dispensing: true }
const card = { id: 'c', label: 'Card', factor: 10, base_label: 'Tablet', pack: '10 Tablets per Card', for_retail: true, retail_price: 450 }
const pack = { id: 'p', label: 'Pack', factor: 20, base_label: 'Tablet', pack: '2 Cards per Pack; 10 Tablets per Card', for_wholesale: true, wholesale_price: 800 }
const box = { id: 'b', label: 'Box', factor: 100, base_label: 'Tablet', pack: '5 Packs per Box; 2 Cards per Pack; 10 Tablets per Card' }
const carton = { id: 'k', label: 'Carton', factor: 1000, base_label: 'Tablet', pack: '10 Boxes per Carton', for_purchase: true }
const units = [base, card, pack, box, carton]
const product = { id: 'x', name: 'Ciprotab', price: 50, wholesale_price: null }

describe('conversion', () => {
  it('converts the quantities in the brief', () => {
    expect([[1, carton], [2, carton], [5, pack], [2, card], [4, base]].map(([n, u]) => U.toBase(n, u))).toEqual([1000, 2000, 100, 20, 4])
  })
  it('refuses fractions, negatives and text; no unit means stock units', () => {
    expect([U.toBase('2.5', card), U.toBase(-1, card), U.toBase('', card), U.toBase('abc', card), U.toBase('7')]).toEqual([null, null, null, null, 7])
  })
  it('reads stock in the largest units that fit', () => {
    expect(U.breakdown(1234, units)).toBe('1 Carton, 2 Boxes, 1 Pack, 1 Card, 4 Tablets')
    expect(U.breakdown(0, units)).toBe('0 Tablets')
    expect(U.breakdown(50, [])).toBe('')
  })
  it('takes whole units and loose ones together', () => {
    expect(U.entryBase(units, { qty: '3', unitId: 'c', loose: '4' })).toBe(34)
    expect(U.entryBase(units, { qty: '', unitId: 'c', loose: '4' })).toBe(4)
    expect(U.entryBase(units, { qty: '', unitId: 'c', loose: '' })).toBeNull()
    expect(U.entryBase([], { qty: '7', unitId: '', loose: '' })).toBe(7)
    expect(U.entryPayload(units, { qty: '3', unitId: 'c', loose: '4' })).toEqual({ unit_id: 'c', qty: 3, loose: 4 })
    expect(U.entryPayload(units, { qty: '3', unitId: 't', loose: '' })).toBeNull()
  })
})

describe('selling', () => {
  it('offers only units with a price of their own, never one worked out', () => {
    expect(U.sellingUnits(units, product).map((u) => u.id)).toEqual(['t', 'c', 'p'])
    expect(U.unitPrices(card, product)).toEqual({ price: 450, wholesale_price: null })
    expect(U.sellingUnits([{ ...card, retail_price: null }], product)).toEqual([])
  })
  it('writes a line as it was sold', () => {
    const line = { qty: 40, price: 40, unit: { label: 'Pack', qty: 2, price: 800, factor: 20, base: 'Tablet', pack: pack.pack } }
    expect(U.lineUnitText(line)).toBe('2 Packs (2 Cards per Pack; 10 Tablets per Card)')
    expect([U.lineQty(line), U.lineUnitPrice(line), U.lineTotal(line)]).toEqual([2, 800, 1600])
    expect(U.lineUnitText({ qty: 3, price: 5 })).toBe('3')
  })
})

describe('buying', () => {
  it('sends stock units with the unit bought beside them, exactly priced', () => {
    const f = U.purchaseUnitFields({ qty: '3', cost: '9000.01', unit: U.formUnit(carton) })
    expect(f).toEqual({ qty: 3000, cost: 9.00001, unit: { id: 'k', label: 'Carton', qty: 3, factor: 1000, cost: 9000.01 } })
    expect(U.purchaseUnitFields({ qty: '3', cost: '5' })).toEqual({ qty: 3, cost: 5 })
  })
  it('keeps the unit a line was bought in after the packaging changed', () => {
    const line = { unit: { id: 'old', label: 'Carton', factor: 500, base: 'Tablet', pack: '' } }
    expect(U.purchaseChoices(units, line).map((u) => u.id)).toEqual(['old', 'k', 't'])
  })
})

describe('the packaging editor', () => {
  const row = (o) => U.blankUnitRow(o)
  it('accepts the brief’s chain and works out each factor', () => {
    const rows = [row({ label: 'Tablet', base: true }), row({ label: 'Card', of: 'Tablet', count: '10' }), row({ label: 'Pack', of: 'card', count: '2' })]
    const r = U.checkUnitRows(rows)
    expect(r.ok).toBe(true)
    expect(rows.map((x) => r.factors[x.key])).toEqual([1, 10, 20])
  })
  it('names zero, negative, missing, circular, self-containing, duplicate and unpriced units', () => {
    const bad = (over, field) => {
      const x = row({ label: 'Card', of: 'Tablet', count: '10', ...over })
      return U.checkUnitRows([row({ label: 'Tablet', base: true }), x]).problems[x.key]?.[field]
    }
    expect([bad({ count: '0' }, 'count'), bad({ count: '-2' }, 'count'), bad({ count: '1.5' }, 'count')]).toEqual(Array(3).fill('Whole number above 0'))
    expect(bad({ of: '' }, 'of')).toBeTruthy()
    expect(bad({ of: 'Card' }, 'of')).toBe('It cannot contain itself')
    expect(bad({ label: 'tablet' }, 'label')).toBe('Already listed')
    expect(bad({ retail: true }, 'retail_price')).toBeTruthy()
    const a = row({ label: 'Pack', of: 'Box', count: '2' }), b = row({ label: 'Box', of: 'Pack', count: '2' })
    expect(U.checkUnitRows([row({ label: 'Tablet', base: true }), a, b]).problems[a.key].of).toMatch(/circle/)
  })
})

describe('part quantities (carehub_20270445)', () => {
  const kg = { id: 'k', label: 'Kilogram', factor: 1000, base_label: 'Gram', allow_part: true }
  const parts = { id: 'p', label: 'Pack', factor: 20, base_label: 'Tablet', allow_part: true }
  const seven = { ...parts, factor: 7 }
  it('takes a part only when it comes to a whole number of base units', () => {
    expect([U.toBase('2.5', kg), U.toBase('.5', kg), U.toBase('0.001', kg), U.toBase('2.500', kg), U.toBase('0.3', parts)]).toEqual([2500, 500, 1, 2500, 6])
    expect([U.toBase('0.0015', kg), U.toBase('0.333', parts), U.toBase('0.5', seven), U.toBase('-1', kg), U.toBase('1.5', { ...kg, allow_part: false }), U.toBase('1.5', null)]).toEqual([null, null, null, null, null, null])
  })
  it('never drifts: every thousandth of a unit comes back as itself', () => {
    const wrong = []
    for (let i = 1; i <= 5000; i++) if (U.toBase(String(i / 1000), kg) !== i) wrong.push(i)
    expect(wrong).toEqual([])
  })
  it('finds the most that is in stock, in whole units or parts', () => {
    expect([U.mostIn(2333, kg), U.mostIn(45, parts), U.mostIn(45, { ...parts, allow_part: false }), U.mostIn(20, seven), U.mostIn(3, seven)]).toEqual([2.333, 2.25, 2, 2, 0])
  })
  it('multiplies a price to the kobo as the database does', () => {
    expect([U.amountOf(2.5, 333.33), U.amountOf(1.25, 333.33), U.amountOf(1.005, 1), U.amountOf(3, 1599.99), U.amountOf(7, 0.3333333333)]).toEqual([833.33, 416.66, 1.01, 4799.97, 2.33])
  })
  it('is bought, saved and offered again in parts', () => {
    expect(U.purchaseUnitFields({ qty: '2.5', cost: '800', unit: U.formUnit(kg) })).toMatchObject({ qty: 2500, cost: 0.8, unit: { qty: 2.5, cost: 800 } })
    expect(U.withParts({ unit: { id: 'k', qty: 2 } }, [kg]).unit.part).toBe(true)
    expect(U.unitRowsPayload(U.rowsFromUnits([{ ...kg, contains_label: 'Gram', contains_count: 1000 }]))[0].part).toBe(true)
  })
})
