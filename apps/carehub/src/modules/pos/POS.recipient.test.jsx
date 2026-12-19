// Recipient details at the till (owner brief 2026-12-17): an optional dialog from the Current Sale panel (who collected
// the products, a note, a signature); a small summary once saved, editable until the sale is charged; recorded with the
// sale while the customer stays the account holder; nothing sent for a sale without them. Cart controls stay the
// existing ones, named per product, and editing the cart records nothing (no sale, no stock movement).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ saleCreate: vi.fn(), saleUpdate: vi.fn(), recordUnderpayment: vi.fn() }))
vi.mock('../../hooks/queries', () => ({
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false })),
  useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: [{ id: 'c1', full_name: 'Ibrahim Musa', phone: '0803' }], isLoading: false, isError: false, refetch: vi.fn() })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => {
  const real = await orig()
  return { ...real, saleRepository: { ...real.saleRepository, create: h.saleCreate, update: h.saleUpdate } }
})
vi.mock('../debts/repositories', () => ({ debtRepository: { recordUnderpayment: h.recordUnderpayment } }))
vi.mock('../consultation/repositories', () => ({ consultationRepository: { getRecommendedProductIds: vi.fn(async () => []) } }))

import POS from './POS.jsx'
import { RECIPIENT_NOT_READY } from './recipientDetails'

const BRAND = { id: 'biz-1', name: 'Pharm Tama' }
const PRODUCTS = [
  { id: 'p1', name: 'Amoxicillin 500mg', category: 'Prescription Drugs', price: 5000, stock: 20 },
  { id: 'p2', name: 'Paracetamol 500mg', category: 'OTC', price: 300, stock: 50 },
]
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

let host, root, setProducts
const $ = (sel) => document.body.querySelector(sel)
const buttons = () => [...document.body.querySelectorAll('button')]
const button = (text) => buttons().find((b) => b.textContent.trim() === text)
const dialog = () => document.body.querySelector('[role="dialog"]')
function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
async function click(el) { await act(async () => { el.click() }) }
async function render(draft) {
  if (draft) localStorage.setItem('carehub_draft_pos_biz-1_owner', JSON.stringify({ version: 1, savedAt: Date.now(), value: draft }))
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  setProducts = vi.fn()
  await act(async () => {
    root.render(<MemoryRouter><POS brand={BRAND} products={PRODUCTS} setProducts={setProducts} role='Owner' perms={{}} /></MemoryRouter>)
  })
}
async function addAmoxil(times = 1) {
  const add = host.querySelector('button[aria-label^="Add Amoxicillin"]')
  for (let i = 0; i < times; i++) await click(add)
}
const lastSale = () => h.saleCreate.mock.calls.at(-1)[1]

beforeEach(() => {
  localStorage.clear()
  h.saleCreate.mockReset().mockResolvedValue({ queued: false })
  h.saleUpdate.mockReset()
  h.recordUnderpayment.mockReset().mockResolvedValue({})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('the recipient details button', () => {
  it('is a small optional button in the Current Sale panel; the fields are only in the dialog', async () => {
    await render()
    const add = $('[data-testid="pos-add-recipient"]')
    expect(add.textContent.trim()).toBe('Add Recipient Details (Optional)')
    expect(host.querySelector('[data-testid="pos-cart-panel"]').contains(add)).toBe(true)
    expect($('#pos-recipient-name')).toBeNull()
    await click(add)
    expect(dialog().textContent).toContain('Recipient details (optional)')
    expect($('#pos-recipient-name')).not.toBeNull()
    expect($('#pos-recipient-note')).not.toBeNull()
    for (const label of ['Save recipient details', 'Cancel', 'Clear signature']) expect(button(label)).toBeTruthy()
  })

  it('saves, closes, shows a short summary, and opens again to edit before the sale is completed', async () => {
    await render()
    await addAmoxil()
    await click($('[data-testid="pos-add-recipient"]'))
    await act(async () => { type($('#pos-recipient-name'), '  Tama ') })
    await act(async () => { type($('#pos-recipient-note'), 'Collected for her brother') })
    await click(button('Save recipient details'))
    expect(dialog()).toBeNull()
    const summary = $('[data-testid="pos-recipient-summary"]')
    expect(summary.textContent).toContain('Received by Tama · note')
    expect(document.body.textContent).toContain('Recipient details added to this sale.')
    // Edit: the dialog opens with what was saved; Cancel keeps it.
    await click($('button[aria-label="Edit recipient details"]'))
    expect($('#pos-recipient-name').value).toBe('Tama')
    await act(async () => { type($('#pos-recipient-name'), 'Someone else') })
    await click(button('Cancel'))
    expect($('[data-testid="pos-recipient-summary"]').textContent).toContain('Received by Tama')
    // Remove details takes them off the sale.
    await click($('button[aria-label="Edit recipient details"]'))
    await click(button('Remove details'))
    expect($('[data-testid="pos-recipient-summary"]')).toBeNull()
    expect($('[data-testid="pos-add-recipient"]')).not.toBeNull()
  })

  it('can be skipped: a sale without recipient details sends no recipient fields', async () => {
    await render()
    await addAmoxil()
    await click(host.querySelector('button.pos-charge'))
    expect(Object.keys(lastSale()).filter((k) => k.startsWith('recipient'))).toEqual([])
  })
})

describe('charging a sale with recipient details', () => {
  const draft = (recipient, extra = {}) => ({
    cart: [{ id: 'p1', name: 'Amoxicillin 500mg', price: 5000, qty: 2, category: 'Prescription Drugs' }],
    client: 'Ibrahim Musa', method: 'Cash', cash: '', disc: '', discPct: false, splitAmounts: { Cash: '', Transfer: '', POS: '' },
    creditAmountPaid: '', creditMethod: 'Cash', holdNote: '', resumedSale: null, recipient, ...extra,
  })

  it('records them with the sale; the customer stays the account holder', async () => {
    await render(draft({ name: 'Tama', note: 'Collected for her brother', signature: SIG }))
    expect($('[data-testid="pos-recipient-summary"]').textContent).toContain('Received by Tama · note · signed')
    await click(host.querySelector('button.pos-charge'))
    expect(lastSale()).toMatchObject({
      client_name: 'Ibrahim Musa', total: 10000,
      recipient_name: 'Tama', recipient_note: 'Collected for her brother', recipient_signature: SIG,
    })
    // The sale-complete card says who received the products; the next sale starts without them.
    expect(host.querySelector('[data-testid="pos-receipt-recipient"]').textContent).toBe('Received by Tama · signed')
  })

  it('a credit sale keeps its debt on the account holder', async () => {
    await render(draft({ name: 'Tama', note: '', signature: '' }, { method: 'Credit' }))
    // The customer typed for the sale is a saved client, so the debt is recorded against them.
    expect($('[data-testid="pos-credit-customer"]').textContent).toContain('Recorded against Ibrahim Musa.')
    await click(host.querySelector('button.pos-charge'))
    expect(lastSale()).toMatchObject({ client_name: 'Ibrahim Musa', client_id: 'c1', is_credit: true, recipient_name: 'Tama' })
    expect(lastSale()).not.toHaveProperty('recipient_note')
    expect(h.recordUnderpayment).toHaveBeenCalledWith(expect.objectContaining({ partyName: 'Ibrahim Musa', clientId: 'c1' }))
  })

  it('says plainly when the database cannot store them yet, and records nothing', async () => {
    h.saleCreate.mockRejectedValueOnce(new Error("Supabase error (400): Could not find the 'recipient_name' column of 'sales' in the schema cache"))
    await render(draft({ name: 'Tama', note: '', signature: '' }))
    await click(host.querySelector('button.pos-charge'))
    expect(document.body.textContent).toContain(RECIPIENT_NOT_READY)
    expect(host.querySelector('[data-testid="pos-receipt-recipient"]')).toBeNull()
    expect(setProducts).not.toHaveBeenCalled()
  })

  it('the hold dialog says recipient details are recorded when the sale is charged, not with a held sale', async () => {
    await render(draft({ name: 'Tama', note: '', signature: '' }))
    await click(host.querySelector('button.pos-hold'))
    expect(dialog().querySelector('[role="note"]').textContent).toMatch(/not kept with a held sale/)
  })
})

describe('the products in the sale', () => {
  it('each line shows its name, unit price, quantity and line total, with controls named for the product', async () => {
    await render()
    await addAmoxil(2)
    const line = host.querySelector('li.pos-cart-item')
    expect(line.textContent).toContain('Amoxicillin 500mg')
    expect(line.textContent).toContain('₦5,000 each')
    expect(line.querySelector('[data-testid="pos-line-total"]').textContent).toBe('Line total ₦10,000')
    expect(line.querySelector('input[aria-label="Quantity of Amoxicillin 500mg"]').value).toBe('2')
    for (const name of ['Decrease quantity of Amoxicillin 500mg', 'Increase quantity of Amoxicillin 500mg', 'Remove Amoxicillin 500mg from the sale']) {
      expect(line.querySelector(`button[aria-label="${name}"]`)).not.toBeNull()
    }
  })

  it('editing quantities and removing a line update the totals and record nothing (no sale, no stock change)', async () => {
    await render()
    await addAmoxil()
    await click(host.querySelector('button[aria-label^="Add Paracetamol"]'))
    const total = () => host.querySelector('[data-testid="pos-total"]').textContent
    expect(total()).toBe('₦5,300')
    await click(host.querySelector('button[aria-label="Increase quantity of Amoxicillin 500mg"]'))
    expect(total()).toBe('₦10,300')
    await click(host.querySelector('button[aria-label="Decrease quantity of Amoxicillin 500mg"]'))
    await act(async () => { type(host.querySelector('input[aria-label="Quantity of Paracetamol 500mg"]'), '3') })
    expect(total()).toBe('₦5,900')
    await click(host.querySelector('button[aria-label="Remove Paracetamol 500mg from the sale"]'))
    expect(total()).toBe('₦5,000')
    expect(host.querySelectorAll('li.pos-cart-item')).toHaveLength(1)
    expect(h.saleCreate).not.toHaveBeenCalled()
    expect(h.saleUpdate).not.toHaveBeenCalled()
    expect(setProducts).not.toHaveBeenCalled()
  })

  it('keeps the heading, the list of products and Total, Hold and Charge in their own parts of the panel', async () => {
    await render()
    await addAmoxil()
    const panel = host.querySelector('section[data-testid="pos-cart-panel"]')
    expect(panel.querySelector('h2#pos-current-sale').textContent).toMatch(/^Current Sale/)
    const list = panel.querySelector('[data-testid="pos-cart-list"]')
    expect(list.style.overflowY).toBe('auto')
    expect(list.style.minHeight).toBe('clamp(150px, 34%, 280px)')
    expect(panel.querySelector('[data-testid="pos-checkout"]').style.overflowY).toBe('auto')
    const actions = panel.querySelector('[data-testid="pos-checkout-actions"]')
    expect(actions.style.flexShrink).toBe('0')
    expect(actions.querySelector('button.pos-hold')).not.toBeNull()
    expect(actions.querySelector('button.pos-charge')).not.toBeNull()
    expect(actions.querySelector('[data-testid="pos-total"]').textContent).toBe('₦5,000')
  })
})
