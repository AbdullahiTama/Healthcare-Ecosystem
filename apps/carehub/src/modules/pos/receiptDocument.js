// A receipt or invoice prepared for the document preview (components/documents/DocumentPreview): the printed page
// (buildReceiptHtml, with its QR code), the PDF (receiptPdf.js) and Print, which goes to the paired thermal printer
// first, as the POS always has, and to the browser's print dialog otherwise. Wherever a receipt is opened — after a
// sale, from the recent sales, the sale's details or the QR lookup — it is the same document, printed the same way.
import { buildReceiptHtml, buildReceiptQrDataUrl, receiptContent } from './receiptPrint.js'
import { buildReceiptEscpos, packRaster } from './receiptEscpos.js'
import { EscposTransferError, getPairedPrinters, isEscposUsbSupported, printEscpos, requestPrinter } from './escposUsb.js'
import { createReceiptPdf } from './receiptPdf.js'
import { printHtml } from '../../lib/documents/fileActions.js'
import { pdfFileName } from '../../lib/documents/model.js'

// An error the preview shows in these words.
const failed = (message, cause) => Object.assign(new Error(message), { userMessage: message, cause })

// The recipient's signature (a PNG data URL) as thermal printer dots, `widthDots` wide (packRaster). Browser only;
// null when it cannot be drawn, and the printed receipt then says the signature is on record.
export async function signatureRaster(dataUrl, widthDots) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const img = await new Promise((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('The signature image could not be read'))
    el.src = dataUrl
  })
  if (!img.naturalWidth || !img.naturalHeight) return null
  const width = widthDots
  const height = Math.max(1, Math.round(img.naturalHeight * (width / img.naturalWidth)))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)
  return packRaster(ctx.getImageData(0, 0, width, height).data, width, height)
}

// Print a receipt: ESC/POS to the paired USB thermal printer where the browser can (pairing persists per origin, so
// only the first print ever asks for the device), else the print dialog with the receipt page. Once bytes reached the
// printer it is never printed a second time through the browser (EscposTransferError): the person is told to check
// the printer. → 'printed' (thermal) | 'opened' (dialog) | 'fellback' (dialog, after the printer failed) | 'blocked'.
export async function printReceipt({ receipt, business, settings, html }, deps = {}) {
  const {
    supported = isEscposUsbSupported, paired = getPairedPrinters, request = requestPrinter,
    escpos = buildReceiptEscpos, send = printEscpos, dialog = printHtml, rasterize = signatureRaster,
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
  // A recipient signature prints as an image: about two thirds of the roll (256 dots on 58 mm, 384 on 80 mm).
  const signature = receipt?.recipient?.signature
  const raster = signature
    ? await rasterize(signature, settings?.receipt_width === '58' ? 256 : 384).catch((e) => {
      console.error('Receipts: the recipient signature could not be prepared for the printer:', e?.message)
      return null
    })
    : null
  try {
    await send(escpos({ receipt, business: business || {}, settings: settings || {}, signatureRaster: raster }), device)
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
