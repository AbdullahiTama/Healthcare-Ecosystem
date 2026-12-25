import { describe, it, expect } from 'vitest'
import { draftLines, addLine, editTotals, validateEdit, toPayload, describeCorrection, lineErrors, validateSaleEdit, beforeAfter, describeEditChanges, editResultMessage, NOTE_MAX } from './saleEdit'
import { draftPaymentMethods, chooseMethod, setSplitAmount } from './paymentCorrections'

// 750 sale, paid 1000 cash (250 change handed back): money received is 750.
const sale = { total: 750, amount_paid: 1000, items: JSON.stringify(JSON.stringify([
  { id: 'a', name: 'Paracetamol', price: 250, qty: 2, batch_id: 'b1' }, { id: 'b', name: 'Amoxil', price: 250, qty: 1 }])) }

describe('Owner sale edit arithmetic (mirrors edit_sale)', () => {
  it('reads double-encoded items and keeps keys such as batch_id', () => {
    const l = draftLines(sale)
    expect(l).toHaveLength(2)
    expect(l[0]).toMatchObject({ id: 'a', batch_id: 'b1', qty: 2, price: 250 })
  })
  it('dropping lines leaves an amount to refund, not a negative balance', () => {
    const t = editTotals(draftLines(sale).slice(0, 1), 0, sale)
    expect(t).toMatchObject({ subtotal: 500, total: 500, paid: 750, balance: 0, overpaid: 250 })
  })
  it('a higher total leaves a balance owed (credit) against money already received', () => {
    const lines = draftLines(sale).map((l) => ({ ...l, qty: l.qty + 2 }))
    expect(editTotals(lines, 0, sale)).toMatchObject({ subtotal: 1750, total: 1750, balance: 1000, overpaid: 0 })
  })
  it('applies the discount and rejects one above the subtotal', () => {
    expect(editTotals(draftLines(sale), 50, sale).total).toBe(700)
    expect(editTotals(draftLines(sale), 5000, sale).discountError).toMatch(/Discount/)
  })
  it('works in kobo without float drift', () => {
    expect(editTotals([{ qty: 3, price: 0.1 }], 0, { total: 0.3, amount_paid: 0.3 }).total).toBe(0.3)
  })
  it('adding an existing product bumps its quantity; a new one is appended', () => {
    const lines = draftLines(sale)
    expect(addLine(lines, { id: 'a', name: 'Paracetamol', price: 999 })[0].qty).toBe(3)
    const added = addLine(lines, { id: 'c', name: 'Vit C', price: '120' })
    expect(added[2]).toEqual({ id: 'c', name: 'Vit C', price: 120, price_tier: 'retail', qty: 1 })
  })
  it('adds a product sold only wholesale at its wholesale price, never at 0', () => {
    const added = addLine(draftLines(sale), { id: 'w', name: 'ORS carton', price: 0, wholesale_price: 9500 })
    expect(added[2]).toEqual({ id: 'w', name: 'ORS carton', price: 9500, price_tier: 'wholesale', qty: 1 })
  })
  it('validates lines, discount and reason before saving', () => {
    const lines = draftLines(sale)
    expect(validateEdit([], 0, sale, 'because')).toMatch(/at least one product/)
    expect(validateEdit([{ ...lines[0], qty: '1.5' }], 0, sale, 'because')).toMatch(/whole number/)
    expect(validateEdit([{ ...lines[0], price: '-1' }], 0, sale, 'because')).toMatch(/Price/)
    expect(validateEdit(lines, 0, sale, ' ')).toMatch(/reason/)
    expect(validateEdit(lines, 0, sale, 'typo at the till')).toBeNull()
    expect(lineErrors({ name: '', qty: 1, price: 1 })).toMatch(/Name/)
  })
  it('sends numbers, not the strings typed into the inputs', () => {
    expect(toPayload([{ id: 'a', name: 'x', qty: '3', price: '12.5' }])).toEqual([{ id: 'a', name: 'x', qty: 3, price: 12.5 }])
  })
  it('describes audit rows for the history list', () => {
    expect(describeCorrection({ action: 'sale.edited', metadata: { before: { total: 750 }, after: { total: 500 }, reason: 'typo' } }))
      .toEqual({ label: 'Edited', detail: 'Total 750 → 500', reason: 'typo' })
    expect(describeCorrection({ action: 'sale.refunded', metadata: { amount: 100, method: 'Cash', reason: 'damaged' } }).detail).toBe('100 by Cash')
    expect(describeCorrection({ action: 'sale.refunded', metadata: { amount: 100, method: 'Cash', returned: [{ name: 'Amoxil', qty: 2 }] } }).detail)
      .toBe('100 by Cash · returned to stock: 2 × Amoxil')
    expect(describeCorrection({ action: 'sale.deleted', metadata: { reversed_payments: 750, reason: 'dup' } }).detail).toMatch(/750/)
  })
})

describe('the complete sale edit form (carehub_20270411)', () => {
  const sale = { total: 1500, discount: 0, subtotal: 1500, amount_paid: 1500, refunded_amount: 0, items: [{ id: 'p1', name: 'Paracetamol', qty: 3, price: 500 }] }
  const lines = draftLines(sale)
  const drafts = draftPaymentMethods([{ id: 'pay1', kind: 'sale', method: 'Cash', amount: 1500 }])

  it('accepts a method-only correction with a reason', () => {
    const d = [chooseMethod(drafts[0], 'Transfer')]
    expect(validateSaleEdit({ lines, discount: 0, sale, reason: 'paid by transfer', drafts: d })).toBeNull()
  })

  it('refuses an unbalanced split, a long note or name, a long reason, and no reason', () => {
    const bad = [setSplitAmount(chooseMethod(drafts[0], 'Split'), 'Cash', '1000')]
    expect(validateSaleEdit({ lines, discount: 0, sale, reason: 'split', drafts: bad })).toMatch(/₦500 short/)
    expect(validateSaleEdit({ lines, discount: 0, sale, reason: 'note', notes: 'x'.repeat(NOTE_MAX + 1) })).toMatch(/note is too long/)
    expect(validateSaleEdit({ lines, discount: 0, sale, reason: 'name', customerName: 'A'.repeat(201) })).toMatch(/customer name is too long/)
    expect(validateSaleEdit({ lines, discount: 0, sale, reason: 'r'.repeat(301) })).toMatch(/reason is too long/)
    expect(validateSaleEdit({ lines, discount: 0, sale, reason: ' ' })).toBe('Give a reason for the edit.')
    expect(validateSaleEdit({ lines: [], discount: 0, sale, reason: 'empty' })).toMatch(/at least one product/)
  })

  it('shows totals before and after, with the refund due when the total falls', () => {
    const fewer = lines.map((l) => ({ ...l, qty: 1 }))
    const r = beforeAfter(fewer, 0, sale)
    expect(r.before).toEqual({ subtotal: 1500, discount: 0, total: 1500, received: 1500, balance: 0, overpaid: 0 })
    expect(r.after).toEqual({ subtotal: 500, discount: 0, total: 500, received: 1500, balance: 0, overpaid: 1000 })
    expect(r.changed).toBe(true)
    const more = beforeAfter(lines.map((l) => ({ ...l, qty: 4 })), '100', sale)
    expect(more.after).toMatchObject({ subtotal: 2000, discount: 100, total: 1900, balance: 400, overpaid: 0 })
    expect(beforeAfter(lines, 0, sale).changed).toBe(false)
    // A sale recorded without a subtotal: before = total + discount.
    expect(beforeAfter(lines, 0, { total: 1400, discount: 100, amount_paid: 1400 }).before.subtotal).toBe(1500)
  })

  it('lists every change the database recorded in the audit row', () => {
    const m = {
      before: { total: 1500, discount: 0, client_name: 'Walk-in', client_id: null, notes: null },
      after: { total: 1100, discount: 100, client_name: 'Ada Okafor', client_id: 'c1', notes: 'Call before delivery' },
      changed: { lines: true, customer: true, notes: true, payment_methods: true },
      line_changes: [
        { change: 'changed', name: 'Paracetamol', qty_before: 3, qty_after: 2, amount_before: 1500, amount_after: 1000 },
        { change: 'added', name: 'Vitamin C', qty_before: 0, qty_after: 1, amount_before: 0, amount_after: 200 },
        { change: 'removed', name: 'ORS', qty_before: 2, qty_after: 0, amount_before: 400, amount_after: 0 },
      ],
      payment_corrections: [{ kind: 'sale', amount: 1500, from: 'Cash', to: 'Split', from_allocations: [{ method: 'Cash', amount: 1500 }], to_allocations: [{ method: 'Cash', amount: 900 }, { method: 'Transfer', amount: 600 }], after_shift_close: true }],
      reason: 'customer paid part by transfer', staff_name: 'Bisi',
    }
    expect(describeEditChanges(m)).toEqual([
      'Paracetamol: quantity 3 → 2',
      'Vitamin C added (1 × ₦200)',
      'ORS removed (was 2)',
      'Discount ₦0 → ₦100',
      'Customer Walk-in → Ada Okafor (linked to a customer record)',
      'Note added: Call before delivery',
      'Payment of ₦1,500: Cash → Cash ₦900 + Bank Transfer ₦600 (after its shift closed)',
    ])
    const d = describeCorrection({ action: 'sale.edited', actor_type: 'staff', metadata: m })
    expect(d).toMatchObject({ label: 'Edited', reason: 'customer paid part by transfer', by: 'Bisi' })
    expect(d.detail).toBe('Total ₦1,500 → ₦1,100 · payment method corrected · customer changed · note changed')
    expect(d.changes).toHaveLength(7)
    // A method-only correction keeps the total and says so.
    const only = describeCorrection({ action: 'sale.edited', actor_type: 'owner', metadata: { before: { total: 900 }, after: { total: 900 }, changed: { lines: false, customer: false, notes: false }, payment_corrections: [{}, {}] } })
    expect(only).toMatchObject({ detail: '2 payment methods corrected', by: 'Owner' })
  })

  it('confirms with the database figures, not the preview', () => {
    expect(editResultMessage({ unchanged: true })).toMatch(/Nothing to save/)
    expect(editResultMessage(null)).toBe('Sale updated.')
    expect(editResultMessage({
      total: 1500, balance: 0, overpaid: 0, before: { total: 1500, client_name: 'Walk-in' }, after: { client_name: 'Walk-in' },
      corrections: [{ kind: 'sale', amount: 1500, from_allocations: [{ method: 'Cash', amount: 1500 }], to_allocations: [{ method: 'Transfer', amount: 1500 }] }],
    })).toBe('Sale updated: payment of ₦1,500 corrected from Cash to Bank Transfer. Reports, cash and the audit trail are in step.')
    expect(editResultMessage({ total: 500, balance: 0, overpaid: 1000, before: { total: 1500, client_name: 'Walk-in' }, after: { client_name: 'Ada' }, corrections: [] }))
      .toBe('Sale updated: total ₦1,500 → ₦500; customer now Ada; ₦1,000 received above the new total (refund due). Reports, cash and the audit trail are in step.')
  })
})
