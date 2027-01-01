// Financial Reports: search the period's transactions, open one in full, and
// edit / refund / delete it — the Owner only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { currentMonth } from '../../lib/utils'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// In the current month in Lagos, as the page counts it: not this computer's.
const iso = (d, h = 10) => `${currentMonth()}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00`
const h = vi.hoisted(() => ({ sales: [], remove: vi.fn(), correct: vi.fn(), refund: vi.fn(), returned: [], conditionsSupported: false, lines: [], correctPayment: vi.fn(), getReturned: vi.fn(), reloadCatalog: vi.fn(), createClient: vi.fn() }))

vi.mock('../pos/repositories', () => ({
  saleRepository: {
    getSince: vi.fn(async () => h.sales),
    getOpen: vi.fn(async () => []),
    history: vi.fn(async () => [{ id: 'a1', action: 'sale.edited', actor_type: 'owner', created_at: '2026-10-20T08:00:00Z', metadata: { reason: 'typo at till', before: { total: 900 }, after: { total: 800 } } }]),
    correct: h.correct,
    correctPayment: h.correctPayment,
    remove: h.remove,
  },
  paymentRepository: {
    getRange: vi.fn(async () => { if (h.lines === 'fail') throw new Error('offline'); return { available: true, rows: h.lines } }),
    getForSales: vi.fn(async () => []),
    canCorrectAmounts: vi.fn(async () => true),
    getForSale: vi.fn(async () => [{ id: 'p1', kind: 'sale', method: 'Cash', amount: 1500, received_at: '2026-10-20T08:00:00Z', staff_name: 'Bisi' }]),
    refund: h.refund,
    getReturned: h.getReturned,
    // As the repository does: the sale_return_lines rows, or (table not deployed) the restock movements.
    getReturnLines: vi.fn(async (...a) => ({ conditionsSupported: h.conditionsSupported, rows: await h.getReturned(...a) })),
    recordCollection: vi.fn(),
  },
  isMissingObject: () => false,
}))
vi.mock('../expenses/repositories', () => ({ expenseRepository: { getAll: vi.fn(async () => []), getInPeriod: vi.fn(async () => []), getUnpaid: vi.fn(async () => []) } }))
vi.mock('../purchases/repositories', () => ({ purchaseRepository: { getAll: vi.fn(async () => []) } }))
vi.mock('../adr/repositories', () => ({ adrReportRepository: { getReports: vi.fn(async () => []) } }))
// Personnel cost (carehub_20270421) not applied in these tests: the report reads as before (Reports.personnel.test.jsx).
vi.mock('../hr/repositories/payrollRepository', () => ({ payrollRepository: { personnelCosts: vi.fn(async () => ({ available: false, allowed: false })) } }))
vi.mock('../../hooks/queries', () => ({
  // After a correction the page refreshes its sales figures (useInvalidateSalesReport).
  invalidateSalesFigures: vi.fn(),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: [{ id: 'c1', full_name: 'Ada Okafor', phone: '0803 111 2222', email: 'ada@x.test' }] })),
  // Edit sale offers "Add a new customer" (useAddCustomer, shared with the POS till).
  useCreateClient: vi.fn(() => ({ mutateAsync: h.createClient })),
}))
vi.mock('../inventory/hooks/useProductCatalog', () => ({ useProductCatalog: vi.fn(() => ({ products: [{ id: 'p9', name: 'Vitamin C', price: 300 }], reload: h.reloadCatalog })) }))
vi.mock('../../hooks/usePlanGate', () => ({ usePlanGate: () => ({ allow: () => true }) }))

import Reports from './Reports.jsx'

const BRAND = { id: 'biz-1', name: 'Pharm Tama' }
const sale = (o) => ({ business_id: 'biz-1', is_on_hold: false, status: null, subtotal: o.total, discount: 0, amount_paid: o.total, balance: 0, payment_method: 'Cash', refunded_amount: 0, items: '[]', ...o })

let host, root
const buttons = () => [...host.querySelectorAll('button')]
const labels = () => buttons().map((b) => b.textContent.trim())
const rowFor = (txn) => buttons().find((b) => (b.getAttribute('aria-label') || '').startsWith('Open ' + txn))
async function click(el) { await act(async () => { el.click() }) }
async function type(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function mount(role) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<QueryClientProvider client={qc}><Reports brand={BRAND} role={role} perms={{}} embedded /></QueryClientProvider>) })
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
}

beforeEach(() => {
  h.sales = [
    sale({ id: 's1', txn_no: 'TXN-1001', client_id: 'c1', client_name: 'Ada Okafor', total: 1500, subtotal: 1500, created_at: iso(2),
      items: JSON.stringify([{ id: 'p1', name: 'Paracetamol 500mg', price: 750, qty: 2 }]), staff_name: 'Bisi' }),
    sale({ id: 's2', txn_no: 'TXN-1002', client_name: 'Bola Ade', total: 25000, subtotal: 25000, amount_paid: 10000, balance: 15000, is_credit: true, payment_method: 'Credit', created_at: iso(2, 11) }),
    sale({ id: 's3', txn_no: 'TXN-1003', client_name: 'Chidi', total: 800, subtotal: 800, refunded_amount: 300, created_at: iso(2, 12) }),
    // None of these is a sale:
    sale({ id: 'x1', txn_no: 'HLD-1', client_name: 'Held Person', total: 777, is_on_hold: true, created_at: iso(2) }),
    sale({ id: 'x2', txn_no: 'TXN-DEL', client_name: 'Deleted Person', total: 999, status: 'deleted', created_at: iso(2) }),
    sale({ id: 'x3', txn_no: 'TXN-RES', client_name: 'Resumed Person', total: 555, status: 'resumed', created_at: iso(2) }),
  ]
  h.remove.mockReset().mockResolvedValue({}); h.correct.mockReset().mockResolvedValue({}); h.refund.mockReset().mockResolvedValue({}); h.reloadCatalog.mockReset()
  h.returned = []
  h.lines = []
  h.correctPayment.mockReset()
  h.conditionsSupported = false
  h.getReturned.mockReset().mockImplementation(async () => h.returned)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Revenue by payment method', () => {
  const bars = () => [...host.querySelectorAll('[aria-label="Revenue by payment method"]')].map((x) => x.textContent).join(' ')
  // Two reads in a row (the sales, then their payments).
  const added = () => vi.waitFor(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 10)) }); expect(host.textContent).not.toContain('Adding up the payments') })
  const split = () => sale({ id: 's9', txn_no: 'TXN-1009', client_name: 'Dayo', total: 35000, amount_paid: 30000, balance: 5000, is_credit: true, payment_method: 'Split', payment_split: JSON.stringify({ Cash: 10000, Transfer: 15000, POS: 5000 }), created_at: iso(2) })

  it('a part-paid split counts under each tender and its balance as credit, adding up to total revenue', async () => {
    h.sales = [split()]
    h.lines = [['Cash', 10000], ['Transfer', 15000], ['POS', 5000]].map(([method, amount], i) => ({ id: 'l' + i, sale_id: 's9', kind: 'sale', method, amount }))
    await mount('Owner'); await added()
    expect(host.textContent).toContain('₦35,000 after refunds')
    for (const t of ['Cash₦10,000', 'Bank Transfer₦15,000', 'POS (Card)₦5,000', 'Credit outstanding₦5,000']) expect(bars()).toContain(t)
    expect(bars()).not.toContain('₦35,000')
  })

  it('says so when the payment records cannot be read, and uses what the sale recorded', async () => {
    h.sales = [split()]; h.lines = 'fail'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mount('Owner'); await added()
    expect(host.textContent).toContain('The payment records could not be read')
    expect(bars()).toContain('Bank Transfer₦15,000')
  })
})

describe('Edit Payment Method from Financial Reports', () => {
  const btn = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === name)
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  const submit = async (name) => { await act(async () => { document.querySelector('#sale-payment-form').requestSubmit(btn(name)) }); await settle() }

  it('changes Cash to Bank Transfer after a confirmation, then every figure is read again', async () => {
    h.lines = [{ id: 'p1', sale_id: 's1', kind: 'sale', method: 'Cash', amount: 1500 }]
    h.correctPayment.mockImplementation(async () => {
      h.sales = h.sales.map((s) => (s.id === 's1' ? { ...s, payment_method: 'Transfer', edited_at: '2026-12-25T10:00:00Z' } : s))
      h.lines = [{ id: 'p1', sale_id: 's1', kind: 'sale', method: 'Transfer', amount: 1500 }]
      return { payment_method: 'Transfer', amount_paid: 1500, balance: 0, unchanged: false }
    })
    await mount('Owner')
    await click(rowFor('TXN-1001')); await settle()
    await click(btn('Edit Payment Method')); await settle()
    await click(document.querySelector('input[name="sale-payment-method"][value="Transfer"]'))
    await type(document.querySelector('#sale-payment-reason'), 'Paid by transfer')
    await submit('Review change')
    expect(h.correctPayment).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Change TXN-1001 from Cash to Bank Transfer?')
    await submit('Confirm change')
    expect(h.correctPayment).toHaveBeenCalledTimes(1)
    expect(h.correctPayment).toHaveBeenCalledWith('s1', { method: 'Transfer', allocations: [{ method: 'Transfer', amount: 1500 }], reason: 'Paid by transfer', expected: { method: 'Cash', amount_paid: 1500, balance: 0 } })
    expect(document.body.textContent).toContain('Payment changed to Bank Transfer: ₦1,500 paid, nothing owed')
    expect(h.correct).not.toHaveBeenCalled()
    expect(h.reloadCatalog).not.toHaveBeenCalled() // no stock moved
  })

  it('is not offered to someone who can only see the report', async () => {
    await mount('Manager')
    await click(rowFor('TXN-1001')); await settle()
    expect(btn('Reprint')).toBeTruthy()
    expect(btn('Edit Payment Method')).toBeFalsy()
  })
})

describe('Financial Reports transactions', () => {
  it('lists completed sales only: held, deleted and resumed rows are not transactions', async () => {
    await mount('Owner')
    for (const t of ['TXN-1001', 'TXN-1002', 'TXN-1003']) expect(rowFor(t)).toBeTruthy()
    expect(host.textContent).not.toMatch(/Held Person|Deleted Person|Resumed Person/)
    expect(host.textContent).toContain('3 in this period')
  })

  it('revenue is net of refunds', async () => {
    await mount('Owner')
    // 1500 + 25000 + (800 - 300)
    expect(host.textContent).toContain('₦27,000')
  })

  it('searches by customer, receipt number and amount, and clears', async () => {
    await mount('Owner')
    const box = host.querySelector('input[aria-label="Search transactions"]')
    await type(box, 'okafor'); expect(rowFor('TXN-1001') && !rowFor('TXN-1002') && !rowFor('TXN-1003')).toBeTruthy()
    expect(host.textContent).toContain('1 of 3 match')
    await type(box, '1003'); expect(rowFor('TXN-1003') && !rowFor('TXN-1001')).toBeTruthy()
    await type(box, '25,000'); expect(rowFor('TXN-1002') && !rowFor('TXN-1001')).toBeTruthy()
    await type(box, 'nobody here'); expect(host.textContent).toContain('No transactions match')
    await click(host.querySelector('button[aria-label="Clear search"]'))
    expect(rowFor('TXN-1001') && rowFor('TXN-1002') && rowFor('TXN-1003')).toBeTruthy()
  })

  it('the Owner opens a transaction in full and can Edit, Refund and Delete', async () => {
    await mount('Owner')
    await click(rowFor('TXN-1001'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    const text = document.body.textContent
    for (const part of ['Ada Okafor', '0803 111 2222', 'ada@x.test', 'Paracetamol 500mg', '×2', 'Total', 'Paid', 'Payments', 'Paid at the till', 'Change history', 'typo at till']) {
      expect(text, part).toContain(part)
    }
    const all = [...document.body.querySelectorAll('button')].map((b) => b.textContent.trim())
    for (const a of ['Reprint', 'Edit', 'Refund', 'Delete']) expect(all).toContain(a)
  })

  it('Delete needs a reason, then calls the owner function', async () => {
    await mount('Owner')
    await click(rowFor('TXN-1001'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    const btn = (t) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === t)
    await click(btn('Delete'))
    await click(btn('Delete sale'))
    expect(h.remove).not.toHaveBeenCalled() // no reason yet
    await type(document.body.querySelector('input[placeholder^="e.g. Duplicate"]'), 'Duplicate entry')
    await click(btn('Delete sale'))
    expect(h.remove).toHaveBeenCalledWith('s1', 'Duplicate entry')
    // Deleting returns the sale's stock: the shared product catalog (Inventory's figures) is read again.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(h.reloadCatalog).toHaveBeenCalledTimes(1)
  })

  it('Edit previews the new totals and sends server-checked lines with a reason', async () => {
    await mount('Owner')
    await click(rowFor('TXN-1001'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    const btn = (t) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === t)
    await click(btn('Edit'))
    await type(document.body.querySelector('input[aria-label="Quantity for Paracetamol 500mg"]'), '1')
    // The before/after totals: 1,500 before, 750 after, 750 received above the new total.
    const totals = document.body.querySelector('table[aria-label="Totals before and after the edit"]')
    expect(totals.textContent).toContain('₦1,500')
    expect(totals.textContent).toContain('₦750')
    expect(totals.textContent).toContain('Refund due')
    await type(document.body.querySelector('#sale-edit-reason-input'), 'Customer took one pack')
    h.correct.mockResolvedValueOnce({ sale_id: 's1', unchanged: false, total: 750, balance: 0, overpaid: 750, before: { total: 1500 }, after: { client_name: 'Ada Okafor' },
      line_changes: [{ change: 'changed', name: 'Paracetamol 500mg', qty_before: 2, qty_after: 1 }], corrections: [] })
    await click(btn('Save changes'))
    expect(h.correct).toHaveBeenCalledTimes(1)
    const [id, body] = h.correct.mock.calls[0]
    expect(id).toBe('s1')
    expect(body).toMatchObject({ discount: 0, clientId: 'c1', clientName: 'Ada Okafor', reason: 'Customer took one pack', paymentMethods: [] })
    expect(body.notes).toBeUndefined()
    expect(body.items).toEqual([{ id: 'p1', name: 'Paracetamol 500mg', price: 750, qty: 1 }])
    // The edit moved stock by the difference: the catalog is read again.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(h.reloadCatalog).toHaveBeenCalledTimes(1)
  })

  it('a payment-method correction sends only that, re-reads the payments at once and moves no stock', async () => {
    const { paymentRepository } = await import('../pos/repositories')
    await mount('Owner')
    await click(rowFor('TXN-1001'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    const btn = (t) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === t)
    await click(btn('Edit'))
    const select = document.body.querySelector('#sale-edit-pay-0')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'Transfer')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Will be corrected: Cash → Bank Transfer')
    await type(document.body.querySelector('#sale-edit-reason-input'), 'Customer paid by transfer')
    const readsBefore = paymentRepository.getForSale.mock.calls.length
    paymentRepository.getForSale.mockResolvedValueOnce([{ id: 'p1', kind: 'sale', method: 'Transfer', amount: 1500, allocations: [{ method: 'Transfer', amount: 1500 }],
      original_method: 'Cash', method_corrected: true, received_at: '2026-10-20T08:00:00Z', staff_name: 'Bisi' }])
    h.correct.mockResolvedValueOnce({ sale_id: 's1', unchanged: false, total: 1500, balance: 0, overpaid: 0, before: { total: 1500, client_name: 'Ada Okafor' }, after: { client_name: 'Ada Okafor' },
      line_changes: [], corrections: [{ kind: 'sale', amount: 1500, from_allocations: [{ method: 'Cash', amount: 1500 }], to_allocations: [{ method: 'Transfer', amount: 1500 }] }] })
    await click(btn('Save changes'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(h.correct).toHaveBeenCalledTimes(1)
    expect(h.correct.mock.calls[0][1]).toMatchObject({ paymentMethods: [{ payment_id: 'p1', method: 'Transfer', expected: 'Cash' }], notes: undefined })
    expect(paymentRepository.getForSale.mock.calls.length).toBeGreaterThan(readsBefore)
    expect(document.body.textContent).toContain('corrected from Cash')
    expect(document.body.textContent).toContain('payment of ₦1,500 corrected from Cash to Bank Transfer')
    expect(h.reloadCatalog).not.toHaveBeenCalled()
  })

  it('a money-only refund (no items returned) does not read the product catalog again', async () => {
    await mount('Owner')
    await click(rowFor('TXN-1001'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    const btn = (t) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === t)
    await click(btn('Refund'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    await type(document.body.querySelector('input[type="number"][min="0"]:not([aria-label])'), '500')
    await type(document.body.querySelector('input[placeholder^="e.g. Damaged"]'), 'Damaged pack')
    await click(btn('Record refund'))
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(h.refund).toHaveBeenCalledTimes(1)
    expect(h.reloadCatalog).not.toHaveBeenCalled()
  })

  describe('Refund puts returned items back into stock', () => {
    const AMOX = '11111111-1111-4111-8111-111111111111'
    const PARA = '22222222-2222-4222-8222-222222222222'
    const btn = (t) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === t)
    const field = (label) => document.body.querySelector(`input[aria-label^="${label}"]`)
    async function openRefund() {
      h.sales = [sale({ id: 's9', txn_no: 'TXN-2001', client_name: 'Ada Okafor', total: 2600, subtotal: 2600, created_at: iso(2),
        items: JSON.stringify([{ id: AMOX, name: 'Amoxil', price: 1000, qty: 2 }, { id: PARA, name: 'Paracetamol', price: 200, qty: 3 }]) })]
      await mount('Owner')
      await click(rowFor('TXN-2001'))
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
      await click(btn('Refund'))
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    }

    it('lists the sale\'s items; picking returned quantities suggests the amount and sends them with the refund', async () => {
      h.refund.mockResolvedValue({ refunded: 1500, returned: [{ product_id: AMOX, name: 'Amoxil', qty: 2 }] })
      await openRefund()
      expect(document.body.textContent).toContain('Items returned to stock')
      expect(document.body.textContent).toContain('No items picked: money only, stock unchanged.')
      await click(document.body.querySelector('button[aria-label="One more Amoxil returned"]'))
      await click(document.body.querySelector('button[aria-label="One more Amoxil returned"]'))
      await click(document.body.querySelector('button[aria-label="One more Amoxil returned"]')) // capped at the 2 sold
      expect(field('Quantity of Amoxil returned').value).toBe('2')
      expect(document.body.textContent).toContain('Back to stock with this refund: 2 × Amoxil.')
      // 2 × ₦1,000 = ₦2,000, but the payments ledger (mocked above) holds ₦1,500: never suggest more than can be refunded.
      expect(document.body.querySelector('input[type="number"][min="0"]:not([aria-label])').value).toBe('1500')
      await type(document.body.querySelector('input[placeholder^="e.g. Damaged"]'), 'Wrong strength bought')
      await click(btn('Record refund'))
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
      expect(h.refund).toHaveBeenCalledTimes(1)
      const [id, amount, method, reason, opts] = h.refund.mock.calls[0]
      expect([id, amount, method, reason]).toEqual(['s9', 1500, 'Cash', 'Wrong strength bought'])
      expect(opts.returns).toEqual([{ product_id: AMOX, qty: 2 }])
      expect(opts.requestKey).toMatch(/^refund:/)
      expect(document.body.textContent).toContain('Back in stock: 2 × Amoxil')
      // Units went back to stock: the shared product catalog (Inventory's figures) is read again.
      expect(h.reloadCatalog).toHaveBeenCalledTimes(1)
    })

    it('subtracts what earlier refunds returned, and offers no more than is left', async () => {
      h.returned = [{ product_id: PARA, quantity: 3 }, { product_id: AMOX, quantity: 1 }]
      await openRefund()
      expect(document.body.textContent).toContain('1 already returned')
      expect(document.body.textContent).toContain('All returned') // Paracetamol: 3 of 3 back
      expect(field('Quantity of Paracetamol returned')).toBeNull()
      await click(btn('Return all'))
      expect(field('Quantity of Amoxil returned').value).toBe('1')
    })

    it('a typed amount is kept; a money-only refund sends no items', async () => {
      await openRefund()
      await type(document.body.querySelector('input[type="number"][min="0"]:not([aria-label])'), '500')
      await click(document.body.querySelector('button[aria-label="One more Paracetamol returned"]'))
      expect(document.body.querySelector('input[type="number"][min="0"]:not([aria-label])').value).toBe('500')
      await click(document.body.querySelector('button[aria-label="One fewer Paracetamol returned"]'))
      await type(document.body.querySelector('input[placeholder^="e.g. Damaged"]'), 'Goodwill')
      await click(btn('Record refund'))
      expect(h.refund.mock.calls[0][4].returns).toEqual([])
    })

    it('if earlier returns cannot be read, items cannot be picked but money can still be refunded', async () => {
      h.getReturned.mockRejectedValue(new Error('offline'))
      await openRefund()
      expect(document.body.textContent).toContain('Could not check what earlier refunds returned')
      expect(field('Quantity of Amoxil returned')).toBeNull()
    })

    it('the detail view shows what came back, per item', async () => {
      h.returned = [{ product_id: AMOX, quantity: 2 }]
      h.sales = [sale({ id: 's9', txn_no: 'TXN-2001', total: 2600, subtotal: 2600, created_at: iso(2), refunded_amount: 2000,
        items: JSON.stringify([{ id: AMOX, name: 'Amoxil', price: 1000, qty: 2 }]) })]
      await mount('Owner')
      await click(rowFor('TXN-2001'))
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
      expect(document.body.textContent).toContain('2 returned to stock')
    })
  })

  it('a Manager (or anyone who is not the Owner) can open the details but gets no Edit, Refund or Delete', async () => {
    for (const role of ['Manager', 'Pharmacist']) {
      await mount(role)
      await click(rowFor('TXN-1001'))
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
      const all = [...document.body.querySelectorAll('button')].map((b) => b.textContent.trim())
      expect(all).toContain('Reprint')
      for (const a of ['Edit', 'Refund', 'Delete']) expect(all, role + ' ' + a).not.toContain(a)
      expect(document.body.textContent).not.toContain('Change history')
      await act(async () => root.unmount()); host.remove()
    }
    // afterEach unmounts again; give it something valid
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  })
})
