// Stock → Receive Stock in a packaging unit (carehub_20270439).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

const h = vi.hoisted(() => ({ createBatch: vi.fn(), batches: [] }))
vi.mock('./repositories', () => ({ stockRepository: { getBatches: async () => h.batches, createBatch: h.createBatch } }))
vi.mock('../warehouses/repositories', () => ({ warehouseRepository: { getAll: async () => [{ id: 'w', name: 'Main', location_type: 'warehouse' }] } }))
vi.mock('../notifications/repositories', () => ({ notificationRepository: { notify: vi.fn() } }))
vi.mock('../inventory/useProductUnits', () => {
  const units = [{ id: 't', label: 'Tablet', factor: 1, is_base: true, base_label: 'Tablet' }, { id: 'k', label: 'Pack', factor: 20, base_label: 'Tablet', pack: '2 Cards per Pack; 10 Tablets per Card' }]
  return { useProductUnits: () => ({ unitsOf: (id) => (id === 'p1' ? units : []) }) }
})
import Stock from './Stock'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
beforeEach(async () => {
  h.createBatch.mockReset().mockResolvedValue({}); h.batches = []
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
const show = () => act(async () => { root.render(<Stock brand={{ id: 'b' }} products={[{ id: 'p1', name: 'Ciprotab' }, { id: 'p2', name: 'Syrup' }]} />) })
const set = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const buttons = (text) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim().toLowerCase() === text)
const save = () => { buttons('receive stock').at(-1).click() }
const product = () => document.querySelector('input[list="stock-product-list"]')
const unit = () => document.querySelector('select[aria-label="Unit for Quantity"]')
const quantity = () => [...document.querySelectorAll('input[type="number"]')][0]
const warehouse = () => [...document.querySelectorAll('select')].find((s) => s.textContent.includes('Choose a warehouse'))
async function open(name) { await show(); await act(async () => buttons('receive stock')[0].click()); await set(product(), name); await set(warehouse(), 'w') }

describe('receiving stock in a unit', () => {
  it('5 packs are saved as 100 tablets with the packs beside them, once however often it is pressed', async () => {
    await open('Ciprotab')
    await set(unit(), 'k'); await set(quantity(), '5')
    expect(document.body.textContent).toContain('= 100 Tablets')
    let done; h.createBatch.mockReturnValue(new Promise((r) => { done = r }))
    await act(async () => save()); await act(async () => buttons('saving...')[0].click())
    await act(async () => done({}))
    expect(h.createBatch).toHaveBeenCalledTimes(1)
    const [biz, batch, extra] = h.createBatch.mock.calls[0]
    expect([biz, batch.quantity, batch.product_id, extra]).toEqual(['b', 100, 'p1', { entered: { unit_id: 'k', qty: 5 } }])
  })
  it('a product without units has the plain field, and nothing is sent beside the quantity', async () => {
    await open('Syrup')
    expect(unit()).toBeNull()
    await set(quantity(), '2.5'); await act(async () => save())
    expect(h.createBatch).not.toHaveBeenCalled()
    await set(quantity(), '24'); await act(async () => save())
    expect(h.createBatch.mock.calls[0].slice(1)).toEqual([expect.objectContaining({ quantity: 24, product_id: 'p2' }), { entered: null }])
  })
  it('choosing another product drops the unit and figure of the first', async () => {
    await open('Ciprotab')
    await set(unit(), 'k'); await set(quantity(), '5'); await set(product(), 'Syrup')
    expect(quantity().value).toBe('')
  })
  it('a batch says how it was received', async () => {
    h.batches = [{ id: '1', product_name: 'Ciprotab', quantity: 100, status: 'available', date_received: '2026-12-27', received_by: 'Ada', entered: { label: 'Pack', qty: 5, loose: 0, base: 'Tablet' } }]
    await show()
    expect(document.body.textContent).toContain('as 5 Packs by Ada')
  })
})
