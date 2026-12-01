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
  }
}

// A held sale → an invoice: the same layout as a receipt, titled INVOICE, with the amount due instead of payment
// lines and a plain "not a receipt" note. Nothing has been paid on a held sale.
export function heldSaleToInvoice(s) {
  const r = saleToReceipt(s)
  return { ...r, kind: 'invoice', method: null, cashGiven: 0, splitAmounts: null, amtPaid: 0, balance: Number(s.total) || 0, note: s.notes || '' }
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

// Build a scannable QR code for a receipt as an inline SVG data URL.
//
// Why local generation instead of a third-party image API: the POS must keep
// working offline (it queues sales when the network is down), and the printed
// receipt is written to a popup and sent to the printer on a short timer. A
// remote <img> frequently fails to load in time — or at all, offline — leaving
// a blank QR on the paper. Generating the SVG locally produces a self-contained
// data URL with no network dependency and no load race, so it always prints.
//
// Encodes settings.qr_code_url when the business configured one (e.g. a verify
// or reorder page); otherwise falls back to the in-app receipt URL.
export async function buildReceiptQrDataUrl(receipt = {}, settings = {}) {
  const r = receipt || {}
  const target = settings.qr_code_url || `${typeof window !== 'undefined' ? window.location.origin : ''}/receipt/${r.id}`
  const svg = await QRCode.toString(target, { type: 'svg', margin: 1, width: 120, errorCorrectionLevel: 'M' })
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

export function buildReceiptHtml({ receipt = {}, business = {}, settings = {}, qrDataUrl = null }) {
  const r = receipt
  const isInvoice = r.kind === 'invoice'
  const biz = business
  const width = settings.receipt_width === '58' ? '58' : '80'
  const p = PAPER[width] || PAPER['80']
  const items = Array.isArray(r.items) ? r.items : []
  const tax = computeTax(r.total, settings.tax_rate)
  const date = fmtReceiptDate(r.date)
  const rate = Number(settings.tax_rate) || 0
  const total = Number(r.total) || 0

  const logo = settings.logo_url
    ? '<div style="margin-bottom:4px"><img src="' + esc(settings.logo_url) + '" style="width:40px;height:40px;border-radius:50%;object-fit:cover" /></div>'
    : ''

  const bizName = biz?.name
    ? '<div style="font-weight:bold;font-size:' + p.nameSize + '">' + esc(biz.name) + '</div>'
    : ''
  const bizAddr = biz?.address ? '<div>' + esc(biz.address) + '</div>' : ''
  const bizPhone = biz?.phone ? '<div>' + esc(biz.phone) + '</div>' : ''
  const bizWhatsapp = biz?.whatsapp ? '<div>WhatsApp: ' + esc(biz.whatsapp) + '</div>' : ''
  const headerLine = settings.receipt_header ? '<div style="margin-top:2px;font-style:italic">' + esc(settings.receipt_header) + '</div>' : ''

  // ── ITEM ROWS ───────────────────────────────────────────────────────────
  // Each item: name block (wraps) + qty×price line. Grid ensures the name
  // never pushes content off the right edge.
  const itemRows = items.map(i => {
    const nameBlock = (i.emoji ? esc(i.emoji) + ' ' : '') + esc(i.name)
    // A line charged at the wholesale price says so (POS price tiers, priceTiers.js).
    const qtyPrice = String(i.qty) + ' × ' + fmt(i.price) + (i.price_tier === 'wholesale' ? ' (wholesale)' : '')
    const lineTotal = fmt(i.price * i.qty)
    return '<div style="margin-bottom:6px">' +
      '<div style="word-break:break-word;overflow-wrap:anywhere">' + nameBlock + '</div>' +
      '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:1px">' +
        '<div>' + qtyPrice + '</div>' +
        '<div style="text-align:right;font-weight:bold">' + lineTotal + '</div>' +
      '</div></div>'
  }).join('')

  // ── TAX ROWS ────────────────────────────────────────────────────────────
  const taxRows = tax > 0
    ? '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px"><div>Tax (' + esc(String(rate)) + '%)</div><div style="text-align:right">' + fmt(tax) + '</div></div>' +
      '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px;font-weight:bold"><div>Total incl. tax</div><div style="text-align:right">' + fmt(total + tax) + '</div></div>'
    : ''

  // ── PAYMENT ROWS ────────────────────────────────────────────────────────
  const paymentRows = r.method === 'Cash' && Number(r.cashGiven) > 0
    ? '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px"><div>Cash Given</div><div style="text-align:right">' + fmt(r.cashGiven) + '</div></div>' +
      '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px"><div>Change</div><div style="text-align:right;font-weight:bold">' + fmt(Number(r.cashGiven) - total) + '</div></div>'
    : (r.method === 'Credit' || Number(r.balance) > 0)
      ? '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px"><div>Amount Paid</div><div style="text-align:right">' + fmt(r.amtPaid) + '</div></div>' +
        '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px"><div>Balance Owed</div><div style="text-align:right;font-weight:bold">' + fmt(r.balance) + '</div></div>'
      : ''

  // ── SPLIT PAYMENT ───────────────────────────────────────────────────────
  const splitLine = r.splitAmounts
    ? Object.entries(r.splitAmounts)
        .filter(([, v]) => parseFloat(v) > 0)
        .map(([k, v]) => '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:2px"><div>' + esc(k) + '</div><div style="text-align:right;font-weight:bold">' + fmt(parseFloat(v)) + '</div></div>')
        .join('')
    : ''

  // ── DIVIDER ─────────────────────────────────────────────────────────────
  const hr = '<div style="border-top:1px dashed #999;margin:8px 0"></div>'

  // ── METADATA ROW ────────────────────────────────────────────────────────
  const metaRow = (label, value) =>
    '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:3px"><div>' + label + '</div><div style="text-align:right">' + value + '</div></div>'

  // ── QR CODE ──────────────────────────────────────────────────────────────
  // Prefer a locally-generated SVG data URL (offline-safe, no load race). When
  // none is supplied (e.g. non-async callers/tests), fall back to a remote
  // image API so the receipt still renders an <img>.
  const qrSrc = qrDataUrl
    || 'https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=' + encodeURIComponent(settings.qr_code_url || `${typeof window !== 'undefined' ? window.location.origin : ''}/receipt/${r.id}`)
  const qrCode = `<img src="${qrSrc}" alt="QR Code" style="width:80px;height:80px;border:1px solid #999;margin:4px auto;display:block" />`

  // ── INVOICE ──────────────────────────────────────────────────────────────
  // A held sale has not been paid: the invoice shows what is due, never a payment method or change.
  const dueRows = metaRow('Amount paid', fmt(0)) +
    '<div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:4px;font-weight:bold;font-size:' + p.totalSize + '"><div>AMOUNT DUE</div><div style="text-align:right">' + fmt(total + tax) + '</div></div>' +
    metaRow('Status', 'Not paid')
  const invoiceNote = (r.note ? '<div style="margin-bottom:6px">Note: ' + esc(r.note) + '</div>' : '') +
    '<div style="text-align:center;font-weight:bold">This is an invoice, not a receipt.</div>' +
    '<div style="text-align:center;margin-top:2px">Payment has not been received. A receipt is issued when the sale is paid.</div>'

  return `<!DOCTYPE html><html><head><title>${isInvoice ? 'Invoice' : 'Receipt'}</title><style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:Arial,Helvetica,sans-serif;font-size:${p.fontSize};width:${p.paper};margin:0 auto;padding:${p.pad};-webkit-print-color-adjust:exact;print-color-adjust:exact}
    @page{size:${p.paper} auto;margin:0}
    @media print{body{padding:0}}
  </style></head><body>
    <div style="text-align:center">
      ${logo}
      ${bizName}
      ${bizAddr}
      ${bizPhone}
      ${bizWhatsapp}
      ${headerLine}
    </div>
    ${isInvoice ? '<div style="text-align:center;font-weight:bold;font-size:' + p.totalSize + ';margin-top:6px;letter-spacing:2px">INVOICE</div>' : ''}
    ${hr}
    ${metaRow(isInvoice ? 'Invoice:' : 'Receipt:', esc(r.id))}
    ${metaRow('Date:', esc(date))}
    ${metaRow('Client:', esc(r.client))}
    ${hr}
    ${itemRows}
    ${hr}
    ${metaRow('Subtotal', fmt(r.subtotal))}
    ${Number(r.disc) > 0 ? metaRow('Discount', '-' + fmt(r.disc)) : ''}
    <div style="display:grid;grid-template-columns:1fr auto;gap:0 6px;margin-top:4px;font-weight:bold;font-size:${p.totalSize}"><div>TOTAL</div><div style="text-align:right">${fmt(r.total)}</div></div>
    ${taxRows}
    ${hr}
    ${isInvoice ? dueRows + hr + invoiceNote : metaRow('Payment', esc(r.method)) + paymentRows + splitLine + hr +
      (settings.refund_policy ? '<div style="text-align:center;margin-bottom:6px">' + esc(settings.refund_policy) + '</div>' + hr : '') +
      '<div style="text-align:center;margin-top:6px">' + esc(settings.receipt_footer || 'Thank you for your patronage!') + '</div>' +
      '<div style="text-align:center;margin-top:8px">' + qrCode + '</div>'}
</body></html>`
}
