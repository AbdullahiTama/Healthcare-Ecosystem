// Editing a completed sale (SaleEditForm, inside SaleDetailModal): the five sections, payment-method corrections,
// the customer, notes, price permission, and what happens when the database refuses or the connection drops.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, useState } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ correct: vi.fn() }))
vi.mock('./repositories', () => ({ saleRepository: { correct: h.correct } }))

import SaleEditForm from './SaleEditForm.jsx'

const SALE = {
  id: 's1', txn_no: 'TXN-1001', created_at: '2026-12-01T09:00:00', staff_name: 'Bisi', shift_id: 'sh1',
  client_id: 'c1', client_name: 'Ada Okafor', notes: null, discount: 0, subtotal: 1500, total: 1500, amount_paid: 1500, refunded_amount: 0,
  payment_method: 'Cash', items: JSON.stringify([{ id: 'p1', name: 'Paracetamol 500mg', price: 750, qty: 2 }]),
}
const CASH = { id: 'pay1', kind: 'sale', method: 'Cash', amount: 1500, allocations: [{ method: 'Cash', amount: 1500 }], original_method: 'Cash', method_corrected: false, received_at: '2026-12-01T09:00:00', staff_name: 'Bisi', shift_id: 'sh1' }
const CLIENTS = [{ id: 'c1', full_name: 'Ada Okafor', phone: '0803 111 2222' }, { id: 'c2', full_name: 'Bola Ade', phone: '0805 000 0000' }]

let host, root, onSaved, setBusySpy
// The modal owns `busy` and the footer's submit button (form='sale-edit-form').
function Harness(props) {
  const [busy, setBusy] = useState(false)
  return (
    <>
      <SaleEditForm sale={SALE} payments={[CASH]} clients={CLIENTS} shiftsById={{ sh1: { id: 'sh1', staff_name: 'Bisi', opened_at: '2026-12-01T08:00:00', closed_at: '2026-12-01T18:00:00' } }}
        busy={busy} setBusy={(b) => { setBusySpy(b); setBusy(b) }} onSaved={onSaved} {...props} />
      <button type='submit' form='sale-edit-form' disabled={busy}>Save changes</button>
    </>
  )
}
async function mount(props = {}) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<Harness {...props} />) })
}
const $ = (sel) => host.querySelector(sel)
const text = () => host.textContent
const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name)
async function click(el) { await act(async () => { el.click() }) }
async function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
// The footer button submits the form it names (form attribute), as in the modal.
async function save() { await act(async () => { $('#sale-edit-form').requestSubmit(button('Save changes')) }) }

beforeEach(() => {
  h.correct.mockReset()
  onSaved = vi.fn()
  setBusySpy = vi.fn()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  vi.restoreAllMocks()
})

describe('SaleEditForm', () => {
  it('shows the five sections, with the receipt, time, cashier and shift read-only', async () => {
    await mount()
    expect([...host.querySelectorAll('h3')].map((x) => x.textContent)).toEqual(['Transaction & customer', 'Products', 'Discount & totals', 'Payment', 'Reason'])
    expect(text()).toContain('TXN-1001')
    expect(text()).toContain('Bisi')
    expect(text()).toContain('The receipt number, time, cashier and shift stay as recorded.')
    // No editable control for the protected facts.
    expect(host.querySelectorAll('input[id*="receipt"], input[id*="cashier"], input[id*="shift"]').length).toBe(0)
    // The payment: its amount is shown, its method is the one thing that can change.
    expect(text()).toContain('Recorded as Cash')
    expect(text()).toContain('its shift has closed')
    expect($('#sale-edit-pay-0')).not.toBeNull()
    expect([...$('#sale-edit-pay-0').options].map((o) => o.value)).toEqual(['Cash', 'Transfer', 'POS', 'Split'])
    // The edit form is an empty submit target: the fields are not inside it.
    expect($('#sale-edit-form').children.length).toBe(0)
  })

  it('a method-only correction sends just that, with the method the person saw, and reports no stock change', async () => {
    const result = { sale_id: 's1', unchanged: false, total: 1500, corrections: [{ kind: 'sale', amount: 1500 }] }
    h.correct.mockResolvedValueOnce(result)
    await mount()
    await type($('#sale-edit-pay-0'), 'Transfer')
    expect(text()).toContain('Will be corrected: Cash → Bank Transfer')
    await type($('#sale-edit-reason-input'), '  paid by transfer  ')
    await save()
    expect(h.correct).toHaveBeenCalledTimes(1)
    const [id, body] = h.correct.mock.calls[0]
    expect(id).toBe('s1')
    expect(body).toMatchObject({ clientId: 'c1', clientName: 'Ada Okafor', reason: 'paid by transfer', discount: 0, notes: undefined,
      paymentMethods: [{ payment_id: 'pay1', method: 'Transfer', expected: 'Cash' }] })
    expect(body.items).toEqual([{ id: 'p1', name: 'Paracetamol 500mg', price: 750, qty: 2 }])
    expect(onSaved).toHaveBeenCalledWith(result, { linesChanged: false })
  })

  it('a split must add up to the payment before anything is sent', async () => {
    h.correct.mockResolvedValueOnce({ sale_id: 's1' })
    await mount()
    await type($('#sale-edit-pay-0'), 'Split')
    const cash = host.querySelector('input[aria-label^="Cash part"]')
    const transfer = host.querySelector('input[aria-label^="Transfer part"]')
    await type(cash, '1000')
    expect(text()).toContain('still to place')
    await type($('#sale-edit-reason-input'), 'part transfer')
    await save()
    expect(h.correct).not.toHaveBeenCalled()
    expect([...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent).join(' ')).toMatch(/₦500 short/)
    await type(transfer, '500')
    expect(text()).toContain('Adds up to')
    await save()
    expect(h.correct).toHaveBeenCalledTimes(1)
    expect(h.correct.mock.calls[0][1].paymentMethods).toEqual([{ payment_id: 'pay1', allocations: [{ method: 'Cash', amount: 1000 }, { method: 'Transfer', amount: 500 }], expected: 'Cash' }])
  })

  it('renaming keeps the customer record; Make walk-in removes it; the note is sent only when changed', async () => {
    h.correct.mockResolvedValue({ sale_id: 's1' })
    await mount()
    expect(text()).toContain('0803 111 2222')
    await type($('#sale-edit-customer-name'), 'Ada O.')
    await type($('#sale-edit-reason-input'), 'name spelling')
    await save()
    expect(h.correct.mock.calls[0][1]).toMatchObject({ clientId: 'c1', clientName: 'Ada O.', notes: undefined, paymentMethods: [] })
    await click(button('Make walk-in'))
    await type($('#sale-edit-notes'), 'Delivered to the ward')
    await save()
    expect(h.correct.mock.calls[1][1]).toMatchObject({ clientId: null, clientName: 'Walk-in', notes: 'Delivered to the ward' })
  })

  it('links the sale to another customer from the list', async () => {
    h.correct.mockResolvedValueOnce({ sale_id: 's1' })
    await mount()
    await click(host.querySelector('button[aria-label^="Change customer"]'))
    await type($('#sale-edit-customer-search'), 'Bola')
    await click(button('Bola Ade0805 000 0000'))
    expect($('#sale-edit-customer-name').value).toBe('Bola Ade')
    await type($('#sale-edit-reason-input'), 'wrong customer')
    await save()
    expect(h.correct.mock.calls[0][1]).toMatchObject({ clientId: 'c2', clientName: 'Bola Ade' })
  })

  it('offers "Add a new customer" only when the caller can create one', async () => {
    await mount({ onCreateClient: undefined })
    await click(host.querySelector('button[aria-label^="Change customer"]'))
    await type($('#sale-edit-customer-search'), 'Zainab')
    expect(text()).not.toContain('Add a new customer')
    act(() => root.unmount()); host.remove()
    const create = vi.fn(async (f) => ({ id: 'c9', ...f }))
    h.correct.mockResolvedValueOnce({ sale_id: 's1' })
    await mount({ onCreateClient: create })
    await click(host.querySelector('button[aria-label^="Change customer"]'))
    await type($('#sale-edit-customer-search'), 'Zainab Bello')
    await click(button('Add a new customer'))
    // The new-customer form is a form of its own, never nested inside the edit form (invalid HTML).
    expect(host.querySelector('form[aria-label="Add a new customer"]')).not.toBeNull()
    expect(host.querySelectorAll('form form').length).toBe(0)
    await act(async () => { host.querySelector('form[aria-label="Add a new customer"]').requestSubmit() })
    expect(create).toHaveBeenCalledWith({ full_name: 'Zainab Bello', phone: null })
    // Adding the customer did not save the sale edit.
    expect(h.correct).not.toHaveBeenCalled()
    expect($('#sale-edit-customer-name').value).toBe('Zainab Bello')
  })

  it('locks prices without "Edit prices" and opens them with it; quantity changes are reported as stock changes', async () => {
    await mount()
    const price = host.querySelector('input[aria-label="Price for Paracetamol 500mg"]')
    expect(price.readOnly).toBe(true)
    expect(text()).toContain('Prices are locked')
    act(() => root.unmount()); host.remove()
    h.correct.mockResolvedValueOnce({ sale_id: 's1', line_changes: [{ change: 'changed' }] })
    await mount({ canEditPrice: true })
    expect(host.querySelector('input[aria-label="Price for Paracetamol 500mg"]').readOnly).toBe(false)
    await type(host.querySelector('input[aria-label="Quantity for Paracetamol 500mg"]'), '1')
    // The totals table previews the database's arithmetic: 750 now, 750 received above it.
    const table = host.querySelector('table[aria-label="Totals before and after the edit"]').textContent
    expect(table).toContain('Refund due')
    await type($('#sale-edit-reason-input'), 'returned one')
    await save()
    expect(onSaved.mock.calls[0][1]).toEqual({ linesChanged: true })
  })

  it('keeps the form open with the database\'s reason when the edit is refused, and allows a retry', async () => {
    h.correct.mockRejectedValueOnce(new Error('Supabase error (403): Changing a price needs the "Edit prices" permission.'))
    await mount()
    await type($('#sale-edit-reason-input'), 'fix')
    await save()
    expect(onSaved).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]').textContent).toBe('Changing a price needs the "Edit prices" permission.')
    expect(setBusySpy.mock.calls.map((c) => c[0])).toEqual([true, false])
    expect($('#sale-edit-reason-input').value).toBe('fix') // nothing the person typed is lost
    h.correct.mockResolvedValueOnce({ sale_id: 's1' })
    await save()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('never sends twice while a save is in flight', async () => {
    let finish
    h.correct.mockImplementationOnce(() => new Promise((r) => { finish = r }))
    await mount()
    await type($('#sale-edit-reason-input'), 'fix')
    await save()
    await save()
    await act(async () => { $('#sale-edit-form').requestSubmit() })
    expect(h.correct).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ sale_id: 's1' }) })
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('explains a dropped connection and an older database in plain words', async () => {
    h.correct.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await mount()
    await type($('#sale-edit-pay-0'), 'POS')
    await type($('#sale-edit-reason-input'), 'card')
    await save()
    expect(host.querySelector('[role="alert"]').textContent).toMatch(/connection dropped.*not made twice/)
    h.correct.mockRejectedValueOnce(new Error('Supabase error (404): PGRST202 Could not find the function public.edit_sale(p_client_id, p_payment_methods) in the schema cache'))
    await save()
    expect(host.querySelector('[role="alert"]').textContent).toMatch(/needs the latest database update\. Nothing was saved/)
  })

  it('shows loading, failed, unavailable and empty payment states', async () => {
    await mount({ payments: null })
    expect(text()).toContain('Loading payments…')
    act(() => root.unmount()); host.remove()
    await mount({ payments: 'error' })
    expect(text()).toContain('The payments could not be loaded')
    act(() => root.unmount()); host.remove()
    await mount({ payments: 'unavailable' })
    expect(text()).toContain('once the payments record is set up')
    act(() => root.unmount()); host.remove()
    await mount({ payments: [] })
    expect(text()).toContain('No money has been received on this sale')
  })
})
