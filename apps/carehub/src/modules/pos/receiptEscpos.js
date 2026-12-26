// Pure, testable ESC/POS encoder for thermal receipt printers. Builds the raw
// command-byte stream sent straight over WebUSB by escposUsb.js — unlike the
// browser print path (receiptPrint.js), nothing here is rasterized, so the
// printer draws crisp vector text instead of a soft scaled image.
//
// Content parity contract: consumes the exact same
// `{ receipt, business, settings }` shape as buildReceiptHtml, so both paths
// always render the same business info, items, totals, payment block and
// footer from one source of truth.
import { computeTax, fmtReceiptDate } from './receiptPrint.js'
import { recipientForReceipt, recipientRows } from './recipientDetails.js'
import { lineQtyText, lineUnitPrice, lineTotal, linePackText } from '../../lib/productUnits.js'

const WIDTH_COLS = { '58': 32, '80': 48 }

// ESC/POS command sequences (byte values chosen per the Epson ESC/POS reference).
const CMD = {
  INIT: [0x1b, 0x40],               // ESC @  — reset to power-on state
  ALIGN_LEFT: [0x1b, 0x61, 0x00],   // ESC a 0
  BOLD_ON: [0x1b, 0x45, 0x01],      // ESC E 1
  BOLD_OFF: [0x1b, 0x45, 0x00],     // ESC E 0
  DOUBLE_ON: [0x1d, 0x21, 0x11],    // GS ! 17 — double width + height
  DOUBLE_OFF: [0x1d, 0x21, 0x00],   // GS ! 0
  FEED_CUT: [0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00], // 2 feeds + GS V B 0 partial cut
}

// Thermal firmware prints the legacy CP437 code page, which has no naira
// glyph and no typographic punctuation. Map the common offenders to their
// closest ASCII before encoding so receipts never show garbage bytes.
const CHAR_MAP = {
  '\u00a0': ' ',   // no-break space
  '\u2018': "'", '\u2019': "'",
  '\u201c': '"', '\u201d': '"',
  '\u2013': '-', '\u2014': '-',
  '\u20a6': 'N',   // ₦ naira sign
}

// One char → its printable ASCII byte (or nothing for astral glyphs like
// emoji, which are decorative and would otherwise print as "? Amoxicillin").
function foldChar(ch) {
  const mapped = CHAR_MAP[ch]
  if (mapped) return mapped
  // Strip combining marks so accented Latin letters collapse to their base
  // (é → e). Anything still outside printable ASCII becomes '?' rather than
  // a mangled multi-byte sequence.
  const folded = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return /^[\x20-\x7e]$/.test(folded) ? folded : '?'
}

function encodeText(value) {
  const out = []
  for (const ch of String(value ?? '')) {
    const cp = ch.codePointAt(0)
    if (cp > 0xffff) continue
    for (const f of foldChar(ch)) out.push(f.charCodeAt(0))
  }
  return out
}

// Greedy word-wrap; words longer than the budget are hard-split so no line
// ever exceeds the physical paper width.
function wrapText(value, cols) {
  const words = String(value ?? '').split(/\s+/).filter(Boolean)
  if (!words.length) return ['']
  const lines = []
  let cur = ''
  for (let w of words) {
    while (w.length > cols) {
      if (cur) { lines.push(cur); cur = '' }
      lines.push(w.slice(0, cols))
      w = w.slice(cols)
    }
    if (!cur) cur = w
    else if (cur.length + 1 + w.length <= cols) cur += ' ' + w
    else { lines.push(cur); cur = w }
  }
  if (cur) lines.push(cur)
  return lines
}

// "Label ......... Value" row with the value flush-right. Overlong labels wrap
// onto full-width continuation lines so the value never collides.
function twoCol(left, right, cols) {
  const l = String(left)
  const r = String(right)
  const avail = Math.max(1, cols - r.length - 1)
  if (l.length <= avail) {
    return [l + ' '.repeat(cols - l.length - r.length) + r]
  }
  const lines = wrapText(l, avail)
  const last = lines.pop()
  return [...lines, last + ' '.repeat(Math.max(1, cols - last.length - r.length)) + r]
}

const centerPad = (value, cols) => {
  const v = String(value)
  const pad = Math.max(0, Math.floor((cols - v.length) / 2))
  return ' '.repeat(pad) + v
}

// An image (the recipient's signature) as 1-bit printer rows for GS v 0: `rgba` is canvas ImageData pixels, `width` by
// `height`. A dot is printed where the pixel is dark and not transparent. Each row is a whole number of bytes, 8 dots a
// byte, most significant bit first. Blank rows above and below the ink are dropped, to save paper. → { widthBytes,
// height, data } or null when there is no ink.
export function packRaster(rgba, width, height, threshold = 160) {
  const widthBytes = Math.ceil(width / 8)
  const rows = []
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(widthBytes)
    let ink = false
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
      if (rgba[i + 3] >= 128 && lum < threshold) { row[x >> 3] |= 0x80 >> (x & 7); ink = true }
    }
    rows.push({ row, ink })
  }
  const first = rows.findIndex((r) => r.ink)
  if (first < 0) return null
  let last = rows.length - 1
  while (!rows[last].ink) last--
  const kept = rows.slice(first, last + 1)
  const data = new Uint8Array(widthBytes * kept.length)
  kept.forEach((r, k) => data.set(r.row, k * widthBytes))
  return { widthBytes, height: kept.length, data }
}

// GS v 0 (print raster bit image, normal density) for a packRaster() image.
function rasterCommand({ widthBytes, height, data }) {
  return [0x1d, 0x76, 0x30, 0x00, widthBytes & 0xff, (widthBytes >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff, ...data]
}

// CP437-safe amount: same digits/thousands separators as fmt(), but an ASCII
// "N" prefix instead of ₦, which the printer cannot render.
const money = (n) => 'N' + Number(n || 0).toLocaleString('en-US')

// signatureRaster: the recipient's signature as packRaster() dots (receiptDocument.js draws it), or null: the receipt
// then says the signature is on record.
export function buildReceiptEscpos({ receipt = {}, business = {}, settings = {}, signatureRaster = null }) {
  const r = receipt
  const biz = business
  const cols = WIDTH_COLS[settings.receipt_width === '58' ? '58' : '80'] || WIDTH_COLS['80']
  const items = Array.isArray(r.items) ? r.items : []
  const tax = computeTax(r.total, settings.tax_rate)
  const date = fmtReceiptDate(r.date)
  const rate = Number(settings.tax_rate) || 0
  const total = Number(r.total) || 0
  // Who collected the products, when recorded: the same rows as the printed and PDF receipt (receiptContent).
  const recipient = r.kind === 'invoice' ? null : recipientForReceipt(r.recipient)

  const bytes = []
  const cmd = (...seqs) => { for (const seq of seqs) bytes.push(...seq) }
  const line = (t) => { bytes.push(...encodeText(t)); bytes.push(0x0a) }
  const blank = () => bytes.push(0x0a)
  const sep = () => line('-'.repeat(cols))
  const centered = (t) => line(centerPad(t, cols))

  // Alignment stays LEFT for the whole receipt; centered lines are padded
  // manually instead — identical output across firmwares and exactly what
  // the unit tests assert on.
  cmd(CMD.INIT, CMD.ALIGN_LEFT)

  // Header — business identity, centered. Double-size lettering only fits when
  // the name is short enough for the physical column budget; long names fall
  // back to bold-at-normal-size instead of overflowing the roll.
  const name = String(biz?.name || '')
  if (name.length * 2 <= cols) {
    cmd(CMD.DOUBLE_ON, CMD.BOLD_ON)
    line(name)
    cmd(CMD.DOUBLE_OFF, CMD.BOLD_OFF)
  } else {
    cmd(CMD.BOLD_ON)
    wrapText(name, cols).forEach(line)
    cmd(CMD.BOLD_OFF)
  }
  if (biz?.address) centered(biz.address)
  if (biz?.phone) centered(biz.phone)
  if (biz?.whatsapp) centered('WhatsApp: ' + biz.whatsapp)
  if (settings.receipt_header) centered(settings.receipt_header)

  sep()
  twoCol('Receipt:', r.id, cols).forEach(line)
  twoCol('Date:', date, cols).forEach(line)
  twoCol(recipient ? 'Customer/Account:' : 'Client:', r.client, cols).forEach(line)
  sep()

  for (const i of items) {
    // The HTML path prefixes an emoji when set; thermal firmware has no glyph
    // for it, so the encoder drops it instead of printing "?" placeholders.
    const label = String(i.name ?? '')
    cmd(CMD.BOLD_ON)
    wrapText(label, cols).forEach(line)
    cmd(CMD.BOLD_OFF)
    twoCol(lineQtyText(i) + ' x ' + money(lineUnitPrice(i)) + (i.price_tier === 'wholesale' ? ' (W/S)' : ''), money(lineTotal(i)), cols).forEach(line)
    if (linePackText(i)) wrapText('(' + linePackText(i) + ')', cols).forEach(line)
    blank()
  }
  sep()

  twoCol('Subtotal', money(r.subtotal), cols).forEach(line)
  if (Number(r.disc) > 0) twoCol('Discount', '-' + money(r.disc), cols).forEach(line)
  cmd(CMD.BOLD_ON)
  twoCol('TOTAL', money(r.total), cols).forEach(line)
  cmd(CMD.BOLD_OFF)
  if (tax > 0) {
    twoCol('Tax (' + rate + '%)', money(tax), cols).forEach(line)
    twoCol('Total incl. tax', money(total + tax), cols).forEach(line)
  }
  twoCol('Payment', r.method, cols).forEach(line)
  if (r.method === 'Cash' && Number(r.cashGiven) > 0) {
    twoCol('Cash Given', money(r.cashGiven), cols).forEach(line)
    twoCol('Change', money(Number(r.cashGiven) - total), cols).forEach(line)
  } else if (r.method === 'Credit' || Number(r.balance) > 0) {
    twoCol('Amount Paid', money(r.amtPaid), cols).forEach(line)
    twoCol('Balance Owed', money(r.balance), cols).forEach(line)
  }
  if (r.splitAmounts) {
    const split = Object.entries(r.splitAmounts)
      .filter(([, v]) => parseFloat(v) > 0)
      .map(([k, v]) => k + ': ' + money(parseFloat(v)))
      .join(' | ')
    if (split) wrapText(split, cols).forEach(line)
  }
  if (recipient) {
    sep()
    cmd(CMD.BOLD_ON)
    line('RECIPIENT DETAILS')
    cmd(CMD.BOLD_OFF)
    for (const [label, value] of recipientRows(recipient)) wrapText(label + ': ' + value, cols).forEach(line)
    if (recipient.signature) {
      if (signatureRaster) {
        line('Signature:')
        cmd(rasterCommand(signatureRaster))
        blank()
      } else {
        line('Signature: on record')
      }
    }
  }
  sep()

  if (settings.refund_policy) { wrapText(settings.refund_policy, cols).forEach(centered); sep() }
  wrapText(settings.receipt_footer || 'Thank you for your patronage!', cols).forEach(centered)
  // QR code URL — printed as text for scanner compatibility
  const qrDisplayUrl = settings.qr_code_url || `${window.location.origin}/receipt/${r.id}`
  wrapText('QR: ' + qrDisplayUrl, cols).forEach(centered)

  cmd(CMD.FEED_CUT)
  return new Uint8Array(bytes)
}
