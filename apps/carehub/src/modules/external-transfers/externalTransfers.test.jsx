import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../../lib/authClient', () => ({ authClient: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } } }))
import ExternalTransfers from './ExternalTransfers'
import { externalTransferRepository as repo, createExternalTransferRepository } from './repository'
import { eventText, formProblem, lineProblem, outstanding, receiptLines } from './rules'
import { canSeeExternalTransfers, getPerms, PLATFORM_FLAGS } from '../../lib/permissions'

const line = (x) => ({ id: 'l1', product_id: 'p1', product_name: 'Amoxil', qty: 20, settlement_price: 600, selling_price: 800, qty_held: 0, qty_sold: 0, qty_returned: 0, qty_return_pending: 0, qty_damaged: 0, qty_missing: 0, qty_disputed: 0, ...x })
const T = (x = {}) => ({ id: 't1', reference: 'EXT-1', status: 'received', party_name: 'Zenith', transfer_date: '2026-12-01', amount_due: 7200, amount_paid: 5000, amount_adjusted: 0, payment_status: 'part_paid',
  can: { manage: true, approve: true, pay: true }, lines: [line({ qty_held: 8, qty_sold: 12 })], payments: [], returns: [], events: [], products: 1, units: 20, remaining: 8, ...x })
const SUMMARY = { transfers: 1, pending: 0, in_transit: 0, in_transit_units: 0, held_units: 8, sold_units: 12, returned_units: 0, outstanding_units: 8, receivable: 2200, completed: 0 }
let host, root
const loadProducts = vi.fn()
beforeEach(() => {
  vi.restoreAllMocks(); loadProducts.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(repo, 'overview').mockResolvedValue({ available: true, summary: SUMMARY }); vi.spyOn(repo, 'list').mockResolvedValue({ total: 1, rows: [T()] }); vi.spyOn(repo, 'businesses').mockResolvedValue([{ id: 'z', name: 'Zenith', address: '1 Road' }])
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
async function mount(t, props = {}, path = '/?tab=external') {
  if (t) vi.spyOn(repo, 'get').mockResolvedValue(t)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<MemoryRouter initialEntries={[path + (t ? '&transfer=t1' : '')]}><ExternalTransfers brand={{ id: 'b1' }} role='Owner' perms={{}} loadProducts={loadProducts}
    products={[{ id: 'p1', name: 'Amoxil', stock: 50, price: 800, cost_price: 400 }, { id: 'p2', name: 'Amox zero', stock: 0, price: 1 }]} {...props} /></MemoryRouter>))
}
const text = () => document.body.textContent
const button = (t) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent).trim() === t)
const press = (t) => act(async () => button(t).click())
const field = (t) => document.getElementById([...document.querySelectorAll('label')].find((l) => l.textContent.replace(' *', '') === t).htmlFor)
const set = (el, v) => act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
const submit = (name) => act(async () => document.querySelector(`form[aria-label="${name}"]`).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

describe('external transfers screen', () => {
  it('shows the overview, the list and what is owed', async () => {
    await mount()
    expect(text()).toContain('₦2,200'); expect(text()).toContain('8 units'); expect(button('Open EXT-1, Zenith')).toBeTruthy()
  })
  it('filters are sent to the server and can be reset', async () => {
    await mount(); await press('Filters'); await set(field('Payment'), 'unpaid'); await set(field('Product'), 'amox'); await submit('Transfer filters')
    expect(repo.list).toHaveBeenLastCalledWith('b1', expect.objectContaining({ payment: 'unpaid', product: 'amox' }), { limit: 50, offset: 0 })
    await press('Reset'); expect(repo.list.mock.lastCall[1].payment).toBe('')
  })
  it('before the database update it says so', async () => { repo.overview.mockResolvedValue({ available: false }); await mount(); expect(text()).toContain('once the latest database update') })
  it('creates a draft: known business fills in, stock is checked, a retry keeps its key', async () => {
    const save = vi.spyOn(repo, 'save').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ id: 't1', reference: 'EXT-1' }); vi.spyOn(repo, 'get').mockResolvedValue(T({ status: 'draft' }))
    await mount(null, { role: 'x', perms: { canManageExternalTransfers: true } }); await press('+ New transfer')
    await set(field('Business name'), 'zenith'); expect(field('Address').value).toBe('1 Road')
    await set(document.querySelector('[aria-label="Find a product to add"]'), 'amox')
    expect(text()).not.toContain('Amox zero')
    await act(async () => document.querySelector('[aria-label="Matching products"] button').click())
    expect(document.querySelector('[role="dialog"]').textContent).not.toContain('Cost') // this role may not see costs
    await set(field('Quantity'), '51'); await set(field('Settlement price each (₦)'), '600'); await press('Save draft')
    expect(text()).toContain('Only 50 available'); expect(save).not.toHaveBeenCalled()
    await set(field('Quantity'), '20'); await press('Save draft'); await press('Save draft')
    expect(save).toHaveBeenCalledTimes(2); expect(save.mock.calls[1][3]).toBe(save.mock.calls[0][3])
    expect(save.mock.calls[0][2].lines).toEqual([{ product_id: 'p1', qty: '20', settlement_price: '600' }])
  })
  it('dispatch is confirmed first and then refreshes the stock', async () => {
    const move = vi.spyOn(repo, 'move').mockResolvedValue({ id: 't1' }); await mount(T({ status: 'pending_dispatch', lines: [line()] }))
    await press('Approve and dispatch'); expect(move).not.toHaveBeenCalled(); expect(text()).toContain('20 units leave your available stock')
    await submit('Approve and dispatch')
    expect(move).toHaveBeenCalledWith('b1', 't1', 'dispatch', '', expect.any(String)); expect(loadProducts).toHaveBeenCalled()
  })
  it('offers only the steps the role and the status allow', async () => {
    await mount(T({ can: { manage: true, approve: false, pay: false } }))
    expect(button('Record sales')).toBeTruthy(); for (const b of ['Record payment', 'Adjust amount', 'Approve and dispatch', 'Cancel transfer', 'Edit']) expect(button(b)).toBeUndefined()
  })
  it('sales and payments cannot go over what is held or owed', async () => {
    const sales = vi.spyOn(repo, 'recordSales').mockResolvedValue({}), payment = vi.spyOn(repo, 'recordPayment').mockResolvedValue({}); await mount(T())
    await press('Record sales'); await set(field('Amoxil (8 held)'), '9'); await submit('Units they have sold'); expect(text()).toContain('up to 8'); expect(sales).not.toHaveBeenCalled()
    await set(field('Amoxil (8 held)'), '8'); await submit('Units they have sold'); expect(sales.mock.calls[0][2].lines).toEqual([{ line_id: 'l1', qty: 8 }])
    await press('Record payment'); expect(field('Amount (₦)').value).toBe('2200'); await set(field('Amount (₦)'), '2200.01'); await submit('Payment received'); expect(text()).toContain('Only ₦2,200 is outstanding')
    await set(field('Amount (₦)'), '2200'); await set(field('Payment method'), 'Cash'); await submit('Payment received'); expect(payment.mock.calls[0][2]).toMatchObject({ amount: '2200', method: 'Cash' })
  })
  it('a refusal from the database is shown as it is', async () => {
    vi.spyOn(repo, 'recordSales').mockRejectedValue(new Error('Supabase error (400): Only 3 of Amoxil still held at Zenith.')); await mount(T())
    await press('Record sales'); await set(field('Amoxil (8 held)'), '5'); await submit('Units they have sold'); expect(text()).toContain('Only 3 of Amoxil still held at Zenith.')
  })
  it('damaged returns cannot be put back in stock', async () => {
    const check = vi.spyOn(repo, 'checkInReturn').mockResolvedValue({}); await mount(T({ returns: [{ id: 'r1', line_id: 'l1', qty: 2, condition: 'damaged', reason: 'Torn', status: 'pending', return_date: '2026-12-10' }] }))
    await press('Check in'); expect(field('Back into available stock').readOnly).toBe(true); await submit('Check in the returned goods')
    expect(check).toHaveBeenCalledWith('b1', 'r1', { restocked: 0, writtenOff: 2, note: '' }, expect.any(String)); expect(loadProducts).not.toHaveBeenCalled()
  })
  it('the receiving business confirms what arrived', async () => {
    vi.spyOn(repo, 'incoming').mockResolvedValue([{ id: 'i1', reference: 'EXT-9', sender: 'Hope', status: 'dispatched', transfer_date: '2026-12-01', lines: [{ id: 'x', product_name: 'Para', qty: 10, settlement_price: 80 }] }])
    const ack = vi.spyOn(repo, 'acknowledge').mockResolvedValue({}); await mount(); await press('Received from others'); await press('Confirm receipt')
    await set(field('Received by'), 'Bisi'); await set(field('Damaged'), '1'); await submit('Confirm receipt')
    expect(ack.mock.calls[0][2]).toMatchObject({ name: 'Bisi', lines: [{ line_id: 'x', received: 9, damaged: 1, missing: 0, disputed: 0 }] })
  })
})

describe('rules', () => {
  it('money and quantities', () => {
    expect(outstanding({ amount_due: 7200, amount_paid: 5000 })).toBe(2200); expect(outstanding({ amount_due: 0.3, amount_paid: 0.1 })).toBe(0.2)
    expect(lineProblem({ qty: '1.5', available: 9, settlement_price: '1' })).toContain('whole'); expect(lineProblem({ qty: '1', available: 9, settlement_price: '1.005' })).toContain('settlement')
    expect(formProblem({ party: { name: ' ' }, lines: [] })).toContain('name'); expect(receiptLines([{ id: 'x', qty: 2, product_name: 'P' }], { x: { missing: '3' } }).problem).toContain('up to 2')
    expect(eventText({ kind: 'sold', qty: 12, product_name: 'Amoxil', from_state: 'held', to_state: 'sold' })).toBe('Sale recorded · 12 × Amoxil: held there to sold')
  })
  it('only the Owner has the permissions by default; any of them shows the tab', () => {
    const flags = PLATFORM_FLAGS.filter((f) => /External/.test(f)); expect(flags).toHaveLength(4)
    expect(flags.every((f) => getPerms('Owner')[f])).toBe(true); expect(flags.some((f) => getPerms('Manager')[f])).toBe(false)
    expect(canSeeExternalTransfers('Clerk', { canRecordExternalPayments: true })).toBe(true); expect(canSeeExternalTransfers('Clerk', {})).toBe(false)
  })
  it('a database without the migration reads as not available', async () => {
    expect(await createExternalTransferRepository(async () => { throw new Error('Supabase error (404): Could not find the function public.external_transfer_summary') }).overview('b')).toEqual({ available: false, summary: null })
  })
})
