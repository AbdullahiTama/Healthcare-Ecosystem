// Stock entered in a packaging unit: which database function each screen's repository calls, and with what.
import { describe, it, expect, vi } from 'vitest'
import { createStockRepository } from './repositories'
import { createProductRepository } from '../inventory/repositories'
import { createTransferRepository } from '../transfers/repositories'
import { createStockValidationRepository } from '../stock-management/repositories'
import { checkSendLines, sendLines } from '../transfers/transferRules'
import { buildValidationItems, previewStock, worksheetLine } from '../stock-management/StockValidation'
import { receiveLines, initialReceiveEntries, editedOrderItems } from '../purchases/purchaseOrders'

const units = [{ id: 't', label: 'Tablet', factor: 1, is_base: true, base_label: 'Tablet' }, { id: 'c', label: 'Card', factor: 10, base_label: 'Tablet' }]
const call = (f) => { const [path, o] = f.mock.calls[0]; return [path, JSON.parse(o.body)] }

describe('stock entered in a unit', () => {
  it('a batch adjustment and transfer send the unit only when one was used', async () => {
    const req = vi.fn(async () => 1)
    await createStockRepository({ request: req }).adjust('b', { batch: { id: 'x', quantity: 50 }, newQty: 34, entered: { unit_id: 'c', qty: 3, loose: 4 } })
    expect(call(req)[0]).toBe('rpc/adjust_stock_batch_in_unit')
    expect(call(req)[1]).toMatchObject({ p_entered: { unit_id: 'c', qty: 3, loose: 4 } })
    expect('p_qty' in call(req)[1]).toBe(false)
    const plain = vi.fn(async () => 1)
    await createStockRepository({ request: plain }).transfer('b', { batch: { id: 'x', quantity: 50 }, toLocationId: 'l', qty: 5 })
    expect(call(plain)).toEqual(['rpc/transfer_stock_batch', { p_batch_id: 'x', p_business_id: 'b', p_to_location_id: 'l', p_qty: 5, p_moved_by: null }])
  })
  it('a restock in cards', async () => {
    const req = vi.fn(async () => ({ stock: 20 }))
    await createProductRepository(req).receiveStock('b', 'p', 20, { movementType: 'adjustment', idempotencyKey: 'k', entered: { unit_id: 'c', qty: 2 } })
    expect(call(req)[0]).toBe('rpc/receive_stock_in_unit')
  })
  it('a branch transfer sends stock units with the unit beside them, and is limited by stock', async () => {
    const line = { master_product_id: 'm', product_id: 'p', name: 'Cip', stock: 25, units, entry: { qty: '2', unitId: 'c', loose: '' } }
    expect(checkSendLines([line])).toBeNull()
    expect(checkSendLines([{ ...line, entry: { ...line.entry, qty: '3' } }])).toMatch(/Only 25/)
    const req = vi.fn(async () => [{}])
    await createTransferRepository(req).send('a', 'b', sendLines([line]))
    expect(call(req)[1].p_lines).toEqual([{ master_product_id: 'm', qty: 20, entered: { unit_id: 'c', qty: 2 } }])
  })
  it('a count in cards adjusts by tablets and is not cut at 10,000', async () => {
    const line = { ...worksheetLine({ id: 'p', name: 'Cip', stock: 50 }), adjustmentQty: 2, direction: '-', unit: units[1] }
    expect(previewStock(line)).toEqual({ prev: 50, qty: 20, next: 30 })
    expect(buildValidationItems([line])[0]).toMatchObject({ adjustment_qty: 20, new_stock: 30, entered: { unit_id: 'c', qty: 2 } })
    const req = vi.fn(async () => ({}))
    await createStockValidationRepository(req).saveSession('b', {}, buildValidationItems([{ ...line, direction: '+', adjustmentQty: 2000 }]), null)
    expect(call(req)[1].p_items[0].adjustment_qty).toBe(20000)
  })
})

describe('an order in cartons', () => {
  const line = { id: 'o', product_id: 'p', name: 'Cip', qty: 2000, cost: 9.00001, received: 0, outstanding: 2000, unit: { id: 'k', label: 'Carton', qty: 2, factor: 1000, cost: 9000.01, base: 'Tablet' } }
  it('is received in cartons, or loose when a part carton came', () => {
    const order = { lines: [line] }
    expect(initialReceiveEntries(order).o.qty).toBe('2')
    expect(receiveLines(order, { o: { qty: '1' } }).lines).toEqual([{ line_id: 'o', qty: 1000 }])
    expect(receiveLines(order, { o: { qty: '3' } }).errors.o).toBe('Only 2 still to receive.')
    expect(receiveLines(order, { o: { qty: '1500', loose: true } }).lines[0].qty).toBe(1500)
    expect(initialReceiveEntries({ lines: [{ ...line, outstanding: 500 }] }).o).toMatchObject({ qty: '500', loose: true })
  })
  it('keeps the carton and its cost when edited', () => {
    expect(editedOrderItems({ lines: [line] }, { o: { qty: '3' } })[0]).toMatchObject({ qty: 3000, unit: { qty: 3, cost: 9000.01 } })
  })
})
