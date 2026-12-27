import { describe, it, expect } from 'vitest'
import {
  toKobo, fromKobo, receivableAccountsView, accountTotals, openTransactions, allocateOldestFirst, validateAccountPayment,
  transactionLines, paymentHistory, RECEIVABLE_METHODS, CREDIT_SALE_METHODS,
} from './accountPayments'

describe('money in kobo', () => {
  it('reads what people type, exactly', () => {
    expect(toKobo('1,500')).toBe(150000)
    expect(toKobo('₦2,000.50')).toBe(200050)
    expect(toKobo('0.1')).toBe(10)
    expect(toKobo(0.1 + 0.2)).toBe(30)   // never 30.000000000000004
    expect(fromKobo(30)).toBe(0.3)
  })
  it('refuses what is not an amount', () => {
    for (const v of ['', 'abc', '1.234', '-5', '1e3']) expect(toKobo(v)).toBeNull()
  })
})

const acct = (o) => ({ account_key: o.key, name: o.name, phone: o.phone || null, linked: o.linked ?? true, outstanding: o.out, credit_total: o.credit ?? o.out, paid_total: o.paid ?? 0, last_activity_at: o.at || null })
const rows = [
  acct({ key: 'client:1', name: 'Ada Obi', out: 5000, at: '2026-03-01T10:00:00Z', phone: '0803 111 2222' }),
  acct({ key: 'client:2', name: 'Ada Obi', out: 1200, at: '2026-03-05T10:00:00Z' }),   // a different client, same name
  acct({ key: 'name:musa', name: 'Musa', out: 0, at: '2026-03-07T10:00:00Z', linked: false }),
  acct({ key: 'client:3', name: 'Bisi', out: 800, at: '2026-02-01T10:00:00Z' }),
]

describe('receivableAccountsView', () => {
  it('two customers with the same name stay two accounts', () => {
    const v = receivableAccountsView(rows, { query: 'ada' })
    expect(v.map((r) => r.account_key)).toEqual(['client:1', 'client:2'])
  })
  it('sorts by outstanding both ways, by recent activity and by name', () => {
    expect(receivableAccountsView(rows, { sort: 'outstanding_desc' }).map((r) => r.account_key)).toEqual(['client:1', 'client:2', 'client:3', 'name:musa'])
    expect(receivableAccountsView(rows, { sort: 'outstanding_asc' }).map((r) => r.account_key)[0]).toBe('name:musa')
    expect(receivableAccountsView(rows, { sort: 'recent' }).map((r) => r.account_key)).toEqual(['name:musa', 'client:2', 'client:1', 'client:3'])
    expect(receivableAccountsView(rows, { sort: 'name' }).map((r) => r.name)).toEqual(['Ada Obi', 'Ada Obi', 'Bisi', 'Musa'])
  })
  it('filters owing and settled, and searches phone digits', () => {
    expect(receivableAccountsView(rows, { status: 'settled' }).map((r) => r.account_key)).toEqual(['name:musa'])
    expect(receivableAccountsView(rows, { status: 'owing' })).toHaveLength(3)
    expect(receivableAccountsView(rows, { query: '1112222' }).map((r) => r.account_key)).toEqual(['client:1'])
  })
  it('totals add up exactly', () => {
    expect(accountTotals([{ credit_total: 0.1, paid_total: 0.2, outstanding: 0.3 }, { credit_total: 0.2, paid_total: 0, outstanding: 0 }]))
      .toEqual({ credit: 0.3, paid: 0.2, outstanding: 0.3, owing: 1, count: 2 })
  })
})

const open = [
  { id: 'b', label: 'Sale TXN-2', date: '2026-03-02T09:00:00', balance: 3000, kind: 'credit_sale' },
  { id: 'a', label: 'Old debt', date: '2026-01-02T09:00:00', balance: 1000, kind: 'debt' },
  { id: 'z', label: 'Paid', date: '2026-01-01T09:00:00', balance: 0, kind: 'debt' },
]

describe('allocation', () => {
  it('open transactions are those with a balance, oldest first', () => {
    expect(openTransactions(open).map((t) => t.id)).toEqual(['a', 'b'])
  })
  it('shares an amount oldest first, never more than a balance', () => {
    expect(allocateOldestFirst(openTransactions(open), 250000)).toEqual({ a: 100000, b: 150000 })
    expect(allocateOldestFirst(openTransactions(open), 999999999)).toEqual({ a: 100000, b: 300000 })
  })
})

describe('validateAccountPayment', () => {
  const base = { open: openTransactions(open), method: 'Cash', paidOn: '2026-03-10', today: '2026-03-10', methods: RECEIVABLE_METHODS }
  it('a valid payment over chosen transactions', () => {
    const r = validateAccountPayment({ ...base, picks: { a: '1000', b: '500.50' } })
    expect(r).toMatchObject({ ok: true, totalKobo: 150050, allocations: [{ id: 'a', amount: 1000 }, { id: 'b', amount: 500.5 }] })
  })
  it('never more than a balance; never zero; at most 2 decimals', () => {
    expect(validateAccountPayment({ ...base, picks: { a: '1000.01' } }).errors).toContain('The amount for Old debt is more than its balance.')
    expect(validateAccountPayment({ ...base, picks: { a: '0' } }).ok).toBe(false)
    expect(validateAccountPayment({ ...base, picks: { a: '1.005' } }).ok).toBe(false)
  })
  it('nothing chosen, a transaction no longer open, a future date, long text', () => {
    expect(validateAccountPayment({ ...base, picks: {} }).errors).toContain('Choose at least one transaction to pay.')
    expect(validateAccountPayment({ ...base, picks: { z: '10' } }).errors[0]).toMatch(/no longer open/)
    expect(validateAccountPayment({ ...base, picks: { a: '10' }, paidOn: '2026-03-11' }).errors).toContain('The payment date cannot be in the future.')
    expect(validateAccountPayment({ ...base, picks: { a: '10' }, reference: 'x'.repeat(101) }).ok).toBe(false)
    expect(validateAccountPayment({ ...base, picks: { a: '10' }, note: 'x'.repeat(301) }).ok).toBe(false)
  })
  it('a credit sale is paid today, by Cash, Transfer or POS', () => {
    const r = validateAccountPayment({ ...base, picks: { b: '100' }, paidOn: '2026-03-09', hasCreditSale: true, methods: CREDIT_SALE_METHODS })
    expect(r.errors[0]).toMatch(/use today's date/)
    expect(validateAccountPayment({ ...base, picks: { b: '100' }, method: 'Cheque', hasCreditSale: true, methods: CREDIT_SALE_METHODS }).ok).toBe(false)
  })
})

describe('profile helpers', () => {
  it('sale lines with quantity, price, discount and total; unknowns stay unknown', () => {
    expect(transactionLines({ items: [{ name: 'Amoxil', qty: 2, price: 1500, discount: 100 }, { name: 'Note only' }] })).toEqual([
      { name: 'Amoxil', qty: 2, unitPrice: 1500, discount: 100, total: 2900 },
      { name: 'Note only', qty: null, unitPrice: null, discount: null, total: null },
    ])
    expect(transactionLines({ items: [{ name: 'Panadol', qty: 10, cost: 120.5 }] })[0]).toMatchObject({ unitPrice: 120.5, total: 1205 })
    // 2 packs of 30 at 1,000: 60 tablets at 33.33 would print the wrong price and total.
    expect(transactionLines({ items: [{ name: 'Ciprotab', qty: 60, price: 33.33, unit: { qty: 2, label: 'Pack', price: 1000 } }] })[0]).toMatchObject({ qty: 2, qtyText: '2 Packs', unitPrice: 1000, total: 2000 })
  })
  it('payments newest first, each with the transaction it paid', () => {
    const txns = [{ id: 'd1', sale_id: 's1', txn_no: 'TXN-1' }, { id: 'd2', description: 'Old balance' }]
    const h = paymentHistory([
      { id: 'p1', source: 'sale', sale_id: 's1', at: '2026-03-01T10:00:00Z', amount: 100 },
      { id: 'p2', source: 'debt', debt_id: 'd2', at: '2026-03-02T10:00:00Z', amount: 50 },
    ], txns)
    expect(h.map((p) => [p.id, p.for])).toEqual([['p2', 'Old balance'], ['p1', 'Sale TXN-1']])
  })
})
