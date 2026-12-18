// Receipts and invoices as documents (Part D): what a receipt says, once (receiptContent), its PDF on the receipt's
// own paper, Print going to the thermal printer first with its rules kept, and the receipt prepared for the preview.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { receiptContent, heldSaleToInvoice } from './receiptPrint.js'
import { receiptPdfDefinition, createReceiptPdf } from './receiptPdf.js'
import { printReceipt, prepareReceipt } from './receiptDocument.js'
import { EscposTransferError } from './escposUsb.js'

const ITEMS = [{ name: 'Paracetamol', qty: 2, price: 500, emoji: '💊' }, { name: 'Amoxil', qty: 1, price: 1500, price_tier: 'wholesale' }]
const BIZ = { name: 'Pharm Tama', address: '1 Road', whatsapp: '0802' }
const CASH = { id: 'TXN-1', client: 'Ada', items: ITEMS, subtotal: 2500, disc: 0, total: 2500, method: 'Cash', cashGiven: 3000, date: '2026-12-14T09:00:00Z' }
const flat = (rows) => rows.map((r) => [r.label, r.value])

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

describe('receiptContent', () => {
  it('says what a paid receipt says: header, meta, items, totals, payment, footer and the QR target', () => {
    const c = receiptContent({ receipt: CASH, business: BIZ, settings: { qr_code_url: 'https://verify/x' } })
    expect(c).toMatchObject({ kind: 'receipt', title: 'Receipt', width: '80', footer: 'Thank you for your patronage!', qrTarget: 'https://verify/x', invoiceNote: null })
    // A missing phone keeps its place as '' so each renderer can leave it out.
    expect(c.header).toEqual({ logoUrl: '', name: 'Pharm Tama', lines: ['1 Road', '', 'WhatsApp: 0802'], note: '' })
    expect(c.meta.map((r) => r.label)).toEqual(['Receipt:', 'Date:', 'Client:'])
    expect(c.items).toEqual([
      { name: '💊 Paracetamol', qtyPrice: '2 × ₦500', total: '₦1,000' },
      { name: 'Amoxil', qtyPrice: '1 × ₦1,500 (wholesale)', total: '₦1,500' },
    ])
    expect(flat(c.totals)).toEqual([['Subtotal', '₦2,500'], ['TOTAL', '₦2,500']])
    expect(flat(c.payment)).toEqual([['Payment', 'Cash'], ['Cash Given', '₦3,000'], ['Change', '₦500']])
  })

  it('adds the discount and tax lines only when there are any, and credit and split payment lines', () => {
    const c = receiptContent({ receipt: { ...CASH, disc: 100, method: 'Credit', cashGiven: 0, amtPaid: 1000, balance: 1500 }, settings: { tax_rate: 10, receipt_width: '58' } })
    expect(c.width).toBe('58')
    expect(flat(c.totals)).toEqual([['Subtotal', '₦2,500'], ['Discount', '-₦100'], ['TOTAL', '₦2,500'], ['Tax (10%)', '₦250'], ['Total incl. tax', '₦2,750']])
    expect(flat(c.payment)).toEqual([['Payment', 'Credit'], ['Amount Paid', '₦1,000'], ['Balance Owed', '₦1,500']])
    const split = receiptContent({ receipt: { ...CASH, method: 'Split', cashGiven: 0, splitAmounts: { Cash: '1000', Transfer: '1500', POS: '0' } } })
    expect(flat(split.payment)).toEqual([['Payment', 'Split'], ['Cash', '₦1,000'], ['Transfer', '₦1,500']])
  })

  it('an invoice shows the amount due and says it is not a receipt, with no payment, footer or QR code', () => {
    const inv = heldSaleToInvoice({ txn_no: 'HLD-1', client_name: 'Bayo', items: JSON.stringify(ITEMS), subtotal: 2500, discount: 0, total: 2500, created_at: '2026-12-14 09:00:00', notes: 'Pay Friday' })
    const c = receiptContent({ receipt: inv, settings: { tax_rate: 10, refund_policy: 'No refunds' } })
    expect(c).toMatchObject({ kind: 'invoice', title: 'Invoice', footer: '', refundPolicy: '', qrTarget: '' })
    expect(c.meta[0]).toMatchObject({ label: 'Invoice:', value: 'HLD-1' })
    expect(flat(c.payment)).toEqual([['Amount paid', '₦0'], ['AMOUNT DUE', '₦2,750'], ['Status', 'Not paid']])
    expect(c.invoiceNote).toEqual({ note: 'Pay Friday', lines: ['This is an invoice, not a receipt.', 'Payment has not been received. A receipt is issued when the sale is paid.'] })
  })
})

describe('the receipt PDF', () => {
  const texts = (node) => JSON.stringify(node)

  it('is the receipt’s paper width and as tall as the receipt, with the QR drawn and the logo only when embeddable', () => {
    const c = receiptContent({ receipt: CASH, business: BIZ, settings: { qr_code_url: 'https://verify/x' } })
    const def = receiptPdfDefinition(c)
    expect(def.pageSize.width).toBeCloseTo(80 * 72 / 25.4, 1)
    expect(def.pageSize.height).toBe('auto')
    expect(texts(def.content)).toContain('"qr":"https://verify/x"')
    expect(texts(def.content)).not.toContain('"image"')
    for (const text of ['Pharm Tama', 'WhatsApp: 0802', '💊 Paracetamol', '1 × ₦1,500 (wholesale)', 'Change', 'Thank you for your patronage!']) expect(texts(def.content)).toContain(text)
    expect(texts(receiptPdfDefinition(c, { logo: 'data:image/png;base64,AA' }).content)).toContain('"image":"data:image/png;base64,AA"')
    const narrow = receiptPdfDefinition(receiptContent({ receipt: CASH, settings: { receipt_width: '58' } }))
    expect(narrow.pageSize.width).toBeCloseTo(58 * 72 / 25.4, 1)
  })

  it('an invoice PDF is titled INVOICE and has no QR code', () => {
    const inv = heldSaleToInvoice({ txn_no: 'HLD-1', client_name: 'Bayo', items: '[]', subtotal: 0, discount: 0, total: 0, created_at: null })
    const def = receiptPdfDefinition(receiptContent({ receipt: inv }))
    expect(texts(def.content)).toContain('"INVOICE"')
    expect(texts(def.content)).toContain('This is an invoice, not a receipt.')
    expect(texts(def.content)).not.toContain('"qr"')
  })

  it('makes a real PDF on 80 mm paper', async () => {
    const blob = await createReceiptPdf({ receipt: CASH, business: BIZ, settings: {} }, { loadLogo: async () => '' })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const text = new TextDecoder('latin1').decode(bytes)
    expect(text.slice(0, 5)).toBe('%PDF-')
    const box = text.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/)
    expect(Number(box[1])).toBeCloseTo(226.77, 0)
    // As tall as the receipt: well short of an A4 page (842 pt).
    expect(Number(box[2])).toBeGreaterThan(100)
    expect(Number(box[2])).toBeLessThan(842)
  }, 30000)
})

describe('printing a receipt', () => {
  const args = { receipt: CASH, business: BIZ, settings: {}, html: '<html>receipt</html>' }
  const deps = (over = {}) => ({
    supported: () => true, paired: vi.fn(async () => [{ id: 'printer' }]), request: vi.fn(async () => null),
    escpos: vi.fn(() => new Uint8Array([1])), send: vi.fn(async () => {}), dialog: vi.fn(() => 'opened'), ...over,
  })

  it('goes to the paired thermal printer, and not to the dialog', async () => {
    const d = deps()
    expect(await printReceipt(args, d)).toBe('printed')
    expect(d.send).toHaveBeenCalledWith(expect.any(Uint8Array), { id: 'printer' })
    expect(d.escpos).toHaveBeenCalledWith({ receipt: CASH, business: BIZ, settings: {}, signatureRaster: null })
    expect(d.dialog).not.toHaveBeenCalled()
  })

  it('asks for a printer when none is paired, and uses the dialog when none is chosen or the browser cannot', async () => {
    const d = deps({ paired: vi.fn(async () => []) })
    expect(await printReceipt(args, d)).toBe('opened')
    expect(d.request).toHaveBeenCalledTimes(1)
    expect(d.dialog).toHaveBeenCalledWith('<html>receipt</html>')
    const plain = deps({ supported: () => false })
    expect(await printReceipt(args, plain)).toBe('opened')
    expect(plain.paired).not.toHaveBeenCalled()
    const broken = deps({ paired: vi.fn(async () => { throw new Error('denied') }) })
    expect(await printReceipt(args, broken)).toBe('opened')
  })

  it('falls back to the dialog when the printer fails before printing, saying so', async () => {
    const d = deps({ send: vi.fn(async () => { throw new Error('open failed') }) })
    expect(await printReceipt(args, d)).toBe('fellback')
    expect(d.dialog).toHaveBeenCalledTimes(1)
    const blocked = deps({ send: vi.fn(async () => { throw new Error('open failed') }), dialog: vi.fn(() => 'blocked') })
    expect(await printReceipt(args, blocked)).toBe('blocked')
  })

  it('never prints a second copy once the printer took the job partway', async () => {
    const d = deps({ send: vi.fn(async () => { throw new EscposTransferError(new Error('stall')) }) })
    await expect(printReceipt(args, d)).rejects.toMatchObject({ userMessage: expect.stringContaining('stopped partway') })
    expect(d.dialog).not.toHaveBeenCalled()
  })
})

describe('prepareReceipt', () => {
  it('prepares the receipt with its QR code, PDF, file name and printer', async () => {
    const qr = vi.fn(async () => 'data:image/svg+xml,QR')
    const pdf = vi.fn(async () => new Blob(['%PDF']))
    const print = vi.fn(async () => 'printed')
    const doc = await prepareReceipt({ receipt: CASH, business: BIZ, settings: { receipt_width: '58' } }, { qr, pdf, print })
    expect(doc).toMatchObject({ title: 'Receipt TXN-1', fileName: 'receipt-txn-1.pdf' })
    expect(doc.html).toContain('data:image/svg+xml,QR')
    expect(doc.html).toContain('width:58mm')
    expect(pdf).not.toHaveBeenCalled()
    await doc.createPdf()
    expect(pdf).toHaveBeenCalledWith({ receipt: CASH, business: BIZ, settings: { receipt_width: '58' } })
    expect(await doc.print(doc.html)).toBe('printed')
    expect(print).toHaveBeenCalledWith({ receipt: CASH, business: BIZ, settings: { receipt_width: '58' }, html: doc.html })
  })

  it('an invoice has no QR code', async () => {
    const qr = vi.fn()
    const inv = heldSaleToInvoice({ txn_no: 'HLD-1', client_name: 'Bayo', items: '[]', subtotal: 0, discount: 0, total: 0, created_at: null })
    const doc = await prepareReceipt({ receipt: inv }, { qr })
    expect(qr).not.toHaveBeenCalled()
    expect(doc).toMatchObject({ title: 'Invoice HLD-1', fileName: 'invoice-hld-1.pdf' })
    expect(doc.html).toContain('INVOICE')
    expect(doc.html).not.toContain('QR Code')
  })
})
