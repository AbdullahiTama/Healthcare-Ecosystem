// POS payment collection (owner review 2026-12-01, item 7): amount received for Cash, Transfer and POS; part payments
// by any method become the customer's debt; credit sales need the customer's name (phone optional); the debt is linked
// to their record.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ clients: [], createClient: vi.fn(), saleCreate: vi.fn(), recordUnderpayment: vi.fn() }))
vi.mock('../../hooks/queries', () => ({
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })),
  useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: h.clients, isLoading: false, isError: false, refetch: vi.fn() })),
  useCreateClient: vi.fn(() => ({ mutateAsync: h.createClient })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => {
  const real = await orig()
  return { ...real, saleRepository: { ...real.saleRepository, create: h.saleCreate, update: vi.fn() } }
})
vi.mock('../debts/repositories', () => ({ debtRepository: { recordUnderpayment: h.recordUnderpayment } }))
vi.mock('../consultation/repositories', () => ({ consultationRepository: { getRecommendedProductIds: vi.fn(async () => []) } }))

import POS from './POS.jsx'

const BRAND = { id: 'biz-1', name: 'Pharm Tama' }
// Two units of Amoxicillin: ₦10,000.
const PRODUCTS = [{ id: 'p1', name: 'Amoxicillin 500mg', category: 'Prescription Drugs', price: 5000, stock: 20 }]

let host, root
const buttons = () => [...host.querySelectorAll('button')]
const chip = (m) => buttons().find((b) => b.className.includes('pos-pay-chip') && b.textContent.trim() === m)
const chargeButton = () => host.querySelector('button.pos-charge')
const received = () => host.querySelector('#pos-amount-received')
const note = () => host.querySelector('#pos-amount-received-note').textContent
function type(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
async function click(el) { await act(async () => { el.click() }) }
const lastSale = () => h.saleCreate.mock.calls.at(-1)[1]
async function pickNgozi() {
  await act(async () => type(host.querySelector('#credit-customer-search'), 'ngozi'))
  await click(buttons().find((b) => b.textContent.includes('Mama Ngozi')))
}

beforeEach(async () => {
  localStorage.clear()
  h.clients = [{ id: 'c1', full_name: 'Mama Ngozi', phone: '0803 111 2222' }]
  h.createClient.mockReset()
  h.saleCreate.mockReset().mockResolvedValue({ queued: false })
  h.recordUnderpayment.mockReset().mockResolvedValue({})
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter><POS brand={BRAND} products={PRODUCTS} setProducts={vi.fn()} role='Owner' perms={{}} /></MemoryRouter>)
  })
  const add = host.querySelector('button[aria-label^="Add Amoxicillin"]')
  await click(add); await click(add)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('amount received', () => {
  it('Cash, Transfer and POS each ask for the amount received; blank is the full amount', async () => {
    for (const m of ['Cash', 'Transfer', 'POS']) {
      await click(chip(m))
      expect(host.querySelector('label[for="pos-amount-received"]').textContent).toBe('Amount received')
      expect(received().placeholder).toBe('Full amount: ₦10,000')
    }
    await click(chip('Transfer'))
    expect(chargeButton().textContent).toBe('Charge ₦10,000')
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ payment_method: 'Transfer', amount_paid: 10000, balance: 0, is_credit: false })
    expect(h.recordUnderpayment).not.toHaveBeenCalled()
  })

  it('cash over the total shows the change and stores the cash tendered', async () => {
    await click(chip('Cash'))
    await act(async () => type(received(), '12000'))
    expect(note()).toBe('Change: ₦2,000')
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ payment_method: 'Cash', amount_paid: 12000, balance: 0, is_credit: false })
    expect(host.textContent).toContain('Change')
  })

  it('a POS payment over the total is refused before charging', async () => {
    await click(chip('POS'))
    await act(async () => type(received(), '12000'))
    expect(note()).toMatch(/more than the total/)
    expect(chargeButton().disabled).toBe(true)
  })
})

describe('part payment', () => {
  it('less than the total shows the balance and asks who owes it', async () => {
    await click(chip('Transfer'))
    await act(async () => type(received(), '6000'))
    expect(note()).toBe('Balance outstanding: ₦4,000')
    expect(host.querySelector('[data-testid="pos-credit-customer"]').textContent).toContain('₦4,000 owed after this part payment')
    expect(chargeButton().textContent).toBe('Select a customer')
    expect(chargeButton().disabled).toBe(true)
  })

  it('records the amount paid, the balance and the method, as a credit sale linked to the customer, and the debt', async () => {
    await click(chip('Transfer'))
    await act(async () => type(received(), '6000'))
    await pickNgozi()
    expect(chargeButton().textContent).toBe('Record part payment · ₦6,000')
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ client_id: 'c1', client_name: 'Mama Ngozi', payment_method: 'Transfer', amount_paid: 6000, balance: 4000, is_credit: true, total: 10000 })
    expect(h.recordUnderpayment).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'c1', partyName: 'Mama Ngozi', amount: 10000, amountPaid: 6000, source: 'credit_sale' }))
    expect(h.recordUnderpayment.mock.calls[0][0].description).toMatch(/^Part payment \(Transfer\)/)
    // The receipt shows what was paid and what is owed.
    expect(host.textContent).toContain('Paid Now')
    expect(host.textContent).toContain('Balance Owed')
  })

  it('a short cash payment is a part payment too (no more debts against "Walk-in")', async () => {
    await click(chip('Cash'))
    await act(async () => type(received(), '2500'))
    expect(chargeButton().disabled).toBe(true)
    await pickNgozi()
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ payment_method: 'Cash', amount_paid: 2500, balance: 7500, is_credit: true, client_id: 'c1' })
    expect(h.recordUnderpayment.mock.calls[0][0].partyName).toBe('Mama Ngozi')
  })

  it('a split that falls short leaves a balance owed by the customer', async () => {
    await click(chip('Split'))
    const inputs = [...host.querySelectorAll('input[placeholder="0"]')]
    await act(async () => { type(inputs[0], '3000'); type(inputs[1], '2000') })
    expect(host.textContent).toContain('Balance outstanding: ₦5,000')
    await pickNgozi()
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ payment_method: 'Split', amount_paid: 5000, balance: 5000, is_credit: true })
    expect(JSON.parse(lastSale().payment_split)).toEqual({ Cash: 3000, Transfer: 2000 })
  })
})

describe('credit sale', () => {
  it('a deposit now is recorded under the method it was paid by', async () => {
    await click(chip('Credit'))
    await act(async () => type(host.querySelector('input[aria-label="Amount paid now"]'), '3000'))
    await click(buttons().find((b) => b.getAttribute('role') === 'radio' && b.textContent === 'POS'))
    await pickNgozi()
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ payment_method: 'Credit', amount_paid: 3000, balance: 7000, is_credit: true, client_id: 'c1' })
    expect(JSON.parse(lastSale().payment_split)).toEqual({ POS: 3000 })
  })

  it('a new customer needs only a name (phone optional), and the sale and debt are linked to the new record', async () => {
    h.createClient.mockResolvedValue([{ id: 'c9', full_name: 'Baba Tunde', phone: null }])
    await click(chip('Credit'))
    await act(async () => type(host.querySelector('#credit-customer-search'), 'Baba Tunde'))
    await click(buttons().find((b) => b.textContent.includes('Add a new customer')))
    await act(async () => host.querySelector('form[aria-label="Add a new customer"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(h.createClient).toHaveBeenCalledWith(expect.objectContaining({ full_name: 'Baba Tunde', phone: null }))
    // The new record is picked once the clients list has it.
    h.clients = [...h.clients, { id: 'c9', full_name: 'Baba Tunde', phone: null }]
    await act(async () => { root.render(<MemoryRouter><POS brand={BRAND} products={PRODUCTS} setProducts={vi.fn()} role='Owner' perms={{}} /></MemoryRouter>) })
    expect(chargeButton().textContent).toBe('Record credit sale')
    await click(chargeButton())
    expect(lastSale()).toMatchObject({ client_id: 'c9', client_name: 'Baba Tunde', is_credit: true, balance: 10000 })
    expect(h.recordUnderpayment).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'c9' }))
  })

  it('a deposit of the whole amount is not a credit sale', async () => {
    await click(chip('Credit'))
    await act(async () => type(host.querySelector('input[aria-label="Amount paid now"]'), '10000'))
    expect(host.textContent).toContain('That pays the whole amount')
    expect(chargeButton().disabled).toBe(true)
  })
})
