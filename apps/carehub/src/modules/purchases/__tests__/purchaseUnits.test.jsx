// Purchases in packaging units (carehub_20270432) through the real form.
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const repo = vi.hoisted(() => ({
  getById: vi.fn(), getForEdit: vi.fn(), edit: vi.fn(), getSupplierStats: vi.fn(async () => []), getSupplierBalances: vi.fn(async () => []),
  getProductStats: vi.fn(async () => []), getPayments: vi.fn(async () => []), getEditHistory: vi.fn(async () => []),
}))
vi.mock('../repositories', () => ({ purchaseRepository: repo }))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn() }))

vi.mock('../../inventory/repositories/productUnits', () => ({ productUnitRepository: { list: vi.fn(async () => ({ available: true, names: [], units: [
  { id: 't', product_id: 'p1', label: 'Tablet', factor: 1, is_base: true, base_label: 'Tablet', pack: '' },
  { id: 'k', product_id: 'p1', label: 'Carton', factor: 1000, base_label: 'Tablet', pack: '1000 Tablets per Carton', for_purchase: true },
  { id: 'c', product_id: 'p1', label: 'Card', factor: 10, base_label: 'Tablet', pack: '10 Tablets per Card' }] })) } }))
import EditPurchaseModal from '../EditPurchase'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AMOXIL = { id: 'p1', name: 'Amoxil 500mg', category: 'Medicines', price: 1500, cost_price: 800, stock: 3, barcode: '6001' }
const PANADOL = { id: 'p2', name: 'Panadol', category: 'Medicines', price: 200, cost_price: 100, stock: 40 }
const PURCHASE = { id: 'pur1', supplier_name: 'MedSupply Ltd', supply_date: '2026-10-30', due_date: '', amount_paid: 5000, total_cost: 13000, balance: 8000, notes: 'INV-9', edit_count: 1, created_at: '2026-10-30T10:00:00' }
const LINES = [
  { id: 'l1', product_id: 'p1', name: 'Amoxil 500mg', qty: 2000, cost: 9, unit: { id: 'k', label: 'Carton', qty: 2, factor: 1000, cost: 9000, base: 'Tablet', pack: '1000 Tablets per Carton', base_qty: 2000, line_total: 18000 }, sell: null, batch: null, expiry: null, barcode: '6001', cat: 'Medicines', received: 2000, product_stock: 500, min_qty: 1500, locked: false },
  { id: 'l2', product_id: 'p2', name: 'Panadol', qty: 50, cost: 100, sell: null, batch: null, expiry: null, barcode: null, cat: 'Medicines', received: 50, product_stock: 60, min_qty: 1, locked: false },
]

let host, root, qc, toast, onClose, onSaved, setProducts
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))
const field = (line, name) => document.querySelectorAll(`[id^="epi-"][id$="-${name}"]`)[line]
async function type(el, value) {
  await act(async () => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function mount({ products = [AMOXIL, PANADOL], canReprice = false } = {}) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(
    <QueryClientProvider client={qc}>
      <EditPurchaseModal brand={{ id: 'B1' }} purchase={PURCHASE} inventory={products} inventoryStatus='ready' setProducts={setProducts}
        staffName='Ada' showToast={toast} onClose={onClose} onSaved={onSaved} canReprice={canReprice} />
    </QueryClientProvider>))
  await flush(); await flush()
}

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  toast = vi.fn(); onClose = vi.fn(); onSaved = vi.fn(); setProducts = vi.fn()
  repo.getById.mockReset().mockResolvedValue(PURCHASE)
  repo.getForEdit.mockReset().mockResolvedValue({ purchase_id: 'pur1', items: LINES, itemised: true, can_edit: true })
  repo.edit.mockReset()
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

const save = async () => { await type(document.querySelector('textarea[id*="reason"]') || [...document.querySelectorAll('textarea')].at(-1), 'Wrong count'); await act(async () => button('Save changes').click()); await flush() }
const unitOf = () => field(0, 'unit')
const pick = (v) => act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(unitOf(), v); unitOf().dispatchEvent(new Event('change', { bubbles: true })) })

describe('a purchase in cartons', () => {
  it('opens as it was bought and saves the stock units and the carton cost', async () => {
    repo.edit.mockResolvedValue({ stock_changes: [] })
    await mount()
    expect([field(0, 'qty').value, field(0, 'cost').value, unitOf().value]).toEqual(['2', '9000', 'k'])
    expect([...unitOf().options].map((o) => o.textContent)).toEqual(['Carton', 'Tablet'])
    await type(field(0, 'qty'), '3')
    expect(document.body.textContent).toContain('3,000 Tablets')
    await save()
    const sent = repo.edit.mock.calls[0].find((a) => a?.items) || repo.edit.mock.calls[0][0]
    expect(sent.items[0]).toMatchObject({ qty: 3000, cost: 9, unit: { id: 'k', qty: 3, cost: 9000 } })
    expect('unit' in sent.items[1]).toBe(false)
  })
  it('counts what is already sold in stock units', async () => {
    await mount()
    await type(field(0, 'qty'), '1'); await save()
    expect(repo.edit).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Lowest is 1500 Tablet')
  })
  it('changing the unit asks for its cost instead of working one out', async () => {
    repo.edit.mockResolvedValue({ stock_changes: [] })
    await mount()
    await pick('t')
    expect(field(0, 'cost').value).toBe('800')   // the product's own cost per tablet
    await type(field(0, 'qty'), '2000'); await pick('k')
    expect(field(0, 'cost').value).toBe('')
  })
})
