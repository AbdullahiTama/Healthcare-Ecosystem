// The affiliate agreement: how the terms are read, checked before signing, and turned into a printable document.
// The database decides what is offered, whether a signature is needed and what is stored (carehub_20270417).
import { pdfFileName } from '../../../lib/documents/model'
import { formatNaira, formatRate } from './affiliate'

export const RATE_PLACEHOLDER = '{{commission_rate}}'

// The terms are plain text: blank lines separate paragraphs, and a single short line starting "1. " is a heading.
export function parseTerms(text) {
  return String(text || '').split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean)
    .map((t) => ({ type: /^\d{1,2}\.\s[^\n]{1,100}$/.test(t) && !/[.;:,]$/.test(t) ? 'heading' : 'text', text: t }))
}

// What an administrator's draft looks like to an affiliate on the given rate.
export const previewTerms = (body, rate) => String(body || '').split(RATE_PLACEHOLDER).join(formatRate(rate))

const CYCLES = { weekly: 'Every week', biweekly: 'Every two weeks', monthly: 'Every month', manual: 'On dates set by CareHub' }

// The figures that go with the terms, as [label, value] rows, from the programme settings shown or stored at signing.
export function programmeRows(rate, programme = {}) {
  const months = Number(programme.commission_duration_months)
  return [
    ['Commission rate', formatRate(rate)],
    ['Eligible sales', months ? `CareHub plan payments made in the ${months} months after a referred business registers` : 'Every CareHub plan payment by a referred business'],
    ['Referral window', `${programme.attribution_window_days} days from a visit through your link to registration`],
    ['Payment cycle', CYCLES[programme.payout_schedule] || String(programme.payout_schedule || '')],
    ['Minimum payout', formatNaira(programme.min_payout_amount)],
  ]
}

const oneLine = (v) => String(v || '').replace(/\s+/g, ' ').trim()

// Quick checks before a round trip. The database applies the same rules.
export function validateSignature({ fullName, signatureType, signature }) {
  const errors = {}
  const name = oneLine(fullName)
  if (name.length < 2) errors.fullName = 'Enter your full name.'
  if (signatureType === 'drawn') {
    if (!signature) errors.signature = 'Draw your signature.'
  } else if (!oneLine(signature)) errors.signature = 'Type your full name as your signature.'
  else if (name && oneLine(signature).toLowerCase() !== name.toLowerCase()) errors.signature = 'Type your signature exactly as your full name.'
  return errors
}

// Which message, if any, the dashboard shows about the agreement:
//   must_sign      a version that requires acceptance is unsigned
//   rate_changed   the rate differs from the one last signed
//   terms_updated  newer terms are published that need no signature
export function agreementNotice(data) {
  const agreement = data?.agreement
  if (!agreement) return null
  const last = agreement.signed?.[0]
  if (agreement.must_sign) return last ? 'must_sign_update' : 'must_sign_first'
  if (!last) return null
  if (Number(last.rate_percent) !== Number(data.rate_percent)) return 'rate_changed'
  return last.terms_version < agreement.offer.version ? 'terms_updated' : null
}

// Whether what is offered now is exactly what was last signed.
export const isSigned = (agreement) => agreement.signed?.[0]?.fingerprint === agreement.offer.fingerprint

// Nigerian time wherever the agreement is opened, so every copy shows the same moment.
export const formatSignedAt = (iso) =>
  `${new Intl.DateTimeFormat('en-NG', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(new Date(iso))} (West Africa Time)`

export const agreementReference = (agreement) => `AFA-${String(agreement.id).slice(0, 8).toUpperCase()}`

// The signed agreement as a printable document (lib/documents): the text, rate and figures stored at signing, never today's.
export function agreementDocument(agreement) {
  const reference = agreementReference(agreement)
  const drawn = agreement.signature_type === 'drawn'
  const signedAt = formatSignedAt(agreement.accepted_at)
  return {
    title: agreement.terms_title,
    fileName: pdfFileName('carehub-affiliate-agreement', reference, new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(agreement.accepted_at))),
    brand: { name: 'CareHub', details: 'Affiliate Programme' },
    subject: [['Affiliate', agreement.signer_name], ['Reference', reference]],
    footer: `Signed electronically · Terms version ${agreement.terms_version}`,
    blocks: [
      { type: 'fields', title: 'Agreed commission and programme details', rows: programmeRows(agreement.commission_rate_percent, agreement.programme) },
      ...parseTerms(agreement.terms_text),
      { type: 'heading', text: 'Electronic signature' },
      { type: 'signatures', items: [{ label: 'Signed by the affiliate', image: drawn ? agreement.signature : '', name: drawn ? agreement.signer_name : agreement.signature, date: signedAt }] },
      { type: 'fields', title: 'Record of acceptance', rows: [
        ['Full name', agreement.signer_name],
        ['Email', agreement.signer_email],
        ['Accepted on', signedAt],
        ['Signature', drawn ? 'Drawn on screen' : 'Typed full name'],
        ['Terms version', agreement.terms_version],
        ['Reference', reference],
        // in groups, so it wraps inside the page
        ['Fingerprint (SHA-256)', agreement.fingerprint.match(/.{1,16}/g).join(' ')],
      ] },
    ],
  }
}
