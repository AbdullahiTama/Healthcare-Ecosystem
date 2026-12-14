// The receipt page reached from a receipt's QR: the sale as the business recorded it, shown as plain text (never
// markup), with loading, not-found and retryable error states; "Print, save or share" shows the receipt first.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ getById: vi.fn(), auth: null }))
vi.mock('../providers/AuthProvider', () => ({ useAuth: () => ({ auth: h.auth }) }))
vi.mock('../hooks/queries', () => ({ useSettings: vi.fn(() => ({ data: {} })) }))
vi.mock('../modules/pos/repositories', () => ({ saleRepository: { getById: h.getById } }))
vi.mock('../modules/pos/receiptPdf.js', () => ({ createReceiptPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })) }))

import ReceiptPage from './ReceiptPage.jsx'

const SALE = { id: 's1', txn_no: 'TXN-9', client_name: "O'Brien & <b>Co</b>", is_on_hold: false, subtotal: 1200, total: 1200, amount_paid: 1200,
  payment_method: 'Cash', created_at: '2026-10-27T10:00:00', items: JSON.stringify([{ id: 'p1', name: 'Amoxicillin <i>500mg</i>', price: 1200, qty: 1 }]) }
const ACTIONS = { save: vi.fn(async () => 'saved'), share: vi.fn(async () => 'shared'), canShare: () => true }

let host, root
const buttons = () => [...document.body.querySelectorAll('button')]
const button = (text) => buttons().find((b) => b.textContent.trim() === text)
const hasText = (t) => document.body.textContent.includes(t)
async function flush() { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
async function click(el) { await act(async () => { el.click() }); await flush(); await flush() }
async function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter initialEntries={['/receipt/s1']}><Routes><Route path='/receipt/:id' element={<ReceiptPage receiptActions={ACTIONS} />} /></Routes></MemoryRouter>)
  })
  await flush()
}

beforeEach(() => {
  h.auth = { brand: { id: 'biz-1', name: 'Pharm Tama', address: '1 Marina' } }
  h.getById.mockReset().mockResolvedValue(SALE)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('ReceiptPage', () => {
  it("reads the sale within the signed-in business and shows names exactly as typed, not as markup", async () => {
    await mount()
    expect(h.getById).toHaveBeenCalledWith('biz-1', 's1')
    const section = host.querySelector('section[aria-label="Receipt TXN-9"]')
    expect(section.textContent).toContain("O'Brien & <b>Co</b>")
    expect(section.textContent).toContain('Amoxicillin <i>500mg</i>')
    expect(section.textContent).not.toContain('&amp;')
    expect(section.querySelector('b, i')).toBeNull()
    expect(section.textContent).toContain('Pharm Tama')
  })

  it('shows a loading state while the sale is read', async () => {
    h.getById.mockReturnValue(new Promise(() => {}))
    await mount()
    expect(hasText('Loading receipt…')).toBe(true)
    expect(button('Print, save or share')).toBeUndefined()
  })

  it('a receipt from another business, or one that no longer exists, is not found', async () => {
    h.getById.mockResolvedValue(null)
    await mount()
    expect(hasText('Receipt not found')).toBe(true)
    expect(button('Print, save or share')).toBeUndefined()
  })

  it('signed out: nothing is read', async () => {
    h.auth = null
    await mount()
    expect(h.getById).not.toHaveBeenCalled()
    expect(hasText('Sign in to view this receipt')).toBe(true)
  })

  it('a failed read can be retried', async () => {
    h.getById.mockRejectedValueOnce(new Error('network'))
    await mount()
    expect(hasText('The receipt could not be loaded')).toBe(true)
    await click(buttons().find((b) => /try again|retry/i.test(b.textContent)))
    expect(h.getById).toHaveBeenCalledTimes(2)
    expect(host.querySelector('section[aria-label="Receipt TXN-9"]')).toBeTruthy()
  })

  it('Print, save or share shows the receipt first; Save PDF saves it under the sale number', async () => {
    const open = vi.spyOn(window, 'open')
    await mount()
    await click(button('Print, save or share'))
    const frame = document.body.querySelector('iframe[title^="Preview of Receipt"]')
    expect(frame.getAttribute('sandbox')).toBe('')
    const html = frame.getAttribute('srcdoc')
    expect(html).toContain('TXN-9')
    expect(html).toContain("Brien &amp; &lt;b&gt;Co&lt;/b&gt;")
    expect(html).not.toContain('<b>Co')
    expect(open).not.toHaveBeenCalled()
    await click(button('Save PDF'))
    expect(ACTIONS.save).toHaveBeenCalledWith(expect.any(Blob), 'receipt-txn-9.pdf')
  })
})
