// "Take payment" from the laboratory (carehub_20270436): the till opens with that client, offers their unpaid tests, and
// sells each once, at its price, with the charge the database links to the sale. The rest of the till is unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  clients: [],
  recent: [],
  createClient: vi.fn(),
  saleCreate: vi.fn(),
  recordUnderpayment: vi.fn(),
}))

vi.mock('../../hooks/queries', () => ({
  useTodaySales: vi.fn(() => ({ data: [], isLoading: false })),
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })),
  useRecentSales: vi.fn(() => ({ data: h.recent, isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: h.clients, isLoading: false, isError: false, refetch: vi.fn() })),
  useCreateClient: vi.fn(() => ({ mutateAsync: h.createClient })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => {
  const real = await orig()
  return { ...real, saleRepository: { ...real.saleRepository, create: h.saleCreate, update: vi.fn() },
    paymentRepository: { ...real.paymentRepository, getForSale: vi.fn(async () => [{ id: 'p1', kind: 'sale', method: 'Transfer', amount: 2400, received_at: '2026-10-27T09:30:00Z', staff_name: 'Bisi' }]) } }
})
vi.mock('../debts/repositories', () => ({ debtRepository: { recordUnderpayment: h.recordUnderpayment } }))
const rec = vi.hoisted(() => ({ ids: vi.fn(async () => []) }))
vi.mock('../consultation/repositories', () => ({ consultationRepository: { getRecommendedProductIds: rec.ids } }))

vi.mock('../diagnostics/repository', () => ({ diagnosticsRepository: { billing: vi.fn(async () => [{ id: 'ch1', client_id: 'c2', description: 'Full Blood Count (FBC)', price: 2500 }]) } }))

import POS from './POS.jsx'

// The sale in progress is kept in localStorage (posDraft.js); each test starts with an empty till.
beforeEach(() => { localStorage.clear() })

const BRAND = { id: 'biz-1', name: 'Ore Lab', business_type: 'laboratory' }
const PRODUCTS = [{ id: 'p1', name: 'Amoxicillin 500mg', category: 'Prescription Drugs', price: 1200, stock: 20 }]

let host, root
const buttons = () => [...host.querySelectorAll('button')]
const button = (text) => buttons().find((b) => b.textContent.trim() === text)
const chargeButton = () => host.querySelector('button.pos-charge')
function type(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
async function click(el) { await act(async () => { el.click() }) }

beforeEach(async () => {
  h.clients = [
    { id: 'c1', full_name: 'Mama Ngozi', phone: '0803 111 2222' },
    { id: 'c2', full_name: 'Ada Obi', phone: '0802 000 0001' },
    { id: 'c3', full_name: 'Ada Obi', phone: '0809 000 0002' },
  ]
  h.createClient.mockReset()
  h.saleCreate.mockReset().mockResolvedValue({ queued: false })
  h.recordUnderpayment.mockReset().mockResolvedValue({})
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[{ pathname: '/dashboard/pos', state: { customer: { id: 'c2', full_name: 'Ada Obi' } } }]}><POS brand={BRAND} products={PRODUCTS} setProducts={vi.fn()} role='Owner' perms={{ canEditPrice: true }} /></MemoryRouter>)
  })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('paying for tests at the POS', () => {
  it('opens for the client, adds the test once and records the charge with the sale', async () => {
    const notice = host.querySelector('[data-testid="pos-unpaid-tests"]')
    expect(notice.textContent).toContain('Full Blood Count (FBC) is not paid: ₦2,500.')
    await click(notice.querySelector('button'))
    expect(host.querySelector('[data-testid="pos-unpaid-tests"]')).toBeNull()
    const qty = [...host.querySelectorAll('input')].find((i) => /quantity/i.test(i.getAttribute('aria-label') || '') && i.value === '1')
    if (qty) { await act(async () => type(qty, '3')); expect(host.textContent).toContain('charged once') }
    await click(buttons().find((b) => b.className.includes('pos-pay-chip') && b.textContent.includes('Cash')))
    await click(chargeButton())
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(h.saleCreate).toHaveBeenCalledTimes(1)
    const sale = h.saleCreate.mock.calls[0].find((a) => a && a.items) || h.saleCreate.mock.calls[0][0]
    expect(sale).toMatchObject({ total: 2500, client_id: 'c2' })
    const items = JSON.parse(sale.items)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ charge_id: 'ch1', qty: 1, price: 2500 })
  })
})
