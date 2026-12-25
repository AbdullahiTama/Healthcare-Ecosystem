// Edit Payment Method (SalePaymentForm, inside SaleDetailModal): what is shown, the live reconciliation, the confirmation,
// and that a refusal or a dropped connection keeps everything typed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, useState } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const h = vi.hoisted(() => ({ save: vi.fn(), can: vi.fn() }))
vi.mock('./repositories', () => ({ saleRepository: { correctPayment: h.save }, paymentRepository: { canCorrectAmounts: h.can } }))
import SalePaymentForm from './SalePaymentForm.jsx'

const SALE = { id: 's1', txn_no: 'TXN-35', created_at: '2026-12-01T09:00:00', client_id: 'c1', client_name: 'Bisi Ade', total: 35000, amount_paid: 35000, balance: 0, payment_method: 'Cash' }
const CASH = [{ id: 'p1', kind: 'sale', method: 'Cash', amount: 35000, allocations: [{ method: 'Cash', amount: 35000 }] }]
let host, root, onSaved
function Harness(props) {
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('form')
  const [ready, setReady] = useState(false)
  return (
    <>
      <SalePaymentForm sale={SALE} payments={CASH} businessId='b1' customerName='Bisi Ade' step={step} setStep={setStep} busy={busy} setBusy={setBusy} onReady={setReady} onSaved={onSaved} {...props} />
      {ready && <button type='submit' form='sale-payment-form' disabled={busy}>{step}</button>}
    </>
  )
}
const render = (props = {}) => act(async () => { root.render(<Harness {...props} />) })
const $ = (s) => host.querySelector(s)
const text = () => host.textContent
const choose = (m) => act(async () => { $(`input[value="${m}"]`).click() })
const type = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const submit = () => act(async () => { $('#sale-payment-form').requestSubmit($('button[form]')) })
const partSplit = async () => {
  await choose('Split')
  await type($('#sale-payment-split-Cash'), '10000'); await type($('#sale-payment-split-Transfer'), '15000'); await type($('#sale-payment-split-POS'), '5000')
  await type($('#sale-payment-reason'), 'Part paid, keyed as cash')
}

beforeEach(async () => {
  h.save.mockReset().mockResolvedValue({ payment_method: 'Split' }); h.can.mockReset().mockResolvedValue(true)
  onSaved = vi.fn(); vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('SalePaymentForm', () => {
  it('shows the sale read-only and only the inputs its method needs', async () => {
    await render()
    for (const t of ['TXN-35', 'Bisi Ade', 'Current methodCash', 'Amount paid₦35,000', 'Outstanding₦0', 'Bank Transfer', 'POS (Card)', 'Split Payment']) expect(text()).toContain(t)
    expect($('#sale-payment-received')).toBeTruthy(); expect($('#sale-payment-split-Cash')).toBeNull(); expect($('#sale-payment-deposit')).toBeNull()
    await choose('Split'); expect($('#sale-payment-split-Cash')).toBeTruthy(); expect($('#sale-payment-received')).toBeNull()
    await choose('Credit'); expect($('#sale-payment-deposit')).toBeTruthy(); expect(text()).toContain('Unpaid, on credit')
  })

  it('reconciles as amounts are typed, warns about credit, and saves only after the confirmation', async () => {
    await render()
    await partSplit()
    expect(text()).toContain('Total paid₦35,000₦30,000')
    expect(text()).toContain('Outstanding (customer credit)₦0₦5,000')
    expect(text()).toContain('Bisi Ade will owe it')
    await submit()
    expect(h.save).not.toHaveBeenCalled()
    expect(text()).toContain('Change TXN-35 from Cash to Split Payment?')
    expect(text()).toContain('Bisi Ade will owe it')
    await submit()
    expect(h.save).toHaveBeenCalledTimes(1)
    expect(h.save.mock.calls[0]).toEqual(['s1', { method: 'Split', reason: 'Part paid, keyed as cash', expected: { method: 'Cash', amount_paid: 35000, balance: 0 },
      allocations: [{ method: 'Cash', amount: 10000 }, { method: 'Transfer', amount: 15000 }, { method: 'POS', amount: 5000 }] }])
    expect(onSaved).toHaveBeenCalledWith({ payment_method: 'Split' })
  })

  it('does not reach the confirmation unchanged, invalid or without a reason', async () => {
    await render()
    await submit(); expect($('[role=alert]').textContent).toContain('Nothing has been changed yet')
    await choose('Transfer'); await submit(); expect($('[role=alert]').textContent).toContain('Give a reason')
    await type($('#sale-payment-received'), '40000'); await submit(); expect($('[role=alert]').textContent).toContain('more than the sale total')
    expect(text()).not.toContain('Change TXN-35'); expect(h.save).not.toHaveBeenCalled()
  })

  it.each([
    ['a refusal', new Error('Supabase error (400): This sale was changed by someone else since you opened it. Close it, open it again and check the payment'), 'changed by someone else'],
    ['a dropped connection', new TypeError('Failed to fetch'), 'could not confirm'],
    ['a database without the update', new Error('Supabase error (404): PGRST202 Could not find the function public.correct_sale_payment'), 'latest database update'],
  ])('%s says what happened and keeps what was typed', async (_, err, words) => {
    h.save.mockRejectedValue(err)
    await render(); await partSplit(); await submit(); await submit()
    expect($('[role=alert]').textContent).toContain(words)
    expect($('#sale-payment-split-Transfer').value).toBe('15000'); expect($('#sale-payment-reason').value).toBe('Part paid, keyed as cash')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('a double submit saves once', async () => {
    let done; h.save.mockReturnValue(new Promise((r) => { done = r }))
    await render(); await partSplit(); await submit()
    await act(async () => { const f = $('#sale-payment-form'); f.requestSubmit(); f.requestSubmit() })
    expect(h.save).toHaveBeenCalledTimes(1)
    await act(async () => done({}))
  })

  it('loading, failed payments and a database without the update offer nothing to submit', async () => {
    await render({ payments: null }); expect(text()).toContain('Loading payments'); expect($('button[form]')).toBeNull()
    const again = vi.fn()
    await render({ payments: 'error', onReloadPayments: again }); expect($('[role=alert]').textContent).toContain('could not be loaded')
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again').click() }); expect(again).toHaveBeenCalled()
    await render({ payments: CASH }); expect($('button[form]')).toBeTruthy()
    h.can.mockResolvedValue(false); await render({ businessId: 'b2' }); expect(text()).toContain('has not been applied yet'); expect($('button[form]')).toBeNull()
  })
})
