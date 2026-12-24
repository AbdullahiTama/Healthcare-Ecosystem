// Reading a contact file for Bulk SMS: guess the columns, let the person correct them, and show what will happen to each row.
// The database decides again (sms_import_contacts); nothing here can record consent on its own.
import { readTableByHeader } from '../../../lib/spreadsheetImport.js'
import { normalizeNgPhone } from './phone.js'

export const IMPORT_FIELDS = [
  { key: 'name', header: 'Name', required: true, aliases: ['Full name', 'Customer', 'Customer name', 'Client', 'Client name', 'Contact', 'Contact name'] },
  { key: 'phone', header: 'Phone', required: true, aliases: ['Phone number', 'Mobile', 'Mobile number', 'Telephone', 'Tel', 'GSM', 'Number', 'WhatsApp'] },
  { key: 'consent', header: 'Marketing consent', required: false, aliases: ['Consent', 'SMS consent', 'Opt in', 'Agreed to marketing'] },
]
export const MAX_IMPORT_ROWS = 5000

const text = (v) => String(v ?? '').trim()

/** The header row and, for each field, the column it seems to be in (-1: not found). */
export function detectColumns(rawRows) {
  const header = (rawRows || []).find((r) => (r || []).some((c) => text(c)))
  if (!header) throw new Error('The file is empty.')
  const headers = header.map((h, i) => text(h) || `Column ${i + 1}`)
  const key = (s) => text(s).toLowerCase().replace(/[^a-z0-9]/g, '')
  const mapping = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, headers.findIndex((h) => [f.header, ...f.aliases].some((a) => key(a) === key(h)))]))
  return { headers, mapping }
}

/** rows: [{ rowNumber, cells, phone, problem, status: 'ready'|'duplicate'|'invalid' }] and their counts. */
export function readContacts(rawRows, mapping) {
  if (!(mapping.name >= 0) || !(mapping.phone >= 0)) throw new Error('Choose the name and phone columns.')
  if (new Set([mapping.name, mapping.phone, mapping.consent].filter((i) => i >= 0)).size !== [mapping.name, mapping.phone, mapping.consent].filter((i) => i >= 0).length) throw new Error('Choose a different column for each field.')
  // The person's own choice of columns becomes the header the shared reader looks for.
  const first = rawRows.findIndex((r) => (r || []).some((c) => text(c)))
  const picked = rawRows.map((r, n) => IMPORT_FIELDS.map((f) => (n === first ? f.header : mapping[f.key] >= 0 ? r?.[mapping[f.key]] ?? '' : '')))
  const { rows } = readTableByHeader(picked, IMPORT_FIELDS, { maxRows: MAX_IMPORT_ROWS })
  const seen = new Set()
  const out = rows.map(({ rowNumber, cells }) => {
    const phone = normalizeNgPhone(cells.phone)
    let status = 'ready', problem = ''
    if (!cells.name) { status = 'invalid'; problem = 'No name' }
    else if (!cells.phone) { status = 'invalid'; problem = 'No phone number' }
    else if (!phone) { status = 'invalid'; problem = 'Not a Nigerian mobile number' }
    else if (seen.has(phone)) { status = 'duplicate'; problem = 'Same number as an earlier row' }
    if (phone && status === 'ready') seen.add(phone)
    return { rowNumber, cells, phone, status, problem, consent: /^(yes|y|true|1|agreed|granted|opted in)$/i.test(cells.consent || '') }
  })
  const count = (s) => out.filter((r) => r.status === s).length
  return { rows: out, counts: { total: out.length, ready: count('ready'), duplicate: count('duplicate'), invalid: count('invalid'), consent: out.filter((r) => r.status === 'ready' && r.consent).length } }
}

export const toImportPayload = (rows) => rows.map((r) => ({ name: r.cells.name || '', phone: r.cells.phone || '', marketing_consent: r.consent }))
