import { describe, it, expect } from 'vitest'
import {
  CORRECTION_CHOICES, draftPaymentMethods, chooseMethod, setSplitAmount, draftAllocations, draftChanged,
  splitRemaining, draftError, firstDraftError, paymentMethodsPayload, allocationText, describeMethodChange, paymentLabel,
} from './paymentCorrections'

// Grouped payments as paymentRepository.getForSale returns them (lib/paymentLedger.groupPaymentLines).
const cash = { id: 'pay1', kind: 'sale', method: 'Cash', amount: 1500, allocations: [{ method: 'Cash', amount: 1500 }], original_method: 'Cash', method_corrected: false, received_at: '2026-12-01T09:00:00Z', staff_name: 'Bisi', shift_id: 'sh1' }
const split = { id: 'pay2', kind: 'sale', method: 'Split', amount: 1500, allocations: [{ method: 'Cash', amount: 900 }, { method: 'Transfer', amount: 600 }], original_method: 'Cash', method_corrected: true }
const unrecorded = { id: 'pay3', kind: 'collection', method: 'Unspecified', amount: 400, allocations: [{ method: 'Unspecified', amount: 400 }] }
const refund = { id: 'pay4', kind: 'refund', method: 'POS', amount: 300 }

describe('payment method corrections: the draft', () => {
  it('offers Cash, Transfer, POS and Split, never Credit', () => {
    expect(CORRECTION_CHOICES).toEqual(['Cash', 'Transfer', 'POS', 'Split'])
    expect(CORRECTION_CHOICES).not.toContain('Credit')
  })

  it('drafts one entry per payment with what the person sees now', () => {
    const [a, b, c, d] = draftPaymentMethods([cash, split, unrecorded, refund])
    expect(a).toMatchObject({ paymentId: 'pay1', kind: 'sale', amount: 1500, expected: 'Cash', choice: 'Cash', corrected: false, staffName: 'Bisi', shiftId: 'sh1', originalMethod: 'Cash' })
    expect(a.split).toEqual({ Cash: '1500', Transfer: '', POS: '' })
    expect(b).toMatchObject({ expected: 'Split', choice: 'Split', corrected: true })
    expect(b.split).toEqual({ Cash: '900', Transfer: '600', POS: '' })
    // A payment with no recorded method starts with nothing chosen: it may stay as it is.
    expect(c).toMatchObject({ expected: 'Unspecified', choice: '' })
    // A row without allocations (the raw table before the migration) is its own single method.
    expect(d).toMatchObject({ expected: 'POS', choice: 'POS', current: [{ method: 'POS', amount: 300 }] })
    expect(draftPaymentMethods(null)).toEqual([])
  })

  it('an untouched draft changes nothing and sends nothing', () => {
    const drafts = draftPaymentMethods([cash, split, unrecorded, refund])
    expect(drafts.map(draftChanged)).toEqual([false, false, false, false])
    expect(paymentMethodsPayload(drafts)).toEqual([])
    expect(firstDraftError(drafts)).toBeNull()
  })

  it('a single-method change is sent with the method the person saw', () => {
    const d = chooseMethod(draftPaymentMethods([cash])[0], 'Transfer')
    expect(draftAllocations(d)).toEqual([{ method: 'Transfer', amount: 1500 }])
    expect(draftChanged(d)).toBe(true)
    expect(describeMethodChange(d)).toBe('Cash → Bank Transfer')
    expect(paymentMethodsPayload([d])).toEqual([{ payment_id: 'pay1', method: 'Transfer', expected: 'Cash' }])
  })

  it('choosing Split starts from the current allocation, and moving part of it is a split correction', () => {
    let d = chooseMethod(draftPaymentMethods([cash])[0], 'Split')
    expect(d.split).toEqual({ Cash: '1500', Transfer: '', POS: '' })
    expect(draftChanged(d)).toBe(false) // all of it still on Cash
    d = setSplitAmount(setSplitAmount(d, 'Cash', '1000'), 'POS', '500')
    expect(splitRemaining(d)).toBe(0)
    expect(draftError(d)).toBeNull()
    expect(paymentMethodsPayload([d])).toEqual([{ payment_id: 'pay1', allocations: [{ method: 'Cash', amount: 1000 }, { method: 'POS', amount: 500 }], expected: 'Cash' }])
    expect(describeMethodChange(d)).toBe('Cash → Cash ₦1,000 + POS (Card) ₦500')
  })

  it('choosing Split on a payment with no recorded method starts with the whole amount on Cash', () => {
    const d = chooseMethod(draftPaymentMethods([unrecorded])[0], 'Split')
    expect(d.split).toEqual({ Cash: '400', Transfer: '', POS: '' })
    expect(draftChanged(d)).toBe(true) // Not recorded → Cash ₦400 is a change
  })

  it('a split must add up to exactly the payment, in kobo, with no negative parts', () => {
    const base = chooseMethod(draftPaymentMethods([cash])[0], 'Split')
    const short = setSplitAmount(setSplitAmount(base, 'Cash', '1000'), 'Transfer', '400')
    expect(splitRemaining(short)).toBe(100)
    expect(draftError(short)).toMatch(/payment of ₦1,500 is ₦100 short.*exactly ₦1,500: the amount itself cannot change/)
    const over = setSplitAmount(base, 'Transfer', '1')
    expect(splitRemaining(over)).toBe(-1)
    expect(draftError(over)).toMatch(/₦1 too much/)
    expect(draftError(setSplitAmount(base, 'POS', '-5'))).toMatch(/POS part of the payment of ₦1,500 as an amount of zero or more/)
    expect(draftError(setSplitAmount(base, 'POS', 'abc'))).toMatch(/zero or more/)
    expect(draftError(setSplitAmount(setSplitAmount(base, 'Cash', '1499.995'), 'POS', '0.005'))).toMatch(/at most two decimal places/)
    const empty = setSplitAmount(base, 'Cash', '')
    expect(draftError(empty)).toBe('Enter how the payment of ₦1,500 was split.')
    expect(firstDraftError([draftPaymentMethods([refund])[0], short])).toMatch(/short/)
    // Kobo arithmetic: 0.1 + 0.2 is placed exactly.
    const small = chooseMethod(draftPaymentMethods([{ id: 'p', kind: 'sale', method: 'Cash', amount: 0.3 }])[0], 'Split')
    const exact = setSplitAmount(setSplitAmount(small, 'Cash', '0.1'), 'Transfer', '0.2')
    expect(splitRemaining(exact)).toBe(0)
    expect(draftError(exact)).toBeNull()
  })

  it('a zero part is left out, so a split onto one method is that method', () => {
    const d = setSplitAmount(setSplitAmount(chooseMethod(draftPaymentMethods([cash])[0], 'Split'), 'Cash', '0'), 'Transfer', '1500')
    expect(draftAllocations(d)).toEqual([{ method: 'Transfer', amount: 1500 }])
    expect(paymentMethodsPayload([d])).toEqual([{ payment_id: 'pay1', method: 'Transfer', expected: 'Cash' }])
  })

  it('names payments, repayments and refunds the way the database does', () => {
    expect(paymentLabel({ kind: 'sale', amount: 1500 })).toBe('payment of ₦1,500')
    expect(paymentLabel({ kind: 'collection', amount: 400 })).toBe('repayment of ₦400')
    expect(paymentLabel({ kind: 'refund', amount: 300.5 })).toBe('refund of ₦300.5')
    expect(allocationText([{ method: 'Unspecified', amount: 400 }])).toBe('Not recorded')
  })
})
