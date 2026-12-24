// Financial Reports date selection (CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md): a day, month, year or custom range;
// every dataset is read for the same [start, end) window of Lagos business days; an invalid choice reads nothing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ sales: [], expenses: [] }))
vi.mock('../pos/repositories', () => ({
  saleRepository: { getSince: vi.fn(async () => h.sales), getOpen: vi.fn(async () => []), history: vi.fn(async () => []), correct: vi.fn(), remove: vi.fn() },
  paymentRepository: { getForSale: vi.fn(async () => []), refund: vi.fn(), recordCollection: vi.fn() },
  isMissingObject: () => false,
}))
vi.mock('./repositories', () => ({ profitRepository: {
  getSaleCosts: vi.fn(async () => ({ available: true, bySale: {} })),
  getCurrentCosts: vi.fn(async () => ({})),
  getReturnLines: vi.fn(async () => ({ available: true, rows: [] })),
} }))
vi.mock('../expenses/repositories', () => ({ expenseRepository: {
  getAll: vi.fn(async () => h.expenses), getInPeriod: vi.fn(async () => h.expenses), getUnpaid: vi.fn(async () => []),
} }))
vi.mock('../purchases/repositories', () => ({ purchaseRepository: { getAll: vi.fn(async () => []) } }))
vi.mock('../adr/repositories', () => ({ adrReportRepository: { getReports: vi.fn(async () => []) } }))
// Personnel cost (carehub_20270421) not applied in these tests: the report reads as before (Reports.personnel.test.jsx).
vi.mock('../hr/repositories/payrollRepository', () => ({ payrollRepository: { personnelCosts: vi.fn(async () => ({ available: false, allowed: false })) } }))
vi.mock('../../hooks/queries', () => ({ useSettings: vi.fn(() => ({ data: {} })), useClients: vi.fn(() => ({ data: [] })) , useCreateClient: () => ({ mutateAsync: vi.fn() }) }))
vi.mock('../inventory/hooks/useProductCatalog', () => ({ useProductCatalog: vi.fn(() => ({ products: [] })) }))
vi.mock('../../hooks/usePlanGate', () => ({ usePlanGate: () => ({ allow: () => true }) }))

import Reports from './Reports.jsx'
import { saleRepository } from '../pos/repositories'
import { expenseRepository } from '../expenses/repositories'
import { purchaseRepository } from '../purchases/repositories'
import { adrReportRepository } from '../adr/repositories'

let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)) }) }
async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Reports brand={{ id: 'biz-1', name: 'Pharm' }} role='Owner' perms={{}} embedded /></QueryClientProvider>) })
  await settle()
}
const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name)
const click = async (el) => { await act(async () => { el.click() }); await settle() }
// A controlled input changed the way a person does it.
async function type(input, value) {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  await act(async () => { set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await settle()
}
const field = (label) => host.querySelector(`input[aria-label="${label}"]`) || [...host.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(label))?.querySelector('input')

beforeEach(() => { vi.clearAllMocks(); h.sales = []; h.expenses = [] })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Financial Reports: choosing the period', () => {
  it('a chosen day reads every dataset for that Lagos day, and says which day is shown', async () => {
    await mount()
    await click(button('Day'))
    await type(field('Day'), '2026-03-04')
    expect(host.textContent).toContain('Showing 4 March 2026')
    const window = ['2026-03-03T23:00:00.000Z', '2026-03-04T23:00:00.000Z']
    expect(saleRepository.getSince).toHaveBeenLastCalledWith('biz-1', window[0], { to: window[1] })
    expect(purchaseRepository.getAll).toHaveBeenLastCalledWith('biz-1', { from: window[0], to: window[1] })
    expect(adrReportRepository.getReports).toHaveBeenLastCalledWith('biz-1', { from: window[0], to: window[1] })
    expect(expenseRepository.getInPeriod).toHaveBeenLastCalledWith('biz-1', { fromDate: '2026-03-04', toDate: '2026-03-05' })
  })

  it('a chosen year', async () => {
    await mount()
    await click(button('Year'))
    await type(field('Year'), '2025')
    expect(host.textContent).toContain('Showing 2025')
    expect(saleRepository.getSince).toHaveBeenLastCalledWith('biz-1', '2024-12-31T23:00:00.000Z', { to: '2025-12-31T23:00:00.000Z' })
  })

  it('a custom range includes both dates', async () => {
    await mount()
    await click(button('Custom range'))
    await type(field('From'), '2026-01-10')
    await type(field('To'), '2026-01-12')
    expect(host.textContent).toContain('Showing 10 January 2026 to 12 January 2026')
    expect(saleRepository.getSince).toHaveBeenLastCalledWith('biz-1', '2026-01-09T23:00:00.000Z', { to: '2026-01-12T23:00:00.000Z' })
  })

  it('a reversed range says what to fix and reads nothing (never shown as all time)', async () => {
    await mount()
    await click(button('Custom range'))
    await type(field('From'), '2026-01-12')
    const calls = saleRepository.getSince.mock.calls.length
    await type(field('To'), '2026-01-10')
    expect(host.querySelector('[role="alert"]').textContent).toBe('The start date must be on or before the end date.')
    expect(host.textContent).toContain('Choose a valid period to see the report.')
    expect(saleRepository.getSince.mock.calls.length).toBe(calls)
    expect(saleRepository.getSince).not.toHaveBeenCalledWith('biz-1', null, expect.anything())
  })

  it('a cleared month is refused, not read as every sale ever', async () => {
    await mount()
    await type(field('Month'), '')
    expect(host.querySelector('[role="alert"]').textContent).toBe('Choose a month.')
    expect(saleRepository.getSince).not.toHaveBeenCalledWith('biz-1', null, expect.anything())
  })

  it('the period buttons are a labelled group with pressed state', async () => {
    await mount()
    const group = host.querySelector('[role="group"][aria-label="Report period"]')
    expect(group).not.toBeNull()
    expect(button('Month').getAttribute('aria-pressed')).toBe('true')
    await click(button('Day'))
    expect(button('Day').getAttribute('aria-pressed')).toBe('true')
    expect(button('Month').getAttribute('aria-pressed')).toBe('false')
  })
})

describe('Financial Reports: sales over the period', () => {
  const sale = (id, at, total, extra = {}) => ({ id, txn_no: id, created_at: at, total, amount_paid: total, status: 'completed', payment_method: 'Cash', items: [], ...extra })

  it('a custom range shows every day of it, a day with no sale as zero, and revenue after refunds', async () => {
    h.sales = [
      sale('T1', '2026-01-10T09:00:00Z', 1000),
      sale('T2', '2026-01-12T09:00:00Z', 3000, { refunded_amount: 500, payment_method: 'Transfer' }),
    ]
    await mount()
    await click(button('Custom range'))
    await type(field('From'), '2026-01-10')
    await type(field('To'), '2026-01-12')
    const chart = host.querySelector('[aria-roledescription="chart"]')
    expect(chart.getAttribute('aria-label')).toContain('Daily sales')
    const rows = [...host.querySelectorAll('figure table tbody tr')].map((r) => r.textContent)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('₦1,000')
    expect(rows[1]).toContain('₦0')
    expect(rows[2]).toContain('₦2,500')
    // Payment methods as a labelled list with each share in words.
    const methods = host.querySelector('[aria-label="Revenue by payment method"]')
    expect(methods.textContent).toContain('Transfer')
    expect(methods.textContent).toContain('71% of revenue')
  })

  it('a whole year is shown by month', async () => {
    h.sales = [sale('T1', '2025-02-10T09:00:00Z', 1000), sale('T2', '2025-02-11T09:00:00Z', 500), sale('T3', '2025-07-01T09:00:00Z', 200)]
    await mount()
    await click(button('Year'))
    await type(field('Year'), '2025')
    expect(host.querySelector('[aria-roledescription="chart"]')).toBeNull()
    const months = host.querySelector('[aria-label="Sales by month"]')
    expect(months.textContent).toContain('February 2025')
    expect(months.textContent).toContain('₦1,500')
    expect(months.textContent).toContain('July 2025')
  })
})
