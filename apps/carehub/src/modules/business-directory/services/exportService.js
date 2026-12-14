// ── BusinessExportService ─────────────────────────────────────────────────────
// CSV, Excel and JSON files, and the directory list document (lib/documents/model.js), for directory rows and
// discovery results. The document is shown in full first, then printed, saved as a PDF or shared (Part D,
// docs/architecture/Document-Handling.md).

import { brandHeader, pdfFileName } from '../../../lib/documents/model'
import { formatDistance } from './distance'

export const EXPORT_COLUMNS = [
  { key: 'name', header: 'Business Name' },
  { key: 'category', header: 'Category' },
  { key: 'subcategory', header: 'Subcategory' },
  { key: 'address', header: 'Address' },
  { key: 'state', header: 'State' },
  { key: 'lga', header: 'LGA' },
  { key: 'city', header: 'City/Town' },
  { key: 'phone', header: 'Phone' },
  { key: 'email', header: 'Email' },
  { key: 'website', header: 'Website' },
  { key: 'distance', header: 'Distance (km)' },
  { key: 'latitude', header: 'Latitude' },
  { key: 'longitude', header: 'Longitude' },
  { key: 'verification', header: 'Verification' },
  { key: 'source', header: 'Data Source' },
]

/** Flatten a directory row (+ optional distance) into export cells. */
export function toExportRow(r, categoryName, subcategoryName) {
  return {
    name: r.name,
    category: categoryName || '',
    subcategory: subcategoryName || '',
    address: r.address || '',
    state: r.state || '',
    lga: r.lga || '',
    city: r.city || '',
    phone: r.phone || '',
    email: r.email || '',
    website: r.website || '',
    distance: r.distance_km == null ? '' : Number(r.distance_km.toFixed(2)),
    latitude: r.latitude ?? '',
    longitude: r.longitude ?? '',
    verification: r.verification_status || '',
    source: r.origin === 'platform' ? 'Platform registry' : r.data_source === 'demo' ? 'DEMO DATA' : (r.data_source || ''),
  }
}

// Spreadsheet formula injection: a text cell beginning with = @ TAB or CR is
// executed by Excel; + and - too unless the value is a plain number/phone.
export function neutraliseFormula(v) {
  if (typeof v !== 'string' || v === '') return v
  if (/^[=@\t\r]/.test(v)) return "'" + v
  if (/^[+-]/.test(v) && !/^[+-]?[\d\s().-]+$/.test(v)) return "'" + v
  return v
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(neutraliseFormula(typeof v === 'number' ? v : String(v)))
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

export function buildCsv(rows, columns = EXPORT_COLUMNS) {
  const head = columns.map((c) => csvCell(c.header)).join(',')
  const body = rows.map((r) => columns.map((c) => csvCell(r[c.key])).join(','))
  return '﻿' + [head, ...body].join('\r\n') + '\r\n'
}

export function buildJson(rows) {
  return JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, businesses: rows }, null, 2)
}

// `sheetName` lets other modules (Purchases) reuse it; `c.width` / `c.numFmt` are optional per column.
export async function buildXlsx(rows, columns = EXPORT_COLUMNS, { sheetName = 'Businesses' } = {}) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'CareHub'
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width || Math.max(14, c.header.length + 4), style: c.numFmt ? { numFmt: c.numFmt } : {} }))
  ws.getRow(1).font = { bold: true }
  rows.forEach((r) => {
    const o = {}
    columns.forEach((c) => { o[c.key] = typeof r[c.key] === 'string' ? neutraliseFormula(r[c.key]) : r[c.key] })
    ws.addRow(o)
  })
  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

// The list as a document: the columns a reader needs on paper (coordinates and data source stay in the files),
// laid out landscape so the address and contact columns keep their width.
const LIST_COLUMNS = [['name', 'Business'], ['category', 'Category'], ['address', 'Address'], ['phone', 'Phone'], ['email', 'Email'],
  ['website', 'Website'], ['distance', 'Distance'], ['verification', 'Status']]

export function directoryListDocument(rows, { title = 'Business Directory', brand = null, baseName = 'business-directory', generatedAt = new Date().toISOString() } = {}) {
  const cell = (r, k) => (k === 'distance' ? (r.distance === '' || r.distance == null ? '' : formatDistance(Number(r.distance))) : r[k])
  return {
    title,
    fileName: pdfFileName(baseName, generatedAt.slice(0, 10)),
    orientation: 'landscape',
    brand: brandHeader(brand),
    subject: [['Records', rows.length.toLocaleString()]],
    generatedAt,
    blocks: [
      { type: 'table', head: LIST_COLUMNS.map(([, h]) => h), rows: rows.map((r) => LIST_COLUMNS.map(([k]) => cell(r, k))),
        align: LIST_COLUMNS.map(([k]) => (k === 'distance' ? 'right' : 'left')), widths: LIST_COLUMNS.map(([k]) => (k === 'name' || k === 'address' ? '*' : 'auto')) },
      rows.length ? null : { type: 'text', tone: 'muted', text: 'No records match these filters.' },
    ].filter(Boolean),
  }
}

/** Trigger a browser download for a string or Blob. */
export function downloadBlob(content, fileName, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Files only: the PDF is made from directoryListDocument in the document preview.
export async function exportRows(format, rows, { baseName = 'businesses', columns = EXPORT_COLUMNS } = {}) {
  const stamp = new Date().toISOString().slice(0, 10)
  if (format === 'csv') downloadBlob(buildCsv(rows, columns), `${baseName}-${stamp}.csv`, 'text/csv;charset=utf-8')
  else if (format === 'json') downloadBlob(buildJson(rows), `${baseName}-${stamp}.json`, 'application/json')
  else if (format === 'xlsx') downloadBlob(await buildXlsx(rows, columns), `${baseName}-${stamp}.xlsx`)
  else throw new Error('Unknown export format: ' + format)
}
