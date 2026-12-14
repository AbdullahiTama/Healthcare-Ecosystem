// Client Account Statement: Excel and document builders over clientStatement()'s result. Pure builders: no figure is
// recomputed, so the file, the printout and the screen agree. The statement document (lib/documents/model.js) is shown
// in full first, then printed, saved as a PDF or shared (Part D, docs/architecture/Document-Handling.md).
//   view 'summary'   opening balance, purchases, payments, returns, refunds, adjustments, closing balance
//   view 'detailed'  the summary, then every entry with reference, debit, credit and running balance
import { neutraliseFormula, downloadBlob } from '../business-directory/services/exportService'
import { brandHeader, pdfFileName } from '../../lib/documents/model'
import { businessDateTime } from '../../lib/businessDay'
import { summaryLines, balanceStatus } from './clientLedger'

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MONEY_FMT = '#,##0.00'
const text = (v) => neutraliseFormula(String(v ?? ''))
const n2 = (n) => Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** "Client owes us ₦3,000.00" / "We owe client ₦500.00" / "Settled". */
export function positionLine(balance) {
  const s = balanceStatus(balance)
  return s.status === 'clear' ? 'Settled' : `${s.label} ₦${n2(s.amount)}`
}
export const periodText = (st) => (st.from || st.to) ? `${st.from || 'Start'} to ${st.to || 'today'}` : 'All dates'

function header(st, { business = {}, client = {}, generatedAt = new Date().toISOString() }) {
  return {
    business: business.name || '',
    businessLine: [business.address, business.city, business.state].filter(Boolean).join(', '),
    contact: [business.phone, business.email].filter(Boolean).join(' · '),
    client: client.full_name || '',
    clientLine: [client.phone, client.address].filter(Boolean).join(' · '),
    period: periodText(st),
    generated: businessDateTime(generatedAt) || '',
    position: positionLine(st.closing),
  }
}

export async function buildClientStatementXlsx(st, { view = 'detailed', ...who } = {}) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'CareHub'
  wb.created = new Date()
  const h = header(st, who)
  const ws = wb.addWorksheet('Summary')
  ws.columns = [{ width: 40 }, { width: 22 }]
  ws.addRow([view === 'summary' ? 'Summary Account Statement' : 'Detailed Account Statement']).font = { bold: true, size: 14 }
  for (const [k, v] of [['Business', h.business], ['Address', h.businessLine], ['Contact', h.contact], ['Client', h.client], ['Client details', h.clientLine],
    ['Statement period', h.period], ['Currency', 'NGN'], ['Generated', h.generated], ['Position', h.position]]) ws.addRow([k, text(v)])
  ws.addRow([])
  for (const [label, value, kind] of summaryLines(st)) {
    const row = ws.addRow([label, Number(value || 0)])
    row.getCell(2).numFmt = MONEY_FMT
    if (kind === 'balance') row.font = { bold: true }
  }
  ws.addRow([])
  ws.addRow(['Balances: positive = owed by the client; negative = owed to the client.']).font = { italic: true, color: { argb: 'FF64748B' } }

  if (view === 'detailed') {
    const tx = wb.addWorksheet('Transactions', { views: [{ state: 'frozen', ySplit: 1 }] })
    tx.columns = [
      { key: 'date', width: 12 }, { key: 'ref', width: 16 }, { key: 'description', width: 52 },
      { key: 'debit', width: 15, style: { numFmt: MONEY_FMT } }, { key: 'credit', width: 15, style: { numFmt: MONEY_FMT } }, { key: 'balance', width: 16, style: { numFmt: MONEY_FMT } },
    ]
    tx.addRow(['Date', 'Reference', 'Description', 'Debit (NGN)', 'Credit (NGN)', 'Balance (NGN)']).font = { bold: true }
    tx.addRow(['', '', 'Opening balance brought forward', null, null, Number(st.opening || 0)]).font = { italic: true }
    for (const e of st.entries) {
      tx.addRow({ date: e.date, ref: text(e.ref), description: text(e.description), debit: e.debit || null, credit: e.credit || null, balance: Number(e.balance || 0) })
    }
    tx.addRow(['', '', 'Closing balance carried forward', null, null, Number(st.closing || 0)]).font = { bold: true }
  }
  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: XLSX_MIME })
}

// The statement as a document: the business's header, the client and period, the position, the summary and (detailed
// view) every entry between the opening and closing balances.
export function clientStatementDocument(st, { view = 'detailed', business = {}, client = {}, generatedAt = new Date().toISOString() } = {}) {
  const h = header(st, { business, client, generatedAt })
  const money = ['left', 'right']
  return {
    title: view === 'summary' ? 'Summary Account Statement' : 'Detailed Account Statement',
    fileName: pdfFileName(view === 'summary' ? 'summary-statement' : 'detailed-statement', h.client || 'client', st.from || 'start', st.to || 'today'),
    brand: { ...brandHeader(business), details: [h.businessLine, h.contact].filter(Boolean).join(' · ') },
    subject: [['Client', h.client], ['Period', h.period], ['Currency', 'NGN']],
    intro: h.clientLine,
    generatedAt,
    blocks: [
      { type: 'text', text: h.position },
      { type: 'table', title: 'Summary', head: [], rows: summaryLines(st).map(([label, value]) => [label, n2(value)]), align: money },
      { type: 'text', tone: 'muted', text: 'Balances: positive = owed by the client; negative = owed to the client.' },
      view === 'detailed' ? { type: 'table', title: 'Transactions', head: ['Date', 'Reference', 'Description', 'Debit', 'Credit', 'Balance'],
        align: ['left', 'left', 'left', 'right', 'right', 'right'], widths: ['auto', 'auto', '*', 'auto', 'auto', 'auto'],
        rows: [
          ['', '', 'Opening balance brought forward', '', '', n2(st.opening)],
          ...st.entries.map((e) => [e.date, e.ref, e.description, e.debit ? n2(e.debit) : '', e.credit ? n2(e.credit) : '', n2(e.balance)]),
          ['', '', 'Closing balance carried forward', '', '', n2(st.closing)],
        ] } : null,
      view === 'detailed' && !st.entries.length ? { type: 'text', tone: 'muted', text: 'No transactions in this period.' } : null,
    ].filter(Boolean),
  }
}

const stem = (st, client, view) => `${view === 'summary' ? 'Summary' : 'Detailed'}_Statement_${String(client?.full_name || 'Client').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}_${(st.from || 'start')}_${(st.to || 'today')}`

export async function exportClientStatementXlsx(st, opts) {
  downloadBlob(await buildClientStatementXlsx(st, opts), `${stem(st, opts.client, opts.view)}.xlsx`)
}
