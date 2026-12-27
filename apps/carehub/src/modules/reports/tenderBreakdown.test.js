import { describe, it, expect } from 'vitest'
import { saleTenders, tenderBreakdown, linesBySale, salesMissingLines } from './tenderBreakdown'
import { saleNet } from '../pos/salesReport'

const sale = (o) => ({ id: 's', total: 1000, amount_paid: 1000, payment_method: 'Cash', payment_split: null, refunded_amount: 0, ...o })
const l = (sale_id, method, amount, kind = 'sale') => ({ sale_id, method, amount, kind })
const pick = (t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v !== 0))
const sum = (t) => Object.values(t).reduce((n, v) => n + v, 0)

describe('revenue by payment method', () => {
  it('a full split counts once under each tender', () => {
    const s = sale({ total: 30000, amount_paid: 30000, payment_method: 'Split' })
    expect(pick(saleTenders(s, [l('s', 'Cash', 10000), l('s', 'Transfer', 15000), l('s', 'POS', 5000)]))).toEqual({ Cash: 10000, Transfer: 15000, POS: 5000 })
  })
  it('an unpaid balance is credit, never a tender', () => {
    const s = sale({ total: 35000, amount_paid: 30000, payment_method: 'Split' })
    expect(pick(saleTenders(s, [l('s', 'Cash', 10000), l('s', 'Transfer', 15000), l('s', 'POS', 5000)]))).toEqual({ Cash: 10000, Transfer: 15000, POS: 5000, credit: 5000 })
    expect(pick(saleTenders(sale({ amount_paid: 0, payment_method: 'Credit' }), []))).toEqual({ credit: 1000 })
  })
  it('a later repayment counts under the method it came by, not the sale\'s', () => {
    expect(pick(saleTenders(sale({ payment_method: 'Credit' }), [l('s', 'Cash', 400), l('s', 'Transfer', 600, 'collection')]))).toEqual({ Cash: 400, Transfer: 600 })
  })
  it('refunds come off the method they went back by, else off the largest', () => {
    const s = sale({ refunded_amount: 300, payment_method: 'Split' })
    const paid = [l('s', 'Cash', 200), l('s', 'POS', 800)]
    expect(pick(saleTenders(s, [...paid, l('s', 'Cash', 300, 'refund')]))).toEqual({ POS: 700 })
    expect(saleTenders(s, [l('s', 'Cash', 500), l('s', 'Moniepoint', 500), l('s', 'Moniepoint', 300, 'refund')])).toMatchObject({ Cash: 500, Moniepoint: 200 })
    expect(pick(saleTenders(s, [...paid, l('s', 'Transfer', 300, 'refund')]))).toEqual({ Cash: 200, POS: 500 })
  })
  it.each([
    ['an object', { Cash: 600, Transfer: 400 }], ['a JSON string', '{"Cash":600,"Transfer":400}'], ['a string of a string', JSON.stringify('{"Cash":600,"Transfer":400}')],
  ])('without ledger lines, reads payment_split as %s', (_, payment_split) => {
    expect(pick(saleTenders(sale({ payment_method: 'Split', payment_split })))).toEqual({ Cash: 600, Transfer: 400 })
  })
  it('a split sale with no recorded split is "not recorded", not guessed', () => {
    expect(pick(saleTenders(sale({ payment_method: 'Split', payment_split: null })))).toEqual({ Unspecified: 1000 })
  })
  it('every sale adds up to its revenue, whatever is missing or odd', () => {
    const cases = [
      [sale({ amount_paid: 2500 }), [l('s', 'Cash', 1000)]], // cash tendered above the total
      [sale({ total: 800, amount_paid: 1000 }), [l('s', 'Cash', 1000)]], // total edited down: a refund is due
      [sale({ amount_paid: 700 }), [l('s', 'POS', 500)]], // 200 no payment explains
      [sale({ amount_paid: 500, refunded_amount: 500 }), [l('s', 'Cash', 500), l('s', 'Cash', 500, 'refund')]],
      [sale({ refunded_amount: 1000 }), [l('s', 'Cash', 1000), l('s', 'POS', 1000, 'refund')]],
      [sale({ total: 0.3, amount_paid: 0.3 }), [l('s', 'Cash', 0.1), l('s', 'POS', 0.2)]],
    ]
    for (const [s, lines] of cases) expect(Math.round(sum(saleTenders(s, lines)) * 100)).toBe(Math.round(saleNet(s) * 100))
  })
  it('totals the period, largest first with credit last, and names sales paid off after it', () => {
    const sales = [sale({ id: 'a' }), sale({ id: 'b', total: 5000, amount_paid: 1000, payment_method: 'Transfer' }), sale({ id: 'c', amount_paid: 1000, payment_method: 'Credit' })]
    const by = linesBySale([l('a', 'Cash', 1000), l('b', 'Transfer', 1000), l('c', 'Cash', 400)])
    expect(salesMissingLines(sales, by)).toEqual(['c'])
    by.c = [l('c', 'Cash', 400), l('c', 'POS', 600, 'collection')]
    const r = tenderBreakdown(sales, by)
    expect(r.lines.map((x) => [x.label, x.value])).toEqual([['Cash', 1400], ['Bank Transfer', 1000], ['POS (Card)', 600], ['Credit outstanding', 4000]])
    expect(r.total).toBe(7000)
  })
})
