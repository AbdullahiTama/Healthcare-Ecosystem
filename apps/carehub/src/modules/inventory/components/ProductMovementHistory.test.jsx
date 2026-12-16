// Product Movement History (CAREHUB_PRODUCT_MOVEMENT_HISTORY.md): the ledger, its summary, filters, paging, and the
// sales figures by permission.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ ledger: null, summary: null, sales: [], fail: false }))
vi.mock('../repositories', () => ({ productRepository: {
  getMovements: vi.fn(async (_b, _p, { offset = 0 } = {}) => { if (h.fail) throw new Error('offline'); return { ...h.ledger, offset } }),
  getMovementSummary: vi.fn(async () => h.summary),
} }))
vi.mock('../../pos/repositories', () => ({ saleRepository: { getSince: vi.fn(async () => h.sales) } }))
vi.mock('../../reports/repositories', () => ({ profitRepository: {
  getSaleCosts: vi.fn(async () => ({ available: true, bySale: {} })),
  getCurrentCosts: vi.fn(async () => ({})),
  getReturnLines: vi.fn(async () => ({ available: true, rows: [] })),
} }))

import ProductMovementHistory from './ProductMovementHistory'
import { productRepository } from '../repositories'
import { saleRepository } from '../../pos/repositories'
import { profitRepository } from '../../reports/repositories'

const row = (o) => ({ id: o.id, created_at: '2026-03-04T09:00:00', type: 'sale', qty_in: 0, qty_out: 1, balance_after: 9, reference: 'Sale TXN-1', staff: 'Rep One', branch: 'Main', notes: null, unit_cost: null, ...o })
let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)) }) }
async function mount({ role = 'Owner', perms = {} } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><ProductMovementHistory brand={{ id: 'biz' }} product={{ id: 'p1', name: 'Amoxil 500mg' }} role={role} perms={perms} onClose={() => {}} /></QueryClientProvider>) })
  await settle()
}
const doc = () => document.body
const button = (name) => [...doc().querySelectorAll('button')].find((b) => b.textContent.trim() === name)
async function pick(select, value) {
  const set = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
  await act(async () => { set.call(select, value); select.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}
async function type(input, value) {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  await act(async () => { set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await settle()
}
const selectLabelled = (label) => [...doc().querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(label)).querySelector('select')

beforeEach(() => {
  vi.clearAllMocks()
  h.fail = false
  h.ledger = { available: true, rows: [row({ id: 'm2' }), row({ id: 'm1', type: 'purchase_receipt', qty_in: 10, qty_out: 0, balance_after: 10, reference: 'Purchase · Emzor', unit_cost: 350 })], total: 2, limit: 50, costVisible: true }
  h.summary = { current_stock: 9, opening_stock: null, closing_stock: 9, received: 10, sold: 1, returned: 0, adjustments: 0, written_off: 0, returned_damaged: 0, returned_expired: 0, first_movement_at: '2026-03-01T00:00:00Z' }
  h.sales = []
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('Product Movement History', () => {
  it('shows the ledger rows with in, out, balance, reference, staff and branch, and the summary', async () => {
    await mount()
    const table = doc().querySelector('table[aria-label="Stock movements of Amoxil 500mg"]')
    expect(table).not.toBeNull()
    const text = table.textContent
    expect(text).toContain('Sale TXN-1')
    expect(text).toContain('Purchase · Emzor')
    expect(text).toContain('+10')
    expect(text).toContain('−1')
    expect(text).toContain('Rep One')
    expect(text).toContain('Main')
    expect(text).toContain('₦350')
    const summary = doc().querySelector('dl[aria-label="Stock summary for the period"]').textContent
    expect(summary).toContain('Current stock9')
    expect(summary).toContain('Opening stock—')   // unknown, not 0
  })

  it('no unit cost column when the database says costs are not visible', async () => {
    h.ledger.costVisible = false
    await mount({ role: 'Sales Rep', perms: {} })
    expect([...doc().querySelectorAll('th')].map((t) => t.textContent)).not.toContain('Unit cost')
  })

  it('filtering by type asks the database for those types, from the first page', async () => {
    await mount()
    await pick(selectLabelled('Show'), 'received')
    expect(productRepository.getMovements).toHaveBeenLastCalledWith('biz', 'p1', expect.objectContaining({ types: ['purchase_receipt', 'opening'], offset: 0 }))
  })

  it('pages through the ledger on the server', async () => {
    h.ledger.total = 120
    await mount()
    expect(doc().textContent).toContain('Showing 1–2 of 120')
    await act(async () => { button('Next').click() }); await settle()
    expect(productRepository.getMovements).toHaveBeenLastCalledWith('biz', 'p1', expect.objectContaining({ offset: 50, limit: 50 }))
  })

  it('a chosen month reads its Lagos window and works out the sales figures', async () => {
    h.sales = [{ id: 's1', status: 'completed', is_on_hold: false, total: 2000, discount: 0, refunded_amount: 0, items: JSON.stringify([{ id: 'p1', qty: 2, price: 1000, cost_price: 600 }]) }]
    await mount()
    await pick(selectLabelled('Period'), 'month')
    await type(doc().querySelector('input[aria-label="Month"]'), '2026-03')
    const window = { from: '2026-02-28T23:00:00.000Z', to: '2026-03-31T23:00:00.000Z' }
    expect(productRepository.getMovementSummary).toHaveBeenLastCalledWith('biz', 'p1', window)
    expect(saleRepository.getSince).toHaveBeenLastCalledWith('biz', window.from, { to: window.to })
    const figures = doc().querySelector('section[aria-label="Sales of this product in the period"]').textContent
    expect(figures).toContain('Units sold 2')
    expect(figures).toContain('Revenue ₦2,000')
    expect(figures).toContain('Cost of sales ₦1,200')
    expect(figures).toContain('Gross profit ₦800')
  })

  it('staff without reports see no sales figures and nothing is read for them', async () => {
    await mount({ role: 'Sales Rep', perms: {} })
    await pick(selectLabelled('Period'), 'month')
    expect(doc().querySelector('section[aria-label="Sales of this product in the period"]')).toBeNull()
    expect(saleRepository.getSince).not.toHaveBeenCalled()
  })

  it('reports without cost prices: revenue yes, cost and profit no, and no cost read', async () => {
    h.sales = [{ id: 's1', status: 'completed', is_on_hold: false, total: 1000, discount: 0, refunded_amount: 0, items: JSON.stringify([{ id: 'p1', qty: 1, price: 1000 }]) }]
    await mount({ role: 'Sales Rep', perms: { canViewReports: true } })
    await pick(selectLabelled('Period'), 'month')
    const figures = doc().querySelector('section[aria-label="Sales of this product in the period"]').textContent
    expect(figures).toContain('Revenue ₦1,000')
    expect(figures).not.toContain('Gross profit')
    expect(profitRepository.getSaleCosts).not.toHaveBeenCalled()
  })

  it('a reversed custom range says what to fix and reads nothing more', async () => {
    await mount()
    await pick(selectLabelled('Period'), 'custom')
    const [fromInput, toInput] = [...doc().querySelectorAll('label')].filter((l) => /^(From|To)/.test(l.textContent.trim())).map((l) => l.querySelector('input'))
    await type(fromInput, '2026-03-10')
    const calls = productRepository.getMovements.mock.calls.length
    await type(toInput, '2026-03-01')
    expect(doc().querySelector('[role="alert"]').textContent).toBe('The start date must be on or before the end date.')
    expect(productRepository.getMovements.mock.calls.length).toBe(calls)
  })

  it('empty, failed and not-yet-installed states', async () => {
    h.ledger = { available: true, rows: [], total: 0, limit: 50, costVisible: false }
    await mount()
    expect(doc().textContent).toContain('No stock movements in this period.')
    await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''

    h.fail = true
    await mount()
    expect(doc().textContent).toContain("We couldn't load this product's movement history.")
    await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''

    h.fail = false
    h.ledger = { available: false, rows: [], total: 0 }
    await mount()
    expect(doc().textContent).toContain('Movement history will be available once the latest CareHub update is installed.')
  })
})
