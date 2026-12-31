// Newest product on top, a count that survives a refresh, and the collapsible filters.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../../lib/authClient', () => ({ authClient: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } } }))
vi.mock('../../providers/AuthProvider', () => ({ useAuth: () => ({ auth: { staff: { full_name: 'Ada', id: 's1' } } }) }))
import StockValidation from './StockValidation'
import { stockValidationRepository } from './repositories'
import { filterProducts, NO_PRODUCT_FILTERS, activeFilterChips, dateFilterError } from '../inventory/inventoryFilters'

const P = [
  { id: 'a', name: 'Amoxil', stock: 20, price: 10, cost_price: 777, category: 'Antibiotics', expiry_date: '2030-01-10', updated_at: '2026-12-01T10:00:00Z' },
  { id: 'b', name: 'Brufen', stock: 0, price: 10, category: 'Pain', expiry_date: '2030-02-10', updated_at: '2026-12-05T23:30:00Z' },
  { id: 'c', name: 'Calpol', stock: 2, reorder_level: 5, price: 10, category: 'Pain', updated_at: '2026-12-20T10:00:00Z' },
]
let host, root
beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); Element.prototype.scrollIntoView = vi.fn() })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
async function mount(props = {}) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<StockValidation brand={{ id: 'b1' }} products={P} role='Owner' perms={{}} loadProducts={() => {}} {...props} />))
}
const refresh = async (props) => { await act(async () => root.unmount()); host.remove(); await mount(props) }
const pick = (name) => act(async () => [...host.querySelectorAll('[role="button"]')].find((d) => d.textContent.startsWith(name)).click())
const lines = () => [...host.querySelectorAll('input[id^="adjustment-qty-"]')].map((i) => i.getAttribute('aria-label').replace('Adjustment quantity for ', ''))
const button = (t, from = document) => [...from.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') || b.textContent).trim().startsWith(t)).at(-1)
const press = (t) => act(async () => button(t).click())
const set = (el, v) => act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
const labelled = (t) => document.getElementById([...host.querySelectorAll('label')].find((l) => l.textContent === t).htmlFor)
const listed = () => [...host.querySelectorAll('[role="button"]')].map((d) => d.textContent.slice(0, 6))

describe('newest first', () => {
  it('each product added goes on top, and editing a line edits that product', async () => {
    await mount(); await pick('Amoxil'); await pick('Brufen'); await pick('Calpol')
    expect(lines()).toEqual(['Calpol', 'Brufen', 'Amoxil'])
    await set(host.querySelector('[aria-label="Adjustment quantity for Brufen"]'), '3')
    expect(host.querySelector('[aria-label="Adjustment quantity for Brufen"]').value).toBe('3')
    expect(host.querySelector('[aria-label="Adjustment quantity for Calpol"]').value).toBe('0')
  })
  it('a refresh keeps the order and what was typed; no cost price is stored', async () => {
    await mount(); await pick('Amoxil'); await pick('Brufen')
    await set(host.querySelector('[aria-label="Adjustment quantity for Amoxil"]'), '4')
    expect(Object.values(localStorage).join('')).not.toContain('777')
    await refresh({ products: [] })
    expect(lines()).toEqual([])
    await refresh()
    expect(lines()).toEqual(['Brufen', 'Amoxil'])
    expect(host.querySelector('[aria-label="Adjustment quantity for Amoxil"]').value).toBe('4')
  })
  it("another branch's products never touch this branch's count", async () => {
    await mount(); await pick('Amoxil')
    await refresh({ products: [{ ...P[1], business_id: 'other' }] })
    await refresh()
    expect(lines()).toEqual(['Amoxil'])
  })
  it('a lost answer, then a refresh: the second save carries the same reference, in counted order', async () => {
    const save = vi.spyOn(stockValidationRepository, 'saveSession').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({})
    await mount(); await pick('Amoxil'); await pick('Brufen')
    await press('Save Validation'); await press('Save Validation')
    await refresh()
    await press('Save Validation'); await press('Save Validation')
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[0][4]).toBeTruthy()
    expect(save.mock.calls[1][4]).toBe(save.mock.calls[0][4])
    expect(save.mock.calls[0][2].map((i) => i.product_name)).toEqual(['Amoxil', 'Brufen'])
    await refresh()
    expect(lines()).toEqual([])
  })
  it('Clear count asks first', async () => {
    await mount(); await pick('Amoxil'); await press('Clear count')
    expect(lines()).toEqual(['Amoxil'])
    await act(async () => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Clear count').click())
    expect(lines()).toEqual([])
  })
})

describe('Filters', () => {
  it('starts closed; nothing changes until Apply; chips remove one or all', async () => {
    await mount()
    expect(button('Filters').getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('select')).toBeNull()
    await press('Filters')
    await set(labelled('Category'), 'Pain'); await press('Out of stock')
    expect(listed()).toHaveLength(3)
    await press('Apply filters')
    expect(listed()).toEqual(['Brufen'])
    expect(button('Filters (2)')).toBeTruthy()
    await press('Remove filter: Out of stock')
    expect(listed()).toEqual(['Brufen', 'Calpol'])
    await press('Clear all')
    expect(listed()).toHaveLength(3)
  })
  it('says when nothing matches, and offers everything back', async () => {
    await mount(); await press('Filters'); await set(labelled('Category'), 'Antibiotics'); await press('Out of stock'); await press('Apply filters')
    expect(host.textContent).toContain('No product matches these filters')
    await press('Show all products')
    expect(listed()).toHaveLength(3)
  })
  it('a long list opens 20 at a time', async () => {
    await mount({ products: Array.from({ length: 45 }, (_, i) => ({ id: 'x' + i, name: 'Item ' + i, stock: 1, price: 1, category: 'M' })) })
    expect(listed()).toHaveLength(20); await press('Show more'); expect(listed()).toHaveLength(40)
  })
  it('dates: one day or a range, on expiry or last change (business day in Lagos)', () => {
    const f = (x) => filterProducts(P, { ...NO_PRODUCT_FILTERS, ...x }).map((p) => p.id)
    expect(f({ dateMode: 'day', from: '2030-01-10' })).toEqual(['a'])
    expect(f({ dateMode: 'range', from: '2030-01-11' })).toEqual(['b'])
    expect(f({ dateField: 'updated', dateMode: 'day', from: '2026-12-06' })).toEqual(['b'])
    expect(f({ dateField: 'updated', dateMode: 'range', from: '2026-12-01', to: '2026-12-06', alerts: ['out'] })).toEqual(['b'])
    expect(dateFilterError({ dateMode: 'range', from: '2026-02-02', to: '2026-01-01' })).toContain('after')
    expect(activeFilterChips({ ...NO_PRODUCT_FILTERS, dateMode: 'range', to: '2026-01-01' })[0].label).toBe('Expiry date: up to 2026-01-01')
  })
})
