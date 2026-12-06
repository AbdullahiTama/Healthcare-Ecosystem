import { describe, it, expect } from 'vitest'
import { returnedByProduct, returnableItems, clampQty, suggestedRefund, returnsPayload, describeReturned } from './refundReturns.js'

const AMOX = '11111111-1111-4111-8111-111111111111'
const PARA = '22222222-2222-4222-8222-222222222222'
const SVC = '33333333-3333-4333-8333-333333333333'
const items = [
  { id: AMOX, name: 'Amoxil', price: 1000, qty: 2 },
  { id: PARA, name: 'Paracetamol', price: 200, qty: 3 },
  { id: AMOX, name: 'Amoxil', price: 400, qty: 3 }, // same product, second line, discounted price
  { id: SVC, name: 'Consultation', price: 5000, qty: 1, category: 'Services' },
  { id: 'legacy-1', name: 'Old line', price: 100, qty: 1 },
]

describe('returnedByProduct', () => {
  it('sums earlier refund returns per product and ignores rows without one', () => {
    expect(returnedByProduct([{ product_id: AMOX, quantity: 2 }, { product_id: AMOX, quantity: 1 }, { product_id: PARA, quantity: 1 }, { quantity: 9 }]))
      .toEqual({ [AMOX]: 3, [PARA]: 1 })
    expect(returnedByProduct(null)).toEqual({})
  })
})

describe('returnableItems', () => {
  it('groups lines per product, skips services and lines that never moved stock', () => {
    const r = returnableItems(items)
    expect(r.map((x) => x.name)).toEqual(['Amoxil', 'Paracetamol'])
    expect(r[0]).toEqual({ productId: AMOX, name: 'Amoxil', sold: 5, returned: 0, remaining: 5, unitPrice: 640 })
  })
  it('subtracts what earlier refunds returned, never below zero', () => {
    const r = returnableItems(items, { [AMOX]: 2, [PARA]: 7 })
    expect(r[0]).toMatchObject({ returned: 2, remaining: 3 })
    expect(r[1]).toMatchObject({ returned: 7, remaining: 0 })
  })
  it('handles an empty or malformed sale', () => {
    expect(returnableItems(undefined)).toEqual([])
    expect(returnableItems([{ id: AMOX, name: 'x', qty: 1.5, price: 1 }])).toEqual([])
  })
})

describe('clampQty', () => {
  it('keeps a whole number between 0 and what can still come back', () => {
    expect(clampQty('2', 5)).toBe(2)
    expect(clampQty('9', 5)).toBe(5)
    expect(clampQty('2.7', 5)).toBe(2)
    expect(clampQty('-1', 5)).toBe(0)
    expect(clampQty('', 5)).toBe(0)
    expect(clampQty('3', 0)).toBe(0)
  })
})

describe('suggestedRefund', () => {
  const returnable = returnableItems(items)
  it('values picked items at the unit price, less the sale discount in proportion', () => {
    expect(suggestedRefund(returnable, { [AMOX]: 1, [PARA]: 2 }, { subtotal: 4000, total: 4000 }, 9999)).toBe(1040)
    expect(suggestedRefund(returnable, { [AMOX]: 1, [PARA]: 2 }, { subtotal: 4000, total: 3000 }, 9999)).toBe(780)
  })
  it('never suggests more than can still be refunded', () => {
    expect(suggestedRefund(returnable, { [AMOX]: 5 }, { subtotal: 4000, total: 4000 }, 1500)).toBe(1500)
  })
  it('is zero when nothing is picked', () => {
    expect(suggestedRefund(returnable, {}, { subtotal: 4000, total: 4000 }, 1500)).toBe(0)
  })
})

describe('returnsPayload / describeReturned', () => {
  it('sends only picked products, as the server expects', () => {
    expect(returnsPayload({ [AMOX]: 2, [PARA]: 0, 'legacy-1': 1 })).toEqual([{ product_id: AMOX, qty: 2 }])
  })
  it('summarises what came back', () => {
    expect(describeReturned([{ name: 'Amoxil', qty: 2 }, { name: 'Paracetamol', qty: 1 }, { name: 'X', qty: 0 }])).toBe('2 × Amoxil, 1 × Paracetamol')
    expect(describeReturned(undefined)).toBe('')
  })
})
