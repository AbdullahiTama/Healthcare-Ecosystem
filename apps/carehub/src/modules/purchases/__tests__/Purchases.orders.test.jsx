// Purchases saved before the goods arrive (carehub_20270419): "Save as draft (not received)" on Record Purchase, the
// Awaiting delivery view, receiving (in parts, retry-safe), editing and cancelling. Owner brief 2026-12-19, A1–A8.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const calls = []
let orders = []
let receiveImpl = null
let saveOrderImpl = null
let ordersImpl = null

vi.mock('../repositories', () => ({
  purchaseRepository: {
    getPage: async () => [],
    getTotals: async () => [{ purchase_count: 0, total_paid: 0, total_owed: 0 }],
    getSupplierStats: async () => [],
    getSupplierBalances: async () => [],
    getSuppliers: async () => ({ available: true, rows: [] }),
    getProductStats: async () => [],
    getPendingInventorySync: async () => [],
    record: async (...a) => { calls.push(['purchase.record', ...a]); throw new Error('must not record') },
    saveOrder: async (...a) => { calls.push(['order.save', ...a]); return saveOrderImpl(...a) },
    getOrders: async (...a) => { calls.push(['order.list', ...a]); return ordersImpl ? ordersImpl(...a) : orders },
    receiveOrder: async (...a) => { calls.push(['order.receive', ...a]); return receiveImpl(...a) },
    cancelOrder: async (...a) => { calls.push(['order.cancel', ...a]); return { status: 'cancelled' } },
  },
}))
vi.mock('../../inventory/repositories', () => ({ productRepository: {} }))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../debts/repositories', () => ({ debtRepository: {} }))

import Purchases from '../Purchases'

const AMOXIL = { id: 'p1', name: 'Amoxil 500mg', category: 'Medicines', price: 1500, cost_price: 800, stock: 24 }
const DRAFT_KEY = 'carehub_draft_purchase_B1_owner'
const ORDER = {
  id: 'O1', supplier_name: 'MedSupply Ltd', status: 'draft', version: 1, created_at: '2026-12-18T10:00:00Z', created_by_name: 'Owner',
  expected_date: null, due_date: null, notes: null, can_manage: true, ordered_units: 10, received_units: 0, outstanding_units: 10, total_cost: 8000, receipts: [],
  lines: [{ id: 'L1', product_id: 'p1', name: 'Amoxil 500mg', qty: 10, cost: 800, batch: 'B-77', expiry: '2027-03-01', cat: 'Medicines', ordered: 10, received: 0, outstanding: 10 }],
}

let host, root, qc, catalogue
beforeEach(() => {
  calls.length = 0
  orders = []
  ordersImpl = null
  saveOrderImpl = async () => ({ ...ORDER, replayed: false })
  receiveImpl = async () => ({ order: { ...ORDER, status: 'received' }, receipt: { purchase: { id: 'PUR1' }, products: [{ ...AMOXIL, stock: 34 }] }, replayed: false })
  catalogue = [AMOXIL]
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  localStorage.clear()
  global.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); document.body.innerHTML = '' })

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const settle = async () => { for (let i = 0; i < 4; i++) await flush() }
const setProducts = (fn) => { catalogue = typeof fn === 'function' ? fn(catalogue) : fn }
const render = async ({ role = 'Owner', perms = { canEditPrice: true } } = {}) => {
  await act(async () => { root.render(<QueryClientProvider client={qc}><Purchases brand={{ id: 'B1' }} role={role} perms={perms} products={[AMOXIL]} setProducts={setProducts} catalog={{ status: 'ready', reload: () => {} }} /></QueryClientProvider>) })
  await settle()
}
const setValue = async (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) })
}
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const all = () => document.body
const button = (text) => [...all().querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text))
const field = (line, name) => all().querySelectorAll(`[id^="pi-"][id$="-${name}"]`)[line]
const fillPurchase = async () => {
  await click(button('+ Record Purchase')); await flush()
  await setValue(all().querySelector('#purchase-supplier'), 'MedSupply Ltd')
  await setValue(field(0, 'name'), 'Amoxil 500mg')
  await setValue(field(0, 'qty'), '10')
  await setValue(field(0, 'batch'), 'B-77')
  await setValue(field(0, 'expiry'), '2027-03-01')
}
const openOrdersTab = async () => { await click([...all().querySelectorAll('[role="tab"]')].find(t => t.textContent === 'Awaiting delivery')); await settle() }

describe('Save as draft (not received)', () => {
  it('A1–A2: saves the purchase as awaiting delivery, records nothing and adds no stock', async () => {
    await render()
    await fillPurchase()
    await click(button('Save as draft (not received)')); await settle()

    const sent = calls.filter(c => c[0] === 'order.save')
    expect(sent).toHaveLength(1)
    expect(sent[0][1]).toBe('B1')
    expect(sent[0][2]).toMatchObject({ supplier: 'MedSupply Ltd', requestKey: expect.stringMatching(/^pr-.*-order$/) })
    expect(sent[0][2].items).toEqual([expect.objectContaining({ product_id: 'p1', qty: 10, batch: 'B-77', expiry: '2027-03-01' })])
    expect(calls.filter(c => c[0] === 'purchase.record')).toEqual([])
    expect(catalogue.find(p => p.id === 'p1').stock).toBe(24)
    expect(all().textContent).toContain('Saved as awaiting delivery. Nothing was added to stock')
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    // The page now shows Awaiting delivery.
    expect([...all().querySelectorAll('[role="tab"]')].find(t => t.getAttribute('aria-selected') === 'true').textContent).toBe('Awaiting delivery')
  })

  it('refuses an amount paid on a purchase not yet received, and sends nothing', async () => {
    await render()
    await fillPurchase()
    await setValue(all().querySelector('#purchase-amount-paid'), '500')
    await click(button('Save as draft (not received)')); await settle()
    expect(calls.filter(c => c[0] === 'order.save')).toEqual([])
    expect(all().textContent).toContain('Clear "Amount paid"')
  })

  it('a refusal keeps the entries on this device', async () => {
    saveOrderImpl = async () => { throw new Error('Supabase error (400): Line 1 (Amoxil 500mg): the quantity must be a whole number above zero.') }
    await render()
    await fillPurchase()
    await click(button('Save as draft (not received)')); await settle()
    expect(all().textContent).toContain('the quantity must be a whole number above zero. Your entries are kept.')
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull()
  })
})

describe('Awaiting delivery', () => {
  it('lists open purchases with what is still to receive', async () => {
    orders = [ORDER]
    await render()
    await openOrdersTab()
    expect(calls.find(c => c[0] === 'order.list')).toEqual(['order.list', 'B1', 'open'])
    const table = all().querySelector('table[aria-label="Items from MedSupply Ltd"]')
    expect(table.textContent).toContain('Amoxil 500mg')
    expect(table.textContent).toContain('B-77')
    expect(all().textContent).toContain('Awaiting delivery')
    expect(all().textContent).toContain('0 of 10 units received')
  })

  it('empty, failed and not-yet-installed states', async () => {
    await render()
    await openOrdersTab()
    expect(all().textContent).toContain('Nothing awaiting delivery')
    ordersImpl = async () => { throw new Error('Supabase error (404): Could not find the function public.get_purchase_orders') }
    await act(async () => { qc.invalidateQueries({ queryKey: ['purchase-orders'] }) }); await settle()
    expect(all().textContent).toContain('becomes available once the latest CareHub database update is applied')
    ordersImpl = async () => { throw new TypeError('Failed to fetch') }
    await act(async () => { qc.invalidateQueries({ queryKey: ['purchase-orders'] }) }); await settle()
    expect(all().textContent).toContain("We couldn't load the purchases awaiting delivery")
  })

  it('A3/A8: receives part of a delivery with the delivery\'s batch; a retry sends the same reference', async () => {
    orders = [ORDER]
    let attempt = 0
    receiveImpl = async () => { if (++attempt === 1) throw new TypeError('Failed to fetch'); return { order: { ...ORDER, status: 'partially_received' }, receipt: { purchase: { id: 'PUR1' }, products: [{ ...AMOXIL, stock: 30 }] }, replayed: false } }
    await render()
    await openOrdersTab()
    await click(button('Receive delivery')); await settle()
    const qty = all().querySelector('input[aria-label="Quantity of Amoxil 500mg received now"]')
    expect(qty.value).toBe('10')
    await setValue(qty, '6')
    await setValue(all().querySelector('input[aria-label="Batch number of Amoxil 500mg"]'), 'B-78')
    await click(button('Receive into Inventory')); await settle()
    expect(all().textContent).toContain('The delivery could not be received. Nothing was added')
    await click(button('Receive into Inventory')); await settle()
    const sent = calls.filter(c => c[0] === 'order.receive')
    expect(sent).toHaveLength(2)
    expect(sent[0][1]).toBe('O1')
    expect(sent[0][2].lines).toEqual([{ line_id: 'L1', qty: 6, batch: 'B-78' }])
    expect(sent[0][2].requestKey).toBe(sent[1][2].requestKey)
    expect(catalogue.find(p => p.id === 'p1').stock).toBe(30)
    expect(all().textContent).toContain('6 units received into Inventory from MedSupply Ltd')
  })

  it('A8: refuses more than is still to receive, before sending', async () => {
    orders = [ORDER]
    await render()
    await openOrdersTab()
    await click(button('Receive delivery')); await settle()
    await setValue(all().querySelector('input[aria-label="Quantity of Amoxil 500mg received now"]'), '11')
    await click(button('Receive into Inventory')); await settle()
    expect(calls.filter(c => c[0] === 'order.receive')).toEqual([])
    expect(all().textContent).toContain('Only 10 still to receive.')
  })

  it('A8: a replayed delivery says nothing was added twice', async () => {
    orders = [ORDER]
    receiveImpl = async () => ({ order: ORDER, receipt: { purchase: { id: 'PUR1' } }, replayed: true })
    await render()
    await openOrdersTab()
    await click(button('Receive delivery')); await settle()
    await click(button('Receive into Inventory')); await settle()
    expect(all().textContent).toContain('This delivery was already recorded. Nothing was added twice.')
  })

  it('A6: edits a draft with the version it was read at', async () => {
    orders = [ORDER]
    await render()
    await openOrdersTab()
    await click(all().querySelector('button[aria-label="Edit purchase from MedSupply Ltd"]')); await settle()
    await setValue(all().querySelector('input[aria-label="Quantity of Amoxil 500mg"]'), '12')
    await setValue(all().querySelector('input[aria-label="Expiry date of Amoxil 500mg"]'), '2027-04-30')
    await click(button('Save changes')); await settle()
    const sent = calls.filter(c => c[0] === 'order.save')
    expect(sent).toHaveLength(1)
    expect(sent[0][2]).toMatchObject({ orderId: 'O1', expectedVersion: 1 })
    expect(sent[0][2].items).toEqual([expect.objectContaining({ id: 'L1', product_id: 'p1', qty: 12, expiry: '2027-04-30', batch: 'B-77' })])
  })

  it('a partly received purchase offers no Edit to someone without Edit purchases', async () => {
    orders = [{ ...ORDER, status: 'partially_received', received_units: 4, outstanding_units: 6, lines: [{ ...ORDER.lines[0], received: 4, outstanding: 6 }] }]
    await render({ role: 'Sales Rep', perms: {} })
    await openOrdersTab()
    expect(all().querySelector('button[aria-label="Edit purchase from MedSupply Ltd"]')).toBeNull()
    expect(button('Receive delivery')).toBeTruthy()
  })

  it('cancelling needs a reason, then cancels the rest', async () => {
    orders = [ORDER]
    await render()
    await openOrdersTab()
    await click(all().querySelector('button[aria-label="Cancel the rest of the purchase from MedSupply Ltd"]')); await settle()
    await click(button('Cancel the rest')); await settle()
    expect(calls.filter(c => c[0] === 'order.cancel')).toEqual([])
    expect(all().textContent).toContain('Say why it is cancelled')
    await setValue(all().querySelector('#order-cancel-reason'), 'Supplier out of stock')
    await click(button('Cancel the rest')); await settle()
    expect(calls.filter(c => c[0] === 'order.cancel')).toEqual([['order.cancel', 'O1', 'Supplier out of stock']])
  })
})
