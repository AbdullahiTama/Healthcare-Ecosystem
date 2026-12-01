// The Purchases list pages at the rows per page chosen (owner review 2026-12-01, item 2): 25, 50, 100, 200, a custom
// number or All, read from the server page by page (get_purchases_page), with the range counted by get_purchase_totals.
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const repo = vi.hoisted(() => ({
  getPage: vi.fn(), getTotals: vi.fn(),
  getSummary: vi.fn(async () => ({ purchase_count: 2, line_count: 3, units: 10, total_spent: 8000, amount_paid: 1000, balance: 7000, supplier_count: 1, product_count: 2 })),
  getSupplierStats: vi.fn(async () => [{ supplier_key: 'emzor', supplier_name: 'Emzor', purchase_count: 1, total_spent: 8000 }]), getSupplierBalances: vi.fn(async () => []), getSuppliers: vi.fn(async () => ({ available: true, rows: [{ supplier_name: 'Emzor' }] })),
  saveSupplierPhone: vi.fn(), getProductStats: vi.fn(async () => []), getHistory: vi.fn(async () => []), getAllPages: vi.fn(async () => []),
}))
vi.mock('../repositories', () => ({ purchaseRepository: repo }))
vi.mock('../../inventory/repositories', () => ({ productRepository: {} }))
vi.mock('../../debts/repositories', () => ({ debtRepository: {} }))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../../lib/utils', async (orig) => ({ ...(await orig()), todayDate: () => '2026-11-19' }))

import Purchases from '../Purchases'

const LIST = Array.from({ length: 130 }, (_, i) => ({ id: 'p' + i, supplier_name: 'Supplier ' + String(i).padStart(3, '0'), product_name: 'Item', quantity: 1, total_cost: 100, amount_paid: 100, balance: 0, supply_date: '2026-11-03', status: 'paid' }))

let host, root, qc
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await flush() }
const text = () => host.textContent
const card = (label) => [...host.querySelectorAll('div')].find((d) => d.textContent.startsWith(label) && d.textContent.length < label.length + 60)
async function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Purchases brand={{ id: 'B1' }} role='Owner' perms={{}} products={[]} setProducts={vi.fn()} catalog={{ status: 'ready', reload: vi.fn() }} staffName='Ada' /></QueryClientProvider>) })
  await settle()
}
async function choose(select, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}
const sizeSelect = () => host.querySelector('nav[aria-label="Pagination"] select')
const rows = () => host.querySelectorAll('tbody tr').length
const clickNext = async () => { await act(async () => { host.querySelector('button[aria-label="Next page"]').click() }); await settle() }
const supplierSelect = () => [...host.querySelectorAll('label')].find((l) => l.textContent.startsWith('Supplier'))?.querySelector('select')

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  repo.getPage.mockImplementation(async (_b, { offset, limit }) => LIST.slice(offset, offset + limit))
  repo.getTotals.mockResolvedValue([{ purchase_count: LIST.length, total_amount: 0, total_paid: 0, total_owed: 0 }])
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Purchases list pages', () => {
  it('opens on 50 rows with the range out of every purchase in the list', async () => {
    await mount()
    expect(rows()).toBe(50)
    expect(text()).toContain('1 to 50 of 130')
    expect(repo.getPage).toHaveBeenLastCalledWith('B1', expect.objectContaining({ offset: 0, limit: 50 }))
  })

  it('Next reads the next page from the server', async () => {
    await mount()
    await clickNext()
    expect(repo.getPage).toHaveBeenLastCalledWith('B1', expect.objectContaining({ offset: 50, limit: 50 }))
    expect(text()).toContain('51 to 100 of 130')
    expect(text()).toContain('Supplier 050')
    expect(text()).not.toContain('Supplier 049')
  })

  it('25 per page, then 100, keeps the first row in view', async () => {
    await mount()
    await choose(sizeSelect(), '25')
    expect(rows()).toBe(25)
    await clickNext(); await clickNext()
    expect(text()).toContain('51 to 75 of 130')
    await choose(sizeSelect(), '100')
    expect(text()).toContain('1 to 100 of 130')
    expect(rows()).toBe(100)
  })

  it('All shows every purchase with no Next', async () => {
    await mount()
    await choose(sizeSelect(), 'all')
    expect(rows()).toBe(130)
    expect(text()).toContain('All 130 shown')
    expect(host.querySelector('button[aria-label="Next page"]')).toBeNull()
  })

  it('a new filter goes back to the first page', async () => {
    await mount()
    await clickNext()
    await choose(supplierSelect(), 'emzor')
    expect(repo.getPage).toHaveBeenLastCalledWith('B1', expect.objectContaining({ supplierKey: 'emzor', offset: 0 }))
  })

  it('marks are cleared when the page changes, so nothing on another page is edited unseen', async () => {
    await mount()
    const box = host.querySelector('tbody input[type="checkbox"]')
    await act(async () => { box.click() })
    expect(text()).toMatch(/1 selected/)
    await clickNext()
    expect(text()).not.toMatch(/1 selected/)
  })
})
