import { describe, it, expect, vi } from 'vitest'
import { createLedgerReader, groupPaymentLines, paymentLineKey, paymentMethodText, correctionNote, methodName } from './paymentLedger'

// Lines as sale_payment_lines returns them: one row per payment and effective method.
const lines = [
  { id: 'p1', sale_id: 's1', kind: 'sale', method: 'Transfer', amount: 600, payment_amount: 1500, original_method: 'Cash', method_corrected: true, allocation: 2, allocations: 2 },
  { id: 'p1', sale_id: 's1', kind: 'sale', method: 'Cash', amount: 900, payment_amount: 1500, original_method: 'Cash', method_corrected: true, allocation: 1, allocations: 2 },
  { id: 'p2', sale_id: 's1', kind: 'collection', method: 'POS', amount: 400, payment_amount: 400, original_method: 'Cash', method_corrected: true, allocation: 1, allocations: 1 },
  { id: 'p3', sale_id: 's2', kind: 'sale', method: 'Unspecified', amount: 250, payment_amount: 250, original_method: 'Unspecified', method_corrected: false, allocation: 1, allocations: 1 },
]

describe('the effective payments ledger', () => {
  it('groups lines into one row per payment, keeping the payment amount and its allocation', () => {
    const [a, b, c] = groupPaymentLines(lines)
    expect(a).toMatchObject({ id: 'p1', amount: 1500, method: 'Split', original_method: 'Cash', method_corrected: true })
    expect(a.allocations).toEqual([{ method: 'Cash', amount: 900 }, { method: 'Transfer', amount: 600 }])
    expect(a).not.toHaveProperty('allocation')
    expect(b).toMatchObject({ id: 'p2', amount: 400, method: 'POS', allocations: [{ method: 'POS', amount: 400 }] })
    expect(c).toMatchObject({ id: 'p3', method: 'Unspecified', method_corrected: false })
    expect(groupPaymentLines([]).length).toBe(0)
    expect(groupPaymentLines(null).length).toBe(0)
  })

  it('reads the raw table rows (before the migration) as uncorrected single-method payments', () => {
    const [p] = groupPaymentLines([{ id: 'p9', kind: 'sale', method: 'Cash', amount: 1000.5 }])
    expect(p).toMatchObject({ id: 'p9', amount: 1000.5, method: 'Cash', original_method: 'Cash', method_corrected: false, allocations: [{ method: 'Cash', amount: 1000.5 }] })
  })

  it('keys each line uniquely and names methods for people', () => {
    expect(new Set(lines.map(paymentLineKey)).size).toBe(lines.length)
    expect(paymentLineKey({ id: 'x' })).toBe('x:1')
    expect(methodName('Unspecified')).toBe('Not recorded')
    expect(methodName(undefined)).toBe('Not recorded')
    const [a, b, c] = groupPaymentLines(lines)
    expect(paymentMethodText(a)).toBe('Cash ₦900 + Bank Transfer ₦600')
    expect(paymentMethodText(b)).toBe('POS (Card)')
    expect(paymentMethodText(c)).toBe('Not recorded')
    expect(paymentMethodText({ method: 'Transfer' })).toBe('Bank Transfer')
    expect(correctionNote(a)).toBe('corrected from Cash')
    expect(correctionNote(c)).toBe('')
  })

  it('reads the view, and falls back to the table once when the view is not deployed', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const read = createLedgerReader()
    const query = vi.fn(async (table) => {
      if (table === 'sale_payment_lines') throw new Error('Supabase error (404): PGRST205 Could not find the table public.sale_payment_lines')
      return [{ id: 'p1' }]
    })
    expect(await read(query)).toEqual([{ id: 'p1' }])
    expect(query.mock.calls.map((c) => c.slice(0, 2))).toEqual([['sale_payment_lines', true], ['sale_payments', false]])
    await read(query)
    expect(query.mock.calls.slice(2).map((c) => c[0])).toEqual(['sale_payments']) // remembered
    info.mockRestore()
  })

  it('does not hide any other failure behind the fallback', async () => {
    const read = createLedgerReader()
    await expect(read(async () => { throw new Error('Supabase error (500): boom') })).rejects.toThrow('boom')
  })
})
