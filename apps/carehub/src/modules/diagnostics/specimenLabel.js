import QRCode from 'qrcode'
import { esc } from '../../lib/escape.js'

// A 50 x 25 mm specimen label: the accession number as a QR code and in words, with who it is from. Scanning the code in
// the laboratory's search box finds the request.
export async function specimenLabelHtml({ accession, type, collectedAt, patientName, regNo }) {
  const svg = await QRCode.toString(accession, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' })
  const line = (v, bold) => (v ? `<div${bold ? ' class="b"' : ''}>${esc(v)}</div>` : '')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(accession)}</title><style>
@page{size:50mm 25mm;margin:1.5mm}body{margin:0;font:8pt Arial,sans-serif;display:flex;gap:2mm;color:#000}
.q{width:19mm;height:19mm;flex:none}.q svg{width:100%;height:100%}.t{min-width:0;line-height:1.25}.t div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:25mm}.b{font-weight:bold}
</style></head><body><div class="q">${svg}</div><div class="t">${line(accession, true)}${line(patientName, true)}${line(regNo)}${line(type)}${line(collectedAt)}</div></body></html>`
}

/** Prints the label from a hidden frame, so the page stays as it is. */
export async function printSpecimenLabel(label) {
  const html = await specimenLabelHtml(label)
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.title = 'Specimen label'
  Object.assign(frame.style, { position: 'fixed', width: '0', height: '0', border: '0' })
  await new Promise((resolve) => { frame.onload = resolve; frame.srcdoc = html; document.body.appendChild(frame) })
  frame.contentWindow.focus()
  frame.contentWindow.print()
  setTimeout(() => frame.remove(), 60000)
}
