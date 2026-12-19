// One credit transaction as a printable record: everything the owner asked for, drawn from what was saved, with the
// recipient shown apart from the account holder — and nothing invented for a sale recorded without recipient details.
import { describe, it, expect } from 'vitest'
import { creditTransactionDocument, creditTransactionLabel, paymentStatus, transactionAmounts } from './creditTransactionDocument'
import { renderDocumentHtml } from '../../lib/documents/html.js'
import { createDocumentPdf } from '../../lib/documents/pdf.js'

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const brand = { id: 'biz-1', name: 'Tama Pharmacy', phone: '0803 000 0000', address: '1 Main St, Kano' }
const account = { id: 'c1', name: 'Ibrahim Musa', phone: '0803 111 2222' }
const txn = {
  id: 'd1', kind: 'credit_sale', sale_id: 's1', txn_no: 'TXN-104', date: '2026-12-10', party_name: 'Ibrahim Musa',
  items: [{ name: 'Amoxicillin 500mg', qty: 2, price: 1500, total: 3000 }, { name: 'Paracetamol', qty: 3, price: 200, discount: 100, total: 500 }],
  subtotal: 3600, discount: 100, amount: 3500, paid: 1000, balance: 2500, due_date: '2026-12-31', status: 'part_paid',
}
const sale = {
  id: 's1', created_at: '2026-12-10T09:30:00Z', staff_name: 'Hauwa (cashier)', payment_method: 'Credit', client_name: 'Ibrahim Musa',
  subtotal: 3600, discount: 100, total: 3500, amount_paid: 1000, balance: 2500,
  recipient_name: 'Tama Sani', recipient_note: 'Collected for his father', recipient_signed: true,
}
const payments = [{ id: 'p1', at: '2026-12-10T09:30:00Z', paid_on: '2026-12-10', amount: 1000, method: 'Cash', staff_name: 'Hauwa', balance_after: 2500, note: 'Deposit' }]
const block = (doc, pred) => doc.blocks.find(pred)
const rowsOf = (b) => Object.fromEntries(b.rows.map(([k, v]) => [k, v]))

describe('what it says about the transaction', () => {
  it('labels, statuses and amounts come from the saved records', () => {
    expect(creditTransactionLabel(txn)).toBe('Sale TXN-104')
    expect(creditTransactionLabel({ kind: 'debt', description: 'Old balance' })).toBe('Old balance')
    expect(paymentStatus({ paid: 0, balance: 10 })).toBe('Unpaid (on credit)')
    expect(paymentStatus({ paid: 5, balance: 10 })).toBe('Part paid')
    expect(paymentStatus({ paid: 15, balance: 0 })).toBe('Settled')
    expect(transactionAmounts(txn, sale)).toEqual({ subtotal: 3600, discount: 100, refunded: null, total: 3500, paid: 1000, balance: 2500, status: 'Part paid' })
    // a hand-recorded debt has no sale row: its own figures are used
    expect(transactionAmounts({ amount: 800, paid: 0, balance: 800 }, null)).toMatchObject({ total: 800, paid: 0, balance: 800, status: 'Unpaid (on credit)' })
  })
})

describe('the record of a credit sale', () => {
  const doc = creditTransactionDocument({ brand, account, transaction: txn, sale, signature: SIG, payments, generatedAt: '2026-12-17T10:00:00Z' })

  it('has the business, the account holder and the transaction details', () => {
    expect(doc.title).toBe('Credit transaction')
    expect(doc.brand.name).toBe('Tama Pharmacy')
    expect(doc.fileName).toBe('credit-transaction-txn-104-2026-12-10.pdf')
    const t = rowsOf(block(doc, (b) => b.title === 'Transaction'))
    expect(t).toMatchObject({ Reference: 'Sale TXN-104', 'Customer (account holder)': 'Ibrahim Musa', Phone: '0803 111 2222', 'Cashier / staff': 'Hauwa (cashier)', 'Payment method': 'Credit', 'Payment status': 'Part paid', 'Due date': '2026-12-31' })
    expect(t['Date and time']).toMatch(/2026/)
  })

  it('lists the products with quantity, unit price and line total, then the amounts and payments', () => {
    const products = block(doc, (b) => b.title === 'Products')
    expect(products.head).toEqual(['Product', 'Qty', 'Unit price', 'Discount', 'Line total'])
    expect(products.rows).toHaveLength(2)
    expect(products.rows[0][0]).toBe('Amoxicillin 500mg')
    expect(products.rows[0][1]).toBe(2)
    const amounts = rowsOf(block(doc, (b) => b.title === 'Amounts'))
    expect(Object.keys(amounts)).toEqual(['Subtotal', 'Discount', 'Total', 'Amount paid', 'Outstanding balance'])
    expect(block(doc, (b) => b.title === 'Payments').rows[0]).toContain('Cash')
  })

  it('shows who collected the products apart from the account holder, with the signature', () => {
    const r = rowsOf(block(doc, (b) => b.title === 'Recipient details'))
    expect(r).toEqual({ 'Received by': 'Tama Sani', Note: 'Collected for his father' })
    expect(block(doc, (b) => b.type === 'text' && /account holder/.test(b.text)).text).toMatch(/^Ibrahim Musa is the account holder/)
    expect(block(doc, (b) => b.type === 'signatures').items).toEqual([{ label: "Recipient's signature", image: SIG, name: 'Tama Sani' }])
  })

  it('says the signature is on record when the image could not be read, and never shows a non-image', () => {
    const d = creditTransactionDocument({ brand, account, transaction: txn, sale, signature: 'javascript:alert(1)', payments })
    expect(rowsOf(block(d, (b) => b.title === 'Recipient details')).Signature).toBe('On record')
    expect(block(d, (b) => b.type === 'signatures')).toBeUndefined()
  })

  it('draws as HTML (escaped) and as a real PDF with the signature image', async () => {
    const html = renderDocumentHtml(creditTransactionDocument({ brand, account, transaction: txn, sale: { ...sale, recipient_name: 'Tama <b>Sani</b>' }, signature: SIG, payments }))
    expect(html).toContain('Tama &lt;b&gt;Sani&lt;/b&gt;')
    expect(html).toContain('Ibrahim Musa')
    expect(html).toContain(SIG)
    const blob = await createDocumentPdf(doc)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const text = new TextDecoder('latin1').decode(bytes)
    expect(text.startsWith('%PDF')).toBe(true)
    expect(text).toContain('/Subtype /Image')
  })
})

describe('a transaction recorded without recipient details', () => {
  it('shows none: an older credit sale', () => {
    const old = { ...sale, recipient_name: null, recipient_note: null, recipient_signed: false }
    const doc = creditTransactionDocument({ brand, account, transaction: txn, sale: old, payments })
    expect(doc.blocks.some((b) => b.type === 'heading' && b.text === 'Recipient')).toBe(false)
    expect(doc.blocks.some((b) => b.type === 'signatures')).toBe(false)
  })

  it('shows none: a sale from before the database had the columns', () => {
    const { recipient_name, recipient_note, recipient_signed, ...older } = sale
    void recipient_name; void recipient_note; void recipient_signed
    expect(creditTransactionDocument({ brand, account, transaction: txn, sale: older }).blocks.some((b) => b.title === 'Recipient details')).toBe(false)
  })

  it('shows none, and says so, for a hand-recorded debt', () => {
    const debt = { id: 'd9', kind: 'debt', description: 'Balance carried over', date: '2026-11-01', amount: 800, paid: 0, balance: 800, items: [] }
    const doc = creditTransactionDocument({ brand, account, transaction: debt })
    expect(rowsOf(block(doc, (b) => b.title === 'Transaction')).Reference).toBe('Balance carried over')
    expect(block(doc, (b) => b.type === 'text' && /hand-recorded debt/.test(b.text))).toBeTruthy()
    expect(block(doc, (b) => b.type === 'text' && /No payments/.test(b.text))).toBeTruthy()
    expect(doc.blocks.some((b) => b.title === 'Recipient details')).toBe(false)
  })
})
