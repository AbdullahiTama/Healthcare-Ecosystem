import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./repositories', () => ({
  expenseRepository: {
    getAll: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    getById: vi.fn(),
    getBudget: vi.fn(),
    getBudgetMonths: vi.fn(),
    setBudget: vi.fn(),
    getBudgetHistory: vi.fn(async () => []),
  },
}))

import Expenses from './Expenses.jsx'
import { expenseRepository as repo } from './repositories'

const brand = { id: 'biz-A' }
let host, root

async function mount() {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<Expenses brand={brand} role='Owner' perms={{ canDelete: true }} />) })
  await act(async () => {})
}
const text = () => host.textContent
const click = async (label) => {
  const b = [...host.ownerDocument.querySelectorAll('button')].find((x) => x.textContent.includes(label))
  if (!b) throw new Error('no button: ' + label)
  await act(async () => { b.click() })
}
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  await act(async () => { el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
}
async function fillAndSave({ category = 'Rent', amount = '1500.50' } = {}) {
  await click('Log expense')
  const modal = document.querySelector('[role="dialog"]')
  const sel = modal.querySelector('select')
  if (category) await setValue(sel, category)
  const amountInput = [...modal.querySelectorAll('input[type=number]')].find((i) => i.min === '0')
  if (amount !== null) await setValue(amountInput, amount)
  await click('Save Expense')
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  // Dated this month: the page opens on the current month.
  repo.getAll.mockResolvedValue([{ id: 'e1', category: 'Rent', description: 'Shop', amount: 1000, date: new Date().toISOString().slice(0, 7) + '-05', staff_name: '' }])
  repo.create.mockResolvedValue({ id: 'x' })
  repo.getBudget.mockResolvedValue(null)
  repo.getBudgetMonths.mockResolvedValue([])
  repo.setBudget.mockImplementation(async (_b, month, amount) => ({ month, amount }))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

describe('Expenses page', () => {
  it('shows persisted rows and the total from the database', async () => {
    await mount()
    expect(text()).toContain('Shop')
    expect(text()).toContain('₦1,000')
  })

  it('a failed read shows an error with retry, not a zero total', async () => {
    repo.getAll.mockRejectedValue(new Error('structure of query does not match function result type'))
    await mount()
    expect(text()).toContain('Expenses could not be loaded')
    expect(text()).not.toContain('₦0')
    expect(text()).not.toContain('No expenses recorded')
    repo.getAll.mockResolvedValue([])
    await click('Try again')
    expect(repo.getAll.mock.calls.length).toBeGreaterThan(1)
  })

  it('saves a valid expense once, with an id, a numeric amount and the business, then reloads', async () => {
    await mount()
    const loads = repo.getAll.mock.calls.length
    await fillAndSave()
    expect(repo.create).toHaveBeenCalledTimes(1)
    const [biz, payload] = repo.create.mock.calls[0]
    expect(biz).toBe('biz-A')
    expect(payload).toMatchObject({ category: 'Rent', amount: 1500.5 })
    expect(payload.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(text()).toContain('Expense logged!')
    expect(repo.getAll.mock.calls.length).toBeGreaterThan(loads)
  })

  it('a failed insert shows an error and never a success message', async () => {
    repo.create.mockRejectedValue(new Error('Supabase error (403): row-level security'))
    await mount()
    await fillAndSave()
    expect(text()).toContain('Nothing was recorded')
    expect(text()).not.toContain('Expense logged!')
  })

  it('rejects a non-positive amount before any request is made', async () => {
    await mount()
    await fillAndSave({ amount: '0' })
    expect(repo.create).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('greater than zero')
  })

  it('rejects a missing category before any request is made', async () => {
    await mount()
    await fillAndSave({ category: '' })
    expect(repo.create).not.toHaveBeenCalled()
  })

  it('a double click while the save is in flight sends one request', async () => {
    let release
    repo.create.mockImplementation(() => new Promise((r) => { release = r }))
    await mount()
    await click('Log expense')
    const dialog = document.querySelector('[role="dialog"]')
    await setValue(dialog.querySelector('select'), 'Rent')
    await setValue([...dialog.querySelectorAll('input[type=number]')].find((i) => i.min === '0'), '40')
    const save = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Save Expense'))
    await act(async () => { save.click(); save.click() })
    expect(repo.create).toHaveBeenCalledTimes(1)
    await act(async () => { release({ id: 'x' }) })
  })
})

describe('opened from the Owner\'s business activity', () => {
  it('?expense=<id> shows that expense in full, with who recorded it', async () => {
    repo.getById.mockResolvedValue({ id: 'e-9', category: 'Transport', description: 'Fuel for delivery', amount: 2500, date: '2026-10-30',
      staff_name: 'Typed On Form', recorded_by_name: 'Rep Two', created_at: '2026-10-30T09:15:00' })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root.render(<MemoryRouter initialEntries={['/dashboard/expenses?expense=e-9']}><Expenses brand={brand} role='Owner' perms={{}} /></MemoryRouter>)
    })
    await act(async () => {})
    expect(repo.getById).toHaveBeenCalledWith('biz-A', 'e-9')
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog.textContent).toContain('Fuel for delivery')
    expect(dialog.textContent).toContain('Rep Two')
    expect(dialog.textContent).toContain('Typed On Form')
    expect(dialog.textContent).toContain('2026-10-30 10:15')
  })
})

describe('Expenses: filters and totals', () => {
  const month = new Date().toISOString().slice(0, 7)
  const ROWS = [
    { id: 'a', category: 'Rent', description: 'Shop', amount: 50000, date: month + '-01', staff_name: 'Ada' },
    { id: 'b', category: 'Transport', description: 'Fuel', amount: 3000, date: month + '-02', staff_name: 'Musa' },
    { id: 'c', category: 'Transport', description: 'Old fuel', amount: 9999, date: '2024-01-02', staff_name: 'Musa' },
  ]
  const choose = async (label, value) => {
    const id = [...host.querySelectorAll('label')].find((l) => l.textContent.trim() === label).htmlFor
    await setValue(document.getElementById(id), value)
  }

  it('opens on this month and totals only what is shown; a category filter recalculates', async () => {
    repo.getAll.mockResolvedValue(ROWS)
    await mount()
    expect(text()).toContain('₦53,000')
    expect(text()).not.toContain('Old fuel')
    await choose('Category', 'Transport')
    expect(text()).toContain('1 expense for')
    expect(host.querySelector('[role="status"][aria-live="polite"]').textContent).toContain('₦3,000')
    expect(text()).not.toContain('Shop')
  })

  it('"All time" brings in older expenses and the total follows', async () => {
    repo.getAll.mockResolvedValue(ROWS)
    await mount()
    await choose('Expense date', 'all')
    expect(text()).toContain('Old fuel')
    expect(text()).toContain('₦62,999')
  })
})

// Owner review 2026-12-01, item 2: the list pages with 25, 50, 100, 200, a custom number or All (it only had
// "Show more", 50 at a time).
describe('Expenses list pages', () => {
  const month = new Date().toISOString().slice(0, 7)
  const many = Array.from({ length: 120 }, (_, i) => ({ id: 'e' + i, category: 'Rent', description: 'Row ' + String(i).padStart(3, '0'), amount: 10, date: month + '-05', staff_name: '' }))
  const bodyRows = () => host.querySelectorAll('tbody tr').length
  const sizeSelect = () => host.querySelector('nav[aria-label="Pagination"] select')

  it('opens on 50 rows, pages with Next, and offers every size', async () => {
    repo.getAll.mockResolvedValue(many)
    await mount()
    expect(bodyRows()).toBe(50)
    expect(text()).toContain('1 to 50 of 120')
    expect([...sizeSelect().options].map((o) => o.textContent)).toEqual(['25', '50', '100', '200', 'Custom', 'All'])
    await act(async () => { host.querySelector('button[aria-label="Next page"]').click() })
    expect(text()).toContain('51 to 100 of 120')
    expect(text()).not.toContain('Show more')
  })

  it('All shows every expense; 25 shows 25', async () => {
    repo.getAll.mockResolvedValue(many)
    await mount()
    await setValue(sizeSelect(), 'all')
    expect(bodyRows()).toBe(120)
    await setValue(sizeSelect(), '25')
    expect(bodyRows()).toBe(25)
    expect(text()).toContain('1 to 25 of 120')
  })
})
