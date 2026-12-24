// Supplier payment status and payment-date filtering (carehub_20270420), as the screens use it: instalments with a
// reference and a retry-safe request key, reversing or marking a payment failed, payment activity by the date the money
// moved, and the Purchases list filtered by payment status or by payment date. The database side (what is counted,
// the boundaries, the ledger) is tested in scripts/db-tests/purchasePaymentTracking.pglite.mjs.
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const repo = vi.hoisted(() => ({
  getPage: vi.fn(), getTotals: vi.fn(), getPayments: vi.fn(), recordPayment: vi.fn(), reversePayment: vi.fn(), getPaymentActivity: vi.fn(),
  getSummary: vi.fn(async () => ({})), getSupplierStats: vi.fn(async () => []), getSupplierBalances: vi.fn(async () => []),
  getSuppliers: vi.fn(async () => ({ available: true, rows: [{ supplier_name: 'Emzor' }] })), saveSupplierPhone: vi.fn(),
  getProductStats: vi.fn(async () => []), getHistory: vi.fn(async () => []), getAllPages: vi.fn(async () => []), getById: vi.fn(),
}))
vi.mock('../repositories', () => ({ purchaseRepository: repo }))
vi.mock('../../inventory/repositories', () => ({ productRepository: {} }))
vi.mock('../../debts/repositories', () => ({ debtRepository: {} }))
vi.mock('../../../services/supabase', () => ({ sbFetch: vi.fn(), sbFetchWithCount: vi.fn() }))
vi.mock('../../../lib/utils', async (orig) => ({ ...(await orig()), todayDate: () => '2026-12-19' }))
// The business's day (Africa/Lagos): Saturday 19 December 2026, so "This week" is Monday 14 to Sunday 20 December.
vi.mock('../../../lib/businessDay', async (orig) => ({ ...(await orig()), businessDate: () => '2026-12-19' }))

import Purchases from '../Purchases'
import PaymentActivity, { paymentRowState } from '../PaymentActivity'
import { PurchasePaymentModal, purchaseStatus, purchaseMoney, canBeReversed } from '../SupplierPayments'

let host, root, qc, toast
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await flush() }
const text = () => document.body.textContent
const button = (label) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(label))
async function choose(select, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}
const paymentSelect = () => [...document.body.querySelectorAll('label')].find((l) => l.textContent.startsWith('Payment status'))?.querySelector('select')
function type(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}
const submit = (form) => act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
async function mount(ui) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>))
  await settle()
}

// The brief's example: ₦500,000 supplied on 15 October, paid ₦100,000 (16 Oct), ₦150,000 (18 Dec), ₦100,000 (19 Dec).
const purchase = { id: 'p1', supplier_name: 'Emzor', product_name: 'Amoxil', total_cost: 500000, amount_paid: 350000, balance: 150000, status: 'partial', supply_date: '2026-10-15',
  paid_valid: 350000, outstanding: 150000, payment_status: 'partial', payment_count: 3, last_paid_on: '2026-12-19' }
const pay = (id, amount, paid_on, extra = {}) => ({ id, purchase_id: 'p1', supplier_name: 'Emzor', amount, method: 'Transfer', kind: 'payment', status: 'valid', paid_on,
  created_at: paid_on + 'T10:00:00Z', staff_name: 'Ada', reference: null, product_name: 'Amoxil', purchase_date: '2026-10-15', purchase_total: 500000,
  purchase_paid: 350000, purchase_outstanding: 150000, purchase_payment_status: 'partial', ...extra })
const history = [pay('x3', 100000, '2026-12-19', { reference: 'TRF-77' }), pay('x2', 150000, '2026-12-18'), pay('x1', 100000, '2026-10-16')]
const activity = (rows, summary = {}) => ({ available: true, rows, total: rows.length,
  summary: { payments_count: rows.length, paid_total: rows.reduce((t, r) => t + r.amount, 0), reversed_total: 0, reversed_count: 0, purchases_paid: 1, by_method: [], ...summary } })
const notDeployed = (what) => new Error(`Supabase error (404): Could not find the ${what} in the schema cache`)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  toast = vi.fn()
  repo.getPayments.mockResolvedValue(history)
  repo.getPage.mockResolvedValue([purchase])
  repo.getTotals.mockResolvedValue([{ purchase_count: 1, total_amount: 500000, total_paid: 350000, total_owed: 150000, paid_count: 4, partial_count: 1, unpaid_count: 2, period_paid: 250000 }])
  repo.getPaymentActivity.mockResolvedValue(activity(history.slice(0, 2)))
})
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = undefined; host = undefined; qc.clear() })

describe('payment status and figures', () => {
  it('reads the status from the payments themselves when the database sends it (D1–D3)', () => {
    expect(purchaseStatus({ payment_status: 'partial', balance: 0, status: 'paid' }).label).toBe('Part paid')
    expect(purchaseStatus({ payment_status: 'unpaid', amount_paid: 100, status: 'partial' }).label).toBe('Unpaid')
    expect(purchaseStatus({ payment_status: 'paid' }).label).toBe('Paid')
    // An older database: the purchase's own figures.
    expect(purchaseStatus({ balance: 100, amount_paid: 50 }).label).toBe('Part paid')
  })

  it('total, paid and outstanding come from the payment transactions where present (D4)', () => {
    expect(purchaseMoney(purchase)).toEqual({ total: 500000, paid: 350000, balance: 150000 })
    expect(purchaseMoney({ total_cost: 900, amount_paid: 900, balance: 0, paid_valid: 400, outstanding: 500 })).toEqual({ total: 900, paid: 400, balance: 500 })
    expect(purchaseMoney({ total_cost: 900, amount_paid: 300, balance: 600 })).toEqual({ total: 900, paid: 300, balance: 600 })
  })

  it('only a valid payment can be reversed; corrections, reversals and rows without a status cannot', () => {
    expect(canBeReversed(pay('a', 1, '2026-12-01'))).toBe(true)
    expect(canBeReversed(pay('a', 1, '2026-12-01', { status: 'reversed' }))).toBe(false)
    expect(canBeReversed(pay('a', 1, '2026-12-01', { kind: 'correction' }))).toBe(false)
    expect(canBeReversed(pay('a', -1, '2026-12-01', { kind: 'reversal' }))).toBe(false)
    expect(canBeReversed({ id: 'old', kind: 'payment', amount: 5 })).toBe(false)
    expect(paymentRowState(pay('a', 1, 'x', { status: 'failed' })).label).toBe('Failed')
    expect(paymentRowState(pay('a', -1, 'x', { kind: 'reversal' })).label).toBe('Reversal')
  })
})

describe('Recording an instalment (D5, D11)', () => {
  it('each instalment is its own payment with a reference; the history lists them all with who recorded them', async () => {
    repo.recordPayment.mockResolvedValue({ amount: 50000, balance: 100000, replayed: false })
    const onClose = vi.fn()
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} staffName='Ada' showToast={toast} onClose={onClose} />)
    expect(document.querySelectorAll('ul[aria-label="Payment history"] li')).toHaveLength(3)
    expect(text()).toContain('Ref TRF-77')
    expect(text()).toContain('by Ada')
    expect(document.querySelector('#purchase-p1-date').getAttribute('max')).toBe('2026-12-19')
    await act(async () => type(document.querySelector('#purchase-p1-amount'), '50000'))
    await act(async () => type(document.querySelector('#purchase-p1-reference'), 'TRF-88'))
    await submit(document.querySelector('form[aria-label="Record a payment"]'))
    await settle()
    expect(repo.recordPayment).toHaveBeenCalledWith('p1', expect.objectContaining({ amount: 50000, reference: 'TRF-88', requestKey: expect.stringMatching(/^pay:/) }))
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('still owed'), { type: 'success' })
    expect(onClose).toHaveBeenCalled()
  })

  it('a retry after a lost answer sends the same request key, and a replayed answer says nothing was added twice', async () => {
    repo.recordPayment.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce({ amount: 20000, balance: 130000, replayed: true })
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} staffName='Ada' showToast={toast} onClose={() => {}} />)
    await act(async () => type(document.querySelector('#purchase-p1-amount'), '20000'))
    const form = document.querySelector('form[aria-label="Record a payment"]')
    await submit(form); await settle()
    expect(document.querySelector('#purchase-p1-amount-error').textContent).toMatch(/couldn't record the payment/)
    await submit(form); await settle()
    const [first, second] = repo.recordPayment.mock.calls.map((c) => c[1].requestKey)
    expect(first).toBeTruthy()
    expect(second).toBe(first)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('already recorded'), { type: 'info' })
  })

  it('a refusal from the database (over the balance) is shown and nothing is recorded twice', async () => {
    repo.recordPayment.mockRejectedValue(new Error('Supabase error (400): The amount is more than the balance of 150,000.00.'))
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} staffName='Ada' showToast={toast} onClose={() => {}} />)
    await act(async () => type(document.querySelector('#purchase-p1-amount'), '1000'))
    await submit(document.querySelector('form[aria-label="Record a payment"]')); await settle()
    expect(document.querySelector('#purchase-p1-amount-error').textContent).toContain('more than the balance')
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('Reversing or marking a payment failed (D9, D10)', () => {
  it('is offered only to those allowed, needs a reason, keeps the payment and sends one request key', async () => {
    repo.reversePayment.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce({ payment_id: 'x2', outcome: 'failed', amount: 150000, replayed: false })
    const onPaid = vi.fn(), onClose = vi.fn()
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} staffName='Ada' showToast={toast} onPaid={onPaid} onClose={onClose} canReverse />)
    const offers = [...document.querySelectorAll('ul[aria-label="Payment history"] button')].filter((b) => b.textContent === 'Reverse or mark failed')
    expect(offers).toHaveLength(3)
    await act(async () => offers[1].click())
    const form = document.querySelector('form[aria-label="Reverse or mark a payment failed"]')
    expect(form.textContent).toContain('₦150,000')
    expect(document.querySelector('[role="radio"][aria-checked="true"]').textContent).toContain('Failed')
    await submit(form); await settle()
    expect(text()).toContain('Say why')
    expect(repo.reversePayment).not.toHaveBeenCalled()
    await act(async () => type(document.querySelector('#reverse-x2-reason'), 'Transfer bounced'))
    await submit(form); await settle()
    expect(text()).toMatch(/couldn't change the payment/)
    await submit(form); await settle()
    const keys = repo.reversePayment.mock.calls.map((c) => c[1].requestKey)
    expect(repo.reversePayment).toHaveBeenCalledWith('x2', { reason: 'Transfer bounced', outcome: 'failed', requestKey: expect.stringMatching(/^rev:/), staffName: 'Ada' })
    expect(keys[1]).toBe(keys[0])
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('marked failed'), { type: 'success' })
    expect(onPaid).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('is not offered without the permission, nor on a reversed payment; a reversed payment stays listed with its reason', async () => {
    repo.getPayments.mockResolvedValue([pay('x2', 150000, '2026-12-18', { status: 'failed', reversal_reason: 'Transfer bounced' }), pay('r1', -150000, '2026-12-19', { kind: 'reversal' })])
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} showToast={toast} onClose={() => {}} canReverse />)
    expect(button('Reverse or mark failed')).toBeUndefined()
    expect(text()).toContain('Failed')
    expect(text()).toContain('Failed: Transfer bounced')
    expect(text()).toContain('−₦150,000')
    await act(async () => root.unmount()); host.remove()
    repo.getPayments.mockResolvedValue(history)
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} showToast={toast} onClose={() => {}} />)
    expect(button('Reverse or mark failed')).toBeUndefined()
  })

  it('a refusal (already reversed elsewhere) is shown in the form', async () => {
    repo.reversePayment.mockRejectedValue(new Error('Supabase error (400): This payment is already marked as reversed.'))
    await mount(<PurchasePaymentModal brand={{ id: 'B1' }} purchase={purchase} showToast={toast} onClose={() => {}} canReverse />)
    await act(async () => button('Reverse or mark failed').click())
    await act(async () => type(document.querySelector('#reverse-x3-reason'), 'Recorded twice'))
    await act(async () => document.querySelector('[role="radio"][aria-checked="false"]').click())
    await submit(document.querySelector('form[aria-label="Reverse or mark a payment failed"]')); await settle()
    expect(repo.reversePayment).toHaveBeenCalledWith('x3', expect.objectContaining({ outcome: 'reversed' }))
    expect(text()).toContain('already marked as reversed')
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('Payment activity: by the date the money moved (D6–D8, D12)', () => {
  const lastCall = () => repo.getPaymentActivity.mock.calls.at(-1)[1]

  it('Today, Yesterday and This week ask for those payment dates in the business day; an old purchase shows as that instalment', async () => {
    await mount(<PaymentActivity brand={{ id: 'B1' }} showToast={toast} onOpenPurchase={vi.fn()} />)
    expect(lastCall()).toMatchObject({ from: '2026-12-01', to: '2026-12-31', offset: 0 })
    await act(async () => button('Today').click()); await settle()
    expect(lastCall()).toMatchObject({ from: '2026-12-19', to: '2026-12-19' })
    await act(async () => button('Yesterday').click()); await settle()
    expect(lastCall()).toMatchObject({ from: '2026-12-18', to: '2026-12-18' })
    await act(async () => button('This week').click()); await settle()
    expect(lastCall()).toMatchObject({ from: '2026-12-14', to: '2026-12-20' })
    const rows = [...document.querySelectorAll('tbody tr')].map((r) => r.textContent)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain('2026-12-19')
    expect(rows[0]).toContain('Supplied 2026-10-15')
    expect(rows[0]).toContain('Part paid')
    expect(rows[0]).toContain('₦150,000 owed')
    expect(text()).toContain('Payments dated week of 14 Dec 2026 to 20 Dec 2026')
    expect(text()).toContain('₦250,000')
  })

  it('summary figures say what they count; reversed or failed payments are shown apart, not as paid', async () => {
    repo.getPaymentActivity.mockResolvedValue(activity([pay('x2', 150000, '2026-12-18', { status: 'failed' }), pay('x3', 100000, '2026-12-19')],
      { payments_count: 1, paid_total: 100000, reversed_total: 150000, reversed_count: 1 }))
    await mount(<PaymentActivity brand={{ id: 'B1' }} showToast={toast} />)
    const cardText = (label) => [...host.querySelectorAll('div')].find((d) => d.textContent.startsWith(label) && d.textContent.length < label.length + 80)?.textContent
    expect(cardText('Paid to suppliers')).toMatch(/₦100,000/)
    expect(cardText('Reversed or failed')).toMatch(/₦150,000/)
    expect(cardText('Reversed or failed')).toMatch(/1 payment not counted/)
    expect(host.querySelector('tbody').textContent).toContain('Failed')
  })

  it('supplier, method and search narrow the same request; the reverse action follows the permission', async () => {
    await mount(<PaymentActivity brand={{ id: 'B1' }} suppliers={[{ key: 'emzor', name: 'Emzor' }]} showToast={toast} />)
    expect(button('Reverse…')).toBeUndefined()
    const selects = host.querySelectorAll('select')
    await act(async () => type(selects[0], 'emzor')); await settle()
    await act(async () => type(selects[1], 'Cheque')); await settle()
    expect(lastCall()).toMatchObject({ supplierKey: 'emzor', method: 'Cheque' })
    await act(async () => root.unmount()); host.remove()
    await mount(<PaymentActivity brand={{ id: 'B1' }} canReverse showToast={toast} />)
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Reverse…')).toHaveLength(2)
  })

  it('empty, failed and not-yet-deployed states', async () => {
    repo.getPaymentActivity.mockResolvedValue(activity([]))
    await mount(<PaymentActivity brand={{ id: 'B1' }} showToast={toast} />)
    expect(text()).toContain('No supplier payments')
    expect(text()).toContain('Unpaid purchases are listed under Purchases')
    await act(async () => root.unmount()); host.remove(); qc.clear()
    repo.getPaymentActivity.mockRejectedValue(new Error('Failed to fetch'))
    await mount(<PaymentActivity brand={{ id: 'B1' }} showToast={toast} />)
    expect(text()).toContain("couldn't load the supplier payments")
    await act(async () => root.unmount()); host.remove(); qc.clear()
    repo.getPaymentActivity.mockResolvedValue({ available: false, rows: [], total: 0, summary: {} })
    await mount(<PaymentActivity brand={{ id: 'B1' }} showToast={toast} />)
    expect(text()).toContain('Payment activity is not available yet')
  })
})

describe('Purchases list: payment status and payment date (D1–D3, D6, D8)', () => {
  const page = () => <Purchases brand={{ id: 'B1' }} role='Owner' perms={{}} products={[]} setProducts={vi.fn()} catalog={{ status: 'ready', reload: vi.fn() }} staffName='Ada' />
  const lastPage = () => repo.getPage.mock.calls.at(-1)[1]

  it('the Payment status select (carehub_20270412) shows counts and asks the server for that status; the columns use the payment figures', async () => {
    repo.getPage.mockResolvedValue([{ ...purchase, amount_paid: 999, balance: 1 }])
    await mount(page())
    expect([...paymentSelect().options].map((o) => o.textContent)).toEqual(['All payment statuses', 'Paid (4)', 'Partially paid (1)', 'Unpaid (2)'])
    const row = host.querySelector('tbody tr').textContent
    expect(row).toContain('₦350,000')
    expect(row).toContain('₦150,000')
    expect(row).toContain('Part paid')
    await choose(paymentSelect(), 'unpaid')
    expect(lastPage()).toMatchObject({ paymentStatus: 'unpaid' })
    expect(repo.getTotals.mock.calls.at(-1)[1]).toMatchObject({ paymentStatus: 'unpaid' })
    expect(text()).not.toContain('Part paid (')   // one status filter only: no second set of buttons
  })

  it('by payment date the period goes to the payment dates, not the supply date, and the period paid is shown', async () => {
    await mount(page())
    await act(async () => button('Payment date').click()); await settle()
    let f = lastPage()
    expect(f.from).toBeUndefined()
    expect(f.paidTo).toBe('2026-12-19')   // "All time" by payment date: any payment up to today
    await act(async () => button('Yesterday').click()); await settle()
    f = lastPage()
    expect(f).toMatchObject({ paidFrom: '2026-12-18', paidTo: '2026-12-18' })
    expect(f.from).toBeUndefined()
    expect(text()).toContain('Paid in period')
    expect(text()).toContain('Instalments dated 18 Dec 2026')
    expect(text()).toContain('whenever they were supplied')
  })

  it('with carehub_20270412 but not 20270420, the payment-date period switches back to supply date and says so; the status filter keeps working', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    repo.getPage.mockImplementation(async (_b, f) => { if (f.paidFrom || f.paidTo) throw notDeployed('function public.get_purchases_page'); return [purchase] })
    repo.getTotals.mockImplementation(async (_b, f) => { if (f?.paidFrom || f?.paidTo) throw notDeployed('function public.get_purchase_totals'); return [{ purchase_count: 1 }] })
    await mount(page())
    await act(async () => button('Payment date').click()); await settle()
    expect(text()).toContain('Filtering by payment date becomes available once the latest database update is applied. The period applies to the supply date.')
    expect(button('Payment date').disabled).toBe(true)
    expect(host.querySelector('tbody tr')).toBeTruthy()
    expect(lastPage().paidFrom).toBeUndefined()
    expect(lastPage().paidTo).toBeUndefined()
    await choose(paymentSelect(), 'paid')
    expect(paymentSelect().disabled).toBe(false)
    expect(lastPage()).toMatchObject({ paymentStatus: 'paid' })
    expect(warn).toHaveBeenCalledWith('[purchases] payment-date filter not deployed yet; filtering by supply date')
    warn.mockRestore()
  })

  it('the Payment activity tab lists the instalments, not the purchases', async () => {
    await mount(page())
    await act(async () => [...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === 'Payment activity').click()); await settle()
    expect(repo.getPaymentActivity).toHaveBeenCalled()
    expect(text()).toContain('Every supplier payment by the date it was made')
    expect(text()).not.toContain('Total Purchases')
  })
})
