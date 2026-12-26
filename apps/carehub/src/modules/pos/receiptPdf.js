// A receipt or invoice as a PDF (Save PDF, Share), drawn from the same content as the printed receipt
// (receiptContent), on the receipt's own paper: 58 or 80 mm wide, as tall as the receipt. The QR code is drawn by
// pdfmake itself, so it needs no image and works offline. pdfmake is loaded only when a PDF is made.
import { loadPdfEngine, logoDataUrl, withPrintableText } from '../../lib/documents/pdf.js'
import { receiptContent } from './receiptPrint.js'

const MM = 72 / 25.4
// Point sizes matching the printed receipt's pixel sizes (receiptPrint.js PAPER), at 0.75 pt per px.
const SIZES = { '58': { width: 58, pad: 2, font: 7.9, name: 8.25, total: 9.75 }, '80': { width: 80, pad: 3, font: 8.6, name: 9, total: 10.5 } }

const dashed = (width) => ({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.6, dash: { length: 2, space: 2 }, lineColor: '#999999' }], margin: [0, 5, 0, 5] })

function rowNode(x, size) {
  const bold = x.bold === 'row'
  return {
    columns: [
      { text: x.label ?? '', width: '*', bold },
      { text: x.value ?? '', width: 'auto', alignment: 'right', bold: bold || x.bold === 'value' },
    ],
    columnGap: 4,
    fontSize: x.big ? size.total : undefined,
    margin: [0, x.top >= 4 ? 2 : 1, 0, 0],
  }
}

// The pdfmake definition of a receipt. content: receiptContent(...). logo: a PNG or JPEG data URL, or ''.
export function receiptPdfDefinition(c, { logo = '' } = {}) {
  const size = SIZES[c.width] || SIZES['80']
  const pageWidth = size.width * MM
  const inner = pageWidth - 2 * size.pad * MM
  const rows = (list) => list.map((x) => rowNode(x, size))
  const line = () => dashed(inner)

  const header = [
    logo ? { image: logo, fit: [30, 30], alignment: 'center', margin: [0, 0, 0, 3] } : '',
    c.header.name ? { text: c.header.name, bold: true, fontSize: size.name } : '',
    ...c.header.lines.filter(Boolean).map((l) => ({ text: l })),
    c.header.note ? { text: c.header.note, italics: true, margin: [0, 2, 0, 0] } : '',
  ]

  const items = c.items.map((i) => ({
    stack: [{ text: i.name }, { columns: [{ text: i.qtyPrice, width: '*' }, { text: i.total, width: 'auto', bold: true, alignment: 'right' }], columnGap: 4 }, ...(i.pack ? [{ text: '(' + i.pack + ')' }] : [])],
    margin: [0, 0, 0, 4],
    unbreakable: true,
  }))

  // Who collected the products (receipts only), under the payment: heading, the filled rows, then the drawn signature
  // (a PNG data URL, which pdfmake draws directly).
  const recipient = c.recipient
    ? [
        line(),
        { text: c.recipient.heading, bold: true, characterSpacing: 1 },
        ...c.recipient.rows.map((x) => ({ text: [{ text: x.label + ' ', bold: true }, x.value], margin: [0, 2, 0, 0] })),
        c.recipient.signature ? { text: 'Signature:', margin: [0, 3, 0, 1] } : '',
        c.recipient.signature ? { image: c.recipient.signature, fit: [Math.min(inner, 60 * MM), 24 * MM] } : '',
      ]
    : []

  const ending = c.kind === 'invoice'
    ? [
        ...rows(c.payment), line(),
        c.invoiceNote.note ? { text: 'Note: ' + c.invoiceNote.note, margin: [0, 0, 0, 4] } : '',
        { text: c.invoiceNote.lines[0], bold: true, alignment: 'center' },
        { text: c.invoiceNote.lines[1], alignment: 'center', margin: [0, 2, 0, 0] },
      ]
    : [
        ...rows(c.payment), ...recipient, line(),
        c.refundPolicy ? { text: c.refundPolicy, alignment: 'center', margin: [0, 0, 0, 4] } : '',
        c.refundPolicy ? line() : '',
        { text: c.footer, alignment: 'center', margin: [0, 4, 0, 0] },
        c.qrTarget ? { qr: c.qrTarget, fit: 80, alignment: 'center', margin: [0, 6, 0, 0] } : '',
      ]

  return {
    info: { title: c.title, creator: 'CareHub' },
    pageSize: { width: pageWidth, height: 'auto' },
    pageMargins: [size.pad * MM, size.pad * MM, size.pad * MM, size.pad * MM],
    defaultStyle: { fontSize: size.font, lineHeight: 1.15 },
    content: [
      { stack: header, alignment: 'center' },
      c.kind === 'invoice' ? { text: 'INVOICE', bold: true, fontSize: size.total, alignment: 'center', characterSpacing: 2, margin: [0, 4, 0, 0] } : '',
      line(),
      ...rows(c.meta),
      line(),
      ...items,
      line(),
      ...rows(c.totals),
      line(),
      ...ending,
    ],
  }
}

// The receipt or invoice as a PDF Blob.
export async function createReceiptPdf({ receipt, business, settings }, { loadEngine = loadPdfEngine, loadLogo = logoDataUrl } = {}) {
  const c = receiptContent({ receipt, business, settings })
  const [pdfMake, logo] = await Promise.all([loadEngine(), loadLogo(c.header.logoUrl)])
  return pdfMake.createPdf(withPrintableText(receiptPdfDefinition(c, { logo }))).getBlob()
}
