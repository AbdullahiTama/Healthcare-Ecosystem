import { describe, it, expect } from 'vitest'
import { orderStatus, orderItemsFromForm, receiveLines, initialReceiveEntries, editedOrderItems, orderEditProblems, newReceiptKey, orderRequestKey } from './purchaseOrders'

const order = {
  id: 'o1', status: 'partially_received',
  lines: [
    { id: 'L1', product_id: 'p1', name: 'Amoxicillin', qty: 60, cost: 41, batch: 'AMX-1', expiry: '2027-07-31', ordered: 60, received: 25, outstanding: 35, cat: 'Medicines' },
    { id: 'L2', product_id: null, name: 'Vitamin C', qty: 20, cost: 15, batch: null, expiry: null, ordered: 20, received: 0, outstanding: 20, cat: 'Supplements' },
    { id: 'L3', product_id: 'p3', name: 'Done line', qty: 5, cost: 2, ordered: 5, received: 5, outstanding: 0 },
  ],
}

describe('purchase orders: status words', () => {
  it('uses its own words, never a payment status', () => {
    expect(orderStatus({ status: 'draft' })).toEqual({ label: 'Awaiting delivery', type: 'amber' })
    expect(orderStatus({ status: 'partially_received' }).label).toBe('Part received')
    expect(orderStatus({ status: 'received' }).type).toBe('green')
    expect(orderStatus({ status: 'cancelled' }).label).toBe('Cancelled')
    expect(orderStatus({ status: 'weird' }).label).toBe('Unknown')
  })
})

describe('purchase orders: references', () => {
  it('a receipt key fits receive_purchase_order (8 to 50 characters) and differs each time', () => {
    const a = newReceiptKey(), b = newReceiptKey()
    expect(a.length).toBeGreaterThanOrEqual(8)
    expect(a.length).toBeLessThanOrEqual(50)
    expect(a).not.toBe(b)
  })
  it('the order key follows the draft key, so saving twice keeps one draft', () => {
    expect(orderRequestKey('pr-abc-123')).toBe('pr-abc-123-order')
    expect(orderRequestKey('pr-abc-123')).toBe(orderRequestKey('pr-abc-123'))
  })
})

describe('purchase orders: from the Record Purchase form', () => {
  const inventory = [{ id: 'p1', name: 'Amoxicillin', price: 70, wholesale_price: null }]
  it('links lines to the products they restock and keeps batch and expiry', () => {
    const items = orderItemsFromForm({ items: [
      { id: 'a', productId: null, name: 'Amoxicillin', qty: '10', cost: '40', sell: '', wholesale: '', batch: 'B1', expiry: '2027-01-31', cat: 'Medicines' },
      { id: 'b', productId: null, name: 'New thing', qty: '2', cost: '5', sell: '', wholesale: '', batch: '', expiry: '', cat: 'Medicines' },
    ] }, inventory)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ id: 'a', product_id: 'p1', qty: 10, cost: 40, batch: 'B1', expiry: '2027-01-31' })
    expect(items[1]).toMatchObject({ id: 'b', product_id: null, qty: 2 })
  })
  it('refuses amount-only lines by name, before anything is sent', () => {
    expect(() => orderItemsFromForm({ items: [{ id: 'x', name: 'Freight', noQty: true, qty: '', amount: '500' }] }))
      .toThrow(/quantity and unit cost on every line.*Freight/)
  })
  it('refuses an empty form', () => {
    expect(() => orderItemsFromForm({ items: [{ id: 'x', name: '', qty: '', cost: '' }] })).toThrow(/at least one item/)
  })
})

describe('purchase orders: receiving', () => {
  it('starts with everything outstanding, with the order\'s batch and expiry', () => {
    expect(initialReceiveEntries(order)).toEqual({
      L1: { qty: '35', batch: 'AMX-1', expiry: '2027-07-31' },
      L2: { qty: '20', batch: '', expiry: '' },
    })
  })
  it('sends only lines with a quantity; batch and expiry only when they differ', () => {
    const r = receiveLines(order, { L1: { qty: '10', batch: 'AMX-1', expiry: '2027-07-31' }, L2: { qty: '0' } })
    expect(r.problem).toBe('')
    expect(r.lines).toEqual([{ line_id: 'L1', qty: 10 }])
    const r2 = receiveLines(order, { L1: { qty: '35', batch: 'AMX-2', expiry: '2027-09-30' }, L2: { qty: '20', batch: '', expiry: '' } })
    expect(r2.lines).toEqual([{ line_id: 'L1', qty: 35, batch: 'AMX-2', expiry: '2027-09-30' }, { line_id: 'L2', qty: 20 }])
  })
  it('a cleared expiry is sent as empty, never invented', () => {
    expect(receiveLines(order, { L1: { qty: '1', batch: 'AMX-1', expiry: '' } }).lines).toEqual([{ line_id: 'L1', qty: 1, expiry: null }])
  })
  it('refuses more than is outstanding and non-whole numbers, per line', () => {
    const r = receiveLines(order, { L1: { qty: '36' }, L2: { qty: '1.5' } })
    expect(r.errors).toEqual({ L1: 'Only 35 still to receive.', L2: 'Enter a whole number.' })
    expect(r.lines).toEqual([])
    expect(r.problem).toMatch(/highlighted/)
  })
  it('a delivery of nothing is a problem', () => {
    expect(receiveLines(order, { L1: { qty: '' }, L2: { qty: '0' } }).problem).toMatch(/at least one item/)
  })
  it('never offers a line already fully received', () => {
    expect(receiveLines(order, { L3: { qty: '1' } }).lines).toEqual([])
  })
})

describe('purchase orders: editing', () => {
  it('sends the lines with the edits, dropping removed ones', () => {
    const items = editedOrderItems(order, { L1: { qty: '40', cost: '42' }, L2: { removed: true } })
    expect(items.map(i => i.id)).toEqual(['L1', 'L3'])
    expect(items[0]).toMatchObject({ id: 'L1', product_id: 'p1', qty: 40, cost: 42, batch: 'AMX-1', expiry: '2027-07-31' })
  })
  it('refuses a received line removed or set below what came in, and empty quantities', () => {
    const p = orderEditProblems(order, { L1: { qty: '20' }, L3: { removed: true }, L2: { qty: '' } })
    expect(p.errors.L1).toMatch(/below the 25/)
    expect(p.errors.L3).toMatch(/5 already received/)
    expect(p.errors.L2).toMatch(/whole quantity/)
  })
  it('notices when every line is removed', () => {
    expect(orderEditProblems({ lines: [order.lines[1]] }, { L2: { removed: true } }).empty).toBe(true)
  })
})
