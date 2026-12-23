import { describe, it, expect } from 'vitest'
import { agreementDocument, agreementNotice, formatSignedAt, isSigned, parseTerms, previewTerms, programmeRows, validateSignature } from './agreement.js'

const programme = { attribution_window_days: 30, commission_duration_months: 12, min_payout_amount: 5000, payout_schedule: 'monthly' }
const signed = {
  id: 'abcdef12-0000-4000-8000-000000000000', terms_version: 1, terms_title: 'CareHub Affiliate Terms', terms_text: 'Welcome!\n\n1. Commission\n\nYou will earn 30% commission.',
  commission_rate_percent: 30, programme, fingerprint: 'f'.repeat(64), signer_name: 'Ada Eze', signer_email: 'ada@x.test', signature_type: 'typed', signature: 'Ada Eze', accepted_at: '2026-12-23T23:30:00Z',
}

describe('affiliate agreement', () => {
  it('reads numbered short lines as headings and everything else as paragraphs', () => {
    expect(parseTerms('Hello.\n\n1. Commission\n\n2. This is a full sentence.\n\nBody')).toEqual([
      { type: 'text', text: 'Hello.' }, { type: 'heading', text: '1. Commission' }, { type: 'text', text: '2. This is a full sentence.' }, { type: 'text', text: 'Body' }])
    expect(parseTerms(null)).toEqual([])
  })

  it('writes the rate into every placeholder of a draft', () => {
    expect(previewTerms('Earn {{commission_rate}}. Yes, {{commission_rate}}.', 25)).toBe('Earn 25%. Yes, 25%.')
  })

  it('states the programme figures, including no time limit', () => {
    expect(Object.fromEntries(programmeRows(30, programme))).toMatchObject({ 'Commission rate': '30%', 'Payment cycle': 'Every month', 'Minimum payout': expect.stringContaining('5,000') })
    expect(programmeRows(30, { ...programme, commission_duration_months: 0 })[1][1]).toMatch(/^Every CareHub plan payment/)
  })

  it('needs a name and a signature, and a typed signature must be that name', () => {
    expect(validateSignature({ fullName: '', signatureType: 'typed', signature: '' })).toEqual({ fullName: expect.any(String), signature: expect.any(String) })
    expect(validateSignature({ fullName: 'Ada Eze', signatureType: 'typed', signature: 'Ada' }).signature).toMatch(/exactly/)
    expect(validateSignature({ fullName: 'Ada Eze', signatureType: 'typed', signature: ' ada  eze ' })).toEqual({})
    expect(validateSignature({ fullName: 'Ada Eze', signatureType: 'drawn', signature: '' }).signature).toMatch(/Draw/)
  })

  it('chooses one notice: signature first, then a changed rate, then updated terms', () => {
    const state = (o = {}, rate = 30) => ({ rate_percent: rate, agreement: { must_sign: false, offer: { version: 1 }, signed: [{ rate_percent: 30, terms_version: 1 }], ...o } })
    expect(agreementNotice({ rate_percent: 30 })).toBeNull() // before the migration
    expect(agreementNotice(state())).toBeNull()
    expect(agreementNotice(state({ must_sign: true, signed: [] }))).toBe('must_sign_first')
    expect(agreementNotice(state({ must_sign: true }, 25))).toBe('must_sign_update')
    expect(agreementNotice(state({}, 25))).toBe('rate_changed')
    expect(agreementNotice(state({ offer: { version: 2 } }))).toBe('terms_updated')
    expect(isSigned({ offer: { fingerprint: 'a' }, signed: [] })).toBe(false)
  })

  it('prints the signed text, rate, name and Nigerian date and time, not the current ones', () => {
    const doc = agreementDocument(signed)
    const text = JSON.stringify(doc)
    expect(doc.fileName).toBe('carehub-affiliate-agreement-afa-abcdef12-2026-12-24.pdf')
    expect(formatSignedAt(signed.accepted_at)).toMatch(/24 December 2026.*West Africa Time/)
    for (const part of ['You will earn 30% commission.', 'Ada Eze', 'ada@x.test', 'AFA-ABCDEF12', 'ffffffffffffffff ffffffffffffffff']) expect(text).toContain(part)
    const drawn = agreementDocument({ ...signed, signature_type: 'drawn', signature: 'data:image/png;base64,AAAA' })
    expect(drawn.blocks.find((b) => b.type === 'signatures').items[0]).toMatchObject({ image: 'data:image/png;base64,AAAA', name: 'Ada Eze' })
  })
})
