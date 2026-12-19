// Recipient details as data (recipientDetails.js): what the till keeps, what is sent with a sale, what a stored sale
// says, and the rows receipts and records show. Nothing is assumed for a sale without them.
import { describe, it, expect } from 'vitest'
import {
  blankRecipient, normalizeRecipient, tidyRecipient, hasRecipient, recipientProblems, recipientColumns, recipientFromSale,
  recipientForReceipt, withSignature, recipientSummary, recipientRows, saleHasSignature, isSignatureDataUrl,
  isMissingRecipientColumns, withoutRecipientColumns, RECIPIENT_NAME_MAX, RECIPIENT_NOTE_MAX, RECIPIENT_SIGNATURE_MAX,
} from './recipientDetails'

const SIG = 'data:image/png;base64,iVBORw0KGgo='

describe('a signature', () => {
  it('is only ever a PNG data URL within the limit', () => {
    expect(isSignatureDataUrl(SIG)).toBe(true)
    for (const bad of ['', null, 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,<script>', 'javascript:alert(1)', 'https://x/y.png',
      'data:image/png;base64,' + 'A'.repeat(RECIPIENT_SIGNATURE_MAX)]) expect(isSignatureDataUrl(bad)).toBe(false)
  })
})

describe('the till draft', () => {
  it('starts blank and keeps text as typed, within the limits, dropping anything that is not a signature', () => {
    expect(blankRecipient()).toEqual({ name: '', note: '', signature: '' })
    expect(normalizeRecipient(null)).toEqual(blankRecipient())
    expect(normalizeRecipient({ name: 'x'.repeat(200), note: 5, signature: 'https://evil' })).toEqual({ name: 'x'.repeat(RECIPIENT_NAME_MAX), note: '', signature: '' })
    expect(tidyRecipient({ name: '  Tama ', note: ' a\r\n\r\n\r\n\r\nb  ', signature: SIG })).toEqual({ name: 'Tama', note: 'a\n\nb', signature: SIG })
  })

  it('has recipient details only when something was entered', () => {
    expect(hasRecipient(blankRecipient())).toBe(false)
    expect(hasRecipient({ name: '   ', note: '\n', signature: 'nope' })).toBe(false)
    expect(hasRecipient({ name: 'Tama' })).toBe(true)
    expect(hasRecipient({ note: 'At the gate' })).toBe(true)
    expect(hasRecipient({ signature: SIG })).toBe(true)
  })

  it('says what stops them being saved', () => {
    expect(recipientProblems(blankRecipient())).toEqual([])
    expect(recipientProblems({ name: 'x'.repeat(RECIPIENT_NAME_MAX + 1), note: 'y'.repeat(RECIPIENT_NOTE_MAX + 1), signature: 'bad' })).toHaveLength(3)
  })
})

describe('sending them with a sale', () => {
  it('sends only the fields entered, tidied, and nothing at all without them', () => {
    expect(recipientColumns(blankRecipient())).toEqual({})
    expect(recipientColumns({ name: ' Tama ', note: '', signature: '' })).toEqual({ recipient_name: 'Tama' })
    expect(recipientColumns({ name: 'Tama', note: 'Gate pass 12', signature: SIG })).toEqual({ recipient_name: 'Tama', recipient_note: 'Gate pass 12', recipient_signature: SIG })
  })
})

describe('a stored sale', () => {
  it('has none for an older sale or one recorded without them', () => {
    expect(recipientFromSale(null)).toBeNull()
    expect(recipientFromSale({ id: 's1', client_name: 'Ibrahim' })).toBeNull()
    expect(recipientFromSale({ recipient_name: null, recipient_note: null, recipient_signed: false })).toBeNull()
  })

  it('reads the name and note, and knows a signature is on record before it is read', () => {
    const sale = { recipient_name: 'Tama', recipient_note: null, recipient_signed: true }
    expect(saleHasSignature(sale)).toBe(true)
    expect(recipientFromSale(sale)).toEqual({ name: 'Tama', note: '', signature: '', signed: true })
    expect(withSignature(recipientFromSale(sale), SIG)).toEqual({ name: 'Tama', note: '', signature: SIG, signed: true })
    expect(withSignature(recipientFromSale(sale), 'not-an-image')).toEqual({ name: 'Tama', note: '', signature: '', signed: true })
    expect(recipientFromSale({ recipient_signed: true })).toEqual({ name: '', note: '', signature: '', signed: true })
  })

  it('is described in one line and as rows, empty fields left out', () => {
    expect(recipientSummary({ name: 'Tama', note: 'x', signature: SIG })).toBe('Received by Tama · note · signed')
    expect(recipientSummary({ name: '', note: '', signature: '', signed: true })).toBe('Recipient details added · signed')
    expect(recipientSummary(null)).toBe('')
    expect(recipientRows({ name: 'Tama', note: '' })).toEqual([['Received by', 'Tama']])
    expect(recipientRows({ name: 'Tama', note: 'Gate', signature: '', signed: true })).toEqual([['Received by', 'Tama'], ['Note', 'Gate'], ['Signature', 'On record']])
    expect(recipientRows({ name: 'Tama', signature: SIG, signed: true })).toEqual([['Received by', 'Tama']])
  })

  it('is tidied for a receipt, or null', () => {
    expect(recipientForReceipt(blankRecipient())).toBeNull()
    expect(recipientForReceipt({ name: ' Tama ', note: '', signature: 'x' })).toEqual({ name: 'Tama', note: '', signature: '', signed: false })
    expect(recipientForReceipt({ name: '', note: '', signature: '', signed: true })).toEqual({ name: '', note: '', signature: '', signed: true })
  })
})

describe('when the database update is not applied', () => {
  it('a queued sale can be sent without its recipient columns, and one without them is left alone', () => {
    expect(withoutRecipientColumns({ id: 's1', total: 5, recipient_name: 'Tama', recipient_signature: SIG })).toEqual({ id: 's1', total: 5 })
    expect(withoutRecipientColumns({ id: 's1', total: 5 })).toBeNull()
    expect(withoutRecipientColumns(null)).toBeNull()
  })

  it('recognises the missing columns, and nothing else', () => {
    expect(isMissingRecipientColumns(new Error("Supabase error (400): Could not find the 'recipient_name' column of 'sales' in the schema cache"))).toBe(true)
    expect(isMissingRecipientColumns(new Error('column "recipient_note" of relation "sales" does not exist'))).toBe(true)
    expect(isMissingRecipientColumns(new Error('Supabase error (400): price override not allowed'))).toBe(false)
    expect(isMissingRecipientColumns(null)).toBe(false)
  })
})
