import { answerToRow } from './validation.js'

// The wizard's draft as table rows: what the repository saves, and what the shared completeness rules read.

export const emptyToNull = (v) => (v === '' || v === undefined ? null : v)
export const blankToNull = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : v)

export function reportRowFromDraft(draft) {
  const r = draft.reporter || {}
  const p = draft.patient || {}
  const extra = draft.extra || {}
  const ageRaw = p.age === 0 || p.age === '0' ? 0 : blankToNull(p.age)
  return {
    reporter_name: blankToNull(r.name),
    reporter_qualification: blankToNull(r.qualification),
    reporter_facility_name: blankToNull(r.facilityName),
    reporter_phone: blankToNull(r.phone),
    reporter_email: blankToNull(r.email),
    reporter_consent_followup: r.consentFollowup ?? null,
    reporter_anonymous_confirmed_by_facility: r.anonymousConfirmed === true,
    patient_identifier: blankToNull(p.identifier),
    patient_gender: blankToNull(p.gender),
    patient_age: ageRaw === null ? null : Number(ageRaw),
    patient_dob: emptyToNull(p.dob),
    patient_age_group: blankToNull(p.ageGroup),
    patient_weight_kg: blankToNull(p.weightKg) === null ? null : Number(p.weightKg),
    patient_medical_history: blankToNull(p.medicalHistory),
    comorbidities: blankToNull(extra.conditions),
    case_narrative_summary: blankToNull(extra.notes),
  }
}

export function productRowFromDraft(p) {
  return {
    product_brand_name: p.brandName,
    product_generic_name: blankToNull(p.genericName),
    manufacturer: blankToNull(p.manufacturer),
    batch_lot_number: blankToNull(p.batchLot),
    expiry_date: emptyToNull(p.expiryDate),
    dose: blankToNull(p.dose),
    route: blankToNull(p.route),
    frequency: blankToNull(p.frequency),
    indication: blankToNull(p.indication),
    start_date: emptyToNull(p.startDate),
    stop_date: emptyToNull(p.stopDate),
  }
}

export function reactionRowFromDraft(r) {
  return {
    reaction_description: r.description,
    onset_date: emptyToNull(r.onsetDate),
    duration: blankToNull(r.duration),
    severity: blankToNull(r.severity),
    outcome: blankToNull(r.outcome),
    ...answerToRow(r.seriousness || {}),
  }
}

// The draft as the rows it is saved as, for the shared completeness rules.
export const draftAsRows = (draft) => ({
  report: reportRowFromDraft(draft),
  products: (draft.products || []).map(productRowFromDraft),
  reactions: (draft.reactions || []).map(reactionRowFromDraft),
})
