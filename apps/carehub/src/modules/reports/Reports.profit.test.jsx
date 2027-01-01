// Financial Reports: Total Profit (owner review 2026-12-01, item 5). Total Sales and Total Profit are different
// figures; profit is (selling − cost) × quantity after discounts and refunds, for the period, from the cost when sold.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { todayDate } from '../../lib/utils'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ sales: [], expenses: [], purchases: [], recorded: { available: true, bySale: {} }, current: {}, costsFail: false }))
const now = new Date()
const today = now.toISOString().slice(0, 19)
vi.mock('../pos/repositories', () => ({
  saleRepository: { getSince: vi.fn(async () => h.sales), getOpen: vi.fn(async () => []), history: vi.fn(async () => []), correct: vi.fn(), remove: vi.fn() },
  paymentRepository: { getForSale: vi.fn(async () => []), refund: vi.fn(), recordCollection: vi.fn() },
  isMissingObject: () => false,
}))
vi.mock('./repositories', () => ({ profitRepository: {
  getSaleCosts: vi.fn(async () => { if (h.costsFail) throw new Error('offline'); return h.recorded }),
  getCurrentCosts: vi.fn(async () => h.current),
  getReturnLines: vi.fn(async () => ({ available: true, rows: h.returnLines || [] })),
} }))
vi.mock('../expenses/repositories', () => ({ expenseRepository: { getAll: vi.fn(async () => h.expenses), getInPeriod: vi.fn(async () => h.expenses), getUnpaid: vi.fn(async () => h.expenses) } }))
vi.mock('../purchases/repositories', () => ({ purchaseRepository: { getAll: vi.fn(async () => h.purchases) } }))
vi.mock('../adr/repositories', () => ({ adrReportRepository: { getReports: vi.fn(async () => []) } }))
// Personnel cost (carehub_20270421) not applied in these tests: the report reads as before (Reports.personnel.test.jsx).
vi.mock('../hr/repositories/payrollRepository', () => ({ payrollRepository: { personnelCosts: vi.fn(async () => ({ available: false, allowed: false })) } }))
vi.mock('../../hooks/queries', () => ({ useSettings: vi.fn(() => ({ data: {} })), useClients: vi.fn(() => ({ data: [] })) , useCreateClient: () => ({ mutateAsync: vi.fn() }) }))
vi.mock('../inventory/hooks/useProductCatalog', () => ({ useProductCatalog: vi.fn(() => ({ products: [] })) }))
vi.mock('../../hooks/usePlanGate', () => ({ usePlanGate: () => ({ allow: () => true }) }))

import Reports from './Reports.jsx'
import { profitRepository } from './repositories'

let host, root
const card = (title) => [...host.querySelectorAll('div')].find((d) => d.children.length >= 2 && d.children[0].textContent.trim() === title)
async function mount(role = 'Owner', perms = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Reports brand={{ id: 'biz-1', name: 'Pharm' }} role={role} perms={perms} embedded /></QueryClientProvider>) })
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
}
const sale = (o) => ({ business_id: 'biz-1', status: 'completed', is_on_hold: false, discount: 0, refunded_amount: 0, created_at: today, payment_method: 'Cash', ...o })

beforeEach(() => {
  vi.clearAllMocks()
  h.costsFail = false
  h.expenses = [{ id: 'e', category: 'Rent', amount: 300, amount_paid: 300, date: todayDate() }]
  h.purchases = [{ id: 'pu', total_cost: 50000, created_at: today, supply_date: todayDate() }]
  // The owner's example (₦1,800 sold, ₦1,350 cost) plus a discounted, part-refunded sale recorded by the database.
  h.sales = [
    sale({ id: 's1', total: 1800, items: JSON.stringify([{ id: 'p1', qty: 1, price: 1800, cost_price: 1350 }]) }),
    sale({ id: 's2', total: 1800, discount: 200, refunded_amount: 300, items: JSON.stringify([{ id: 'p2', qty: 2, price: 1000 }]) }),
  ]
  h.recorded = { available: true, bySale: { s2: { line_costs: { p2: 600 }, estimated_ids: [] } } }
  h.current = {}
  h.returnLines = []
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Financial Reports: Total Profit', () => {
  it('shows Total Sales and Total Profit as different figures', async () => {
    await mount()
    // Sales: 1,800 + (1,800 − 300 refunded) = 3,300. Profit: 450 + (1,500 − 1,200) = 750.
    expect(card('Total sales').textContent).toContain('₦3,300')
    expect(card('Total profit').textContent).toContain('₦750')
    expect(card('Total profit').textContent).toContain('Cost of sales ₦2,550')
  })

  it('net profit is total profit less expenses; stock purchased is not taken off', async () => {
    await mount()
    expect(card('Net profit').textContent).toContain('₦450')
    expect(card('Total expenses').textContent).toContain('Stock purchased: ₦50,000')
  })

  it('a saleable return takes its cost off the cost of sales; a damaged one stays a cost (CAREHUB_REFUND_ACCOUNTING.md)', async () => {
    h.sales.push(sale({ id: 's5', total: 2000, refunded_amount: 2000, items: JSON.stringify([{ id: 'p5', qty: 2, price: 1000, cost_price: 700 }]) }))
    h.returnLines = [
      { sale_id: 's5', product_id: 'p5', qty: 1, condition: 'saleable' },
      { sale_id: 's5', product_id: 'p5', qty: 1, condition: 'damaged' },
    ]
    await mount()
    // Only refunded sales are asked about.
    expect(profitRepository.getReturnLines).toHaveBeenCalledWith('biz-1', ['s2', 's5'])
    // s5: sales 0, cost 700 (the damaged unit) → profit 750 − 700 = 50
    expect(card('Total profit').textContent).toContain('₦50')
    expect(card('Total profit').textContent).toContain('Returned to stock: ₦700 taken off the cost of sales.')
    expect(card('Total profit').textContent).toContain('Written off (damaged or expired returns): ₦700 kept as a cost.')
  })

  it('reads the costs for the period from the database record', async () => {
    await mount()
    expect(profitRepository.getSaleCosts).toHaveBeenCalledWith('biz-1', expect.any(String), expect.any(String))
  })

  it('says what is left out: sales without a cost price are not profit', async () => {
    h.sales.push(sale({ id: 's3', total: 1000, items: JSON.stringify([{ id: 'p3', qty: 1, price: 1000 }]) }))
    await mount()
    expect(card('Total profit').textContent).toContain('₦750')
    expect(card('Total profit').textContent).toContain('₦1,000 of sales (1 item) have no cost price and are not in this figure.')
  })

  it("says when today's cost was used because none was recorded at the sale", async () => {
    h.sales.push(sale({ id: 's4', total: 1000, items: JSON.stringify([{ id: 'p4', qty: 1, price: 1000 }]) }))
    h.current = { p4: 400 }
    await mount()
    expect(card('Total profit').textContent).toContain('₦1,350')
    expect(card('Total profit').textContent).toContain("1 item uses today's cost price")
  })

  it('staff who may not see cost prices see Total Sales but no profit, and nothing is read', async () => {
    await mount('Cashier', { canViewReports: true })
    expect(card('Total sales').textContent).toContain('₦3,300')
    expect(card('Total profit').textContent).toContain('Shown to the Owner and roles allowed to see cost prices.')
    expect(card('Net profit')).toBeUndefined()
    expect(profitRepository.getSaleCosts).not.toHaveBeenCalled()
  })

  it('a role allowed to see cost prices sees profit', async () => {
    await mount('Manager', { canViewReports: true, canViewCostPrice: true })
    expect(card('Total profit').textContent).toContain('₦750')
  })

  it('a failed cost read says so with a retry, and never shows a profit', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.costsFail = true
    await mount()
    expect(card('Total profit').textContent).toContain('Profit could not be worked out.')
    expect(card('Net profit').textContent).not.toMatch(/₦/)
    err.mockRestore()
  })
})
