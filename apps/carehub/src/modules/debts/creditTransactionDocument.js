// One credit transaction of a customer's account as a printable record (owner brief 2026-12-17): Print, Save PDF and
// Share (the device's share sheet, WhatsApp included) from the transaction itself, under the customer's account. Drawn
// from what was saved: the account activity (get_receivable_activity: lines, amounts, payments) and, for a credit sale,
// the sale row (time, cashier, payment method, recipient) and its recipient signature. The customer is the account
// holder; the person who collected the products is shown apart, as recorded with this transaction. Pure: no network.
// Docs: docs/architecture/POS-Cart-Layout-and-Recipient-Details.md.
import { brandHeader, pdfFileName } from '../../lib/documents/model.js'
import { fmt } from '../../lib/utils.js'
import { businessDateOf, businessDateTime } from '../../lib/businessDay.js'
import { amountKobo, transactionLines } from './accountPayments.js'
import { recipientFromSale, recipientRows, withSignature } from '../pos/recipientDetails.js'

const money = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : fmt(Number(v)))
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

// "Sale TXN-104" for a credit sale, else the debt's own description.
export const creditTransactionLabel = (t) => (t?.kind === 'credit_sale' ? `Sale ${t.txn_no || ''}`.trim() : t?.description || 'Debt')

// Settled, part paid or unpaid, from the transaction's own amounts.
export function paymentStatus({ paid, balance }) {
  if (amountKobo(balance) <= 0) return 'Settled'
  return amountKobo(paid) > 0 ? 'Part paid' : 'Unpaid (on credit)'
}

// The figures the record shows. The account's balance for this transaction (the debt) is what is owed now; for a
// credit sale the sale row gives its total and everything paid on it (the deposit and later payments).
export function transactionAmounts(t, sale) {
  const balance = num(t?.balance) ?? num(sale?.balance) ?? 0
  const total = num(sale?.total) ?? num(t?.amount)
  const paid = sale ? num(sale.amount_paid) : num(t?.paid)
  return {
    subtotal: num(sale?.subtotal) ?? num(t?.subtotal),
    discount: num(sale?.discount) ?? num(t?.discount),
    refunded: num(sale?.refunded_amount) ?? num(t?.refunded),
    total,
    paid,
    balance,
    status: paymentStatus({ paid, balance }),
  }
}

/**
 * The document model (components/documents/DocumentPreview) for one credit transaction.
 *   brand        the business (name and contact in the header)
 *   account      { name, phone } of the customer account (the account holder)
 *   transaction  one entry of get_receivable_activity().transactions
 *   sale         the credit sale's row (sales.*) or null (a hand-recorded debt, or not loaded)
 *   signature    the recipient signature (PNG data URL) read for that sale, or ''
 *   payments     this transaction's payments, as paymentHistory() lists them
 */
export function creditTransactionDocument({ brand, account, transaction: t, sale = null, signature = '', payments = [], generatedAt = new Date().toISOString() }) {
  const label = creditTransactionLabel(t)
  const when = sale?.created_at || t?.date
  const a = transactionAmounts(t, sale)
  const lines = transactionLines(t)
  const recipient = withSignature(recipientFromSale(sale), signature)
  const customer = account?.name || sale?.client_name || t?.party_name || ''

  const blocks = [
    {
      type: 'fields',
      title: 'Transaction',
      rows: [
        ['Reference', label],
        ['Date and time', businessDateTime(when) || businessDateOf(when)],
        ['Customer (account holder)', customer],
        ['Phone', account?.phone],
        ['Cashier / staff', sale?.staff_name],
        ['Payment method', sale?.payment_method],
        ['Payment status', a.status],
        ['Due date', t?.due_date],
      ],
    },
    lines.length
      ? {
          type: 'table',
          title: 'Products',
          head: ['Product', 'Qty', 'Unit price', 'Discount', 'Line total'],
          rows: lines.map((l) => [l.name, l.qtyText ?? l.qty ?? '', money(l.unitPrice), l.discount ? money(l.discount) : '', money(l.total)]),
          align: ['left', 'right', 'right', 'right', 'right'],
          widths: ['*', 'auto', 'auto', 'auto', 'auto'],
        }
      : { type: 'text', tone: 'muted', text: t?.kind === 'credit_sale' ? 'The sale has no item lines recorded.' : 'A hand-recorded debt has no products.' },
    {
      type: 'table',
      title: 'Amounts',
      head: ['', 'Amount'],
      rows: [
        ['Subtotal', money(a.subtotal)],
        ['Discount', a.discount ? money(a.discount) : ''],
        ['Refunded', a.refunded ? money(a.refunded) : ''],
        ['Total', money(a.total)],
        ['Amount paid', money(a.paid ?? 0)],
        ['Outstanding balance', money(a.balance)],
      ].filter(([, v]) => v),
      align: ['left', 'right'],
      widths: ['*', 'auto'],
    },
    payments.length
      ? {
          type: 'table',
          title: 'Payments',
          head: ['Date', 'Amount', 'Method', 'Staff', 'Balance after', 'Reference / note'],
          rows: payments.map((p) => [p.paid_on || businessDateTime(p.at), money(p.amount), p.method || '', p.staff_name || '', money(p.balance_after), [p.reference, p.note].filter(Boolean).join(' · ')]),
          align: ['left', 'right', 'left', 'left', 'right', 'left'],
        }
      : { type: 'text', tone: 'muted', text: 'No payments recorded on this transaction yet.' },
  ]

  // Who collected the products, as recorded with this transaction (never assumed for one recorded without).
  if (recipient) {
    blocks.push(
      { type: 'heading', text: 'Recipient' },
      { type: 'fields', title: 'Recipient details', rows: recipientRows(recipient) },
      { type: 'text', tone: 'muted', text: `${customer || 'The customer'} is the account holder: this transaction and its balance are on their account.` },
    )
    if (recipient.signature) {
      blocks.push({ type: 'signatures', items: [{ label: "Recipient's signature", image: recipient.signature, name: recipient.name }] })
    }
  }

  return {
    title: 'Credit transaction',
    fileName: pdfFileName('credit-transaction', t?.txn_no || label, businessDateOf(when)),
    brand: brandHeader(brand),
    subject: [['Customer', customer], ['Reference', label]],
    generatedAt,
    blocks,
  }
}
