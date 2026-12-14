// Representative Account Statement and the transaction register: Excel and document builders over rep_statement's
// and the register's results. Pure builders: no figure is recomputed, so the file, the document and the screen always
// agree. The documents (lib/documents/model.js) are shown in full first, then printed, saved as a PDF or shared
// (Part D, docs/architecture/Document-Handling.md).
import { neutraliseFormula, downloadBlob } from '../../business-directory/services/exportService'
import { pdfFileName } from '../../../lib/documents/model'
import { businessDateTime } from '../../../lib/businessDay'
import { summaryRows, detailRows, positionText, registerRows, registerFilterText } from './ledger'

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MONEY_FMT = '#,##0.00'
const text = (v) => neutraliseFormula(String(v ?? ''))

function header(st) {
  const c = st.company || {}
  const r = st.representative || {}
  return {
    company: c.name || '',
    companyLine: [c.address, c.city, c.state].filter(Boolean).join(', '),
    contact: [c.phone, c.email].filter(Boolean).join(' · '),
    rep: `${r.full_name || ''}${r.rep_code ? ` (${r.rep_code})` : ''}`,
    period: `${st.period?.from} to ${st.period?.to}`,
    generated: businessDateTime(st.generated_at) || '',
    position: positionText(st.closing_balance),
  }
}

export async function buildStatementXlsx(st, { view = 'detailed' } = {}) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'CareHub'
  wb.created = new Date()
  const h = header(st)

  const ws = wb.addWorksheet('Summary')
  ws.columns = [{ width: 44 }, { width: 22 }]
  ws.addRow(['Representative Account Statement']).font = { bold: true, size: 14 }
  for (const [k, v] of [['Company', h.company], ['Address', h.companyLine], ['Contact', h.contact], ['Representative', h.rep],
    ['Statement period', h.period], ['Currency', st.currency || 'NGN'], ['Generated', h.generated], ['Position', h.position]]) {
    ws.addRow([k, text(v)])
  }
  ws.addRow([])
  for (const [label, value, kind] of summaryRows(st)) {
    const row = ws.addRow([label, Number(value || 0)])
    row.getCell(2).numFmt = MONEY_FMT
    if (kind === 'balance') row.font = { bold: true }
  }

  if (view === 'detailed') {
    const tx = wb.addWorksheet('Transactions', { views: [{ state: 'frozen', ySplit: 2 }] })
    tx.columns = [
      { key: 'date', width: 12 }, { key: 'entryNo', width: 18 }, { key: 'reference', width: 16 }, { key: 'description', width: 60 },
      { key: 'debit', width: 15, style: { numFmt: MONEY_FMT } }, { key: 'credit', width: 15, style: { numFmt: MONEY_FMT } },
      { key: 'balance', width: 16, style: { numFmt: MONEY_FMT } }, { key: 'recordedBy', width: 22 }, { key: 'approvedBy', width: 22 },
    ]
    tx.addRow(['Date', 'Entry', 'Reference', 'Description', 'Debit (NGN)', 'Credit (NGN)', 'Balance (NGN)', 'Recorded by', 'Approved by']).font = { bold: true }
    const open = tx.addRow(['', '', '', 'Opening balance brought forward', null, null, Number(st.opening_balance || 0)])
    open.font = { italic: true }
    for (const r of detailRows(st)) {
      tx.addRow({ ...r, entryNo: text(r.entryNo), reference: text(r.reference), description: text(r.description),
        debit: r.debit || null, credit: r.credit || null, recordedBy: text(r.recordedBy), approvedBy: text(r.approvedBy) })
    }
    tx.addRow(['', '', '', 'Closing balance carried forward', null, null, Number(st.closing_balance || 0)]).font = { bold: true }
  }

  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: XLSX_MIME })
}

const n2 = (n) => Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const MONEY_COLS = ['left', 'left', 'left', 'left', 'right', 'right', 'right']

// Who recorded and approved an entry, on its own line under the description.
const byLine = (r) => (r.recordedBy ? `\nRecorded by ${r.recordedBy}${r.approvedBy ? ` · approved by ${r.approvedBy}` : ''}` : '')

export function statementDocument(st, { view = 'detailed' } = {}) {
  const h = header(st)
  const rows = detailRows(st)
  return {
    title: 'Representative Account Statement',
    fileName: pdfFileName('rep-statement', st.representative?.rep_code || st.representative?.full_name || 'rep', st.period?.from, st.period?.to),
    brand: { name: h.company, details: [h.companyLine, h.contact].filter(Boolean).join(' · '), logoUrl: '' },
    subject: [['Representative', h.rep], ['Period', h.period], ['Currency', st.currency || 'NGN']],
    generatedAt: st.generated_at,
    blocks: [
      { type: 'text', text: h.position },
      { type: 'table', title: 'Summary', head: [], rows: summaryRows(st).map(([label, value]) => [label, n2(value)]), align: ['left', 'right'] },
      view === 'detailed' ? { type: 'table', title: 'Transactions', head: ['Date', 'Entry', 'Reference', 'Description', 'Debit', 'Credit', 'Balance'],
        align: MONEY_COLS, widths: ['auto', 'auto', 'auto', '*', 'auto', 'auto', 'auto'],
        rows: [
          ['', '', '', 'Opening balance brought forward', '', '', n2(st.opening_balance)],
          ...rows.map((r) => [r.date, r.entryNo, r.reference, `${r.description}${byLine(r)}`, r.debit ? n2(r.debit) : '', r.credit ? n2(r.credit) : '', n2(r.balance)]),
          ['', '', '', 'Closing balance carried forward', '', '', n2(st.closing_balance)],
        ] } : null,
      view === 'detailed' && !rows.length ? { type: 'text', tone: 'muted', text: 'No transactions in this period.' } : null,
    ].filter(Boolean),
  }
}

const fileStem = (st) => `Statement_${String(st.representative?.rep_code || 'REP').replace(/[^A-Za-z0-9-]/g, '')}_${st.period?.from}_${st.period?.to}`

export async function exportStatementXlsx(st, opts) {
  downloadBlob(await buildStatementXlsx(st, opts), `${fileStem(st)}.xlsx`)
}

// The consolidated summary across representatives, as a spreadsheet.
export async function exportSummaryXlsx(summary, companyName) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'CareHub'
  const ws = wb.addWorksheet('Representatives', { views: [{ state: 'frozen', ySplit: 3 }] })
  ws.addRow([`Representative balances · ${text(companyName)} · ${summary.period?.from} to ${summary.period?.to}`]).font = { bold: true, size: 13 }
  ws.addRow([])
  if (summary.territory_name) ws.getCell('A2').value = `Territory: ${text(summary.territory_name)}`
  const cols = [['Representative', 28], ['Code', 10], ['Territory', 18], ['Status', 10], ['Opening', 15], ['Supplies', 15], ['Payments', 15], ['Returns', 15],
    ['Transfers (net)', 15], ['Adjustments (net)', 16], ['Closing', 15], ['Pending', 9]]
  ws.columns = cols.map(([, width], i) => ({ width, style: i >= 4 && i <= 10 ? { numFmt: MONEY_FMT } : {} }))
  ws.addRow(cols.map(([h]) => h)).font = { bold: true }
  for (const r of summary.representatives || []) {
    ws.addRow([text(r.full_name), text(r.rep_code), text(r.territory_name || ''), r.status, r.opening_balance, r.supplies, r.payments, r.returns,
      r.transfers_net, r.adjustments_net, r.closing_balance, r.pending_count])
  }
  const t = summary.totals || {}
  ws.addRow(['Total', '', '', '', t.opening_balance, t.supplies, t.payments, t.returns, t.transfers_net, t.adjustments_net, t.closing_balance, '']).font = { bold: true }
  const buf = await wb.xlsx.writeBuffer()
  downloadBlob(new Blob([buf], { type: XLSX_MIME }), `Representative_Balances_${summary.period?.from}_${summary.period?.to}.xlsx`)
}

// ── Transaction register (company-wide, filtered, with the audit trail) ─────────────────────────────────────────────
const REGISTER_COLS = [['Date', 12], ['Entry', 18], ['Type', 16], ['Status', 16], ['Representative', 24], ['Territory', 16],
  ['Reference', 16], ['Description', 56], ['Debit (NGN)', 15], ['Credit (NGN)', 15], ['Model', 13], ['Audit trail', 50]]

export async function buildRegisterXlsx(register, companyName) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'CareHub'
  wb.created = new Date()
  const ws = wb.addWorksheet('Transactions', { views: [{ state: 'frozen', ySplit: 4 }] })
  ws.addRow([`Representative transactions · ${text(companyName)} · ${register.period?.from} to ${register.period?.to}`]).font = { bold: true, size: 13 }
  ws.addRow([`Filters: ${text(registerFilterText(register))} · Generated ${text(businessDateTime(register.generated_at) || '')}`])
  ws.addRow([])
  ws.columns = REGISTER_COLS.map(([, width], i) => ({ width, style: i === 8 || i === 9 ? { numFmt: MONEY_FMT } : {} }))
  ws.addRow(REGISTER_COLS.map(([h]) => h)).font = { bold: true }
  for (const r of registerRows(register)) {
    ws.addRow([r.date, text(r.entryNo), r.type, r.status, text(r.representative), text(r.territory), text(r.reference), text(r.description),
      r.debit || null, r.credit || null, r.model, text(r.audit)])
  }
  const t = register.totals || {}
  ws.addRow(['Total (posted)', '', '', '', '', '', '', `${t.posted || 0} posted · ${t.pending || 0} awaiting approval · ${t.rejected || 0} rejected`,
    Number(t.debits || 0), Number(t.credits || 0), '', '']).font = { bold: true }
  if (register.has_more) ws.addRow(['Only the first rows are included. Narrow the filters to export the rest.']).font = { italic: true }
  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: XLSX_MIME })
}

// The register is wide (representative, territory and the audit trail of every entry), so it is laid out landscape.
// Entries awaiting approval and rejected ones are listed with their status but not counted in the totals.
export function registerDocument(register, companyName) {
  const rows = registerRows(register)
  const t = register.totals || {}
  return {
    title: 'Representative transactions',
    fileName: pdfFileName('representative-transactions', register.period?.from, register.period?.to),
    orientation: 'landscape',
    brand: { name: companyName || '', details: '', logoUrl: '' },
    subject: [['Period', `${register.period?.from} to ${register.period?.to}`], ['Currency', register.currency || 'NGN'], ['Filters', registerFilterText(register)]],
    generatedAt: register.generated_at,
    blocks: [
      { type: 'table', title: 'Transactions', head: ['Date', 'Entry', 'Representative', 'Description', 'Debit', 'Credit'],
        align: ['left', 'left', 'left', 'left', 'right', 'right'], widths: ['auto', 'auto', 'auto', '*', 'auto', 'auto'],
        rows: [
          ...rows.map((r) => [r.date, `${r.entryNo}\n${r.type} · ${r.status}`, r.territory ? `${r.representative}\n${r.territory}` : r.representative,
            `${r.description}${r.reference ? ` · Ref ${r.reference}` : ''}${r.audit ? `\n${r.audit}` : ''}`, r.debit ? n2(r.debit) : '', r.credit ? n2(r.credit) : '']),
          ['', '', '', `Total of ${t.posted || 0} posted entries (${t.pending || 0} awaiting approval and ${t.rejected || 0} rejected are listed but not counted)`,
            n2(t.debits), n2(t.credits)],
        ] },
      rows.length ? null : { type: 'text', tone: 'muted', text: 'No transactions match these filters.' },
      register.has_more ? { type: 'text', tone: 'warning', text: 'Only the first rows are included. Narrow the filters to print the rest.' } : null,
    ].filter(Boolean),
  }
}

export async function exportRegisterXlsx(register, companyName) {
  downloadBlob(await buildRegisterXlsx(register, companyName), `Representative_Transactions_${register.period?.from}_${register.period?.to}.xlsx`)
}

