// ── Printable documents: PDF ──────────────────────────────────────────────────
// The document as a real PDF file (pdfmake), for Save PDF and Share. The text is text (selectable, searchable), the
// business and the subject are on every page with the page number, and records are not split from their heading.
// pdfmake and its font are loaded only when a PDF is made, as their own chunk, so no screen gets heavier for it.
import { drawableBlocks, footerLine, isImageDataUrl, valueText } from './model.js'

const TEAL = '#0f766e'
const GRAY = '#64748b'
const LINE = '#e2e8f0'

const thinRows = {
  hLineWidth: (i, node) => (i === 0 || i === node.table.body.length ? 0 : 0.5),
  vLineWidth: () => 0,
  hLineColor: () => LINE,
  paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 3, paddingBottom: () => 3,
}

// A column's alignment in a table block (amounts right-aligned).
const align = (b, i) => (b.align?.[i] === 'right' ? 'right' : 'left')

function blockContent(b) {
  switch (b.type) {
    case 'heading':
      return { text: b.text, style: 'heading', headlineLevel: 1 }
    case 'record':
      return { stack: [{ text: valueText(b.title), style: 'record' }, valueText(b.meta) ? { text: valueText(b.meta), style: 'recordMeta' } : ''], margin: [0, 8, 0, 2], headlineLevel: 2 }
    case 'fields':
      return {
        stack: [
          b.title ? { text: b.title.toUpperCase(), style: 'blockTitle' } : '',
          { table: { widths: ['38%', '*'], body: b.rows.map(([l, v]) => [{ text: l, style: 'label' }, { text: v }]) }, layout: thinRows },
        ],
        margin: [0, 4, 0, 2],
      }
    case 'table':
      return {
        stack: [
          b.title ? { text: b.title.toUpperCase(), style: 'blockTitle' } : '',
          {
            table: {
              headerRows: b.head.length ? 1 : 0,
              widths: (b.head.length ? b.head : b.rows[0]).map((_, i) => b.widths?.[i] || '*'),
              body: [
                ...(b.head.length ? [b.head.map((h, i) => ({ text: h, style: 'th', alignment: align(b, i) }))] : []),
                ...b.rows.map((r) => r.map((c, i) => ({ text: c, alignment: align(b, i) }))),
              ],
            },
            layout: thinRows,
          },
        ],
        margin: [0, 4, 0, 2],
      }
    case 'text':
      return { text: valueText(b.text), style: b.tone === 'warning' ? 'warning' : b.tone === 'muted' ? 'muted' : undefined, margin: [0, 4, 0, 4] }
    case 'signatures':
      return {
        columns: b.items.map((s) => ({
          width: 'auto',
          stack: [
            s.label ? { text: s.label.toUpperCase(), style: 'blockTitle' } : '',
            isImageDataUrl(s.image) ? { image: s.image, fit: [150, 50], margin: [0, 2, 0, 2] } : '',
            { text: [valueText(s.name), valueText(s.date)].filter(Boolean).join(' · '), style: 'recordMeta' },
          ],
        })),
        columnGap: 36,
        margin: [0, 8, 0, 4],
      }
    default:
      return ''
  }
}

// The pdfmake definition of a document (pure: tested without making a file). `logo` is a PNG or JPEG data URL;
// `product` is the app that made it (the footer and the file's creator).
export function documentPdfDefinition(doc, { logo = '', product = '' } = {}) {
  const brand = doc.brand || {}
  const subject = (doc.subject || []).map(([l, v]) => [valueText(l), valueText(v)]).filter(([l, v]) => l && v)
  const subjectLine = subject.map(([l, v]) => l + ': ' + v).join('   ')
  const footerText = footerLine(doc, product)
  const landscape = doc.orientation === 'landscape'
  // The rule under the header runs the width of the text: A4 less the side margins.
  const ruleWidth = (landscape ? 841.89 : 595.28) - 80
  return {
    pageSize: 'A4',
    pageOrientation: landscape ? 'landscape' : 'portrait',
    pageMargins: [40, 56, 40, 48],
    info: { title: doc.title + (subject.length ? ' · ' + subject[0][1] : ''), author: brand.name || product, creator: product, subject: doc.title },
    header: (page) => (page === 1 ? null : {
      columns: [{ text: brand.name || '', style: 'running' }, { text: subjectLine, style: 'running', alignment: 'right' }],
      margin: [40, 22, 40, 0],
    }),
    footer: (page, pages) => ({
      columns: [{ text: footerText, style: 'running' }, { text: 'Page ' + page + ' of ' + pages, style: 'running', alignment: 'right' }],
      margin: [40, 14, 40, 0],
    }),
    content: [
      {
        columns: [
          isImageDataUrl(logo) ? { image: logo, fit: [140, 40], width: 'auto' } : { text: '', width: 0 },
          { stack: [{ text: brand.name || '', style: 'brand' }, brand.details ? { text: brand.details, style: 'brandDetails' } : ''], width: '*' },
        ],
        columnGap: 12,
      },
      { canvas: [{ type: 'line', x1: 0, y1: 6, x2: ruleWidth, y2: 6, lineWidth: 1.5, lineColor: TEAL }], margin: [0, 0, 0, 8] },
      { text: (doc.title || '').toUpperCase(), style: 'title' },
      subject.length ? { text: subject.flatMap(([l, v], i) => [(i ? '    ' : '') + l + ': ', { text: v, bold: true }]), style: 'subject' } : '',
      valueText(doc.intro) ? { text: valueText(doc.intro), style: 'intro' } : '',
      ...drawableBlocks(doc.blocks).map(blockContent),
    ],
    // A heading or record title is never left alone at the foot of a page.
    pageBreakBefore: (node, following) => Boolean(node.headlineLevel) && following.getFollowingNodesOnPage().length === 0,
    defaultStyle: { font: 'Roboto', fontSize: 9.5, lineHeight: 1.2, color: '#0f172a' },
    styles: {
      brand: { fontSize: 15, bold: true },
      brandDetails: { fontSize: 8.5, color: '#555555', margin: [0, 2, 0, 0] },
      title: { fontSize: 13, bold: true, color: TEAL, characterSpacing: 0.4, margin: [0, 4, 0, 4] },
      subject: { fontSize: 10, margin: [0, 0, 0, 2] },
      intro: { fontSize: 8.5, color: '#475569', margin: [0, 2, 0, 4] },
      heading: { fontSize: 12, bold: true, color: TEAL, margin: [0, 14, 0, 4] },
      record: { fontSize: 10, bold: true },
      recordMeta: { fontSize: 8, color: GRAY },
      blockTitle: { fontSize: 7.5, bold: true, color: GRAY, characterSpacing: 0.5, margin: [0, 4, 0, 2] },
      label: { color: GRAY, bold: true },
      th: { bold: true, fontSize: 8.5, color: '#475569', fillColor: '#f8fafc' },
      muted: { color: GRAY, italics: true },
      warning: { color: '#b91c1c', bold: true },
      running: { fontSize: 7.5, color: '#94a3b8' },
    },
  }
}

// The PDF's font (Roboto) has no emoji: a product named "💊 Paracetamol" would print a missing-glyph box. Every text in
// a definition loses its emoji, their joiners and variation selectors before the PDF is made (the preview and the
// printed page keep them).
// An alternation, not one character class, so each piece is matched on its own (no-misleading-character-class).
const UNPRINTABLE = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|[\u{1F3FB}-\u{1F3FF}]|\u{FE0E}|\u{FE0F}|\u{200D}|\u{20E3}/gu
export function printableText(value) {
  if (typeof value !== 'string') return value
  const stripped = value.replace(UNPRINTABLE, '')
  if (stripped === value) return value
  // Only the spaces the removal left behind are tidied: "💊 Paracetamol" → "Paracetamol", "Pharm 🏥 Tama" → "Pharm Tama".
  return stripped.replace(/ {2,}/g, ' ').replace(/^ (?=\S)/, /^\s/.test(value) ? ' ' : '').replace(/(?<=\S) $/, /\s$/.test(value) ? ' ' : '')
}
export function withPrintableText(node) {
  if (Array.isArray(node)) return node.map(withPrintableText)
  if (!node || typeof node !== 'object') return typeof node === 'string' ? printableText(node) : node
  const out = {}
  for (const [k, v] of Object.entries(node)) {
    // Images, QR targets and canvas drawings are not text.
    out[k] = k === 'image' || k === 'qr' || k === 'canvas' ? v : withPrintableText(v)
  }
  return out
}

// pdfmake, loaded on first use with its font; one instance for the session.
let engine = null
export function loadPdfEngine() {
  if (!engine) {
    engine = Promise.all([import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts')]).then(([pm, fonts]) => {
      const pdfMake = pm.default || pm
      pdfMake.addVirtualFileSystem(fonts.default || fonts)
      return pdfMake
    }).catch((e) => { engine = null; throw e })
  }
  return engine
}

// The business logo as a data URL for the PDF, or '' (no logo, another format, unreachable, or slower than 4 seconds:
// the PDF is made without it rather than not at all).
export async function logoDataUrl(url, { fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || typeof fetchImpl !== 'function') return ''
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = setTimeout(() => controller?.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { signal: controller?.signal, mode: 'cors', credentials: 'omit' })
    if (!res.ok) return ''
    const blob = await res.blob()
    if (!/^image\/(png|jpeg)$/.test(blob.type) || blob.size > 2 * 1024 * 1024) return ''
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return 'data:' + blob.type + ';base64,' + btoa(bin)
  } catch (e) {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

// The document as a PDF Blob (application/pdf).
export async function createDocumentPdf(doc, { loadEngine = loadPdfEngine, loadLogo = logoDataUrl, product = '' } = {}) {
  const [pdfMake, logo] = await Promise.all([loadEngine(), loadLogo(doc.brand?.logoUrl)])
  return pdfMake.createPdf(withPrintableText(documentPdfDefinition(doc, { logo, product }))).getBlob()
}
