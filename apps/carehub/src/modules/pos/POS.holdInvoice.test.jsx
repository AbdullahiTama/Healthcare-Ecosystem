// Held sales: an invoice for the customer, shown in full first and printed, saved or shared only when chosen (Part D),
// and the customer record linked so the sale counts in their history.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ open: [], clients: [], saleCreate: vi.fn(), updateHeld: vi.fn() }))
vi.mock('../../hooks/queries', () => ({
  useTodaySales: vi.fn(() => ({ data: [], isLoading: false })),
  useOpenSales: vi.fn(() => ({ data: h.open, isLoading: false, isError: false, refetch: vi.fn() })),
  useRecentSales: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: h.clients, isLoading: false, isError: false, refetch: vi.fn() })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => {
  const real = await orig()
  return { ...real, saleRepository: { ...real.saleRepository, create: h.saleCreate, updateHeld: h.updateHeld, history: vi.fn(async () => []) } }
})
vi.mock('../debts/repositories', () => ({ debtRepository: { recordUnderpayment: vi.fn(async () => ({})) } }))
vi.mock('../consultation/repositories', () => ({ consultationRepository: { getRecommendedProductIds: vi.fn(async () => []) } }))
// No real PDF in these tests: the preview's PDF is a stand-in.
vi.mock('./receiptPdf.js', () => ({ createReceiptPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })) }))

import POS from './POS.jsx'

// The sale in progress is kept in localStorage (posDraft.js); each test starts with an empty till.
beforeEach(() => { localStorage.clear() })

const BRAND = { id: 'biz-1', name: 'Pharm Tama', address: '1 Marina' }
const PRODUCTS = [{ id: 'p1', name: 'Amoxicillin 500mg', category: 'Prescription Drugs', price: 1200, stock: 20 }]
const HELD = { id: 'h1', txn_no: 'HLD-1', client_name: 'Ada Obi', is_on_hold: true, status: null, subtotal: 2400, total: 2400, discount: 0, notes: 'back in 30 min',
  created_at: '2026-10-27T09:00:00', items: JSON.stringify([{ id: 'p1', name: 'Amoxicillin 500mg', price: 1200, qty: 2 }]) }

let host, root, printWin
const buttons = () => [...document.body.querySelectorAll('button')]
const button = (text) => buttons().find((b) => b.textContent.trim() === text)
const hasText = (t) => document.body.textContent.includes(t)
async function click(el) { await act(async () => { el.click() }); await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
async function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter><POS brand={BRAND} products={PRODUCTS} setProducts={vi.fn()} role='Owner' perms={{ canEditPrice: true }} receiptActions={ACTIONS} /></MemoryRouter>)
  })
}
const tab = (name) => buttons().find((b) => b.textContent.trim().startsWith(name) && b.getAttribute('role') !== 'radio')
const written = () => printWin.document.write.mock.calls.map((c) => c[0]).join('')
const preview = () => document.body.querySelector('iframe[title^="Preview of Invoice"]')
const ACTIONS = { save: vi.fn(async () => 'saved'), share: vi.fn(async () => 'shared'), canShare: () => true }

beforeEach(() => {
  h.open = [HELD]; h.clients = [{ id: 'c-ada', full_name: 'Ada Obi' }]
  h.saleCreate.mockReset().mockResolvedValue({ queued: false })
  h.updateHeld.mockReset().mockResolvedValue(undefined)
  printWin = { document: { open: vi.fn(), write: vi.fn(), close: vi.fn() }, focus: vi.fn(), print: vi.fn(), close: vi.fn() }
  vi.spyOn(window, 'open').mockReturnValue(printWin)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('Held sale invoice', () => {
  it('a held sale opens as an invoice, shown first: amount due, not paid, no payment method; Print prints that', async () => {
    await mount()
    await click(tab('Held'))
    await click(buttons().find((b) => b.getAttribute('aria-label')?.startsWith('Invoice for Ada Obi')))
    expect(window.open).not.toHaveBeenCalled()
    const html = preview().getAttribute('srcdoc')
    expect(html).toContain('<title>Invoice</title>')
    expect(html).toContain('INVOICE')
    expect(html).toContain('HLD-1')
    expect(html).toContain('Amoxicillin 500mg')
    expect(html).toContain('AMOUNT DUE')
    expect(html).toContain('₦2,400')
    expect(html).toContain('Not paid')
    expect(html).toContain('This is an invoice, not a receipt.')
    expect(html).toContain('Note: back in 30 min')
    expect(html).not.toContain('Receipt:')
    expect(html).not.toContain('Change')
    expect(preview().getAttribute('sandbox')).toBe('')
    await click(button('Print'))
    expect(written()).toBe(html)
    expect(hasText('The print dialog was opened.')).toBe(true)
  })

  it('Hold & show invoice saves the held sale with its customer record, then shows its invoice', async () => {
    h.open = []
    await mount()
    await click(button('Add'))
    const name = document.body.querySelector('input[list="pos-clients"]')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'ada obi'); name.dispatchEvent(new Event('input', { bubbles: true })) })
    await click(document.body.querySelector('button.pos-hold'))
    await click(button('Hold & show invoice'))
    expect(h.saleCreate).toHaveBeenCalledTimes(1)
    const saved = h.saleCreate.mock.calls[0][1]
    expect(saved).toMatchObject({ is_on_hold: true, client_id: 'c-ada', amount_paid: 0, total: 1200 })
    expect(window.open).not.toHaveBeenCalled()
    expect(preview().getAttribute('srcdoc')).toContain('INVOICE')
    expect(preview().getAttribute('srcdoc')).toContain(saved.txn_no)
    await click(button('Save PDF'))
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'invoice-' + saved.txn_no.toLowerCase() + '.pdf')
  })

  it('if the held sale is refused, no invoice is shown or printed', async () => {
    h.open = []
    h.saleCreate.mockRejectedValue(new Error('Supabase error (400): price'))
    await mount()
    await click(button('Add'))
    await click(document.body.querySelector('button.pos-hold'))
    await click(button('Hold & show invoice'))
    expect(preview()).toBeNull()
    expect(window.open).not.toHaveBeenCalled()
  })
})
