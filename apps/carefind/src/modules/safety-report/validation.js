import { seriousnessChoice } from '@care-ecosystem/shared-pharmacovigilance'
import { STEPS, SERIOUSNESS_KEYS } from './constants.js'

// ── Public safety-report validator (CareFind, Phase 2) ─────────────────────
// Client twin of submit_adr_public_report (shared ICSR core + public extras).
// Returns { valid, missing, missingFields }; missing strings mirror the RPC
// where they overlap so server errors map onto the same step anchors.

const EMAIL_RE = /^\S+@\S+\.\S+$/

function blank(value) {
  return value === null || value === undefined || String(value).trim().length === 0
}

// Maps one ternary seriousness answer set onto a reaction row:
// yes -> true, no -> false, not_sure -> false + listed in seriousness_unknown
// (stored distinctly; never silently converted to No).
export function answerToRow(seriousness = {}) {
  const row = { seriousness_unknown: [] }
  for (const key of SERIOUSNESS_KEYS) {
    const column = `seriousness_${key}`
    if (seriousness[key] === 'yes') {
      row[column] = true
    } else {
      row[column] = false
      if (seriousness[key] === 'not_sure') row.seriousness_unknown.push(key)
    }
  }
  return row
}

function hasUsableContact(reporter) {
  if (!blank(reporter.phone)) return true
  return !blank(reporter.email) && EMAIL_RE.test(String(reporter.email).trim())
}

// The answers only the fields of NAFDAC's form need (carehub_20270459). No range is put on an age: the form's is not known.
function checkNafdacAnswers(draft, flag) {
  const today = new Date().toISOString().slice(0, 10)
  const { reporter = {}, patient = {}, products = [], reactions = [], meds = [] } = draft
  const number = (v) => blank(v) || (Number.isFinite(Number(v)) && Number(v) >= 0)
  const badDuration = (x) => !number(x.durationValue) || blank(x.durationValue) !== blank(x.durationUnit)

  if (!blank(reporter.email) && !EMAIL_RE.test(String(reporter.email).trim())) flag(STEPS.REPORTER, 'A valid e-mail address')
  else if (reporter.emailReceipt && blank(reporter.email)) flag(STEPS.REPORTER, 'An e-mail address for the receipt')
  if (!blank(patient.age)) {
    if (!/^\d+$/.test(String(patient.age).trim())) flag(STEPS.PATIENT, 'Age as a whole number')
    if (blank(patient.ageUnit)) flag(STEPS.PATIENT, 'Age unit')
  }
  if (!blank(patient.dob) && patient.dob > today) flag(STEPS.PATIENT, 'A date of birth that is not in the future')
  if (!number(patient.weightKg)) flag(STEPS.PATIENT, 'Weight as a number')
  const medicines = [...products, ...meds]
  if (medicines.some(badDuration)) flag(STEPS.PRODUCTS, 'Medicine duration as a number with its unit')
  if (medicines.some((m) => m.startDate && m.stopDate && m.stopDate < m.startDate)) flag(STEPS.PRODUCTS, 'A medicine stop date that is not before its start')
  if (meds.some((m) => blank(m.brandName))) flag(STEPS.PRODUCTS, 'A name for every medicine')
  if (reactions.some(badDuration)) flag(STEPS.REACTIONS, 'Reaction duration as a number with its unit')
  if (reactions.some((x) => x.onsetDate && x.endDate && x.endDate < x.onsetDate)) flag(STEPS.REACTIONS, 'A reaction end date that is not before its start')
}

export function validatePublicReport(draft = {}, { extended = false } = {}) {
  const missing = []
  const missingFields = []
  const flag = (step, label) => {
    missing.push(label)
    missingFields.push({ step, label })
  }

  const reporter = draft.reporter || {}
  const patient = draft.patient || {}
  const products = Array.isArray(draft.products) ? draft.products : []
  const reactions = Array.isArray(draft.reactions) ? draft.reactions : []

  if (blank(reporter.qualification)) flag(STEPS.REPORTER, 'Reporter qualification')

  const anonymousOk =
    reporter.anonymousConfirmed === true && !blank(reporter.facilityName)
  const named = extended ? !blank(reporter.givenName) || !blank(reporter.familyName) : !blank(reporter.name)
  if (!named && !anonymousOk) flag(STEPS.REPORTER, 'Reporter name')

  if (reporter.consentFollowup !== true && reporter.consentFollowup !== false) {
    flag(STEPS.REPORTER, 'Reporter consent for follow-up')
  }

  if (!hasUsableContact(reporter)) flag(STEPS.REPORTER, 'Reporter phone or email')

  if (blank(patient.identifier)) flag(STEPS.PATIENT, 'Patient identifier')
  if (blank(patient.gender)) flag(STEPS.PATIENT, 'Patient gender')
  if (blank(patient.age) && blank(patient.dob) && (extended || blank(patient.ageGroup))) {
    flag(STEPS.PATIENT, extended ? 'Patient age or date of birth' : 'Patient age or DOB or age group')
  }

  if (products.length === 0) {
    flag(STEPS.PRODUCTS, 'At least one suspect product')
  } else if (!products.some((p) => p && !blank(p.brandName))) {
    flag(STEPS.PRODUCTS, 'Product brand name')
  }

  if (reactions.length === 0) {
    flag(STEPS.REACTIONS, 'At least one adverse reaction')
  } else {
    if (!reactions.some((r) => r && !blank(r.description))) flag(STEPS.REACTIONS, 'Reaction description')
    if (!reactions.some((r) => r && !blank(r.severity))) flag(STEPS.REACTIONS, 'Severity')
    if (!reactions.some((r) => r && !blank(r.outcome))) flag(STEPS.REACTIONS, 'Outcome')
    // Every described reaction: an unanswered one would be stored as "no".
    const described = reactions.filter((r) => r && !blank(r.description))
    const answered = (described.length ? described : reactions).every(
      (r) =>
        r &&
        r.seriousness &&
        SERIOUSNESS_KEYS.every((k) => ['yes', 'no', 'not_sure'].includes(r.seriousness[k]))
    )
    if (!answered) flag(STEPS.REACTIONS, 'Seriousness answers')
    // "Yes" with nothing picked would be saved as six times "no".
    else if (described.some((r) => r.serious === 'yes' && seriousnessChoice(r.seriousness) !== 'yes')) flag(STEPS.REACTIONS, 'What made the reaction serious')
  }
  if (extended) checkNafdacAnswers(draft, flag)

  return { valid: missing.length === 0, missing, missingFields }
}

// The optional contact for a company entered by hand: empty, or an e-mail address (the server checks again,
// carehub_20270422). Only CareHub reviewers read it; the report is never sent to it.
export function contactEmailProblem(email) {
  const v = String(email || '').trim()
  if (!v) return ''
  if (v.length < 6 || v.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Enter the company’s e-mail address, for example safety@company.com'
  return ''
}

// Same normalization the server applies to manual candidate text.
export function normalizeCompanyName(name) {
  if (name === null || name === undefined) return ''
  return String(name).trim().replace(/\s+/g, ' ').toLowerCase()
}

export function buildRouteKey({ reportId, productId, kind, businessId = '', candidateName = '' } = {}) {
  const normCandidate = kind === 'unverified_candidate' ? normalizeCompanyName(candidateName) : ''
  const normBusiness = kind === 'verified' ? String(businessId || '').toLowerCase() : ''
  return [reportId, productId, kind, normBusiness, normCandidate].join(':')
}
