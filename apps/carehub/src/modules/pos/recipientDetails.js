// Recipient details: who physically collected a sale's products, when that is not the account holder (Ibrahim's
// account, collected by Tama). Optional; entered at the till (RecipientDetailsModal.jsx) and recorded with the sale
// (carehub_20270408): the name and note on the sale (sales.recipient_name / recipient_note), the drawn signature in
// sale_recipient_signatures (sent with the sale; the database moves it there and sets sales.recipient_signed, so lists
// of sales never carry the image). Drawn on the sale's receipt and on the credit transaction record. The customer (client_name / client_id) is never changed by it: the account and its credit
// stay the account holder's. Pure: no React, no network.
// Docs: docs/architecture/POS-Cart-Layout-and-Recipient-Details.md.

// The same limits as the database's CHECK constraints (carehub_20270408_sale_recipient_details.sql).
export const RECIPIENT_NAME_MAX = 120
export const RECIPIENT_NOTE_MAX = 500
// A drawn signature is a PNG of the pad (a few kilobytes to a few tens); anything larger is not one.
export const RECIPIENT_SIGNATURE_MAX = 300000

const SIGNATURE_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/

export const isSignatureDataUrl = (v) => typeof v === 'string' && v.length <= RECIPIENT_SIGNATURE_MAX && SIGNATURE_RE.test(v)

const text = (v) => (typeof v === 'string' ? v : '')
// Spaces at either end dropped and runs of blank lines kept to one, so the receipt prints what was meant.
const tidy = (v) => text(v).replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()

export function blankRecipient() {
  return { name: '', note: '', signature: '' }
}

// Whatever was saved (the till's draft, a form), as { name, note, signature }: text fields as typed, a signature only
// when it is a PNG data URL within the limit.
export function normalizeRecipient(value) {
  if (!value || typeof value !== 'object') return blankRecipient()
  return {
    name: text(value.name).slice(0, RECIPIENT_NAME_MAX),
    note: text(value.note).slice(0, RECIPIENT_NOTE_MAX),
    signature: isSignatureDataUrl(value.signature) ? value.signature : '',
  }
}

// The details as they are saved from the dialog: spaces at either end gone, so what the till shows is what is recorded.
export function tidyRecipient(value) {
  const r = normalizeRecipient(value)
  return { name: tidy(r.name), note: tidy(r.note), signature: r.signature }
}

// Something was entered (a name, a note or a signature). Blank spaces alone are nothing.
export function hasRecipient(r) {
  if (!r) return false
  return !!(tidy(r.name) || tidy(r.note) || isSignatureDataUrl(r.signature))
}

// What is wrong with the details before they are saved, as sentences ([] when they can be saved). Every field is
// optional; these are the limits the database also enforces.
export function recipientProblems(r) {
  const problems = []
  if (tidy(r?.name).length > RECIPIENT_NAME_MAX) problems.push(`The name is at most ${RECIPIENT_NAME_MAX} characters.`)
  if (tidy(r?.note).length > RECIPIENT_NOTE_MAX) problems.push(`The note is at most ${RECIPIENT_NOTE_MAX} characters.`)
  if (r?.signature && !isSignatureDataUrl(r.signature)) problems.push('The signature could not be read. Clear it and sign again.')
  return problems
}

// The sale's columns for these details. Only filled fields are sent, so a sale without recipient details is posted
// exactly as before (and still records while the database update is not applied).
export function recipientColumns(r) {
  if (!hasRecipient(r)) return {}
  const out = {}
  const name = tidy(r.name)
  const note = tidy(r.note)
  if (name) out.recipient_name = name.slice(0, RECIPIENT_NAME_MAX)
  if (note) out.recipient_note = note.slice(0, RECIPIENT_NOTE_MAX)
  if (isSignatureDataUrl(r.signature)) out.recipient_signature = r.signature
  return out
}

// A sale row without the recipient columns, or null when it has none (only used by the offline queue's replay, below).
const RECIPIENT_COLUMNS = ['recipient_name', 'recipient_note', 'recipient_signature']
export function withoutRecipientColumns(row) {
  if (!row || !RECIPIENT_COLUMNS.some((c) => c in row)) return null
  const rest = { ...row }
  for (const c of RECIPIENT_COLUMNS) delete rest[c]
  return rest
}

// The sale has a recipient signature on record (sale_recipient_signatures); read it with
// saleRepository.getRecipientSignature only for such a sale.
export const saleHasSignature = (sale) => sale?.recipient_signed === true

// A stored sale's recipient details as { name, note, signature, signed }, or null when it has none (every sale recorded
// before the feature, and every sale where none were entered: nothing is assumed for them). `signature` is the image
// when it has been read; `signed` says one is on record even before (or without) reading it.
export function recipientFromSale(sale, signature = '') {
  if (!sale) return null
  const image = isSignatureDataUrl(signature) ? signature : ''
  const r = { name: tidy(sale.recipient_name), note: tidy(sale.recipient_note), signature: image, signed: !!image || saleHasSignature(sale) }
  return r.name || r.note || r.signed ? r : null
}

// The details the till holds (or a stored sale's, from recipientFromSale), tidied for a receipt, or null.
export function recipientForReceipt(r) {
  if (!r || !(hasRecipient(r) || r.signed === true)) return null
  const signature = isSignatureDataUrl(r.signature) ? r.signature : ''
  return { name: tidy(r.name), note: tidy(r.note), signature, signed: !!signature || r.signed === true }
}

// The same details with the signature image read from the database.
export function withSignature(r, signature) {
  if (!r || !isSignatureDataUrl(signature)) return r
  return { ...r, signature, signed: true }
}

// One line for the Current Sale panel or a list of sales: "Received by Tama · note · signed".
export function recipientSummary(r) {
  if (!hasRecipient(r) && r?.signed !== true) return ''
  const name = tidy(r.name)
  const parts = [name ? 'Received by ' + name : 'Recipient details added']
  if (tidy(r.note)) parts.push('note')
  if (isSignatureDataUrl(r.signature) || r.signed === true) parts.push('signed')
  return parts.join(' · ')
}

// The rows a document or a receipt shows, empty fields left out. A signature on record whose image could not be read
// says so, instead of looking unsigned.
export function recipientRows(r) {
  if (!r) return []
  const rows = [['Received by', tidy(r.name)], ['Note', tidy(r.note)]].filter(([, v]) => v)
  if (r.signed === true && !isSignatureDataUrl(r.signature)) rows.push(['Signature', 'On record'])
  return rows
}

// The database update that adds these columns is not applied yet: PostgREST names the unknown column
// ("Could not find the 'recipient_name' column of 'sales' in the schema cache", PGRST204), or Postgres does.
export function isMissingRecipientColumns(e) {
  const m = String(e?.message || e || '')
  return /recipient_(name|note|signature|signed)/.test(m) && /(could not find|does not exist|schema cache)/i.test(m)
}

export const RECIPIENT_NOT_READY = 'Recipient details cannot be saved yet: the database update that stores them has not been applied. '
  + 'Remove the recipient details to complete this sale now. Nothing was recorded.'
