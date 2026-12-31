import { answerToRow } from './validation.js'

// The wizard's draft as table rows: what the repository saves, and what the shared completeness rules read.

export const emptyToNull = (v) => (v === '' || v === undefined ? null : v)
export const blankToNull = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : v)

export const reporterName = (r) => [r.givenName, r.familyName].map(blankToNull).filter(Boolean).join(' ') || blankToNull(r.name)
const durationColumns = (x) => {
  const v = blankToNull(x.durationValue)
  return { duration_value: v === null ? null : Number(v), duration_unit: blankToNull(x.durationUnit) }
}

export function reportRowFromDraft(draft) {
  const r = draft.reporter || {}
  const p = draft.patient || {}
  const extra = draft.extra || {}
  const ageRaw = p.age === 0 || p.age === '0' ? 0 : blankToNull(p.age)
  return {
    // The whole name follows its two parts. One saved before there were two stays as it was written.
    reporter_name: reporterName(r),
    reporter_given_name: blankToNull(r.givenName),
    reporter_family_name: blankToNull(r.familyName),
    reporter_email_receipt: r.emailReceipt === true,
    reporter_qualification: blankToNull(r.qualification),
    reporter_facility_name: blankToNull(r.facilityName),
    reporter_phone: blankToNull(r.phone),
    reporter_email: blankToNull(r.email),
    reporter_consent_followup: r.consentFollowup ?? null,
    reporter_anonymous_confirmed_by_facility: r.anonymousConfirmed === true,
    patient_identifier: blankToNull(p.identifier),
    patient_gender: blankToNull(p.gender),
    patient_age: ageRaw === null ? null : Number(ageRaw),
    patient_age_unit: ageRaw === null ? null : blankToNull(p.ageUnit),
    patient_pregnant: p.gender === 'male' ? null : p.pregnant ?? null,
    patient_lactating: p.gender === 'male' ? null : p.lactating ?? null,
    reaction_country: blankToNull(p.country),
    patient_dob: emptyToNull(p.dob),
    patient_age_group: blankToNull(p.ageGroup),
    patient_weight_kg: blankToNull(p.weightKg) === null ? null : Number(p.weightKg),
    patient_medical_history: blankToNull(p.medicalHistory),
    comorbidities: blankToNull(extra.conditions),
    case_narrative_summary: blankToNull(extra.narrative),
    additional_comments: blankToNull(extra.notes),
  }
}

// What a suspected medicine and another one have in common.
const medicineColumns = (p) => ({
    product_generic_name: blankToNull(p.genericName),
    manufacturer: blankToNull(p.manufacturer),
    batch_lot_number: blankToNull(p.batchLot),
    expiry_date: emptyToNull(p.expiryDate),
    dose: blankToNull(p.dose),
    route: blankToNull(p.route),
    frequency: blankToNull(p.frequency),
    indication: blankToNull(p.indication),
    start_date: emptyToNull(p.startDate),
    ...durationColumns(p),
    action_taken: blankToNull(p.actionTaken),
})
export const productRowFromDraft = (p) => ({ product_brand_name: p.brandName, ...medicineColumns(p), stop_date: emptyToNull(p.stopDate) })
export const medRowFromDraft = (m) => ({ name: m.brandName, ...medicineColumns(m), end_date: emptyToNull(m.stopDate) })

export function reactionRowFromDraft(r) {
  return {
    reaction_description: r.description,
    onset_date: emptyToNull(r.onsetDate),
    end_date: emptyToNull(r.endDate),
    seriousness_other_detail: r.seriousness?.other_medically_important === 'yes' ? blankToNull(r.otherDetail) : null,
    duration: blankToNull(r.duration),
    ...durationColumns(r),
    severity: blankToNull(r.severity),
    outcome: blankToNull(r.outcome),
    ...answerToRow(r.seriousness || {}),
  }
}

// Columns that carehub_20270459 adds. Until it is applied they are left out of every write, and the notes are the narrative.
const NEW_COLUMNS = {
  report: ['reporter_given_name', 'reporter_family_name', 'reporter_email_receipt', 'patient_age_unit', 'patient_pregnant', 'patient_lactating', 'reaction_country', 'additional_comments'],
  reaction: ['end_date', 'seriousness_other_detail', 'duration_value', 'duration_unit'],
  product: ['duration_value', 'duration_unit', 'action_taken'],
  med: ['product_generic_name', 'manufacturer', 'batch_lot_number', 'expiry_date', 'frequency', 'route', 'indication', 'duration_value', 'duration_unit', 'action_taken'],
}
export function withoutNewColumns(kind, row) {
  const out = { ...row }
  if (kind === 'report') out.case_narrative_summary = row.additional_comments ?? row.case_narrative_summary
  for (const c of NEW_COLUMNS[kind]) delete out[c]
  return out
}

// The draft as the rows it is saved as, for the shared completeness rules.
export const draftAsRows = (draft) => ({
  report: reportRowFromDraft(draft),
  products: (draft.products || []).map(productRowFromDraft),
  meds: (draft.meds || []).map(medRowFromDraft),
  reactions: (draft.reactions || []).map(reactionRowFromDraft),
})
