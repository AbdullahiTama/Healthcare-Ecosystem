// recordPurchase through record_purchase (carehub_20270410): one request, one transaction. These tests pin what the
// browser sends and how it treats each kind of answer; what the database does with it is covered by
// scripts/db-tests/purchaseInventorySync.pglite.mjs.
import { describe, it, expect, vi } from 'vitest'

vi.mock('../repositories', () => ({ purchaseRepository: {} }))
vi.mock('../../inventory/repositories', () => ({ productRepository: {} }))
vi.mock('../../debts/repositories', () => ({ debtRepository: {} }))

import {
  recordPurchase, recordItemsFromForm, resultFromRecord, isTransientError, newPurchaseRequestKey, purchaseResultNotes,
} from '../recordPurchase'
import { blankItem } from '../lineItems'

const inventory = [
  { id: 'P1', name: 'Paracetamol 500mg', price: 80, wholesale_price: 65, cost_price: 40, stock: 5 },
  { id: 'P2', name: 'Zinc Tablets', price: 300, wholesale_price: null, cost_price: 150, stock: 0 },
]
const line = (o) => ({ ...blankItem(), qty: '10', cost: '50', ...o })
const form = (items, o = {}) => ({ supplier: ' Emzor ', supplyDate: '2026-12-01', amountPaid: '200', items, ...o })

// The database's answer for a purchase whose lines were all received.
const answer = (o = {}) => ({
  purchase: { id: 'PUR1', total_cost: 500, amount_paid: 200, balance: 300 },
  replayed: false,
  complete: true,
  created_products: 0,
  updated_products: 1,
  lines: [{ line_id: 'L1', name: 'Paracetamol 500mg', qty: 10, status: 'received', product_id: 'P1', batch_id: 'BT1', batch: 'A1', expiry: '2027-06-01', movement_id: 'M1' }],
  products: [{ id: 'P1', name: 'Paracetamol 500mg', stock: 15 }],
  prices_skipped: [],
  ...o,
})

const reposWith = (record, extra = {}) => ({
  purchaseRepository: { record: vi.fn(record), create: vi.fn(), saveSupplierPhone: vi.fn(async () => 'saved'), ...extra },
  productRepository: { receiveStock: vi.fn(), create: vi.fn(), update: vi.fn(), setCostFromPurchase: vi.fn() },
  debtRepository: { recordUnderpayment: vi.fn() },
})
const networkError = () => new TypeError('Failed to fetch')

describe('recordItemsFromForm', () => {
  it('links each line to the product it restocks: the one picked, else an exact name match, never a guess', () => {
    const items = recordItemsFromForm([
      line({ id: 'L1', productId: 'P2', name: 'Zinc Tablets' }),
      line({ id: 'L2', name: '  paracetamol 500MG ' }),
      line({ id: 'L3', name: 'Paracetamol 500' }),
    ], inventory)
    expect(items.map(i => [i.id, i.product_id])).toEqual([['L1', 'P2'], ['L2', 'P1'], ['L3', null]])
  })

  it('asks for a price change only when the role may reprice and a different price was entered', () => {
    const lines = [
      line({ id: 'L1', productId: 'P1', name: 'Paracetamol 500mg', sell: '90', wholesale: '65' }),
      line({ id: 'L2', productId: 'P2', name: 'Zinc Tablets', sell: '300' }),
      line({ id: 'L3', productId: 'P2', name: 'Zinc Tablets', sell: '300', wholesale: '250' }),
    ]
    expect(recordItemsFromForm(lines, inventory, true).map(i => !!i.apply_price)).toEqual([true, false, true])
    expect(recordItemsFromForm(lines, inventory, false).some(i => i.apply_price)).toBe(false)
  })

  it('leaves an amount-only line without stock fields', () => {
    const [item] = recordItemsFromForm([{ ...blankItem(), id: 'L1', name: 'Freight', noQty: true, amount: '1500', qty: '' }], inventory, true)
    expect(item).toMatchObject({ no_qty: true, qty: null, amount: 1500 })
    expect(item.apply_price).toBeUndefined()
  })
})

describe('recordPurchase through record_purchase', () => {
  it('sends the whole purchase once, with its request key, and nothing else', async () => {
    const r = reposWith(async () => answer())
    const out = await recordPurchase({
      businessId: 'B1', requestKey: 'pr-key-0001', inventory, canReprice: true,
      form: form([line({ id: 'L1', productId: 'P1', name: 'Paracetamol 500mg', batch: 'A1', expiry: '2027-06-01', sell: '80' })], { dueDate: '2026-12-31', notes: 'Invoice 44' }),
      repos: r,
    })
    expect(r.purchaseRepository.record).toHaveBeenCalledTimes(1)
    const [biz, payload] = r.purchaseRepository.record.mock.calls[0]
    expect(biz).toBe('B1')
    expect(payload).toMatchObject({ requestKey: 'pr-key-0001', supplier: 'Emzor', supplyDate: '2026-12-01', dueDate: '2026-12-31', notes: 'Invoice 44', amountPaid: 200 })
    expect(payload.items).toEqual([expect.objectContaining({ id: 'L1', product_id: 'P1', qty: 10, cost: 50, batch: 'A1', expiry: '2027-06-01', sell: 80 })])
    expect(payload.items[0].apply_price).toBeUndefined()
    // The previous, many-request path is not used.
    expect(r.purchaseRepository.create).not.toHaveBeenCalled()
    expect(r.productRepository.receiveStock).not.toHaveBeenCalled()
    expect(r.productRepository.create).not.toHaveBeenCalled()
    expect(r.debtRepository.recordUnderpayment).not.toHaveBeenCalled()
    expect(out).toMatchObject({ purchaseId: 'PUR1', total: 500, paid: 200, balance: 300, complete: true, atomic: true, replayed: false, syncFailed: [] })
    expect(out.received).toEqual([{ lineId: 'L1', productId: 'P1', name: 'Paracetamol 500mg', qty: 10, batch: 'A1', expiry: '2027-06-01', batchId: 'BT1', createdProduct: false }])
    expect(out.changedRows).toEqual([{ id: 'P1', name: 'Paracetamol 500mg', stock: 15 }])
  })

  it('makes a request key when the caller has none', async () => {
    const r = reposWith(async () => answer())
    await recordPurchase({ businessId: 'B1', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })]), repos: r })
    expect(r.purchaseRepository.record.mock.calls[0][1].requestKey).toMatch(/^pr-.{8,}/)
    expect(newPurchaseRequestKey()).not.toBe(newPurchaseRequestKey())
  })

  it('sends the same request again, with the same key, when the connection drops', async () => {
    let n = 0
    const r = reposWith(async () => { if (++n < 3) throw networkError(); return answer({ replayed: true }) })
    const out = await recordPurchase({ businessId: 'B1', requestKey: 'pr-key-0002', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })]), repos: r, retryDelays: [0, 0] })
    expect(r.purchaseRepository.record).toHaveBeenCalledTimes(3)
    expect(new Set(r.purchaseRepository.record.mock.calls.map(c => c[1].requestKey))).toEqual(new Set(['pr-key-0002']))
    expect(out.replayed).toBe(true)
    expect(out.purchaseId).toBe('PUR1')
  })

  it('after the last retry, says the purchase may be saved and that pressing Save again is safe', async () => {
    const r = reposWith(async () => { throw new Error('Supabase error (503): upstream unavailable') })
    const err = await recordPurchase({ businessId: 'B1', requestKey: 'pr-key-0003', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })]), repos: r, retryDelays: [0] }).catch(e => e)
    expect(r.purchaseRepository.record).toHaveBeenCalledTimes(2)
    expect(err.uncertain).toBe(true)
    expect(err.message).toContain('press Save again: the same purchase will not be recorded twice')
    expect(r.purchaseRepository.create).not.toHaveBeenCalled()
  })

  it('shows a refusal as the database worded it, without retrying or falling back', async () => {
    const r = reposWith(async () => { throw new Error('Supabase error (400): Line 1 (Paracetamol 500mg): this product is tracked by batch. Enter its batch number and expiry date.') })
    const err = await recordPurchase({ businessId: 'B1', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })]), repos: r, retryDelays: [0, 0] }).catch(e => e)
    expect(r.purchaseRepository.record).toHaveBeenCalledTimes(1)
    expect(err.uncertain).toBe(false)
    expect(err.message).toBe('Line 1 (Paracetamol 500mg): this product is tracked by batch. Enter its batch number and expiry date.')
    expect(r.purchaseRepository.create).not.toHaveBeenCalled()
  })

  it('hides raw database text behind a plain sentence', async () => {
    const r = reposWith(async () => { throw new Error('Supabase error (400): duplicate key value violates unique constraint "x"') })
    const err = await recordPurchase({ businessId: 'B1', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })]), repos: r }).catch(e => e)
    expect(err.message).toBe('The purchase could not be recorded. Nothing was saved; please try again.')
  })

  it('records the previous way only when the database does not have record_purchase', async () => {
    const r = reposWith(async () => { throw new Error('Supabase error (404): Could not find the function public.record_purchase (PGRST202)') })
    r.purchaseRepository.create.mockResolvedValue([{ id: 'OLD1' }])
    r.productRepository.receiveStock.mockResolvedValue({ stock: 15 })
    r.productRepository.setCostFromPurchase.mockResolvedValue(true)
    const out = await recordPurchase({ businessId: 'B1', inventory, form: form([line({ id: 'L1', productId: 'P1', name: 'Paracetamol 500mg' })]), repos: r })
    expect(r.purchaseRepository.create).toHaveBeenCalledTimes(1)
    expect(r.productRepository.receiveStock).toHaveBeenCalledTimes(1)
    expect(out).toMatchObject({ purchaseId: 'OLD1', atomic: false, complete: true })
  })

  it('a programming error is not mistaken for a lost connection', async () => {
    const r = reposWith(async () => { throw new TypeError("Cannot read properties of undefined (reading 'id')") })
    const err = await recordPurchase({ businessId: 'B1', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })]), repos: r, retryDelays: [0, 0] }).catch(e => e)
    expect(r.purchaseRepository.record).toHaveBeenCalledTimes(1)
    expect(err.uncertain).toBe(false)
  })

  it('saves the supplier phone on the supplier record after the purchase', async () => {
    const r = reposWith(async () => answer())
    const out = await recordPurchase({ businessId: 'B1', inventory, form: form([line({ id: 'L1', name: 'Paracetamol 500mg' })], { supplierPhone: ' 0803 111 2222 ' }), repos: r })
    expect(r.purchaseRepository.saveSupplierPhone).toHaveBeenCalledWith('B1', 'Emzor', '0803 111 2222')
    expect(out.phone).toBe('saved')
    expect(r.purchaseRepository.record.mock.calls[0][1]).not.toHaveProperty('supplierPhone')
  })

  it('refuses an empty purchase before sending anything', async () => {
    const r = reposWith(async () => answer())
    await expect(recordPurchase({ businessId: 'B1', form: form([blankItem()]), repos: r })).rejects.toThrow('at least one item')
    expect(r.purchaseRepository.record).not.toHaveBeenCalled()
  })
})

describe('resultFromRecord', () => {
  it('reads every line state and what the database could not change', () => {
    const out = resultFromRecord(answer({
      created_products: 1,
      lines: [
        { line_id: 'L1', name: 'New Syrup', qty: 4, status: 'received', product_id: 'N1', created_product: true, batch: null, expiry: null },
        { line_id: 'L2', name: 'Consultation', qty: 1, status: 'service' },
        { line_id: 'L3', name: 'Freight', qty: null, status: 'amount_only' },
      ],
      prices_skipped: [{ line_id: 'L4', name: 'Zinc Tablets' }],
    }), { lines: [line({ name: 'New Syrup' })] })
    expect(out.received).toEqual([{ lineId: 'L1', productId: 'N1', name: 'New Syrup', qty: 4, batch: null, expiry: null, batchId: null, createdProduct: true }])
    expect(out.services).toEqual(['Consultation'])
    expect(out.amountOnly).toEqual(['Freight'])
    expect(out.pricesSkipped).toEqual(['Zinc Tablets'])
    expect(out.newProductsAutoPriced).toBe(true)
    const notes = purchaseResultNotes({ ...out, phone: null })
    expect(notes).toEqual([
      '1 new product added to Inventory, priced at a 50% markup on cost (adjust in Inventory anytime).',
      'Services carry no stock: Consultation.',
      'Recorded as an amount only, with no stock added: Freight. Add the quantity with Edit.',
      'Selling price not changed for Zinc Tablets: your role cannot change prices.',
      'Debt of ₦300 added to Debts.',
    ])
  })

  it('a line still missing makes the result incomplete and is named', () => {
    const out = resultFromRecord(answer({ complete: false, lines: [{ line_id: 'L1', name: 'Paracetamol 500mg', qty: 10, status: 'missing' }] }), { lines: [] })
    expect(out.complete).toBe(false)
    expect(out.syncFailed).toEqual(['Paracetamol 500mg'])
    expect(out.failedLines).toEqual([{ lineId: 'L1', name: 'Paracetamol 500mg', qty: 10, reason: '' }])
  })
})

describe('isTransientError', () => {
  it.each([
    [new TypeError('Failed to fetch'), true],
    [new TypeError('Load failed'), true],
    [new TypeError('NetworkError when attempting to fetch resource.'), true],
    [new Error('Supabase error (500): boom'), true],
    [new Error('Supabase error (429): slow down'), true],
    [new Error('Supabase error (400): Enter the supplier.'), false],
    [new Error('Supabase error (403): You cannot record purchases.'), false],
    [new Error('Session expired. Please log in again.'), false],
    [new TypeError('x.map is not a function'), false],
  ])('%s → %s', (e, expected) => {
    expect(isTransientError(e)).toBe(expected)
  })
})
