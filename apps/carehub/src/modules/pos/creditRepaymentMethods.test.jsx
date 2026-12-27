// A customer repays credit by one of the business's own payment methods (carehub_20270442), on every screen that records a
// repayment, down to the request each one sends; and a sale's refund goes back by one (carehub_20270443). Money paid out to
// suppliers keeps the fixed methods, and nothing new is
// offered until the database takes it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const h = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../services/supabase', async (orig) => ({ ...(await orig()), sbFetch: h.fetch, sbFetchWithCount: vi.fn(async () => ({ rows: [], total: 0 })) }))

import CreditCollections from './CreditCollections'
import SaleDetailModal from './SaleDetailModal'
import AccountPaymentForm from '../debts/components/AccountPaymentForm'
import DebtPaymentModal from '../debts/components/DebtPaymentModal'
import Debts from '../debts/Debts'
import { repaymentMethods } from './paymentMethods'
import { RECEIVABLE_METHODS, CREDIT_SALE_METHODS } from '../debts/accountPayments'

const BRAND = { id: 'biz-1' }
const row = (name, sort, o = {}) => ({ id: 'm-' + name, builtin: null, name, icon: 'landmark', is_active: true, show_on_main: false, show_in_more: true, sort_order: sort, ...o })
const SALE = { id: 's1', client_id: 'c1', client_name: 'Bisi Ade', txn_no: 'TXN-1', total: 5000, amount_paid: 1000, balance: 4000, is_credit: true, status: 'completed', payment_method: 'Credit', created_at: '2026-10-01T10:00:00', items: '[]' }
const DEBT = { id: 'd1', business_id: 'biz-1', party_name: 'Bisi Ade', direction: 'owes_us', amount: 900, amount_paid: 0, balance: 900, status: 'pending', source: 'manual', created_at: '2026-10-01T10:00:00' }
let host, root, qc, toast, rows, probe, refundable, answers

beforeEach(() => {
  rows = [row('Moniepoint', 6), row('Old method', 7, { is_active: false }), row('Hidden', 8, { show_in_more: false })]
  probe = async () => []
  refundable = async () => ['Moniepoint', 'USSD']
  answers = {}
  h.fetch.mockReset().mockImplementation(async (url) => {
    if (url.startsWith('pos_payment_methods')) return rows
    if (url === 'debt_payments?select=method_id&limit=1') return probe()
    const rpc = Object.keys(answers).find((k) => url === 'rpc/' + k)
    if (rpc) return answers[rpc]
    if (url === 'rpc/refund_payment_methods') return refundable()
    if (url.startsWith('debts?')) return [{ ...DEBT, id: 'd2', source: 'credit_sale', source_ref: 'TXN-1', amount: 5000, amount_paid: 1000, balance: 4000 }]
    if (url.startsWith('sales?')) return [SALE]
    return []
  })
  localStorage.clear()
  toast = vi.fn()
  for (const m of ['info', 'warn', 'error']) vi.spyOn(console, m).mockImplementation(() => {})
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; qc.clear(); vi.restoreAllMocks() })

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)) }) }
async function render(ui) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>))
  await settle()
}
const $ = (s) => document.querySelector(s)
const options = (s) => [...document.querySelectorAll(s + ' option')].map((o) => o.value).filter(Boolean)
const radios = () => [...document.querySelectorAll('[role="radio"]')].map((b) => b.textContent)
const button = (label) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === label || b.getAttribute('aria-label') === label).at(-1)
const click = async (el) => { await act(async () => el.click()); await settle() }
async function set(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  await act(async () => { el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })
}
const submit = async (form) => { await act(async () => form.requestSubmit()); await settle() }
const sent = (name) => h.fetch.mock.calls.filter(([u]) => u === 'rpc/' + name).map(([, o]) => JSON.parse(o.body))
const credit = () => <CreditCollections brand={BRAND} creditSales={[SALE]} clients={[{ id: 'c1', full_name: 'Bisi Ade' }]} role='Owner' perms={{}} showToast={toast} />
const account = (props = {}) => <AccountPaymentForm brandId='biz-1' direction='receivable' partyKey='client:c1' partyName='Bisi Ade' onPaid={() => {}} onClose={() => {}}
  open={[{ id: 'd2', label: 'Sale TXN-1', date: '2026-10-01', balance: 4000, kind: 'credit_sale' }, { id: 'd1', label: 'Loan', date: '2026-10-02', balance: 900, kind: 'debt' }]} {...props} />

describe('repaying by the business\'s own method', () => {
  it('POS credit: on the customer\'s account', async () => {
    answers.record_customer_payment = { amount: 1500, allocations: [{ sale_id: 's1' }], balance: 2500 }
    await render(credit())
    expect(h.fetch).not.toHaveBeenCalled() // nothing is asked until a repayment is opened
    await click(button('Record payment: Bisi Ade'))
    expect(options('#account-s1-method')).toEqual(['Cash', 'Transfer', 'POS', 'Moniepoint'])
    expect($('#account-s1-method').value).toBe('Cash')
    await set($('#account-s1-amount'), '1500'); await set($('#account-s1-method'), 'Moniepoint')
    await submit($('[role="dialog"] form'))
    expect(sent('record_customer_payment')).toEqual([expect.objectContaining({ p_sale_ids: ['s1'], p_amount: 1500, p_method: 'Moniepoint' })])
  })

  it('POS credit: on one visit', async () => {
    answers.record_sale_payment = { applied: 1000, balance: 3000 }
    await render(credit())
    await click(button('View details: Bisi Ade')); await click(button('Pay this visit'))
    await set($('#credit-s1-amount'), '1000'); await set($('#credit-s1-method'), 'Moniepoint')
    await submit($('#credit-s1-pay form'))
    expect(sent('record_sale_payment')).toEqual([{ p_sale_id: 's1', p_amount: 1000, p_method: 'Moniepoint' }])
  })

  it('a sale\'s own repayment', async () => {
    answers.record_sale_payment = { applied: 500, balance: 3500 }
    await render(<SaleDetailModal show sale={SALE} brand={BRAND} settings={{}} 
      canCorrect corrections={{ refund: true, edit: false, delete: false }} ledgerAvailable showToast={toast} onClose={() => {}} />)
    await click([...document.querySelectorAll('button')].find((b) => /repayment/i.test(b.textContent)))
    expect(radios()).toEqual(['Cash', 'Transfer', 'POS', 'Moniepoint'])
    await click([...document.querySelectorAll('[role="radio"]')].at(-1))
    await set($('input[type="number"]'), '500')
    await click(button('Record repayment'))
    expect(sent('record_sale_payment')).toEqual([{ p_sale_id: 's1', p_amount: 500, p_method: 'Moniepoint' }])
  })

  it('a customer\'s account: with a credit sale ticked it stays chosen, while Cheque and Other go', async () => {
    answers.record_account_payment = { payment_id: 'ap', amount: 4000, allocations: [] }
    await render(account())
    expect(options('#acct-method')).toEqual(['Cash', 'Transfer', 'POS', 'Moniepoint', 'Cheque', 'Other'])
    await set($('#acct-method'), 'Moniepoint')
    await click($('#acct-alloc-d2-pick'))
    expect(options('#acct-method')).toEqual(['Cash', 'Transfer', 'POS', 'Moniepoint'])
    expect($('#acct-method').value).toBe('Moniepoint')
    expect(document.body.textContent).toContain('POS or one of your own methods, on the day')
    await submit($('#account-payment-form'))
    expect(sent('record_account_payment')).toEqual([expect.objectContaining({ p_direction: 'receivable', p_method: 'Moniepoint', p_allocations: [{ id: 'd2', amount: 4000 }] })])
  })

  it('a debt recorded by hand', async () => {
    answers.record_debt_payment = { payment_id: 'x', balance: 600 }
    await render(<DebtPaymentModal brand={BRAND} debt={DEBT} showToast={toast} onClose={() => {}} />)
    expect(options('#debt-d1-method')).toEqual(['Cash', 'Transfer', 'POS', 'Moniepoint', 'Cheque', 'Other'])
    await set($('#debt-d1-amount'), '300'); await set($('#debt-d1-method'), 'Moniepoint')
    await submit($('[role="dialog"] form'))
    expect(sent('record_debt_payment')).toEqual([expect.objectContaining({ p_debt_id: 'd1', p_amount: 300, p_method: 'Moniepoint' })])
  })

  it('Debts: marking a credit sale paid', async () => {
    answers.record_sale_payment = { applied: 4000, balance: 0 }
    await render(<Debts brand={BRAND} role='Owner' perms={{}} />)
    await click(button('Mark paid'))
    expect(radios()).toContain('Moniepoint')
    await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent === 'Moniepoint'))
    await click(button('Mark paid'))
    expect(sent('record_sale_payment')).toEqual([{ p_sale_id: 's1', p_amount: 4000, p_method: 'Moniepoint' }])
  })
})

describe('refunding by the business\'s own method', () => {
  const PAID = { ...SALE, amount_paid: 5000, balance: 0, is_credit: false, payment_method: 'Moniepoint' }
  const open = async () => {
    await render(<SaleDetailModal show sale={PAID} brand={BRAND} settings={{}}
      canCorrect corrections={{ refund: true, edit: false, delete: false }} ledgerAvailable showToast={toast} onClose={() => {}} />)
    expect(sent('refund_payment_methods')).toEqual([]) // nothing is asked until a refund is opened
    await click(button('Refund'))
  }
  const fill = async (method) => {
    await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent === method))
    await set($('input[type="number"]'), '500')
    await set($('input[placeholder^="e.g. Damaged"]'), 'Damaged pack')
    await click(button('Record refund'))
  }
  it('offers them after Cash, Transfer and POS, and sends the one chosen', async () => {
    answers.refund_sale = { refunded: 500, returned: [] }
    await open()
    expect(sent('refund_payment_methods')).toEqual([{ p_business_id: 'biz-1' }])
    expect(radios()).toEqual(['Cash', 'Transfer', 'POS', 'Moniepoint', 'USSD'])
    expect($('[role="radio"][aria-checked="true"]').textContent).toBe('Cash')
    await fill('Moniepoint')
    expect(sent('refund_sale')).toEqual([expect.objectContaining({ p_sale_id: 's1', p_amount: 500, p_method: 'Moniepoint', p_reason: 'Damaged pack' })])
  })
  it('until the database update is applied, and when they cannot be loaded, a refund works as before', async () => {
    answers.refund_sale = { refunded: 500, returned: [] }
    refundable = async () => { throw new Error('Supabase error (404): PGRST202 Could not find the function public.refund_payment_methods') }
    await open()
    expect(radios()).toEqual(['Cash', 'Transfer', 'POS'])
    expect(console.warn).not.toHaveBeenCalled()
    await click(button('Back'))
    refundable = async () => { throw new Error('Failed to fetch') }
    await click(button('Refund'))
    expect(radios()).toEqual(['Cash', 'Transfer', 'POS'])
    await fill('Transfer')
    expect(sent('refund_sale')).toEqual([expect.objectContaining({ p_method: 'Transfer' })])
  })
  it('a method switched off meanwhile: the reason is shown and what was typed stays', async () => {
    await open()
    h.fetch.mockImplementation(async () => { throw new Error('Supabase error (400): That payment method has been switched off. Choose another one') })
    await fill('USSD')
    expect(toast).toHaveBeenCalledWith('That payment method has been switched off. Choose another one', { type: 'error' })
    expect($('input[type="number"]').value).toBe('500')
  })
})

describe('what does not change', () => {
  it('money we owe is paid by the fixed list, and the business\'s methods are not even asked for', async () => {
    await render(<><DebtPaymentModal brand={BRAND} debt={{ ...DEBT, direction: 'we_owe' }} showToast={toast} onClose={() => {}} />{account({ direction: 'payable', partyKey: 'emzor' })}</>)
    expect(options('#debt-d1-method')).toEqual(['Cash', 'Transfer', 'POS', 'Cheque', 'Other'])
    expect(options('#acct-method')).toEqual(['Transfer', 'Cash', 'POS', 'Cheque', 'Other'])
    expect(h.fetch.mock.calls.some(([u]) => u.startsWith('pos_payment_methods'))).toBe(false)
  })
  it('until the database update is applied, and when it cannot be checked, the usual methods are offered', async () => {
    probe = async () => { throw new Error('Supabase error (400): column debt_payments.method_id does not exist') }
    await render(credit())
    await click(button('Record payment: Bisi Ade'))
    expect(options('#account-s1-method')).toEqual(['Cash', 'Transfer', 'POS'])
    await click(button('View details: Bisi Ade'))
    probe = async () => { throw new Error('Failed to fetch') }
    await click(button('Pay this visit'))
    expect(options('#credit-s1-method')).toEqual(['Cash', 'Transfer', 'POS'])
  })
  it('a business with none of its own is not asked about the update', async () => {
    rows = []
    await render(credit())
    await click(button('Record payment: Bisi Ade'))
    expect(options('#account-s1-method')).toEqual(['Cash', 'Transfer', 'POS'])
    expect(h.fetch.mock.calls.some(([u]) => u.startsWith('debt_payments'))).toBe(false)
  })
  it('a method switched off meanwhile: the reason is shown and what was typed stays', async () => {
    await render(credit())
    await click(button('Record payment: Bisi Ade'))
    h.fetch.mockImplementation(async () => { throw new Error('Supabase error (400): That payment method has been switched off. Choose another one') })
    await set($('#account-s1-amount'), '1500'); await set($('#account-s1-method'), 'Moniepoint')
    await submit($('[role="dialog"] form'))
    expect($('[role="dialog"]').textContent).toContain('That payment method has been switched off. Choose another one.')
    expect($('#account-s1-amount').value).toBe('1500')
    expect(toast).not.toHaveBeenCalled()
  })
  it('an own method with the name of a fixed one is listed once', () => {
    expect(repaymentMethods(RECEIVABLE_METHODS, ['cheque', 'USSD'])).toEqual(['Cash', 'Transfer', 'POS', 'cheque', 'USSD', 'Other'])
    expect(repaymentMethods(CREDIT_SALE_METHODS)).toEqual(['Cash', 'Transfer', 'POS'])
  })
})
