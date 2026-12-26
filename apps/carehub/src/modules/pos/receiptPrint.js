// Pure, testable receipt HTML builder for the POS printer. The page opens a
// print window and calls buildReceiptHtml; all string assembly lives here so
// escaping, the 58/80mm @page sizing, the tax line and the payment rows are
// unit-testable without a browser.
//
// Architecture: CSS Grid for all label/value rows. The grid's implicit
// `min-width: 0` on the left column prevents long product names from pushing
// the right-aligned price off the paper. The @page rule sets zero margins so
// the full paper width is available for content — matching thermal printer
// hardware which has no concept of print margins.
import { esc } from '../../lib/escape.js'
import { fmt, nowStr } from '../../lib/utils.js'
import QRCode from 'qrcode'
import { parseDbTime } from './salesReport.js'
import { BUSINESS_TZ } from '../../lib/businessDay.js'
import { recipientForReceipt, recipientFromSale, recipientRows } from './recipientDetails.js'
import { lineQtyText, lineUnitPrice, lineTotal, linePackText } from '../../lib/productUnits.js'

// A stored `sales` row → the receipt shape buildReceiptHtml/buildReceiptEscpos
// read. Used to reprint a past sale (POS Recent tab, Sales & Accounts report).
// Change is only shown for a cash sale paid in full: amount_paid holds the
// cash tendered there, and nowhere else.
export function saleToReceipt(s) {
  let items = []
  let v = s.items
  for (let i = 0; i < 2 && typeof v === 'string'; i++) { try { v = JSON.parse(v) } catch (e) { v = [] } }
  if (Array.isArray(v)) items = v
  let splitAmounts = null
  try { splitAmounts = typeof s.payment_split === 'string' ? JSON.parse(s.payment_split) : s.payment_split || null } catch (e) { splitAmounts = null }
  return {
    id: s.txn_no,
    client: s.client_name,
    items,
    subtotal: s.subtotal,
    disc: s.discount,
    total: s.total,
    method: s.payment_method,
    cashGiven: s.payment_method === 'Cash' && Number(s.amount_paid) >= Number(s.total) ? (Number(s.amount_paid) || 0) : 0,
    amtPaid: s.amount_paid,
    balance: s.balance,
    splitAmounts: s.payment_method === 'Split' ? splitAmounts : null,
    // created_at is stored as UTC with no zone; read as-is it would print in
    // the device's zone as if it were local time (an hour early in Lagos).
    date: parseDbTime(s.created_at)?.toISOString() || s.created_at,
    // Who collected the products, as recorded with the sale; null for a sale without (nothing is assumed). Its
    // signature image is not on the sale row: ReceiptPreview reads it (by saleId) before the receipt is drawn.
    recipient: recipientFromSale(s),
    saleId: s.id || null,
  }
}

// A held sale → an invoice: the same layout as a receipt, titled INVOICE, with the amount due instead of payment
// lines and a plain "not a receipt" note. Nothing has been paid on a held sale.
export function heldSaleToInvoice(s) {
  const r = saleToReceipt(s)
  return { ...r, kind: 'invoice', method: null, cashGiven: 0, splitAmounts: null, amtPaid: 0, balance: Number(s.total) || 0, note: s.notes || '', recipient: null }
}

// Display-only tax. The tax line is a computed total × rate shown on the
// receipt for the customer's information; the stored sale total and the amount
// charged are deliberately unchanged. Returns 0 when there is nothing to show.
export const computeTax = (total, taxRate) => {
  const rate = Number(taxRate) || 0
  const t = Number(total) || 0
  if (!(rate > 0) || !(t > 0)) return 0
  return Math.round(t * rate) / 100
}

// Formatted for the same en-NG medium date + short time shape nowStr() uses,
// so a sale's created_at reprints identically to a freshly-printed receipt.
// created_at has no zone and holds UTC (parseDbTime); it is shown in business time.
export const fmtReceiptDate = (d) => d
  ? (parseDbTime(d)?.toLocaleString('en-NG', { timeZone: BUSINESS_TZ, dateStyle: 'medium', timeStyle: 'short' }) || nowStr())
  : nowStr()

// Paper width configuration. 58mm rolls keep ~48mm usable; 80mm rolls ~72mm.
// The @page rule uses the full paper width with zero margins, matching thermal
// printer hardware. Body padding is minimal (2mm) for edge-to-edge content.
const PAPER = { '58': { paper: '58mm', pad: '2mm', fontSize: '10.5px', nameSize: '11px', totalSize: '13px' }, '80': { paper: '80mm', pad: '3mm', fontSize: '11.5px', nameSize: '12px', totalSize: '14px' } }

// What the receipt's QR code opens: the business's own page when it configured one (e.g. a verify or reorder page),
// otherwise the in-app receipt lookup (/receipt/:id).
export function receiptQrTarget(receipt = {}, settings = {}) {
  return settings.qr_code_url || `${typeof window !== 'undefined' ? window.location.origin : ''}/receipt/${(receipt || {}).id}`
}

// Build a scannable QR code for a receipt as an inline SVG data URL.
//
// Why local generation instead of a third-party image API: the POS must keep
// working offline (it queues sales when the network is down), and the printed
// receipt is written to a popup and sent to the printer on a short timer. A
// remote <img> frequently fails to load in time — or at all, offline — leaving
// a blank QR on the paper. Generating the SVG locally produces a self-contained
// data URL with no network dependency and no load race, so it always prints.
export async function buildReceiptQrDataUrl(receipt = {}, settings = {}) {
  const svg = await QRCode.toString(receiptQrTarget(receipt, settings), { type: 'svg', margin: 1, width: 120, errorCorrectionLevel: 'M' })
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

// What a receipt or invoice says, once, as plain text: the HTML page (printed through the browser), the PDF (saved
// or shared) and the preview all draw from this, so a receipt reads the same however it leaves CareHub. Values are
// raw text; each renderer escapes for its own format. A row is { label, value, top: 2 | 3 | 4 (spacing, px),
// bold: 'row' | 'value' | null, big: the total's size }.
export function receiptContent({ receipt = {}, business = {}, settings = {} } = {}) {
  const r = receipt || {}
  const biz = business || {}
  const s = settings || {}
  const isInvoice = r.kind === 'invoice'
  const width = s.receipt_width === '58' ? '58' : '80'
  const items = Array.isArray(r.items) ? r.items : []
  const tax = computeTax(r.total, s.tax_rate)
  const rate = Number(s.tax_rate) || 0
  const total = Number(r.total) || 0
  const row = (label, value, { top = 3, bold = null, big = false } = {}) => ({ label, value, top, bold, big })

  const totals = [row('Subtotal', fmt(r.subtotal))]
  if (Number(r.disc) > 0) totals.push(row('Discount', '-' + fmt(r.disc)))
  totals.push(row('TOTAL', fmt(r.total), { top: 4, bold: 'row', big: true }))
  if (tax > 0) totals.push(row('Tax (' + String(rate) + '%)', fmt(tax)), row('Total incl. tax', fmt(total + tax), { bold: 'row' }))

  let payment
  if (isInvoice) {
    // A held sale has not been paid: the invoice shows what is due, never a payment method or change.
    payment = [row('Amount paid', fmt(0)), row('AMOUNT DUE', fmt(total + tax), { top: 4, bold: 'row', big: true }), row('Status', 'Not paid')]
  } else {
    payment = [row('Payment', r.method)]
    if (r.method === 'Cash' && Number(r.cashGiven) > 0) {
      payment.push(row('Cash Given', fmt(r.cashGiven)), row('Change', fmt(Number(r.cashGiven) - total), { bold: 'value' }))
    } else if (r.method === 'Credit' || Number(r.balance) > 0) {
      payment.push(row('Amount Paid', fmt(r.amtPaid)), row('Balance Owed', fmt(r.balance), { bold: 'value' }))
    }
    if (r.splitAmounts) {
      for (const [k, v] of Object.entries(r.splitAmounts)) if (parseFloat(v) > 0) payment.push(row(k, fmt(parseFloat(v)), { top: 2, bold: 'value' }))
    }
  }

  // Who collected the products, when recorded (receipts only: an invoice is issued before anything is collected). The
  // customer row then says Customer/Account, so the account holder and the person who collected are never confused.
  const recipient = isInvoice ? null : recipientForReceipt(r.recipient)

  return {
    kind: isInvoice ? 'invoice' : 'receipt',
    title: isInvoice ? 'Invoice' : 'Receipt',
    width,
    header: {
      logoUrl: s.logo_url || '',
      name: biz.name || '',
      // Address, phone and WhatsApp, in that order; a missing one is '' (each renderer leaves it out).
      lines: [biz.address || '', biz.phone || '', biz.whatsapp ? 'WhatsApp: ' + biz.whatsapp : ''],
      note: s.receipt_header || '',
    },
    meta: [row(isInvoice ? 'Invoice:' : 'Receipt:', r.id), row('Date:', fmtReceiptDate(r.date)), row(recipient ? 'Customer/Account:' : 'Client:', r.client)],
    items: items.map((i) => ({
      name: (i.emoji ? i.emoji + ' ' : '') + i.name,
      // A line charged at the wholesale price says so (POS price tiers, priceTiers.js).
      qtyPrice: lineQtyText(i) + ' × ' + fmt(lineUnitPrice(i)) + (i.price_tier === 'wholesale' ? ' (wholesale)' : ''),
      total: fmt(lineTotal(i)),
      // "2 Cards per Pack; 10 Tablets per Card" for a line sold in a packaging unit, as it was when sold.
      ...(linePackText(i) ? { pack: linePackText(i) } : {}),
    })),
    totals,
    payment,
    // { heading, rows (label/value, empty fields left out), signature (PNG data URL or '') } or null.
    recipient: recipient
      ? { heading: 'RECIPIENT DETAILS', rows: recipientRows(recipient).map(([label, value]) => row(label + ':', value)), signature: recipient.signature }
      : null,
    invoiceNote: isInvoice ? { note: r.note || '', lines: ['This is an invoice, not a receipt.', 'Payment has not been received. A receipt is issued when the sale is paid.'] } : null,
    refundPolicy: isInvoice ? '' : s.refund_policy || '',
    footer: isInvoice ? '' : s.receipt_footer || 'Thank you for your patronage!',
    qrTarget: isInvoice ? '' : receiptQrTarget(r, s),
  }
}

// The receipt as an HTML page for the browser's print dialog (and the preview), sized to the thermal paper.
//
// Architecture: CSS Grid for all label/value rows. The grid's implicit `min-width: 0` on the left column prevents long
// product names from pushing the right-aligned price off the paper. The @page rule sets zero margins so the full
// paper width is available for content — matching thermal printer hardware which has no concept of print margins.
export function buildReceiptHtml({ receipt = {}, business = {}, settings = {}, qrDataUrl = null }) {
  const c = receiptContent({ receipt, business, settings })
  const p = PAPER[c.width] || PAPER['80']
  const isInvoice = c.kind === 'invoice'

  const logo = c.header.logoUrl
    ? '<div style="margin-bottom:4px"><img src="' + esc(c.header.logoUrl) + '" style="width:40px;height:40px;border-radius:50%;object-fit:cover" /></div>'
    : ''
  const bizName = c.header.name ? '<div style="font-weight:bold;font-size:' + p.nameSize + '">' + esc(c.header.name) + '</div>' : ''
  const bizLines = c.header.lines.map((l) => (l ? '<div>' + esc(l) + '</div>' : ''))
  const headerLine = c.header.note ? '<div style="margin-top:2px;font-style:italic">' + esc(c.header.note) + '</div>' : ''

  const rowHtml = (x) =>
    '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:' + x.top + 'px' +
    (x.bold === 'row' ? ';font-weight:bold' : '') + (x.big ? ';font-size:' + p.totalSize : '') + '">' +
    '<div>' + esc(x.label) + '</div><div style="text-align:right' + (x.bold === 'value' ? ';font-weight:bold' : '') + '">' + esc(x.value) + '</div></div>'
  const rows = (list) => list.map(rowHtml).join('')

  // Each item: name block (wraps) + qty×price line. Grid ensures the name never pushes content off the right edge.
  const itemRows = c.items.map((i) => '<div style="margin-bottom:6px">' +
    '<div style="word-break:break-word;overflow-wrap:anywhere">' + esc(i.name) + '</div>' +
    '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:1px">' +
      '<div>' + esc(i.qtyPrice) + (i.pack ? '<br>(' + esc(i.pack) + ')' : '') + '</div>' +
      '<div style="text-align:right;font-weight:bold">' + esc(i.total) + '</div>' +
    '</div></div>').join('')

  const hr = '<div style="border-top:1px dashed #999;margin:8px 0"></div>'

  // Prefer a locally-generated SVG data URL (offline-safe, no load race). When none is supplied (e.g. non-async
  // callers/tests), fall back to a remote image API so the receipt still renders an <img>.
  const qrSrc = qrDataUrl || 'https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=' + encodeURIComponent(c.qrTarget)
  const qrCode = `<img src="${qrSrc}" alt="QR Code" style="width:80px;height:80px;border:1px solid #999;margin:4px auto;display:block" />`

  // Subtotal, the discount's line (left empty when none), the total, then the tax lines run together.
  const at = c.totals.findIndex((x) => x.label === 'TOTAL')
  const discount = c.totals.find((x) => x.label === 'Discount')
  const totalsHtml = [rowHtml(c.totals[0]), discount ? rowHtml(discount) : '', rowHtml(c.totals[at]), rows(c.totals.slice(at + 1))].join('\n    ')

  // Recipient details under the payment: the heading, who collected and the note (each only when entered), then the
  // drawn signature. Values are escaped; the image is only ever a PNG data URL (recipientForReceipt checks it).
  const recipientHtml = c.recipient
    ? hr + '<div style="font-weight:bold;letter-spacing:1px">' + esc(c.recipient.heading) + '</div>' +
      c.recipient.rows.map((x) => '<div style="margin-top:3px;word-break:break-word;overflow-wrap:anywhere"><span style="font-weight:bold">' + esc(x.label) + '</span> ' + esc(x.value) + '</div>').join('') +
      (c.recipient.signature
        ? '<div style="margin-top:4px">Signature:</div><img src="' + c.recipient.signature + '" alt="' + esc('Signature of ' + (c.recipient.rows.find((x) => x.label === 'Received by:')?.value || 'the recipient')) + '" style="display:block;width:100%;max-width:60mm;max-height:24mm;object-fit:contain;object-position:left;margin-top:2px;border-bottom:1px solid #999" />'
        : '')
    : ''

  const ending = isInvoice
    ? rows(c.payment) + hr +
      (c.invoiceNote.note ? '<div style="margin-bottom:6px">Note: ' + esc(c.invoiceNote.note) + '</div>' : '') +
      '<div style="text-align:center;font-weight:bold">' + esc(c.invoiceNote.lines[0]) + '</div>' +
      '<div style="text-align:center;margin-top:2px">' + esc(c.invoiceNote.lines[1]) + '</div>'
    : rows(c.payment) + recipientHtml + hr +
      (c.refundPolicy ? '<div style="text-align:center;margin-bottom:6px">' + esc(c.refundPolicy) + '</div>' + hr : '') +
      '<div style="text-align:center;margin-top:6px">' + esc(c.footer) + '</div>' +
      '<div style="text-align:center;margin-top:8px">' + qrCode + '</div>'

  return `<!DOCTYPE html><html><head><title>${c.title}</title><style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:Arial,Helvetica,sans-serif;font-size:${p.fontSize};width:${p.paper};margin:0 auto;padding:${p.pad};-webkit-print-color-adjust:exact;print-color-adjust:exact}
    @page{size:${p.paper} auto;margin:0}
    @media print{body{padding:0}}
  </style></head><body>
    <div style="text-align:center">
      ${logo}
      ${bizName}
      ${bizLines[0]}
      ${bizLines[1]}
      ${bizLines[2]}
      ${headerLine}
    </div>
    ${isInvoice ? '<div style="text-align:center;font-weight:bold;font-size:' + p.totalSize + ';margin-top:6px;letter-spacing:2px">INVOICE</div>' : ''}
    ${hr}
    ${c.meta.map(rowHtml).join('\n    ')}
    ${hr}
    ${itemRows}
    ${hr}
    ${totalsHtml}
    ${hr}
    ${ending}
</body></html>`
}
