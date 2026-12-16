// Payables (CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md): a supplier account shows each purchase's products, and one payment
// can cover the purchases a person chooses (record_account_payment), alongside the oldest-first account payment and
// paying one purchase on its own, which both keep working.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const repo = vi.hoisted(() => ({ getSupplierAccounts: vi.fn(), getSupplierActivity: vi.fn(), recordSupplierPayment: vi.fn(), getPayments: vi.fn(), getById: vi.fn(), recordPayment: vi.fn(), getSuppliers: vi.fn() }))
const accounts = vi.hoisted(() => ({ recordAccountPayment: vi.fn() }))
vi.mock('./repositories', () => ({ purchaseRepository: repo }))
vi.mock('../debts/repositories', () => ({ debtRepository: {}, accountPaymentRepository: accounts }))
vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn() }))

import SupplierAccounts from './SupplierAccounts.jsx'

const ACCOUNT = { supplier_key: 'emzor ltd', supplier_name: 'Emzor Ltd', purchase_count: 2, supply_count: 0, supplied_total: 9000, paid_total: 0, balance: 9000, open_count: 2, mismatch_count: 0, last_supply_at: '2026-03-05', last_payment_at: null }
const ACTIVITY = {
  supplies: [
    { kind: 'purchase', id: 'p2', party_name: 'Emzor Ltd', date: '2026-03-05', created_at: '2026-03-05', description: 'Amoxicillin', lines: 1, amount: 4000, paid: 0, balance: 4000, status: 'pending', items: [{ name: 'Amoxicillin 500mg', qty: 20, cost: 200 }] },
    { kind: 'purchase', id: 'p1', party_name: 'Emzor Ltd', date: '2026-02-05', created_at: '2026-02-05', description: 'Paracetamol', lines: 1, amount: 5000, paid: 0, balance: 5000, status: 'pending', items: [{ name: 'Paracetamol', qty: 100, cost: 50 }] },
  ],
  payments: [
    { id: 'x1', source: 'purchase', amount: 300, method: 'Transfer', kind: 'payment', paid_on: '2026-03-10', allocation_id: 'ap9', note: null, reference: 'TRF-1', chosen_items: true },
    { id: 'x2', source: 'purchase', amount: 200, method: 'Transfer', kind: 'payment', paid_on: '2026-03-10', allocation_id: 'ap9', note: null, reference: 'TRF-1', chosen_items: true },
  ],
}
let host, root, qc, toast
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const settle = async () => { for (let i = 0; i < 3; i++) await flush() }
const doc = () => document.body
const btn = (pred) => [...doc().querySelectorAll('button')].find(pred)
const click = async (el) => { await act(async () => { el.click() }); await settle() }
async function setValue(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  await act(async () => { el.dispatchEvent(new Event('input', { bubbles: true })) }); await settle()
}
async function openEmzor() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<QueryClientProvider client={qc}><SupplierAccounts brand={{ id: 'biz' }} role='Owner' perms={{}} staffName='Ada' showToast={toast} onPaid={vi.fn()} /></QueryClientProvider>))
  await settle()
  await click(btn((b) => b.getAttribute('aria-label') === "Open Emzor Ltd's account"))
}
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  toast = vi.fn()
  for (const f of [...Object.values(repo), ...Object.values(accounts)]) f.mockReset()
  repo.getSupplierAccounts.mockResolvedValue({ available: true, rows: [ACCOUNT] })
  repo.getSupplierActivity.mockResolvedValue(ACTIVITY)
  repo.getSuppliers.mockResolvedValue({ available: false, rows: [] })
  accounts.recordAccountPayment.mockImplementation(async (_b, p) => ({ payment_id: 'ap1', amount: p.allocations.reduce((t, a) => t + a.amount, 0), allocations: p.allocations, replayed: false }))
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; qc.clear() })

describe('Supplier account: chosen purchases', () => {
  it('shows a purchase\'s products with quantity and unit cost', async () => {
    await openEmzor()
    await click(btn((b) => b.textContent === 'Show products'))
    const t = doc().querySelector('table[aria-label="Products of Amoxicillin"]').textContent
    expect(t).toContain('Amoxicillin 500mg')
    expect(t).toContain('20')
    expect(t).toContain('₦200')
    expect(t).toContain('₦4,000')
  })

  it('pays the purchases chosen, with a reference, as one payment', async () => {
    await openEmzor()
    await click(btn((b) => b.textContent === 'Pay chosen items'))
    await click(doc().querySelector('#acct-alloc-p1-pick'))
    await setValue(doc().querySelector('input[aria-label="Amount for Paracetamol"]'), '2500')
    await click(doc().querySelector('#acct-alloc-p2-pick'))
    await setValue(doc().querySelector('#acct-ref'), 'TRF-2')
    await act(async () => { doc().querySelector('#account-payment-form').requestSubmit() }); await settle()
    const [biz, p] = accounts.recordAccountPayment.mock.calls[0]
    expect(biz).toBe('biz')
    expect(p).toMatchObject({ direction: 'payable', partyKey: 'emzor ltd', method: 'Transfer', reference: 'TRF-2' })
    expect(p.allocations).toEqual([{ id: 'p1', amount: 2500 }, { id: 'p2', amount: 4000 }])
    expect(p.requestKey).toMatch(/^acct-pay:/)
    expect(toast).toHaveBeenCalledWith('Payment recorded: ₦6,500 to Emzor Ltd over 2 items.', { type: 'success' })
    // The oldest-first payment was not used.
    expect(repo.recordSupplierPayment).not.toHaveBeenCalled()
  })

  it('payment history shows a chosen-items payment as one, with its reference', async () => {
    await openEmzor()
    await click(btn((b) => b.textContent.startsWith('Payment history')))
    expect(doc().textContent).toContain('₦500')
    expect(doc().textContent).toContain('TRF-1 · one payment applied to 2 chosen items')
  })

  it('paying one purchase on its own is still offered', async () => {
    await openEmzor()
    expect(btn((b) => b.getAttribute('aria-label') === 'Pay purchase: Amoxicillin')).toBeTruthy()
  })
})
