import { describe, it, expect } from 'vitest'
import { defaultMethods, methodsFromRows, tillMethods, restoreDefault, nameProblem, moveMethod, methodsPayload, iconFor, METHOD_ICONS } from './paymentMethods'
import { planPayment } from './paymentPlan'
import { normalizePosDraft } from './posDraft'
import { tillByMethod, methodLabel, summarise, ownMethods, ownSaleMethods } from './salesReport'
import { saleTenders, tenderBreakdown } from '../reports/tenderBreakdown'
import { summaryLines } from './salesReportExport'
import { currentPayment, draftPayment, planPaymentEdit, choosePaymentMethod } from './paymentEdit'
import { draftPaymentMethods, withTenders, chooseMethod, setSplitAmount, paymentMethodsPayload, draftError } from './paymentCorrections'
import { createPaymentMethodRepository } from './repositories/paymentMethods'
import { saleToReceipt } from './receiptPrint'

const row = (name, sort, o = {}) => ({ id: 'id-' + name, builtin: null, name, icon: 'smartphone', is_active: true, show_on_main: false, show_in_more: true, sort_order: sort, ...o })
const own = (name, o = {}) => ({ id: null, builtin: null, name, icon: 'wallet', active: true, main: false, more: true, ...o })

describe('arrangement', () => {
  it('nothing saved: the till exactly as it was', () => {
    const t = tillMethods(methodsFromRows([]))
    expect(t.main.map((m) => m.name)).toEqual(['Cash', 'Transfer', 'POS', 'Split', 'Credit'])
    expect(t.more).toEqual([])
    expect(t.tenders).toEqual(['Cash', 'Transfer', 'POS'])
  })
  it('follows the saved order; a built-in taken off the main screen is under More; a switched-off method is nowhere', () => {
    const list = methodsFromRows([row('USSD', 0, { show_on_main: true }), { builtin: 'Cash', name: 'Cash', show_on_main: true, sort_order: 1 },
      { builtin: 'Credit', name: 'Credit', show_on_main: false, sort_order: 2 }, row('Opay', 3), row('Old', 4, { is_active: false })])
    const t = tillMethods(list)
    expect(t.main.map((m) => m.name)).toEqual(['USSD', 'Cash'])
    expect(t.more.map((m) => m.name)).toEqual(['Credit', 'Opay', 'Transfer', 'POS', 'Split'])
    expect(t.tenders).toEqual(['Cash', 'Transfer', 'POS', 'USSD', 'Opay'])
  })
  it('restores the default without losing the business’s own methods', () => {
    const t = tillMethods(restoreDefault([own('USSD', { main: true }), ...defaultMethods().reverse()]))
    expect(t.main.map((m) => m.name)).toEqual(['Cash', 'Transfer', 'POS', 'Split', 'Credit'])
    expect(t.more.map((m) => m.name)).toEqual(['USSD'])
  })
  it('refuses blank, reserved and repeated names', () => {
    const list = [...defaultMethods(), own('USSD')]
    for (const bad of ['', '  ', 'cash', 'Bank  Transfer', 'ussd', 'x'.repeat(41)]) expect(nameProblem(bad, list)).not.toBe('')
    expect(nameProblem('USSD', list, 5)).toBe('')
    expect(nameProblem('Mobile Money', list)).toBe('')
  })
  it('moves, and sends what the database expects', () => {
    const list = moveMethod([...defaultMethods(), own(' USSD  code ')], 5, -1)
    expect(list[4].name).toBe(' USSD  code ')
    expect(moveMethod(list, 0, -1)).toBe(list)
    expect(methodsPayload(list)[4]).toEqual({ name: 'USSD code', icon: 'wallet', active: true, main: false, more: true })
    expect(methodsPayload(list)[0]).toEqual({ builtin: 'Cash', main: true })
  })
  it('only draws icons from the list', () => {
    expect(iconFor(own('A', { icon: 'smartphone' }))).toBe(METHOD_ICONS.smartphone)
    for (const icon of ['nope', 'constructor', '']) expect(iconFor(own('A', { icon }))).toBe(METHOD_ICONS.wallet)
  })
})

describe('charging', () => {
  const tenders = ['Cash', 'Transfer', 'POS', 'USSD', 'Mobile Money']
  it('a custom method: full, part-paid, and never change', () => {
    expect(planPayment({ method: 'USSD', total: 5000, tenders })).toMatchObject({ paymentMethod: 'USSD', received: 5000, balance: 0, problems: [] })
    expect(planPayment({ method: 'USSD', total: 5000, received: '2000', tenders })).toMatchObject({ balance: 3000, isCredit: true })
    expect(planPayment({ method: 'USSD', total: 5000, received: '6000', tenders }).problems[0]).toMatch(/No change is given on a USSD payment/)
  })
  it('the split of the brief: ₦50,000 by four methods', () => {
    const p = planPayment({ method: 'Split', total: 50000, splitAmounts: { Cash: '10000', Transfer: '20000', POS: '10000', USSD: '10000', 'Mobile Money': '' }, tenders })
    expect(p).toMatchObject({ received: 50000, balance: 0, problems: [], paymentSplit: { Cash: 10000, Transfer: 20000, POS: 10000, USSD: 10000 } })
  })
  it('a method no longer offered is refused, never turned into Cash', () => {
    expect(planPayment({ method: 'Old', total: 100, tenders }).problems).toHaveLength(1)
    expect(planPayment({ method: 'Split', total: 100, splitAmounts: { Cash: 50, Old: 50 }, tenders }).problems[0]).toMatch(/Old is no longer available/)
    expect(planPayment({ method: 'Credit', total: 100, creditPaid: '20', creditMethod: 'Old', tenders }).problems[0]).toMatch(/Old is no longer available/)
    expect(planPayment({ method: 'Credit', total: 100, creditPaid: '20', creditMethod: 'USSD', tenders }).paymentSplit).toEqual({ USSD: 20 })
  })
  it('the sale in progress keeps custom methods', () => {
    const d = normalizePosDraft({ cart: [], method: 'USSD', creditMethod: 'Mobile Money', splitAmounts: { USSD: '5' } })
    expect(d).toMatchObject({ method: 'USSD', creditMethod: 'Mobile Money', splitAmounts: { Cash: '', Transfer: '', POS: '', USSD: '5' } })
  })
})

describe('reports count each method as itself', () => {
  const sales = [
    { id: 's1', total: 5000, amount_paid: 5000, balance: 0, payment_method: 'USSD', items: [] },
    { id: 's2', total: 3000, amount_paid: 3000, balance: 0, payment_method: 'Split', payment_split: { Cash: 1000, USSD: 2000 }, items: [] },
  ]
  const payments = [{ sale_id: 's1', kind: 'sale', method: 'USSD', amount: 5000 }, { sale_id: 's2', kind: 'sale', method: 'Cash', amount: 1000 }, { sale_id: 's2', kind: 'sale', method: 'USSD', amount: 2000 }]
  it('Sales & Accounts, from the ledger and from the sales themselves', () => {
    for (const s of [summarise({ sales, payments }), summarise({ sales, ledgerAvailable: false })]) {
      expect(s.received).toMatchObject({ total: 8000, Cash: 1000, Unspecified: 0, USSD: 7000 })
      expect(s.cashInHand).toBe(1000)
      expect(ownMethods(s.received)).toEqual(['USSD'])
      expect(summaryLines(s)).toContainEqual(['  USSD', 7000])
    }
    expect(tillByMethod(sales[1])).toMatchObject({ Cash: 1000, USSD: 2000 })
    expect(methodLabel(sales[1])).toContain('USSD')
    expect(ownSaleMethods(sales)).toEqual(['USSD'])
  })
  it('a method named like an object property is just a name', () => {
    expect(summarise({ sales: [], payments: [{ kind: 'sale', method: 'constructor', amount: 10 }] }).received.constructor).toBe(10)
  })
  it('Financial Reports', () => {
    expect(saleTenders(sales[1], payments.slice(1))).toMatchObject({ Cash: 1000, USSD: 2000, credit: 0 })
    const b = tenderBreakdown(sales, { s1: payments.slice(0, 1), s2: payments.slice(1) })
    expect(b.lines.find((l) => l.id === 'USSD')).toMatchObject({ label: 'USSD', value: 7000 })
    expect(b.total).toBe(8000)
  })
  it('receipts list each tender', () => {
    expect(saleToReceipt({ ...sales[1], payment_split: JSON.stringify(sales[1].payment_split) }).splitAmounts).toEqual({ Cash: 1000, USSD: 2000 })
  })
})

describe('correcting a payment', () => {
  const sale = { id: 's', total: 1000, amount_paid: 1000, balance: 0, payment_method: 'Cash' }
  const payments = [{ id: 'p1', kind: 'sale', method: 'Cash', amount: 1000, allocations: [{ method: 'Cash', amount: 1000 }] }]
  it('Edit Payment Method: to a custom method and to a split with it', () => {
    const now = currentPayment(sale, payments)
    const d = choosePaymentMethod(draftPayment(sale, payments, ['USSD']), 'USSD', now)
    expect(planPaymentEdit(d, now)).toMatchObject({ allocations: [{ method: 'USSD', amount: 1000 }], changed: true, problems: [] })
    expect(planPaymentEdit({ ...d, method: 'Split', split: { Cash: '400', USSD: '600' } }, now).allocations).toEqual([{ method: 'Cash', amount: 400 }, { method: 'USSD', amount: 600 }])
  })
  it('Edit sale: custom methods can arrive after the payments', () => {
    let [d] = draftPaymentMethods(payments)
    d = withTenders(d, ['USSD'])
    d = setSplitAmount(setSplitAmount(chooseMethod(d, 'Split'), 'Cash', '300'), 'USSD', '700')
    expect(draftError(d)).toBeFalsy()
    expect(JSON.stringify(paymentMethodsPayload([d]))).toContain('"USSD"')
  })
})

describe('repository', () => {
  const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) } }
  it('keeps a copy for an offline till, per business', async () => {
    const r = createPaymentMethodRepository({ request: async () => [row('USSD', 0)], storage: store() })
    expect(r.saved('b1')).toBeNull()
    expect((await r.list('b1')).ready).toBe(true)
    expect(r.saved('b1')[0].name).toBe('USSD')
    expect(r.saved('b2')).toBeNull()
  })
  it('before the database update: not set up, not an error', async () => {
    const r = createPaymentMethodRepository({ request: async () => { throw new Error("Supabase error (404): Could not find the table 'public.pos_payment_methods' in the schema cache") }, storage: store() })
    expect(await r.list('b1')).toEqual({ ready: false, rows: [] })
  })
  it('any other failure is reported', async () => {
    await expect(createPaymentMethodRepository({ request: async () => { throw new Error('Failed to fetch') }, storage: store() }).list('b1')).rejects.toThrow('fetch')
  })
})
