// A receipt or invoice prepared for the document preview (components/documents/DocumentPreview): the printed page
// (buildReceiptHtml, with its QR code), the PDF (receiptPdf.js) and Print, which goes to the paired thermal printer
// first, as the POS always has, and to the browser's print dialog otherwise. Wherever a receipt is opened — after a
// sale, from the recent sales, the sale's details or the QR lookup — it is the same document, printed the same way.
import { buildReceiptHtml, buildReceiptQrDataUrl, receiptContent } from './receiptPrint.js'
import { buildReceiptEscpos } from './receiptEscpos.js'
import { EscposTransferError, getPairedPrinters, isEscposUsbSupported, printEscpos, requestPrinter } from './escposUsb.js'
import { createReceiptPdf } from './receiptPdf.js'
import { printHtml } from '../../lib/documents/fileActions.js'
import { pdfFileName } from '../../lib/documents/model.js'

// An error the preview shows in these words.
const failed = (message, cause) => Object.assign(new Error(message), { userMessage: message, cause })

// Print a receipt: ESC/POS to the paired USB thermal printer where the browser can (pairing persists per origin, so
// only the first print ever asks for the device), else the print dialog with the receipt page. Once bytes reached the
// printer it is never printed a second time through the browser (EscposTransferError): the person is told to check
// the printer. → 'printed' (thermal) | 'opened' (dialog) | 'fellback' (dialog, after the printer failed) | 'blocked'.
export async function printReceipt({ receipt, business, settings, html }, deps = {}) {
  const {
    supported = isEscposUsbSupported, paired = getPairedPrinters, request = requestPrinter,
    escpos = buildReceiptEscpos, send = printEscpos, dialog = printHtml,
  } = deps
  if (!supported()) return dialog(html)
  let device
  try {
    device = (await paired())[0] || (await request())
  } catch (e) {
    console.error('Receipts: the thermal printer could not be reached:', e?.message)
    return dialog(html)
  }
  if (!device) return dialog(html)
  try {
    await send(escpos({ receipt, business: business || {}, settings: settings || {} }), device)
    return 'printed'
  } catch (e) {
    console.error('Receipts: ESC/POS print failed:', e?.message)
    if (e instanceof EscposTransferError || e?.sent) {
      throw failed('The printer accepted the receipt but stopped partway through printing it. Check the printer and try again.', e)
    }
    const outcome = dialog(html)
    return outcome === 'opened' ? 'fellback' : outcome
  }
}

// The receipt or invoice ready for DocumentPreview's `prepared` prop.
export async function prepareReceipt({ receipt, business = {}, settings = {} }, deps = {}) {
  const { qr = buildReceiptQrDataUrl, pdf = createReceiptPdf, print = printReceipt } = deps
  const c = receiptContent({ receipt, business, settings })
  // An invoice carries no QR code: it is not proof of payment.
  const qrDataUrl = c.kind === 'invoice' ? null : await qr(receipt, settings)
  const html = buildReceiptHtml({ receipt, business, settings, qrDataUrl })
  return {
    title: c.title + ' ' + (receipt?.id || ''),
    fileName: pdfFileName(c.kind, receipt?.id),
    html,
    createPdf: () => pdf({ receipt, business, settings }),
    print: (h) => print({ receipt, business, settings, html: h }),
  }
}
