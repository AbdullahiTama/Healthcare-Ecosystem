import { pdfFileName } from './documents/model'

// Business export helpers — spec section 3 Export columns
// Columns: business name, owner name, owner email, category, state, plan, status, date onboarded
// Preferred XLSX, CSV acceptable as first pass. This module does CSV now and exposes
// the row mapper so an XLSX library can reuse it later without changing callers.

export const BUSINESS_EXPORT_COLUMNS = [
  { key: 'business_name', label: 'Business Name' },
  { key: 'owner_name', label: 'Owner Name' },
  { key: 'owner_email', label: 'Owner Email' },
  { key: 'category', label: 'Category' },
  { key: 'state', label: 'State' },
  { key: 'plan', label: 'Plan' },
  { key: 'status', label: 'Status' },
  { key: 'date_onboarded', label: 'Date Onboarded' },
]

export function toBusinessExportRow(b) {
  return {
    business_name: b.name || '',
    owner_name: b.owner_name || b.owner || '',
    owner_email: b.owner_email || b.email || '',
    category: b.category || b.business_type || '',
    state: b.state || '',
    plan: b.plan || 'basic',
    status: b.status || 'pending',
    date_onboarded: (b.created_at || '').slice(0, 10),
  }
}

// One CSV cell. Admin exports carry text typed by businesses and the public (names, addresses, application answers),
// and a spreadsheet runs a cell that starts with = + - @ (or a tab/CR) as a formula. Such text is prefixed with an
// apostrophe so it opens as plain text. Plain numbers ("-30.00") are left alone so figures stay numeric.
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = "'" + s
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'
  return s
}
const escapeCsvValue = csvCell

// CSV from rows and a column list: [{ label, key } | { label, get: (row) => value }].
export function toCsv(columns, rows) {
  const lines = [columns.map(c => csvCell(c.label)).join(',')]
  for (const r of rows || []) {
    lines.push(columns.map(c => csvCell(c.get ? c.get(r) : r?.[c.key])).join(','))
  }
  return lines.join('\n')
}

// A record's fields as a two-column CSV (Field, Value) — the "export this one record" file.
export function recordToCsv(fields) {
  return toCsv([{ label: 'Field', key: 'label' }, { label: 'Value', key: 'value' }], (fields || []).map(([label, value]) => ({ label, value })))
}

// File-name-safe date stamp and slug, shared by every admin export.
export function exportStamp(now = new Date()) {
  return now.toISOString().slice(0, 10)
}
export function fileSlug(s, fallback = 'record') {
  const slug = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return slug || fallback
}

export function toBusinessCsv(rows) {
  const headers = BUSINESS_EXPORT_COLUMNS.map(c => c.label)
  const lines = [headers.map(escapeCsvValue).join(',')]
  for (const r of rows) {
    const mapped = toBusinessExportRow(r)
    lines.push(BUSINESS_EXPORT_COLUMNS.map(c => escapeCsvValue(mapped[c.key])).join(','))
  }
  return lines.join('\n')
}

export function downloadCsv(filename, csv) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Ledger line items with their running balance, in the order given: the one calculation behind the statement CSV,
// the statement document and the screen.
export function withRunningBalance(lineItems) {
  let balance = 0
  return (lineItems || []).map((it) => {
    const amount = Number(it.amount || 0)
    balance += amount
    return { ...it, amount, balance }
  })
}

// Ledger statement CSV: line items with running balance
export function toLedgerCsv(entity, lineItems) {
  const headers = ['Date', 'Description', 'Type', 'Amount', 'Balance']
  const lines = [headers.map(escapeCsvValue).join(',')]
  for (const it of withRunningBalance(lineItems)) {
    lines.push([it.date || '', it.description || '', it.type || '', it.amount.toFixed(2), it.balance.toFixed(2)].map(escapeCsvValue).join(','))
  }
  return lines.join('\n')
}

const n2 = (n) => Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// A business's or agent's ledger statement as a document (lib/documents/model.js): shown in full first, then printed,
// saved as a PDF or shared (Part D, docs/architecture/Document-Handling.md).
export function ledgerStatementDocument(entity, lineItems, { generatedAt = new Date().toISOString() } = {}) {
  const name = entity?.name || entity?.full_name || entity?.email || ''
  const rows = withRunningBalance(lineItems)
  const closing = rows.length ? rows[rows.length - 1].balance : 0
  return {
    title: 'Ledger Statement',
    fileName: pdfFileName('statement', name || 'entity', generatedAt.slice(0, 10)),
    brand: { name: 'CareHub platform', details: '', logoUrl: '' },
    subject: [['Entity', name], ['Type', entity?.type === 'agent' ? 'Agent' : 'Business']],
    generatedAt,
    blocks: [
      { type: 'table', head: ['Date', 'Description', 'Type', 'Amount', 'Balance'], align: ['left', 'left', 'left', 'right', 'right'],
        widths: ['auto', '*', 'auto', 'auto', 'auto'],
        rows: rows.map((it) => [it.date || '', it.description || '', it.type || '', n2(it.amount), n2(it.balance)]) },
      rows.length
        ? { type: 'text', text: `Closing balance: ${n2(closing)}` }
        : { type: 'text', tone: 'muted', text: 'No transactions.' },
    ],
  }
}
