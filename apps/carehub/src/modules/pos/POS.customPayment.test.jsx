// The till with the business's own payment methods: under More, on the main screen, in a split; default till unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const h = vi.hoisted(() => ({ rows: [], saleCreate: vi.fn() }))
vi.mock('../../hooks/queries', () => ({
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })), useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })), useClients: vi.fn(() => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })), useInvalidateSales: vi.fn(() => vi.fn()), useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => { const real = await orig(); return { ...real, saleRepository: { ...real.saleRepository, create: h.saleCreate, update: vi.fn() } } })
vi.mock('./repositories/paymentMethods', () => ({ paymentMethodRepository: { saved: () => null, list: async () => ({ ready: true, rows: h.rows }) } }))
vi.mock('../debts/repositories', () => ({ debtRepository: { recordUnderpayment: vi.fn() } }))
vi.mock('../consultation/repositories', () => ({ consultationRepository: { getRecommendedProductIds: vi.fn(async () => []) } }))
import POS from './POS.jsx'

const own = (name, o = {}) => ({ id: name, builtin: null, name, icon: 'smartphone', is_active: true, show_on_main: false, show_in_more: true, sort_order: 9, ...o })
const builtins = ['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b, i) => ({ id: b, builtin: b, name: b, is_active: true, show_on_main: true, show_in_more: true, sort_order: i }))
let host, root
const buttons = () => [...host.querySelectorAll('button')]
const chips = () => buttons().filter((b) => b.className.includes('pos-pay-chip') && !b.getAttribute('aria-label')).map((b) => b.textContent.trim())
const chip = (m) => buttons().find((b) => b.className.includes('pos-pay-chip') && b.textContent.trim() === m)
const more = () => host.querySelector('[aria-label="More payment methods"]')
const click = (el) => act(async () => { el.click() })
const type = (el, value) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) })
const sale = () => h.saleCreate.mock.calls.at(-1)[1]
const Where = () => <i data-testid='where'>{useLocation().pathname + useLocation().hash}</i>
async function open(rows, role = 'Cashier', perms = {}) {
  h.rows = rows
  await act(async () => { root.render(<MemoryRouter><Where /><POS brand={{ id: 'biz-1', name: 'Pharm' }} products={[{ id: 'p1', name: 'Amoxicillin', category: 'Prescription Drugs', price: 50000, stock: 20 }]} setProducts={vi.fn()} role={role} perms={perms} /></MemoryRouter>) })
  await click(host.querySelector('button[aria-label^="Add Amoxicillin"]'))
}
beforeEach(() => { localStorage.clear(); h.saleCreate.mockReset().mockResolvedValue({ queued: false }); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('payment methods at the till', () => {
  it('nothing arranged: the five chips in the old order, and a cashier has no More', async () => {
    await open([])
    expect(chips()).toEqual(['Cash', 'Transfer', 'POS', 'Split', 'Credit'])
    expect(more()).toBeNull()
  })
  it('the owner’s More leads to the settings', async () => {
    await open([], 'Owner')
    await click(more())
    expect(more().getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('#pos-more-methods').textContent).toContain('Payment method settings')
    await click(buttons().find((b) => b.textContent.includes('Payment method settings')))
    expect(host.querySelector('[data-testid="where"]').textContent).toBe('/dashboard/settings#pos-settings')
  })
  it('a role with "Manage payment methods" goes to its own page; "View settings" is not enough', async () => {
    await open([], 'Head Cashier', { canManagePaymentMethods: true })
    await click(more())
    await click(buttons().find((b) => b.textContent.includes('Payment method settings')))
    expect(host.querySelector('[data-testid="where"]').textContent).toBe('/dashboard/pos/payment-methods')
    await open([], 'Head Cashier', { canViewSettings: true })
    expect(more()).toBeNull()
  })
  it('More opens the rest; the chosen one stays on screen; the sale stores its name', async () => {
    await open([...builtins, own('USSD'), own('Old', { is_active: false })])
    expect(chip('USSD')).toBeUndefined()
    await click(more())
    expect(chip('Old')).toBeUndefined()
    await click(chip('USSD')); await click(more())
    expect(chip('USSD').getAttribute('aria-pressed')).toBe('true')
    await click(host.querySelector('button.pos-charge'))
    expect(sale()).toMatchObject({ payment_method: 'USSD', amount_paid: 50000, balance: 0, payment_split: null })
  })
  it('splits over four methods, and the receipt lists them', async () => {
    await open([...builtins, own('USSD', { show_on_main: true })])
    expect(chips()).toContain('USSD')
    await click(chip('Split'))
    const add = host.querySelector('[aria-label="Add another payment method to the split"]')
    await act(async () => { add.value = 'USSD'; add.dispatchEvent(new Event('change', { bubbles: true })) })
    for (const [m, v] of [['Cash', '10000'], ['Transfer', '20000'], ['POS', '10000'], ['USSD', '10000']]) await type(host.querySelector(`[aria-label="${m} amount"]`), v)
    await click(host.querySelector('button.pos-charge'))
    expect(JSON.parse(sale().payment_split)).toEqual({ Cash: 10000, Transfer: 20000, POS: 10000, USSD: 10000 })
    expect(document.body.textContent).toMatch(/USSD₦10,000/)
  })
})
