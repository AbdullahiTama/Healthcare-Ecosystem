import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// D1 home-route migration (spec-d1-business-dashboard-foundation): the four
// required states (loading / loaded / empty / aggregate error + Retry) on the
// shared primitives, plus the appointments permission gate.

vi.mock('../../../hooks/queries', () => ({
  useOpenSales: vi.fn(),
  useAppointments: vi.fn(),
  useSettings: vi.fn(() => ({ data: {} })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUnpaidExpenses: vi.fn(),
  useClients: vi.fn(() => ({ data: [] })),
}))
// "Sales today" reads the Sales & Accounts report data for Today.
vi.mock('../../pos/useSalesReportData', () => ({ useSalesReportData: vi.fn() }))
vi.mock('../OwnerActivity.jsx', () => ({
  default: function MockOwnerActivity({ onOpenSale }) { return <button data-testid="owner-activity" onClick={() => onOpenSale('TXN-77')}>owner activity</button> },
}))
vi.mock('../FieldTeamToday.jsx', () => ({
  default: function MockFieldTeamToday({ role, staffId }) { return <div data-testid="field-team-today" data-role={role} data-staff={staffId || ''} /> },
}))
vi.mock('../../pos/repositories', () => ({
  saleRepository: { getSince: vi.fn(async () => []), getById: vi.fn(async () => null) },
  paymentRepository: { getForSale: vi.fn(async () => []) },
}))
vi.mock('../../notifications/repositories', () => ({
  notificationRepository: { notify: vi.fn(async () => {}) },
}))

import DashboardHome from '../DashboardHome'
import { useOpenSales, useAppointments, useUnpaidExpenses } from '../../../hooks/queries'
import { useSalesReportData } from '../../pos/useSalesReportData'
import { periodRange, reportView } from '../../pos/salesReport'
import { fmt } from '../../../lib/utils'
import { businessDate } from '../../../lib/businessDay'
import { addDays } from '../../../lib/datePeriods'

const BRAND = { id: 'biz-1', name: 'Pharma Hub', city: 'Lagos' }
const futureDate = () => new Date(Date.now() + 86400000).toISOString().split('T')[0]

function query({ data = [], isLoading = false, isError = false, refetch = vi.fn() } = {}) {
  return { data, isLoading, isError, refetch }
}

// The shape useSalesReportData returns, from a list of sale rows (and ledger rows).
function reportData(sales, payments = []) {
  return { sales, payments, salesById: Object.fromEntries(sales.map((s) => [s.id, s])), shifts: [], ledgerAvailable: true, shiftsAvailable: true }
}

// Renders the current route so navigation assertions are observable without
// pulling in a router-mock: click a nav button, read the pathname it landed on.
function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="loc">{loc.pathname}</div>
}

async function mountHome({ today, trend, all, appts, bills, products = [], perms = {}, role = 'Owner', brand = BRAND, staffId = null } = {}) {
  const t = today ?? query()
  const todayValue = { ...t, data: Array.isArray(t.data) ? reportData(t.data) : t.data }
  if (trend) {
    // Today's read and the Sales performance read (complete past days) answer separately.
    const trendValue = { ...trend, data: Array.isArray(trend.data) ? reportData(trend.data, trend.payments) : trend.data }
    const todayStart = periodRange('today').start.getTime()
    useSalesReportData.mockImplementation((id, range) => (range && range.start.getTime() === todayStart ? todayValue : trendValue))
  } else {
    useSalesReportData.mockReturnValue(todayValue)
  }
  useOpenSales.mockReturnValue(all ?? query())
  useAppointments.mockReturnValue(appts ?? query())
  useUnpaidExpenses.mockReturnValue(bills ?? query())

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(
      <MemoryRouter>
        <DashboardHome brand={brand} products={products} role={role} perms={perms} staffId={staffId} />
        <LocationProbe />
      </MemoryRouter>
    )
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return {
    host,
    unmount: async () => {
      await act(async () => { root.unmount() })
      host.remove()
    },
  }
}

function click(el) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

describe('DashboardHome', () => {
  let m
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })
  afterEach(async () => { if (m) { await m.unmount(); m = null } })

  it('shows the loading state while any query is in flight', async () => {
    m = await mountHome({
      today: query({ isLoading: true }),
      all: query({ isLoading: true }),
      appts: query({ isLoading: true }),
    })
    expect(m.host.querySelector('[role="status"]')).toBeTruthy()
    expect(m.host.textContent).toContain('Loading dashboard...')
  })

  it('renders KPIs, worklist, sales and quick actions when loaded', async () => {
    m = await mountHome({
      today: query({ data: [{ id: 's1', total: 5000, client_name: 'Amaka', payment_method: 'Cash', created_at: '2026-09-29T10:20:00' }] }),
      all: query({ data: [
        { id: 'h1', is_on_hold: true },
        { id: 'c1', is_credit: true, balance: 1200, client_name: 'Tunde', txn_no: 'TXN1' },
      ] }),
      appts: query({ data: [{ id: 'a1', date: futureDate(), time: '10:00', status: 'scheduled', staff_name: 'Dr. Eze' }] }),
      products: [
        { id: 'p1', name: 'Paracetamol', stock: 0, category: 'Drugs', price: 5 },
        { id: 'p2', name: 'Ibuprofen', stock: 2, reorder_level: 5, category: 'Drugs', price: 10 },
      ],
    })

    const group = m.host.querySelector('[role="group"][aria-label="Key metrics"]')
    expect(group).toBeTruthy()
    expect(group.style.gridTemplateColumns).toContain('auto-fit')
    // Human decision B: the KPI row pins minColumn={160} (today's
    // minmax(160px,1fr) floor) so the wrap stays 4/4/3/2 at
    // 1280/1024/768/375 — the foundation default (168) would 1-up the phone.
    expect(group.style.gridTemplateColumns).toContain('160px')

    expect(m.host.textContent).toContain('Held sales')
    expect(m.host.textContent).toContain(fmt(5000))
    expect(m.host.textContent).toContain(fmt(1200))
    expect(m.host.textContent).toContain('Stock alerts')

    const headings = [...m.host.querySelectorAll('h2')].map((h) => h.textContent)
    expect(headings).toContain('Needs your attention')
    expect(headings).toContain('Recent sales')

    expect(m.host.textContent).toContain('Paracetamol is out of stock')
    expect(m.host.textContent).toContain('Restock')
    expect(m.host.textContent).toContain('Ibuprofen running low')
    expect(m.host.textContent).toContain('Reorder')
    expect(m.host.textContent).toContain('credit due from Tunde')
    expect(m.host.textContent).toContain('Follow up')
    expect(m.host.textContent).toContain('1 appointment coming up')
    expect(m.host.textContent).toContain('Review')

    expect(m.host.textContent).toContain('Amaka')
    expect(m.host.textContent).toContain('View all')

    const labels = [...m.host.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toContain('Add product')
    expect(labels).toContain('Add expense')
    expect(labels).toContain('Export report')

    expect(m.host.querySelector('[role="alert"]')).toBeNull()
    expect(useAppointments).toHaveBeenLastCalledWith(BRAND.id, true)

    // PageHeader adoption: branch title + date, offline/sync context pill,
    // and the one primary action that actually navigates to the POS.
    const header = m.host.querySelector('header')
    expect(header).toBeTruthy()
    expect(header.textContent).toContain('Lagos branch')
    expect(header.textContent).toContain('Online · synced')
    const newSale = [...m.host.querySelectorAll('button')].find((b) => b.textContent.includes('New sale'))
    expect(newSale).toBeTruthy()
    expect(m.host.querySelector('[data-testid="loc"]').textContent).toBe('/')
    await act(async () => { click(newSale) })
    expect(m.host.querySelector('[data-testid="loc"]').textContent).toBe('/dashboard/pos')

    // The header lives inside the shell's <main>, so it must not claim
    // role="banner" (banner is not a valid descendant of main).
    expect(header.getAttribute('role')).toBeNull()

    // Worklist row actions are hand-rolled nodes passed to ActivityList —
    // they must still be inert-safe buttons (D1 review B5).
    const restock = [...m.host.querySelectorAll('button')].find((b) => b.textContent === 'Restock')
    expect(restock.getAttribute('type')).toBe('button')
  })

  it('a recent sale opens in full: items, prices and payments', async () => {
    const sale = { id: 's1', txn_no: 'TXN-77', client_name: 'Mama Ngozi', payment_method: 'Cash', total: 2400, amount_paid: 2400, balance: 0,
      created_at: '2026-10-27T09:30:00', items: JSON.stringify([{ name: 'Amoxil 500mg', qty: 2, price: 1200 }]) }
    m = await mountHome({ today: query({ data: [sale] }) })
    const row = [...m.host.querySelectorAll('button')].find((b) => b.textContent.includes('Mama Ngozi'))
    expect(row).toBeTruthy()
    await act(async () => { row.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog.textContent).toContain('Receipt TXN-77')
    expect(dialog.textContent).toContain('Amoxil 500mg')
    expect(dialog.textContent).toContain('×2')
    expect(dialog.textContent).toContain(fmt(2400))
  })

  it('shows empty states without losing the KPI row', async () => {
    m = await mountHome({ products: [] })

    expect(m.host.querySelector('[role="group"][aria-label="Key metrics"]')).toBeTruthy()
    expect(m.host.textContent).toContain('Nothing needs your attention right now.')
    expect(m.host.textContent).toContain('No sales yet today.')
    expect(m.host.querySelector('[role="alert"]')).toBeNull()
  })

  it('surfaces an aggregate error with a Retry that refetches the failed query', async () => {
    const refetchToday = vi.fn()
    const refetchAll = vi.fn()
    m = await mountHome({
      today: query({ isError: true, refetch: refetchToday }),
      all: query({ refetch: refetchAll }),
    })

    expect(m.host.querySelector('[role="alert"]')).toBeTruthy()
    // Available data still renders below the error surface.
    expect(m.host.querySelector('[role="group"][aria-label="Key metrics"]')).toBeTruthy()
    expect(m.host.textContent).toContain('Sales today')

    // ...but a failed query's defaulted [] rows must NOT paint a false
    // all-clear under the error surface (D1 review B1).
    expect(m.host.textContent).not.toContain('Nothing needs your attention right now.')
    expect(m.host.textContent).not.toContain('No sales yet today.')

    const retry = [...m.host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')
    expect(retry).toBeTruthy()
    await act(async () => { click(retry) })
    expect(refetchToday).toHaveBeenCalledTimes(1)
    expect(refetchAll).not.toHaveBeenCalled()
  })

  it('gates appointments behind the permission and filters quick actions', async () => {
    m = await mountHome({
      perms: { nav: ['dashboard', 'inventory'] },
      appts: query({ data: [{ id: 'a1', date: futureDate(), time: '10:00', status: 'scheduled' }] }),
    })

    expect(useAppointments).toHaveBeenLastCalledWith(BRAND.id, false)
    expect(m.host.textContent).not.toMatch(/appointment/i)

    const labels = [...m.host.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toContain('Add product')
    expect(labels).not.toContain('Add expense')
    expect(labels).not.toContain('Export report')
  })

  it('collapses the worklist to three rows and expands via the +N-more control', async () => {
    const products = [0, 1, 2, 3].map((n) => ({ id: 'p' + n, name: 'Drug ' + n, stock: 0, category: 'Drugs', price: 5 }))
    m = await mountHome({ products })

    expect(m.host.textContent).toContain('Drug 0 is out of stock')
    expect(m.host.textContent).toContain('Drug 2 is out of stock')
    expect(m.host.textContent).not.toContain('Drug 3 is out of stock')
    expect(m.host.textContent).toContain('+ 1 more out of stock')

    const more = [...m.host.querySelectorAll('button')].find((b) => b.textContent.includes('more out of stock'))
    expect(more).toBeTruthy()
    expect(more.getAttribute('type')).toBe('button')
    await act(async () => { click(more) })

    expect(m.host.textContent).toContain('Drug 3 is out of stock')
    expect(m.host.textContent).not.toContain('more out of stock')
  })

  it('Sales today is the Sales & Accounts total for today: completed sales only, gross, refunds beside it', async () => {
    const at = new Date().toISOString().replace('Z', '')
    const sales = [
      { id: 'a', total: 5000, amount_paid: 5000, payment_method: 'Cash', created_at: at, is_on_hold: false, status: null },
      { id: 'r', total: 1000, amount_paid: 1000, refunded_amount: 1000, payment_method: 'Cash', created_at: at, is_on_hold: false, status: null },
      // A completed hold leaves its held row behind as 'converted' with the same total:
      // counting it was the double count the pharmacy saw.
      { id: 'conv', total: 5000, payment_method: 'Cash', created_at: at, is_on_hold: false, status: 'converted' },
      { id: 'del', total: 2000, payment_method: 'Cash', created_at: at, is_on_hold: false, status: 'deleted' },
      { id: 'held', total: 700, payment_method: 'Cash', created_at: at, is_on_hold: true, status: null },
    ]
    const payments = [{ id: 'p1', sale_id: 'r', kind: 'refund', method: 'Cash', amount: 1000, received_at: at + 'Z' }]
    const data = reportData(sales, payments)
    m = await mountHome({ today: { ...query(), data } })

    const group = m.host.querySelector('[role="group"][aria-label="Key metrics"]')
    // The innermost element holding both the label and its sub line is the card.
    const card = [...group.querySelectorAll('*')].reverse().find((el) => el.textContent.startsWith('Sales today') && el.textContent.includes('transaction'))
    expect(card.textContent).toContain(fmt(6000))
    expect(card.textContent).toContain('2 transactions')
    expect(card.textContent).toContain(fmt(1000) + ' refunded')
    // The very figure Sales & Accounts computes from the same rows.
    expect(reportView(data).summary.totalSales).toBe(6000)

    // It reads the business day's Today, and refreshes on its own. (The Sales performance section makes its own,
    // separate read for complete past days; that one does not poll.)
    const todayCalls = useSalesReportData.mock.calls.filter(([, r]) => r && r.start.getTime() === periodRange('today').start.getTime())
    expect(todayCalls.length).toBeGreaterThan(0)
    const [brandId, range, opts] = todayCalls.at(-1)
    expect(brandId).toBe(BRAND.id)
    expect(range).toEqual(periodRange('today'))
    expect(opts.refetchInterval).toBeGreaterThan(0)

    // The card opens Sales & Accounts, where the same number is broken down.
    await act(async () => { click(card) })
    expect(m.host.querySelector('[data-testid="loc"]').textContent).toBe('/dashboard/pos/report')
  })

  it('shows recent sale times in Lagos time, not the UTC the database stores', async () => {
    m = await mountHome({ today: query({ data: [{ id: 's1', total: 5000, client_name: 'Amaka', payment_method: 'Cash', created_at: '2026-09-29T10:20:00' }] }) })
    expect(m.host.textContent).toContain('Cash · 11:20')
  })

  it('says that "Owed to you" covers all open credit, not just today', async () => {
    m = await mountHome({ all: query({ data: [{ id: 'c1', is_credit: true, balance: 1200, client_name: 'Tunde', txn_no: 'TXN1' }] }) })
    expect(m.host.textContent).toContain('1 open credit sale · all dates')
  })

  it("shows the Owner's business activity to the Owner only, and opens a sale from it", async () => {
    const { saleRepository } = await import('../../pos/repositories')
    saleRepository.getById.mockResolvedValue({ id: 's1', txn_no: 'TXN-77', client_name: 'Mama Ngozi', payment_method: 'Credit', total: 2400, amount_paid: 400, balance: 2000,
      created_at: '2026-10-27T09:30:00', items: JSON.stringify([{ name: 'Amoxil 500mg', qty: 2, price: 1200 }]) })
    m = await mountHome({ role: 'Owner' })
    const panel = m.host.querySelector('[data-testid="owner-activity"]')
    expect(panel).toBeTruthy()
    await act(async () => { panel.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(saleRepository.getById).toHaveBeenCalledWith(BRAND.id, 'TXN-77')
    expect(document.querySelector('[role="dialog"]').textContent).toContain('Receipt TXN-77')
    await m.unmount()

    m = await mountHome({ role: 'Cashier', perms: { nav: ['dashboard', 'pos'] } })
    expect(m.host.querySelector('[data-testid="owner-activity"]')).toBeNull()
  })

  it('renders the hospital patient-flow block only for hospital accounts', async () => {
    m = await mountHome({ brand: { ...BRAND, business_type: 'hospital' } })
    expect(m.host.textContent).toContain('Hospital patient flow')
    expect(m.host.textContent).toContain('Triage')
    await m.unmount()

    m = await mountHome({ brand: { ...BRAND, business_type: 'pharmacy' } })
    expect(m.host.textContent).not.toContain('Hospital patient flow')
  })
})

describe('Field team today on the dashboard home', () => {
  let m
  afterEach(async () => { if (m) { await m.unmount(); m = null } })
  const panel = () => m.host.querySelector('[data-testid="field-team-today"]')

  it("a manufacturer's owner sees it", async () => {
    m = await mountHome({ brand: { ...BRAND, business_type: 'manufacturer_importer' } })
    expect(panel()).toBeTruthy()
  })
  it("a wholesaler's role with Manage field team sees it", async () => {
    m = await mountHome({ brand: { ...BRAND, business_type: 'wholesale' }, role: 'Area Lead', perms: { nav: ['dashboard'], canManageDirectory: true } })
    expect(panel()).toBeTruthy()
  })
  it('a rep does not', async () => {
    m = await mountHome({ brand: { ...BRAND, business_type: 'manufacturer_importer' }, role: 'Medical sales rep', perms: { nav: ['activity'] } })
    expect(panel()).toBeNull()
  })
  it('a pharmacy does not (out of scope)', async () => {
    m = await mountHome({ brand: { ...BRAND, business_type: 'pharmacy' } })
    expect(panel()).toBeNull()
  })
  // A representative running their own account (Decentralised) is staff with the Owner role: the database's manager
  // check refuses them, and they have no team (found in the live end-to-end check, 2026-11-06).
  it("a representative running their own account (staff with the Owner role) does not", async () => {
    m = await mountHome({ brand: { ...BRAND, business_type: 'manufacturer_importer' }, staffId: 'staff-ada' })
    expect(panel()).toBeNull()
  })
})

describe('automatic stock alerts', () => {
  let m
  afterEach(async () => { if (m) { await m.unmount(); m = null } })
  const LOW = [{ id: 'p1', name: 'Amoxil', stock: 2, reorder_level: 10, category: 'Drugs', price: 5 }]

  beforeEach(() => { vi.clearAllMocks(); localStorage.clear() })

  it("go to the owner's bell for the owner", async () => {
    const { notificationRepository } = await import('../../notifications/repositories')
    m = await mountHome({ products: LOW })
    expect(notificationRepository.notify).toHaveBeenCalledWith('biz-1', [{ staffId: null }], 'low_stock', expect.any(String), 'Amoxil', expect.any(String))
  })

  it("go to their own bell for a staff member with the Owner role (the database refuses them the owner's)", async () => {
    const { notificationRepository } = await import('../../notifications/repositories')
    m = await mountHome({ products: LOW, staffId: 'staff-ada' })
    expect(notificationRepository.notify).toHaveBeenCalledWith('biz-1', [{ staffId: 'staff-ada' }], 'low_stock', expect.any(String), 'Amoxil', expect.any(String))
  })
})

describe('DashboardHome: bills to pay (expense payment status)', () => {
  let m
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear() })
  afterEach(async () => { if (m) { await m.unmount(); m = null } })
  const BILLS = [
    { id: 'e2', category: 'Utilities', description: 'Water bill', amount: 3000, amount_paid: 0, date: '2026-11-04' },
    { id: 'e1', category: 'Maintenance', description: 'Generator repair', amount: 20000, amount_paid: 5000, date: '2026-10-02' },
    { id: 'e3', category: 'Rent', description: 'Shop rent', amount: 50000, amount_paid: 10000, date: '2026-11-01' },
    { id: 'e4', category: 'Transport', description: '', amount: 700, amount_paid: 0, date: '2026-11-06' },
  ]

  it('lists the oldest bills still to pay with the total, and counts them as needing attention', async () => {
    m = await mountHome({ bills: query({ data: BILLS }) })
    const text = m.host.textContent
    expect(text).toContain('₦15,000 still to pay: Generator repair')
    expect(text).toContain('Maintenance · 2026-10-02 · Partially paid')
    expect(text).toContain('₦40,000 still to pay: Shop rent')
    expect(text).toContain('₦3,000 still to pay: Water bill')
    expect(text).not.toContain('still to pay: Transport') // only the three oldest are listed
    expect(text).toContain('Bills to pay: ₦58,700 on 4 expenses · View all')
    expect(text).toContain('4 items')
    expect(useUnpaidExpenses).toHaveBeenCalledWith('biz-1', true)
  })

  it('Pay opens that expense; View all opens Expenses filtered to bills still to pay', async () => {
    m = await mountHome({ bills: query({ data: BILLS }) })
    click([...m.host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Pay Generator repair'))
    await act(async () => {})
    expect(m.host.querySelector('[data-testid="loc"]').textContent).toBe('/dashboard/expenses')
    await m.unmount()
    m = await mountHome({ bills: query({ data: BILLS }) })
    click([...m.host.querySelectorAll('button')].find((b) => b.textContent.startsWith('Bills to pay:')))
    await act(async () => {})
    expect(m.host.querySelector('[data-testid="loc"]').textContent).toBe('/dashboard/expenses')
  })

  it('staff without access to Expenses neither load nor see bills', async () => {
    m = await mountHome({ bills: query({ data: BILLS }), role: 'Cashier', perms: { nav: ['dashboard', 'pos'] } })
    expect(useUnpaidExpenses).toHaveBeenCalledWith('biz-1', false)
    expect(m.host.textContent).not.toContain('still to pay')
  })

  it('nothing owed: no bills group, and an all-clear can still show', async () => {
    m = await mountHome({ bills: query({ data: [] }) })
    expect(m.host.textContent).not.toContain('Bills to pay:')
    expect(m.host.textContent).not.toContain('still to pay')
    expect(m.host.textContent).toContain('Nothing needs your attention right now.')
  })

  it('a failed read joins the error banner with Retry instead of reading as "nothing to pay"', async () => {
    const refetch = vi.fn()
    m = await mountHome({ bills: query({ isError: true, refetch }) })
    expect(m.host.textContent).not.toContain('Nothing needs your attention right now.')
    click([...m.host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Retry'))
    expect(refetch).toHaveBeenCalled()
  })

  const kpi = (host, label) => [...host.querySelector('[role="group"][aria-label="Key metrics"]').children].find((c) => c.textContent.includes(label))

  it('the top row has a "Bills to pay" card with the total still owed, all dates, opening Expenses filtered to it', async () => {
    m = await mountHome({ bills: query({ data: BILLS }) })
    const card = kpi(m.host, 'Bills to pay')
    expect(card.textContent).toContain('₦58,700')
    expect(card.textContent).toContain('4 expenses not fully paid · all dates')
    click(card.querySelector('button') || card)
    await act(async () => {})
    expect(m.host.querySelector('[data-testid="loc"]').textContent).toBe('/dashboard/expenses')
    expect(m.host.querySelector('[role="group"][aria-label="Key metrics"]').children).toHaveLength(5)
  })

  it('the card says ₦0 when nothing is owed, and a dash (never ₦0) while loading or after a failed read', async () => {
    m = await mountHome({ bills: query({ data: [] }) })
    expect(kpi(m.host, 'Bills to pay').textContent).toContain('0 expenses not fully paid')
    await m.unmount()
    m = await mountHome({ bills: query({ isLoading: true }) })
    expect(kpi(m.host, 'Bills to pay').textContent).toContain('—')
    expect(kpi(m.host, 'Bills to pay').textContent).not.toContain('₦0')
    await m.unmount()
    m = await mountHome({ bills: query({ isError: true }) })
    expect(kpi(m.host, 'Bills to pay').textContent).toContain("Couldn't load")
    expect(kpi(m.host, 'Bills to pay').textContent).not.toContain('₦0')
  })

  describe('Sales performance', () => {
    const day = (offset) => addDays(businessDate(), offset)
    const sale = (id, date, total, extra = {}) => ({ id, created_at: `${date}T10:00:00Z`, total, amount_paid: total, status: 'completed', payment_method: 'Cash', items: [], ...extra })
    const TREND_SALES = [
      sale('y1', day(-1), 3000, { items: [{ id: 'p1', name: 'Amoxil', price: 1500, qty: 2 }] }),
      sale('y2', day(-2), 1000, { items: [{ id: 'p2', name: 'Panadol', price: 500, qty: 2 }] }),
      sale('o1', day(-10), 2000),
    ]
    const TREND_PAYMENTS = [
      { id: 'x1', sale_id: 'y1', received_at: `${day(-1)}T10:00:00Z`, amount: 3000, method: 'Cash', kind: 'sale' },
      { id: 'x2', sale_id: 'y2', received_at: `${day(-2)}T10:00:00Z`, amount: 1000, method: 'Transfer', kind: 'sale' },
    ]
    const section = (host) => host.querySelector('section[aria-labelledby="sales-performance-title"]')

    it('shows the owner the last 7 complete days against the 7 before, from one read that does not poll', async () => {
      m = await mountHome({ trend: { ...query(), data: TREND_SALES, payments: TREND_PAYMENTS } })
      const s = section(m.host)
      expect(s).toBeTruthy()
      expect(s.querySelector('h2').textContent).toBe('Sales performance')
      const kpis = s.querySelector('[role="group"][aria-label="Sales, last 7 days"]')
      expect(kpis.textContent).toContain(fmt(4000))
      // ₦4,000 against ₦2,000: up 100%.
      expect(kpis.textContent).toContain('up +100%')
      expect(kpis.textContent).toContain('vs previous 7 days')
      // Breakdowns: money by method and top products, from the same rows.
      expect(s.querySelector('[aria-label="Money received by payment method"]').textContent).toContain('Transfer')
      expect(s.querySelector('[aria-label="Top products, last 7 days"]').textContent).toContain('Amoxil')
      // The chart: one focusable group, readable without the picture.
      const chart = s.querySelector('[aria-roledescription="chart"]')
      expect(chart.getAttribute('aria-label')).toContain('Daily sales, last 7 days')
      expect(s.querySelectorAll('table tbody tr')).toHaveLength(7)

      const trendCall = useSalesReportData.mock.calls.find(([, r]) => r && r.start.getTime() !== periodRange('today').start.getTime())
      expect(trendCall[1]).toEqual(periodRange('custom', { from: day(-14), to: day(-1) }))
      expect(trendCall[2]).toBeUndefined()
    })

    it('reads each day aloud from the keyboard', async () => {
      m = await mountHome({ trend: { ...query(), data: TREND_SALES, payments: TREND_PAYMENTS } })
      const chart = section(m.host).querySelector('[aria-roledescription="chart"]')
      await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
      const live = section(m.host).querySelector('[aria-live="polite"]')
      expect(live.textContent).toContain(fmt(3000))
      await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
      expect(live.textContent).toContain(fmt(1000))
    })

    it('switches to 30 days, which reads 60 days in one go', async () => {
      m = await mountHome({ trend: { ...query(), data: TREND_SALES, payments: TREND_PAYMENTS } })
      const btn = [...section(m.host).querySelectorAll('button[aria-pressed]')].find((b) => b.textContent === '30 days')
      await act(async () => { click(btn) })
      expect(btn.getAttribute('aria-pressed')).toBe('true')
      const last = useSalesReportData.mock.calls.filter(([, r]) => r && r.start.getTime() !== periodRange('today').start.getTime()).at(-1)
      expect(last[1]).toEqual(periodRange('custom', { from: day(-60), to: day(-1) }))
      // Every sale falls in the last 30 days, so there is nothing earlier to compare with: said in words, not as +∞%.
      expect(section(m.host).textContent).toContain('No sales in the previous 30 days')
    })

    it('loading, failed and empty reads each say so, and a failure offers Retry', async () => {
      m = await mountHome({ trend: query({ data: null, isLoading: true }) })
      expect(section(m.host).querySelector('[aria-busy="true"]')).toBeTruthy()
      await m.unmount()
      const refetch = vi.fn()
      m = await mountHome({ trend: query({ data: null, isError: true, refetch }) })
      expect(section(m.host).textContent).toContain('Sales for this period could not be loaded.')
      expect(section(m.host).textContent).not.toContain(fmt(0))
      click([...section(m.host).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Retry'))
      expect(refetch).toHaveBeenCalled()
      await m.unmount()
      m = await mountHome({ trend: { ...query(), data: [] } })
      expect(section(m.host).textContent).toContain('No sales in the last 7 days or the 7 days before.')
    })

    it('is shown only to people who see every cashier\'s sales in Sales & Accounts', async () => {
      m = await mountHome({ role: 'Cashier', perms: { nav: ['dashboard', 'pos'] }, trend: { ...query(), data: TREND_SALES } })
      expect(section(m.host)).toBeNull()
      // No business-wide read is made for them either.
      expect(useSalesReportData.mock.calls.every(([, r]) => r && r.start.getTime() === periodRange('today').start.getTime())).toBe(true)
      await m.unmount()
      m = await mountHome({ role: 'Manager', perms: { canViewReports: true }, trend: { ...query(), data: TREND_SALES } })
      expect(section(m.host)).toBeTruthy()
    })
  })

  it('without access to Expenses the top row keeps its four cards', async () => {
    m = await mountHome({ bills: query({ data: BILLS }), role: 'Cashier', perms: { nav: ['dashboard', 'pos'] } })
    expect(m.host.querySelector('[role="group"][aria-label="Key metrics"]').children).toHaveLength(4)
    expect(m.host.textContent).not.toContain('Bills to pay')
  })
})
