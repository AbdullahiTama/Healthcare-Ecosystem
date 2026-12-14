// ── Printable documents: HTML ─────────────────────────────────────────────────
// The document as one self-contained HTML page: shown in the preview (a sandboxed frame, no scripts) and printed.
// Every value is escaped; images are only drawn signatures (data URLs) and the business logo from an http(s) address.
import { esc } from '../escape.js'
import { drawableBlocks, documentDate, isImageDataUrl, valueText } from './model.js'

const TEAL = '#0f766e'

export const DOCUMENT_STYLE =
  '*{box-sizing:border-box}' +
  'body{font-family:Arial,Helvetica,sans-serif;padding:28px;color:#0f172a;max-width:780px;margin:0 auto;font-size:13px;line-height:1.45}' +
  '.head{display:flex;align-items:center;gap:14px;border-bottom:2px solid ' + TEAL + ';padding-bottom:12px}' +
  '.head img{height:44px;max-width:180px;object-fit:contain}' +
  '.head h1{font-size:19px;margin:0}' +
  '.head p{margin:2px 0 0;font-size:12px;color:#555}' +
  '.title{font-size:16px;margin:16px 0 6px;color:' + TEAL + ';text-transform:uppercase;letter-spacing:0.4px}' +
  '.subject{font-size:13px;margin:0 0 4px}' +
  '.subject span{margin-right:14px;white-space:nowrap}' +
  '.subject b{color:#0f172a}' +
  '.intro{font-size:12px;color:#475569;margin:6px 0 0}' +
  'h2{font-size:14px;margin:22px 0 6px;color:' + TEAL + ';border-bottom:1px solid #cbd5e1;padding-bottom:4px;break-after:avoid;page-break-after:avoid}' +
  '.record{margin:14px 0 4px;break-after:avoid;page-break-after:avoid}' +
  '.record strong{font-size:13px}' +
  '.record div{font-size:11px;color:#64748b}' +
  '.sec{margin-top:8px;break-inside:avoid;page-break-inside:avoid}' +
  '.sec h3{font-size:10.5px;text-transform:uppercase;letter-spacing:0.5px;color:#64748b;background:#f1f5f9;padding:6px 10px;margin:0;border-radius:6px}' +
  'table{width:100%;border-collapse:collapse;font-size:12.5px}' +
  'td,th{padding:5px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top;text-align:left;white-space:pre-line}' +
  'td.r,th.r{text-align:right;white-space:nowrap}' +
  'th{font-size:11px;color:#475569;background:#f8fafc}' +
  'td.k{width:38%;color:#64748b;font-weight:700}' +
  'p.text{margin:8px 0}' +
  'p.muted{color:#64748b;font-style:italic}' +
  'p.warning{color:#b91c1c;font-weight:700}' +
  '.sigs{display:flex;gap:40px;flex-wrap:wrap;margin-top:10px}' +
  '.sig{min-width:200px}' +
  '.sig img{height:56px;border-bottom:1px solid #94a3b8;display:block}' +
  '.sig .l{font-size:10.5px;text-transform:uppercase;letter-spacing:0.5px;color:#64748b}' +
  '.sig .n{font-size:11px;color:#475569;margin-top:4px}' +
  '.foot{margin-top:28px;font-size:11px;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:10px}' +
  '@media print{body{padding:0}}' +
  '@page{margin:14mm}'

// A wide document (a list with many columns): the page turns, on screen and on paper.
export const LANDSCAPE_STYLE = 'body{max-width:1100px}table{font-size:11.5px}td,th{padding:4px 6px}@page{size:A4 landscape;margin:12mm}'

// A right-aligned column (amounts) of a table block.
const alignClass = (b, i) => (b.align?.[i] === 'right' ? ' class="r"' : '')

const safeLogo = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : '')

function blockHtml(b) {
  switch (b.type) {
    case 'heading':
      return '<h2>' + esc(b.text) + '</h2>'
    case 'record':
      return '<div class="record"><strong>' + esc(valueText(b.title)) + '</strong>' + (valueText(b.meta) ? '<div>' + esc(valueText(b.meta)) + '</div>' : '') + '</div>'
    case 'fields':
      return '<div class="sec">' + (b.title ? '<h3>' + esc(b.title) + '</h3>' : '') + '<table>' +
        b.rows.map(([l, v]) => '<tr><td class="k">' + esc(l) + '</td><td>' + esc(v) + '</td></tr>').join('') + '</table></div>'
    case 'table':
      return '<div class="sec">' + (b.title ? '<h3>' + esc(b.title) + '</h3>' : '') + '<table>' +
        (b.head.length ? '<thead><tr>' + b.head.map((h, i) => '<th' + alignClass(b, i) + '>' + esc(h) + '</th>').join('') + '</tr></thead>' : '') +
        '<tbody>' + b.rows.map((r) => '<tr>' + r.map((c, i) => '<td' + alignClass(b, i) + '>' + esc(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>'
    case 'text':
      return '<p class="text' + (b.tone === 'muted' || b.tone === 'warning' ? ' ' + b.tone : '') + '">' + esc(valueText(b.text)) + '</p>'
    case 'signatures':
      return '<div class="sigs">' + b.items.map((s) => '<div class="sig">' + (s.label ? '<div class="l">' + esc(s.label) + '</div>' : '') +
        (isImageDataUrl(s.image) ? '<img src="' + s.image + '" alt="' + esc('Signature of ' + (valueText(s.name) || (s.label || '').toLowerCase())) + '">' : '') +
        '<div class="n">' + esc([valueText(s.name), valueText(s.date)].filter(Boolean).join(' · ')) + '</div></div>').join('') + '</div>'
    default:
      return ''
  }
}

// The whole page. `lang` and the title make the frame and the print job readable to assistive technology.
export function renderDocumentHtml(doc) {
  const brand = doc.brand || {}
  const logo = safeLogo(brand.logoUrl)
  const subject = (doc.subject || []).map(([l, v]) => [valueText(l), valueText(v)]).filter(([l, v]) => l && v)
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + esc(doc.title + (subject.length ? ' · ' + subject[0][1] : '')) + '</title><style>' + DOCUMENT_STYLE +
    (doc.orientation === 'landscape' ? LANDSCAPE_STYLE : '') + '</style></head><body>' +
    '<div class="head">' + (logo ? '<img src="' + esc(logo) + '" alt="">' : '') +
    '<div><h1>' + esc(brand.name) + '</h1>' + (brand.details ? '<p>' + esc(brand.details) + '</p>' : '') + '</div></div>' +
    '<div class="title">' + esc(doc.title) + '</div>' +
    (subject.length ? '<p class="subject">' + subject.map(([l, v]) => '<span>' + esc(l) + ': <b>' + esc(v) + '</b></span>').join(' ') + '</p>' : '') +
    (valueText(doc.intro) ? '<p class="intro">' + esc(valueText(doc.intro)) + '</p>' : '') +
    drawableBlocks(doc.blocks).map(blockHtml).join('') +
    '<div class="foot">' + esc([doc.footer || 'Generated by CareHub', documentDate(doc.generatedAt)].filter(Boolean).join(' · ')) + '</div>' +
    '</body></html>'
}
