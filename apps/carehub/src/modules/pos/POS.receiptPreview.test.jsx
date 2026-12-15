// Every receipt entry point in the till (after a sale, the Recent list, a sale's details) shows the receipt in full
// first; nothing is printed, saved or shared until that is chosen (Part D, Document-Handling.md).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ recent: [], saleCreate: vi.fn() }))
vi.mock('../../hooks/queries', () => ({
  useTodaySales: vi.fn(() => ({ data: [], isLoading: false })),
  useOpenSales: vi.fn(() => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() })),
  useRecentSales: vi.fn(() => ({ data: h.recent, isLoading: false, isError: false })),
  useSettings: vi.fn(() => ({ data: {} })),
  useClients: vi.fn(() => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() })),
  useCreateClient: vi.fn(() => ({ mutateAsync: vi.fn() })),
  useInvalidateSales: vi.fn(() => vi.fn()),
  useUpsertOpenSale: vi.fn(() => vi.fn()),
}))
vi.mock('./repositories', async (orig) => {
  const real = await orig()
  return {
    ...real,
    saleRepository: { ...real.saleRepository, create: h.saleCreate, history: vi.fn(async () => []) },
    paymentRepository: { ...real.paymentRepository, getForSale: vi.fn(async () => []) },
  }
})
vi.mock('../debts/repositories', () => ({ debtRepository: { recordUnderpayment: vi.fn(async () => ({})) } }))
vi.mock('../consultation/repositories', () => ({ consultationRepository: { getRecommendedProductIds: vi.fn(async () => []) } }))
// No real PDF in these tests: the preview's PDF is a stand-in.
vi.mock('./receiptPdf.js', () => ({ createReceiptPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })) }))

import POS from './POS.jsx'

beforeEach(() => { localStorage.clear() })

const BRAND = { id: 'biz-1', name: 'Pharm Tama', address: '1 Marina' }
const PRODUCTS = [{ id: 'p2', name: 'Vitamin C', category: 'Supplements', price: 300, stock: 20 }]
const DONE = { id: 's1', txn_no: 'TXN-9', client_name: 'Bisi', is_on_hold: false, subtotal: 1200, total: 1200, amount_paid: 1200, payment_method: 'Cash',
  created_at: '2026-10-27T10:00:00', items: JSON.stringify([{ id: 'p1', name: 'Amoxicillin 500mg', price: 1200, qty: 1 }]) }
const ACTIONS = { save: vi.fn(async () => 'saved'), share: vi.fn(async () => 'shared'), canShare: () => true }

let host, root, printWin
const buttons = () => [...document.body.querySelectorAll('button')]
const button = (text) => buttons().find((b) => b.textContent.trim() === text)
const hasText = (t) => document.body.textContent.includes(t)
async function flush() { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
async function click(el) { await act(async () => { el.click() }); await flush(); await flush() }
async function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter><POS brand={BRAND} products={PRODUCTS} setProducts={vi.fn()} role='Owner' perms={{ canEditPrice: true }} receiptActions={ACTIONS} /></MemoryRouter>)
  })
}
const tab = (name) => buttons().find((b) => b.textContent.trim().startsWith(name) && b.getAttribute('role') !== 'radio')
const preview = () => document.body.querySelector('iframe[title^="Preview of Receipt"]')
const written = () => printWin.document.write.mock.calls.map((c) => c[0]).join('')

beforeEach(() => {
  h.recent = [DONE]
  h.saleCreate.mockReset().mockResolvedValue({ queued: false })
  ACTIONS.save.mockClear()
  printWin = { document: { open: vi.fn(), write: vi.fn(), close: vi.fn() }, focus: vi.fn(), print: vi.fn(), close: vi.fn() }
  vi.spyOn(window, 'open').mockReturnValue(printWin)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('Receipt preview in the till', () => {
  it('after a sale, View receipt shows that receipt first; Print prints exactly what was shown', async () => {
    await mount()
    await click(document.body.querySelector('button[aria-label^="Add Vitamin C"]'))
    await click(host.querySelector('button.pos-charge'))
    expect(hasText('Sale complete!')).toBe(true)
    const txn = h.saleCreate.mock.calls[0][1].txn_no
    await click(button('View receipt'))
    expect(window.open).not.toHaveBeenCalled()
    const html = preview().getAttribute('srcdoc')
    expect(html).toContain(txn)
    expect(html).toContain('Vitamin C')
    expect(html).not.toContain('INVOICE')
    expect(preview().getAttribute('sandbox')).toBe('')
    await click(button('Print'))
    expect(written()).toBe(html)
  })

  it('Reprint in the Recent list opens the receipt preview; Save PDF names the file after the sale', async () => {
    await mount()
    await click(tab('Recent'))
    await click(buttons().find((b) => b.getAttribute('aria-label') === 'Receipt TXN-9: view, print, save or share'))
    expect(window.open).not.toHaveBeenCalled()
    expect(preview().getAttribute('srcdoc')).toContain('TXN-9')
    expect(preview().getAttribute('srcdoc')).toContain('Amoxicillin 500mg')
    await click(button('Save PDF'))
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'receipt-txn-9.pdf')
    await click(buttons().find((b) => b.getAttribute('aria-label') === 'Close'))
    expect(preview()).toBeNull()
  })

  it("Reprint in a sale's details opens the same receipt preview, without printing", async () => {
    await mount()
    await click(tab('Recent'))
    await click(document.body.querySelector('button[aria-label^="View sale TXN-9"]'))
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog.textContent).toContain('TXN-9')
    await click([...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reprint'))
    expect(window.open).not.toHaveBeenCalled()
    expect(preview().getAttribute('srcdoc')).toContain('TXN-9')
    expect(preview().getAttribute('srcdoc')).toContain('Bisi')
  })
})
