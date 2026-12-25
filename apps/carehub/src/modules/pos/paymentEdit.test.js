import { describe, it, expect } from 'vitest'
import { PAYMENT_CHOICES, currentPayment, draftPayment, choosePaymentMethod, planPaymentEdit, creditSentence, paymentEditPayload, paymentEditMessage, reasonProblem } from './paymentEdit'

const sale = (o = {}) => ({ id: 's1', payment_method: 'Cash', total: 35000, amount_paid: 35000, balance: 0, client_id: 'c1', ...o })
const pay = (kind, allocations) => ({ kind, amount: allocations.reduce((n, [, a]) => n + a, 0), allocations: allocations.map(([method, amount]) => ({ method, amount })) })
const CASH = [pay('sale', [['Cash', 35000]])]
const setup = (s = sale(), p = CASH) => ({ now: currentPayment(s, p), draft: draftPayment(s, p) })
const plan = (method, patch, { s = sale(), p = CASH, hasCustomer = true } = {}) => {
  const { now, draft } = setup(s, p)
  return { now, plan: planPaymentEdit({ ...choosePaymentMethod(draft, method, now), ...patch }, now, { hasCustomer }) }
}

describe('Edit Payment Method: arithmetic', () => {
  it('names the choices for people and keeps the stored values', () => {
    expect(PAYMENT_CHOICES).toEqual([{ value: 'Cash', label: 'Cash' }, { value: 'Transfer', label: 'Bank Transfer' }, { value: 'POS', label: 'POS (Card)' }, { value: 'Split', label: 'Split Payment' }, { value: 'Credit', label: 'Credit' }])
  })
  it('opens on what is recorded, with nothing changed', () => {
    const { now, draft } = setup()
    expect(planPaymentEdit(draft, now, { hasCustomer: true })).toMatchObject({ method: 'Cash', paid: 35000, balance: 0, changed: false, problems: [] })
  })
  it('a part-paid split: 10,000 + 15,000 + 5,000 of 35,000 leaves 5,000 of new credit', () => {
    const { now, plan: r } = plan('Split', { split: { Cash: '10000', Transfer: '15000', POS: '5000' } })
    expect(r).toMatchObject({ paid: 30000, balance: 5000, problems: [], changed: true, credit: { kind: 'created', before: 0, after: 5000 } })
    expect(creditSentence(r.credit, 'Bisi Ade')).toBe('This records ₦5,000 of credit: Bisi Ade will owe it, and it appears in Debts.')
    expect(paymentEditPayload(r, now, ' Keyed wrongly ')).toEqual({
      method: 'Split', allocations: [{ method: 'Cash', amount: 10000 }, { method: 'Transfer', amount: 15000 }, { method: 'POS', amount: 5000 }],
      reason: 'Keyed wrongly', expected: { method: 'Cash', amount_paid: 35000, balance: 0 },
    })
  })
  it('choosing Split starts from the money already recorded', () => {
    const { now, draft } = setup()
    expect(choosePaymentMethod(draft, 'Split', now).split).toEqual({ Cash: '35000', Transfer: '', POS: '' })
  })
  it('credit: nothing received, or a deposit; settling and reducing are named', () => {
    expect(plan('Credit', {}).plan).toMatchObject({ allocations: [], paid: 0, balance: 35000, problems: [] })
    expect(plan('Credit', { deposit: '5000', depositMethod: 'POS' }).plan).toMatchObject({ allocations: [{ method: 'POS', amount: 5000 }], balance: 30000, problems: [] })
    const s = sale({ payment_method: 'Credit', amount_paid: 0, balance: 35000 })
    expect(plan('Transfer', {}, { s, p: [] }).plan).toMatchObject({ allocations: [{ method: 'Transfer', amount: 35000 }], credit: { kind: 'settled' }, problems: [] })
    expect(plan('Cash', { received: '20000' }, { s, p: [] }).plan.credit).toEqual({ kind: 'reduced', before: 35000, after: 15000 })
  })
  it('keeps later repayments: they count, and cannot be received twice', () => {
    const o = { s: sale({ payment_method: 'Credit', amount_paid: 5000, balance: 30000 }), p: [pay('collection', [['Transfer', 5000]])] }
    expect(plan('Cash', {}, o).plan).toMatchObject({ till: 30000, paid: 35000, balance: 0, problems: [] })
    expect(plan('Cash', { received: '35000' }, o).plan.problems[0]).toContain('₦5,000 was collected later, so at most ₦30,000')
  })
  it.each([
    ['too much', 'Transfer', { received: '35001' }, '₦1 more than the sale total'],
    ['too much cash is not "change" in a correction', 'Cash', { received: '40000' }, '₦5,000 more'],
    ['a negative part', 'Split', { split: { Cash: '-5', Transfer: '10', POS: '' } }, 'zero or more'],
    ['fractions of a kobo', 'Cash', { received: '10.001' }, 'kobo'],
    ['nothing entered', 'POS', { received: '' }, 'Enter the amount received'],
    ['a split with one full tender', 'Split', { split: { Cash: '', Transfer: '', POS: '35000' } }, 'choose POS (Card)'],
    ['an empty split', 'Split', { split: { Cash: '', Transfer: '', POS: '' } }, 'each method'],
    ['credit paid in full', 'Credit', { deposit: '35000' }, 'instead of Credit'],
  ])('refuses %s', (_, method, patch, why) => { expect(plan(method, patch).plan.problems[0]).toContain(why) })
  it('credit needs a customer; a refund is a floor; no method is not a choice', () => {
    expect(plan('Credit', {}, { hasCustomer: false }).plan.problems[0]).toContain('Choose the customer')
    expect(plan('Credit', { deposit: '100' }, { p: [...CASH, pay('refund', [['Cash', 500]])] }).plan.problems[0]).toContain('already refunded')
    const { now, draft } = setup(sale({ payment_method: null }), [pay('sale', [['Unspecified', 35000]])])
    expect(planPaymentEdit(draft, now).problems[0]).toBe('Choose how this sale was paid.')
  })
  it('a sale whose total was edited down can still have its method corrected at the amount it holds', () => {
    const { plan: r } = plan('Transfer', {}, { s: sale({ total: 30000 }) })
    expect(r).toMatchObject({ allocations: [{ method: 'Transfer', amount: 35000 }], balance: 0, problems: [] })
  })
  it('reason and answer', () => {
    expect(reasonProblem(' a ')).toBeTruthy(); expect(reasonProblem('Wrong key')).toBeNull(); expect(reasonProblem('x'.repeat(301))).toBeTruthy()
    expect(paymentEditMessage({ payment_method: 'Split', amount_paid: 30000, balance: 5000 })).toContain('Payment changed to Split Payment: ₦30,000 paid, ₦5,000 owed')
    expect(paymentEditMessage({ unchanged: true })).toContain('Nothing to save')
  })
})
