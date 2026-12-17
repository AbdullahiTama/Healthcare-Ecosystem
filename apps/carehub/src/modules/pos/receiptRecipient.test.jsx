// Recipient details on receipts (owner brief 2026-12-17): who collected the products, a note and their signature,
// under the payment on the printed page, the PDF, the thermal printer and a receipt opened again later; only the
// fields entered; the customer row names the account holder. Nothing appears for a sale without them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { receiptContent, buildReceiptHtml, saleToReceipt, heldSaleToInvoice } from './receiptPrint.js'
import { receiptPdfDefinition, createReceiptPdf } from './receiptPdf.js'
import { buildReceiptEscpos, packRaster } from './receiptEscpos.js'
import { printReceipt } from './receiptDocument.js'
import ReceiptPreview from './ReceiptPreview.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const ITEMS = [{ name: 'Amoxil', qty: 2, price: 1500 }]
const SALE = { id: 'TXN-9', client: 'Ibrahim Musa', items: ITEMS, subtotal: 3000, disc: 0, total: 3000, method: 'Credit', amtPaid: 1000, balance: 2000, date: '2026-12-17T09:00:00Z' }
const RECIPIENT = { name: 'Tama', note: 'Collected for her brother', signature: SIG, signed: true }
const flat = (rows) => rows.map((r) => [r.label, r.value])
const ascii = (bytes) => new TextDecoder('latin1').decode(bytes)

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

describe('receiptContent', () => {
  it('adds the recipient under the payment, keeping the customer as the account', () => {
    const c = receiptContent({ receipt: { ...SALE, recipient: RECIPIENT } })
    expect(flat(c.meta)).toContainEqual(['Customer/Account:', 'Ibrahim Musa'])
    expect(c.recipient).toEqual({ heading: 'RECIPIENT DETAILS', rows: expect.any(Array), signature: SIG })
    expect(flat(c.recipient.rows)).toEqual([['Received by:', 'Tama'], ['Note:', 'Collected for her brother']])
  })

  it('shows only the fields entered', () => {
    expect(flat(receiptContent({ receipt: { ...SALE, recipient: { name: 'Tama', note: '', signature: '' } } }).recipient.rows)).toEqual([['Received by:', 'Tama']])
    const signedOnly = receiptContent({ receipt: { ...SALE, recipient: { name: ' ', note: '', signature: SIG } } }).recipient
    expect(signedOnly).toEqual({ heading: 'RECIPIENT DETAILS', rows: [], signature: SIG })
  })

  it('says a signature is on record when its image was not read', () => {
    const c = receiptContent({ receipt: { ...SALE, recipient: { name: 'Tama', note: '', signature: '', signed: true } } })
    expect(flat(c.recipient.rows)).toEqual([['Received by:', 'Tama'], ['Signature:', 'On record']])
    expect(c.recipient.signature).toBe('')
  })

  it('has no recipient section, and the usual Client row, for a sale without (every older sale)', () => {
    for (const recipient of [undefined, null, { name: '', note: '  ', signature: '' }]) {
      const c = receiptContent({ receipt: { ...SALE, recipient } })
      expect(c.recipient).toBeNull()
      expect(c.meta.map((r) => r.label)).toEqual(['Receipt:', 'Date:', 'Client:'])
    }
  })

  it('never puts recipient details on an invoice (nothing has been collected)', () => {
    const inv = heldSaleToInvoice({ txn_no: 'HLD-1', client_name: 'Ibrahim', items: '[]', total: 0, recipient_name: 'Tama' })
    expect(receiptContent({ receipt: inv }).recipient).toBeNull()
  })
})

describe('a stored sale (saleToReceipt)', () => {
  const row = { id: 'uuid-1', txn_no: 'TXN-9', client_name: 'Ibrahim Musa', items: '[]', total: 3000, payment_method: 'Credit', created_at: '2026-12-17 09:00:00' }
  it('reads the name and note, knows a signature is on record, and carries the row id to read it', () => {
    const r = saleToReceipt({ ...row, recipient_name: 'Tama', recipient_note: 'Gate pass 12', recipient_signed: true })
    expect(r.recipient).toEqual({ name: 'Tama', note: 'Gate pass 12', signature: '', signed: true })
    expect(r.saleId).toBe('uuid-1')
    expect(r.client).toBe('Ibrahim Musa')
  })
  it('leaves an older sale without recipient details (nothing is assumed)', () => {
    expect(saleToReceipt(row).recipient).toBeNull()
    expect(saleToReceipt({ ...row, recipient_name: null, recipient_note: null, recipient_signed: false }).recipient).toBeNull()
  })
})

describe('the printed page', () => {
  it('prints the rows and the signature image, escaped', () => {
    const html = buildReceiptHtml({ receipt: { ...SALE, recipient: { ...RECIPIENT, name: '<b>Tama</b>', note: 'a & b' } } })
    expect(html).toContain('RECIPIENT DETAILS')
    expect(html).toContain('&lt;b&gt;Tama&lt;/b&gt;')
    expect(html).not.toContain('<b>Tama</b>')
    expect(html).toContain('a &amp; b')
    expect(html).toContain('<img src="' + SIG + '"')
    expect(html).toContain('alt="Signature of &lt;b&gt;Tama&lt;/b&gt;"')
    // Under the payment block.
    expect(html.indexOf('RECIPIENT DETAILS')).toBeGreaterThan(html.indexOf('Balance Owed'))
  })
  it('draws no image that is not a PNG data URL', () => {
    const html = buildReceiptHtml({ receipt: { ...SALE, recipient: { name: 'Tama', signature: 'javascript:alert(1)' } } })
    expect(html).toContain('Tama')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<img src="javascript')
  })
  it('is unchanged for a sale without recipient details', () => {
    expect(buildReceiptHtml({ receipt: SALE })).not.toContain('RECIPIENT')
  })
})

describe('the PDF', () => {
  it('has the rows and draws the signature', () => {
    const def = receiptPdfDefinition(receiptContent({ receipt: { ...SALE, recipient: RECIPIENT } }))
    const text = JSON.stringify(def.content)
    for (const t of ['RECIPIENT DETAILS', 'Received by: ', 'Tama', 'Collected for her brother', 'Signature:']) expect(text).toContain(t)
    expect(text).toContain('"image":"' + SIG + '"')
  })
  it('makes a real PDF with the signature in it', async () => {
    const blob = await createReceiptPdf({ receipt: { ...SALE, recipient: RECIPIENT }, business: {}, settings: {} }, { loadLogo: async () => '' })
    const text = ascii(new Uint8Array(await blob.arrayBuffer()))
    expect(text.slice(0, 5)).toBe('%PDF-')
    expect(text).toMatch(/\/Subtype \/Image/)
  }, 30000)
})

describe('the thermal printer (ESC/POS)', () => {
  it('prints the rows, then the signature as a raster image', () => {
    const raster = { widthBytes: 2, height: 3, data: new Uint8Array([0xff, 0x00, 0x0f, 0xf0, 0x81, 0x18]) }
    const bytes = buildReceiptEscpos({ receipt: { ...SALE, recipient: RECIPIENT }, signatureRaster: raster })
    const text = ascii(bytes)
    expect(text).toContain('Customer/Account:')
    expect(text).toContain('RECIPIENT DETAILS')
    expect(text).toContain('Received by: Tama')
    expect(text).toContain('Note: Collected for her brother')
    expect(text).toContain('Signature:')
    const at = [...bytes].findIndex((b, i) => b === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30)
    expect(at).toBeGreaterThan(-1)
    expect([...bytes.slice(at, at + 14)]).toEqual([0x1d, 0x76, 0x30, 0x00, 2, 0, 3, 0, 0xff, 0x00, 0x0f, 0xf0, 0x81, 0x18])
  })
  it('says the signature is on record when it could not be drawn for the printer', () => {
    const text = ascii(buildReceiptEscpos({ receipt: { ...SALE, recipient: RECIPIENT } }))
    expect(text).toContain('Signature: on record')
    expect([...buildReceiptEscpos({ receipt: { ...SALE, recipient: RECIPIENT } })].some((b, i, a) => b === 0x1d && a[i + 1] === 0x76)).toBe(false)
  })
  it('is unchanged for a sale without recipient details', () => {
    const text = ascii(buildReceiptEscpos({ receipt: SALE }))
    expect(text).not.toContain('RECIPIENT')
    expect(text).toContain('Client:')
  })
})

describe('packRaster', () => {
  // A 10 x 4 image: rows 0 and 3 blank, row 1 dark at x 0 and 9, row 2 dark at x 3 (and a transparent dark pixel).
  const W = 10, H = 4
  const px = new Uint8ClampedArray(W * H * 4).fill(255)
  const dark = (x, y, a = 255) => { const i = (y * W + x) * 4; px.set([0, 0, 0, a], i) }
  dark(0, 1); dark(9, 1); dark(3, 2); dark(5, 2, 0)
  it('packs dark pixels into whole bytes per row and drops blank rows above and below', () => {
    expect(packRaster(px, W, H)).toEqual({ widthBytes: 2, height: 2, data: new Uint8Array([0x80, 0x40, 0x10, 0x00]) })
  })
  it('returns null for an image with no ink', () => {
    expect(packRaster(new Uint8ClampedArray(W * H * 4).fill(255), W, H)).toBeNull()
  })
})

describe('printing to the thermal printer', () => {
  const deps = (over = {}) => ({
    supported: () => true, paired: vi.fn(async () => [{ id: 'printer' }]), request: vi.fn(async () => null),
    escpos: vi.fn(() => new Uint8Array([1])), send: vi.fn(async () => {}), dialog: vi.fn(() => 'opened'), ...over,
  })
  it('draws the signature for the roll width and sends it with the receipt', async () => {
    const raster = { widthBytes: 1, height: 1, data: new Uint8Array([1]) }
    const d = deps({ rasterize: vi.fn(async () => raster) })
    const receipt = { ...SALE, recipient: RECIPIENT }
    expect(await printReceipt({ receipt, business: {}, settings: { receipt_width: '58' }, html: '' }, d)).toBe('printed')
    expect(d.rasterize).toHaveBeenCalledWith(SIG, 256)
    expect(d.escpos).toHaveBeenCalledWith(expect.objectContaining({ receipt, signatureRaster: raster }))
  })
  it('still prints when the signature cannot be drawn', async () => {
    const d = deps({ rasterize: vi.fn(async () => { throw new Error('no canvas') }) })
    expect(await printReceipt({ receipt: { ...SALE, recipient: RECIPIENT }, business: {}, settings: {}, html: '' }, d)).toBe('printed')
    expect(d.rasterize).toHaveBeenCalledWith(SIG, 384)
    expect(d.escpos).toHaveBeenCalledWith(expect.objectContaining({ signatureRaster: null }))
  })
  it('does not draw anything for a receipt without a signature', async () => {
    const d = deps({ rasterize: vi.fn() })
    await printReceipt({ receipt: SALE, business: {}, settings: {}, html: '' }, d)
    expect(d.rasterize).not.toHaveBeenCalled()
  })
})

describe('a receipt opened again (ReceiptPreview)', () => {
  let host, root
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
  afterEach(async () => { await act(async () => root.unmount()); host.remove() })
  const stored = saleToReceipt({ id: 'uuid-1', txn_no: 'TXN-9', client_name: 'Ibrahim', items: '[]', total: 3000, payment_method: 'Credit', recipient_name: 'Tama', recipient_signed: true })
  const prepared = { title: 'Receipt', fileName: 'r.pdf', html: '<p>r</p>', createPdf: async () => new Blob(), print: async () => 'opened' }

  it('reads the signature on record before preparing the receipt', async () => {
    const loadSignature = vi.fn(async () => SIG)
    const prepare = vi.fn(async () => prepared)
    await act(async () => { root.render(<ReceiptPreview receipt={stored} business={{ id: 'biz-1' }} loadSignature={loadSignature} prepare={prepare} actions={{}} onClose={() => {}} />) })
    expect(loadSignature).toHaveBeenCalledWith('biz-1', 'uuid-1')
    expect(prepare.mock.calls[0][0].receipt.recipient).toEqual({ name: 'Tama', note: '', signature: SIG, signed: true })
  })

  it('still shows the receipt, saying the signature is on record, when it cannot be read', async () => {
    const prepare = vi.fn(async () => prepared)
    await act(async () => { root.render(<ReceiptPreview receipt={stored} business={{ id: 'biz-1' }} loadSignature={async () => { throw new Error('offline') }} prepare={prepare} actions={{}} onClose={() => {}} />) })
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(prepare.mock.calls[0][0].receipt.recipient).toEqual({ name: 'Tama', note: '', signature: '', signed: true })
  })

  it('reads nothing for a receipt without a signature on record', async () => {
    const loadSignature = vi.fn()
    await act(async () => { root.render(<ReceiptPreview receipt={saleToReceipt({ id: 'u2', txn_no: 'T2', items: '[]' })} business={{ id: 'biz-1' }} loadSignature={loadSignature} prepare={async () => prepared} actions={{}} onClose={() => {}} />) })
    expect(loadSignature).not.toHaveBeenCalled()
  })
})
