// Receivables by customer and Record Payment over chosen transactions (CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ accounts: [], activity: null, pay: null }))
vi.mock('../repositories', () => ({
  debtRepository: {},
  accountPaymentRepository: {
    getReceivableAccounts: vi.fn(async () => ({ available: true, rows: h.accounts })),
    getReceivableActivity: vi.fn(async () => h.activity),
    recordAccountPayment: vi.fn(async (...a) => h.pay(...a)),
  },
}))

import ReceivableAccounts from './ReceivableAccounts'
import { accountPaymentRepository } from '../repositories'
import { businessDate } from '../../../lib/businessDay'

let host, root, toast
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)) }) }
async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  toast = vi.fn()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><ReceivableAccounts brandId='biz' showToast={toast} onShowDebts={() => {}} /></QueryClientProvider>) })
  await settle()
}
const doc = () => document.body
const button = (name) => [...doc().querySelectorAll('button')].find((b) => b.textContent.trim() === name || b.getAttribute('aria-label') === name)
const click = async (el) => { await act(async () => { el.click() }); await settle() }
async function setValue(el, value) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  await act(async () => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })) })
  await settle()
}
const names = () => [...doc().querySelectorAll('table[aria-label="Customer accounts"] tbody tr')].map((tr) => tr.querySelector('td').textContent)

beforeEach(() => {
  vi.clearAllMocks()
  h.accounts = [
    { account_key: 'client:1', client_id: '1', name: 'Ada Obi', phone: '0803', linked: true, txn_count: 2, open_count: 2, credit_total: 8000, paid_total: 3000, outstanding: 5000, last_activity_at: '2026-03-01T10:00:00Z' },
    { account_key: 'client:2', client_id: '2', name: 'Ada Obi', phone: null, linked: true, txn_count: 1, open_count: 1, credit_total: 1200, paid_total: 0, outstanding: 1200, last_activity_at: '2026-03-05T10:00:00Z' },
    { account_key: 'name:musa', client_id: null, name: 'Musa', phone: null, linked: false, txn_count: 1, open_count: 1, credit_total: 700, paid_total: 0, outstanding: 700, last_activity_at: '2026-03-06T10:00:00Z' },
  ]
  h.activity = {
    transactions: [
      { id: 'd1', kind: 'credit_sale', sale_id: 's1', txn_no: 'TXN-1', date: '2026-02-01T10:00:00', items: [{ name: 'Amoxil', qty: 2, price: 1500 }], subtotal: 3000, discount: 0, refunded: 0, amount: 3000, paid: 0, balance: 3000 },
      { id: 'd2', kind: 'debt', description: 'Old balance', date: '2026-01-01T10:00:00', items: [], amount: 5000, paid: 3000, balance: 2000 },
    ],
    payments: [{ id: 'p1', source: 'debt', debt_id: 'd2', at: '2026-02-10T10:00:00Z', paid_on: '2026-02-10', amount: 3000, method: 'Transfer', staff_name: 'Rep One', balance_after: 2000, reference: 'TRF-77', note: null }],
  }
  h.pay = async (_biz, p) => ({ payment_id: 'ap1', amount: p.allocations.reduce((t, a) => t + a.amount, 0), allocations: p.allocations, replayed: false })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('Receivables by customer', () => {
  it('one row per customer; two customers who share a name stay two; an unlinked name is marked', async () => {
    await mount()
    expect(names()).toHaveLength(3)
    expect(names().filter((n) => n.startsWith('Ada Obi'))).toHaveLength(2)
    expect(names().find((n) => n.startsWith('Musa'))).toContain('No profile')
    expect(doc().textContent).toContain('Outstanding ₦6,900')
  })

  it('sorts and searches', async () => {
    await mount()
    await setValue([...doc().querySelectorAll('label')].find((l) => l.textContent.startsWith('Sort')).querySelector('select'), 'outstanding_asc')
    expect(names()[0]).toContain('Musa')
    await setValue(doc().querySelector('input[aria-label="Search customers"]'), 'musa')
    expect(names()).toHaveLength(1)
  })

  it('the profile shows transactions with their products, and payments with balance after and reference', async () => {
    await mount()
    await click(doc().querySelector('button[aria-label="Open account of Musa"]'))
    expect(accountPaymentRepository.getReceivableActivity).toHaveBeenCalledWith('biz', 'name:musa')
    const txn = [...doc().querySelectorAll('ul[aria-label="Transactions"] button')].find((b) => b.textContent.includes('Sale TXN-1'))
    await click(txn)
    const items = doc().querySelector('table[aria-label="Items of Sale TXN-1"]').textContent
    expect(items).toContain('Amoxil')
    expect(items).toContain('₦1,500')
    expect(items).toContain('₦3,000')
    const pays = doc().querySelector('table[aria-label="Payments"]').textContent
    expect(pays).toContain('Old balance')
    expect(pays).toContain('Rep One')
    expect(pays).toContain('TRF-77')
    expect(pays).toContain('₦2,000')
  })

  it('records one payment over the chosen transactions, with method, date, reference and a request key', async () => {
    await mount()
    await click(doc().querySelector('button[aria-label="Open account of Musa"]'))
    await click(button('Record payment'))
    await click(doc().querySelector('#acct-alloc-d2-pick'))
    await click(doc().querySelector('#acct-alloc-d1-pick'))
    await setValue(doc().querySelector('input[aria-label="Amount for Sale TXN-1"]'), '1000')
    await setValue(doc().querySelector('#acct-ref'), 'TRF-88')
    expect(doc().textContent).toContain('Total ₦3,000 across 2 transactions')
    await act(async () => { doc().querySelector('#account-payment-form').requestSubmit() }); await settle()
    expect(accountPaymentRepository.recordAccountPayment).toHaveBeenCalledTimes(1)
    const [biz, p] = accountPaymentRepository.recordAccountPayment.mock.calls[0]
    expect(biz).toBe('biz')
    expect(p).toMatchObject({ direction: 'receivable', partyKey: 'name:musa', method: 'Cash', paidOn: businessDate(), reference: 'TRF-88' })
    expect(p.allocations).toEqual([{ id: 'd2', amount: 2000 }, { id: 'd1', amount: 1000 }])   // oldest first, as listed
    expect(p.requestKey).toMatch(/^acct-recv:/)
    expect(toast).toHaveBeenCalledWith('Payment recorded: ₦3,000 across 2 transactions.')
  })

  it('more than a balance is stopped before it is sent', async () => {
    await mount()
    await click(doc().querySelector('button[aria-label="Open account of Musa"]'))
    await click(button('Record payment'))
    await click(doc().querySelector('#acct-alloc-d2-pick'))
    await setValue(doc().querySelector('input[aria-label="Amount for Old balance"]'), '2500')
    await act(async () => { doc().querySelector('#account-payment-form').requestSubmit() }); await settle()
    expect(doc().querySelector('[role="alert"]').textContent).toContain('The amount for Old balance is more than its balance.')
    expect(accountPaymentRepository.recordAccountPayment).not.toHaveBeenCalled()
  })

  it('a failed attempt says why, and trying again sends the same request key (never paid twice)', async () => {
    let calls = 0
    h.pay = async (_b, p) => { calls++; if (calls === 1) throw new Error('Supabase error (400): Sale TXN-1 could not take the full amount; nothing was recorded.'); return { payment_id: 'ap1', amount: 2000, allocations: p.allocations, replayed: true } }
    await mount()
    await click(doc().querySelector('button[aria-label="Open account of Musa"]'))
    await click(button('Record payment'))
    await click(doc().querySelector('#acct-alloc-d2-pick'))
    await act(async () => { doc().querySelector('#account-payment-form').requestSubmit() }); await settle()
    expect(doc().querySelector('[role="alert"]').textContent).toContain('could not take the full amount; nothing was recorded.')
    await act(async () => { doc().querySelector('#account-payment-form').requestSubmit() }); await settle()
    const keys = accountPaymentRepository.recordAccountPayment.mock.calls.map((c) => c[1].requestKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
    expect(toast).toHaveBeenCalledWith('Already recorded: ₦2,000 across 1 transaction.')
  })

  it('a credit sale limits the methods to Cash, Transfer and POS', async () => {
    await mount()
    await click(doc().querySelector('button[aria-label="Open account of Musa"]'))
    await click(button('Record payment'))
    expect([...doc().querySelectorAll('#acct-method option')].map((o) => o.value)).toContain('Cheque')
    await click(doc().querySelector('#acct-alloc-d1-pick'))
    expect([...doc().querySelectorAll('#acct-method option')].map((o) => o.value)).toEqual(['Cash', 'Transfer', 'POS'])
  })

  it('loading failure and not-yet-installed states', async () => {
    accountPaymentRepository.getReceivableAccounts.mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(doc().textContent).toContain("We couldn't load customer accounts.")
    await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''
    accountPaymentRepository.getReceivableAccounts.mockResolvedValueOnce({ available: false, rows: [] })
    await mount()
    expect(doc().textContent).toContain('Customer accounts will be available once the latest CareHub update is installed.')
  })
})
