// POS payment collection (owner review 2026-12-01, item 7): amount received, methods, part payments and credit.
import { describe, it, expect } from 'vitest'
import { planPayment } from './paymentPlan'

describe('full payment', () => {
  it('a blank amount received is the full amount, for Cash, Transfer and POS', () => {
    for (const method of ['Cash', 'Transfer', 'POS']) {
      expect(planPayment({ method, total: 5000 })).toMatchObject({ received: 5000, amountPaid: 5000, balance: 0, change: 0, isCredit: false, paymentMethod: method, problems: [] })
    }
  })

  it('cash over the total gives change; the sale stores the cash tendered', () => {
    expect(planPayment({ method: 'Cash', total: 4500, received: '5000' })).toMatchObject({ received: 4500, amountPaid: 5000, change: 500, balance: 0, isCredit: false })
  })

  it('a transfer or POS payment over the total is refused (no change)', () => {
    expect(planPayment({ method: 'Transfer', total: 4500, received: '5000' }).problems[0]).toMatch(/more than the total.*transfer/)
    expect(planPayment({ method: 'POS', total: 4500, received: '5000' }).problems[0]).toMatch(/POS payment/)
  })

  it('split amounts that add up to the total', () => {
    expect(planPayment({ method: 'Split', total: 5000, splitAmounts: { Cash: '2000', Transfer: '3000', POS: '' } }))
      .toMatchObject({ received: 5000, balance: 0, isCredit: false, paymentSplit: { Cash: 2000, Transfer: 3000 }, problems: [] })
  })
})

describe('part payment', () => {
  it('less than the total with any method leaves a balance and becomes a credit sale', () => {
    for (const method of ['Cash', 'Transfer', 'POS']) {
      expect(planPayment({ method, total: 10000, received: '6000' })).toMatchObject({ received: 6000, amountPaid: 6000, balance: 4000, change: 0, isCredit: true, paymentMethod: method, problems: [] })
    }
  })

  it('nothing received now: the whole amount is owed', () => {
    expect(planPayment({ method: 'Transfer', total: 10000, received: '0' })).toMatchObject({ received: 0, balance: 10000, isCredit: true })
  })

  it('a split that falls short leaves a balance', () => {
    expect(planPayment({ method: 'Split', total: 10000, splitAmounts: { Cash: '3000', POS: '2000' } }))
      .toMatchObject({ received: 5000, balance: 5000, isCredit: true, paymentSplit: { Cash: 3000, POS: 2000 } })
  })

  it('a split with nothing entered asks for the amounts', () => {
    expect(planPayment({ method: 'Split', total: 1000, splitAmounts: {} }).problems).toEqual(['Enter how much was paid by each method.'])
  })

  it('kobo-exact balance', () => {
    expect(planPayment({ method: 'Cash', total: 1000.3, received: '600.1' }).balance).toBe(400.2)
  })
})

describe('credit sale', () => {
  it('pay later with nothing now', () => {
    expect(planPayment({ method: 'Credit', total: 8000 })).toMatchObject({ received: 0, amountPaid: 0, balance: 8000, isCredit: true, paymentMethod: 'Credit', paymentSplit: null, problems: [] })
  })

  it('a deposit now, recorded under the method it was paid by', () => {
    expect(planPayment({ method: 'Credit', total: 8000, creditPaid: '3000', creditMethod: 'Transfer' }))
      .toMatchObject({ received: 3000, balance: 5000, isCredit: true, paymentSplit: { Transfer: 3000 } })
  })

  it('a deposit of the whole amount is not credit', () => {
    expect(planPayment({ method: 'Credit', total: 8000, creditPaid: '8000' }).problems[0]).toMatch(/whole amount/)
  })
})

describe('input checks', () => {
  it('refuses text and negative amounts', () => {
    expect(planPayment({ method: 'Cash', total: 100, received: 'abc' }).problems[0]).toMatch(/number/)
    expect(planPayment({ method: 'POS', total: 100, received: '-5' }).problems[0]).toMatch(/number/)
    expect(planPayment({ method: 'Split', total: 100, splitAmounts: { Cash: 'x' } }).problems[0]).toMatch(/number/)
    expect(planPayment({ method: 'Credit', total: 100, creditPaid: '-1' }).problems[0]).toMatch(/number/)
  })

  it('accepts thousands separators', () => {
    expect(planPayment({ method: 'Cash', total: 10000, received: '6,000' }).balance).toBe(4000)
  })
})
