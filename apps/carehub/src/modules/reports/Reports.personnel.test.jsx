// Personnel cost in Financial Reports (carehub_20270421): salaries, allowances and bonuses come from Payroll as one
// total, counted once beside the operating expenses, and only for people the database gives the figure to. Everyone
// else sees operating expenses and a net profit labelled "before personnel costs", so nothing lets them work out pay.
// The database rule itself is tested in apps/carefind/src/test/carehub-platform/personnelPayments.db.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { currentMonth } from '../../lib/utils'
import { personnelState, reportExpenses, legacyPersonnelExpenses } from './personnelCosts'
import { periodDates } from './periodFilter'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ym = currentMonth() // the month in Lagos, as the page counts it: not this computer's
const h = vi.hoisted(() => ({ expenses: [], personnel: null }))

vi.mock('../pos/repositories', () => ({
  saleRepository: { getSince: vi.fn(async () => []), getOpen: vi.fn(async () => []), history: vi.fn(async () => []), correct: vi.fn(), remove: vi.fn() },
  paymentRepository: { getForSale: vi.fn(async () => []), refund: vi.fn(), recordCollection: vi.fn() },
  isMissingObject: () => false,
}))
vi.mock('../expenses/repositories', () => ({ expenseRepository: { getAll: vi.fn(async () => h.expenses), getInPeriod: vi.fn(async () => h.expenses), getUnpaid: vi.fn(async () => h.expenses) } }))
vi.mock('../purchases/repositories', () => ({ purchaseRepository: { getAll: vi.fn(async () => []) } }))
vi.mock('./repositories', () => ({ profitRepository: { getSaleCosts: vi.fn(async () => ({ available: true, bySale: {} })), getCurrentCosts: vi.fn(async () => ({})) } }))
vi.mock('../adr/repositories', () => ({ adrReportRepository: { getReports: vi.fn(async () => []) } }))
vi.mock('../hr/repositories/payrollRepository', () => ({ payrollRepository: { personnelCosts: vi.fn(async () => h.personnel()) } }))
vi.mock('../../hooks/queries', () => ({ useSettings: vi.fn(() => ({ data: {} })), useClients: vi.fn(() => ({ data: [] })), useCreateClient: () => ({ mutateAsync: vi.fn() }) }))
vi.mock('../inventory/hooks/useProductCatalog', () => ({ useProductCatalog: vi.fn(() => ({ products: [] })) }))
vi.mock('../../hooks/usePlanGate', () => ({ usePlanGate: () => ({ allow: () => true }) }))

import Reports from './Reports.jsx'
import { payrollRepository } from '../hr/repositories/payrollRepository'

let host, root
const card = (title) => [...host.querySelectorAll('div')].find((d) => d.children.length === 3 && d.children[0].textContent.trim() === title)
async function mount({ role = 'Owner', perms = {} } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Reports brand={{ id: 'biz-1', name: 'Pharm' }} role={role} perms={perms} embedded /></QueryClientProvider>) })
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
}
async function exported(opts) {
  const written = []
  const RealBlob = globalThis.Blob
  globalThis.Blob = class { constructor(parts) { written.push(parts.join('')) } }
  const createObjectURL = URL.createObjectURL
  URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => {}
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    await mount(opts)
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Export to Excel / CSV')).click() })
    return written[0]
  } finally {
    globalThis.Blob = RealBlob; URL.createObjectURL = createObjectURL; clickSpy.mockRestore()
  }
}

const allowed = { available: true, allowed: true, paid: 150000, count: 3, pending: 20000 }
beforeEach(() => {
  payrollRepository.personnelCosts.mockClear()
  h.personnel = () => allowed
  h.expenses = [
    { id: 'p', category: 'Rent', description: 'Shop rent', amount: 50000, amount_paid: 50000, date: ym + '-01', staff_name: 'Ada' },
    { id: 'u', category: 'Utilities', description: 'Water', amount: 23000, amount_paid: 23000, date: ym + '-02', staff_name: 'Ada' },
  ]
})
afterEach(async () => { if (root) { await act(async () => root.unmount()); host.remove(); root = null } })

describe('personnel cost helpers', () => {
  it('reads each state of the query', () => {
    expect(personnelState({ isError: true })).toEqual({ state: 'error' })
    expect(personnelState({})).toEqual({ state: 'loading' })
    expect(personnelState({ data: { available: false } })).toEqual({ state: 'off' })
    expect(personnelState({ data: { available: true, allowed: false } })).toEqual({ state: 'hidden' })
    expect(personnelState({ data: allowed })).toEqual({ state: 'shown', paid: 150000, count: 3, pending: 20000 })
  })

  it('adds personnel to the expenses only when it is shown, and says when it is left out', () => {
    expect(reportExpenses(73000, { state: 'shown', paid: 150000.5 })).toMatchObject({ total: 223000.5, personnel: 150000.5, included: true, excluded: false })
    for (const state of ['hidden', 'error', 'loading']) expect(reportExpenses(73000, { state })).toMatchObject({ total: 73000, personnel: 0, included: false, excluded: true })
    expect(reportExpenses(73000, { state: 'off' })).toMatchObject({ total: 73000, included: false, excluded: false })
  })

  it('finds expenses still recorded under a pay category', () => {
    expect(legacyPersonnelExpenses([{ category: 'Salary', amount: 100.1 }, { category: ' wages ', amount: 0.2 }, { category: 'Rent', amount: 9 }])).toEqual({ count: 2, total: 100.3 })
  })
})

describe('Financial Reports: personnel expenses', () => {
  it('shows the owner one personnel total, counted once in total expenses and net profit', async () => {
    await mount()
    const dates = periodDates({ period: 'month', month: ym })
    expect(payrollRepository.personnelCosts).toHaveBeenCalledWith('biz-1', { from: dates.from, before: dates.to })
    expect(card('Total expenses').textContent).toContain('₦223,000')
    expect(card('Total expenses').textContent).toContain('Operating ₦73,000 + personnel ₦150,000')
    expect(card('Personnel expenses').textContent).toContain('₦150,000')
    expect(card('Personnel expenses').textContent).toContain('3 payments, by date paid')
    expect(card('Personnel expenses').textContent).toContain('₦20,000 pending, not counted')
    expect(card('Net profit').textContent).toContain('223,000')
    expect(card('Net profit').textContent).toContain('operating and personnel')
  })

  it('gives a member without the figure operating expenses only, says so, and never shows a personnel amount', async () => {
    h.personnel = () => ({ available: true, allowed: false })
    await mount({ role: 'Manager', perms: { canViewCostPrice: true } })
    expect(card('Personnel expenses')).toBeUndefined()
    expect(card('Total expenses').textContent).toContain('₦73,000')
    expect(card('Total expenses').textContent).toContain('Operating expenses only: personnel costs are shown to the owner and payroll')
    expect(card('Net profit')).toBeUndefined()
    expect(card('Net profit before personnel costs').textContent).toMatch(/total profit − operating expenses/i)
    expect(host.textContent).not.toContain('150,000')
  })

  it('does not count personnel it could not load, says so and can try again', async () => {
    let calls = 0
    h.personnel = () => { calls += 1; if (calls === 1) throw new Error('Supabase error (500): boom'); return allowed }
    await mount()
    expect(card('Total expenses').textContent).toContain('₦73,000')
    expect(card('Total expenses').textContent).toContain('Personnel costs could not be loaded and are not included')
    expect(card('Net profit before personnel costs')).toBeTruthy()
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'try again').click() })
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(card('Total expenses').textContent).toContain('₦223,000')
  })

  it('reads as before while the database update is not applied', async () => {
    h.personnel = () => ({ available: false, allowed: false })
    await mount()
    expect(card('Total expenses').textContent).not.toMatch(/personnel/i)
    expect(card('Net profit').textContent).toMatch(/total profit − expenses$/i)
    expect(card('Personnel expenses')).toBeUndefined()
  })

  it('warns that pay recorded as an expense may now be counted twice', async () => {
    h.expenses.push({ id: 's', category: 'Salary', description: 'Ngozi, November', amount: 40000, amount_paid: 40000, date: ym + '-03', staff_name: 'Ada' })
    await mount()
    const note = host.querySelector('[role="status"]')
    expect(note.textContent).toContain('1 expense recorded under a pay category in Expenses (₦40,000)')
    expect(note.textContent).toContain('counted twice')
  })

  it('does not raise the warning for someone who cannot see personnel cost', async () => {
    h.personnel = () => ({ available: true, allowed: false })
    h.expenses.push({ id: 's', category: 'Salary', description: 'Old', amount: 40000, amount_paid: 40000, date: ym + '-03', staff_name: 'Ada' })
    await mount({ role: 'Manager', perms: { canViewCostPrice: true } })
    expect(host.textContent).not.toContain('counted twice')
  })

  it('exports operating, personnel and total expenses for the owner', async () => {
    const csv = await exported({ perms: { canExportReports: true } })
    expect(csv).toContain('"Operating Expenses","73000"')
    expect(csv).toContain('"Personnel Expenses (salaries, allowances and bonuses paid)","150000"')
    expect(csv).toContain('"Total Expenses (operating + personnel)","223000"')
    expect(csv).toContain('"Net Profit (Total Profit - Expenses)","-223000"')
  })

  it('exports no personnel figure to anyone else, and labels what is left out', async () => {
    h.personnel = () => ({ available: true, allowed: false })
    const csv = await exported({ role: 'Manager', perms: { canExportReports: true, canViewCostPrice: true } })
    expect(csv).not.toContain('Personnel Expenses')
    expect(csv).not.toContain('150000')
    expect(csv).toContain('"Total Expenses (operating only; personnel costs not included)","73000"')
    expect(csv).toContain('"Net Profit before personnel costs (Total Profit - Operating Expenses)","-73000"')
  })
})
