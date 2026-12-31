// Follow-up versions: what kind of update it is, and what changed between two versions of one case.

export const FOLLOW_UP_KINDS = {
  additional_information: 'Additional information',
  corrected_information: 'Corrected information',
  final_outcome: 'Final outcome',
  administrative_correction: 'Administrative correction',
}

export const versionLabel = (n) => (n ? `Follow-up ${n}` : 'Initial report')

export const FIELD_LABELS = {
  reporter_name: 'Reporter name', reporter_given_name: 'Reporter given name', reporter_family_name: 'Reporter family name', reporter_email_receipt: 'Receipt by e-mail', reporter_qualification: 'Reporter qualification', reporter_facility_name: 'Reporter facility',
  reporter_phone: 'Reporter phone', reporter_email: 'Reporter e-mail', reporter_license_number: 'Reporter licence number', reporter_consent_followup: 'Consent to follow-up',
  patient_identifier: 'Patient identifier', patient_age: 'Patient age', patient_age_unit: 'Age unit', patient_pregnant: 'Pregnant', patient_lactating: 'Lactating', reaction_country: 'Country where the reaction started', additional_comments: 'Additional comments', patient_dob: 'Patient date of birth', patient_age_group: 'Patient age group', patient_gender: 'Patient sex',
  patient_weight_kg: 'Patient weight (kg)', patient_medical_history: 'Medical history', comorbidities: 'Other conditions', reaction_expected: 'Expectedness', new_safety_signal: 'New safety signal',
  batch_lot_number: 'Batch/lot number', causality_assessment: 'Causality assessment', case_narrative_summary: 'Case narrative', naranjo_score: 'Naranjo score',
  distribution_batch_trace_notes: 'Distribution notes', ward_department: 'Ward/department', attending_physician: 'Attending physician', lab_investigation_notes: 'Laboratory notes',
  application_site: 'Application site', cosmetic_reaction_type: 'Cosmetic reaction type', onset_timing: 'Onset timing', discontinued_use: 'Discontinued use', resolution_status: 'Resolution status',
  product_brand_name: 'Brand name', product_generic_name: 'Generic name', active_ingredients: 'Active ingredients', strength: 'Strength', dosage_form: 'Dosage form', manufacturer: 'Manufacturer',
  country_of_authorisation: 'Country of authorisation', expiry_date: 'Expiry date', dose: 'Dose', route: 'Route', frequency: 'Frequency', start_date: 'Start date', stop_date: 'Stop date', end_date: 'End date',
  indication: 'Indication', name: 'Name', reaction_description: 'Description', onset_date: 'Onset date', duration: 'Duration', duration_value: 'Duration (number)', duration_unit: 'Duration unit', severity: 'Severity', outcome: 'Outcome', action_taken: 'Action taken',
  dechallenge_result: 'Dechallenge', rechallenge_result: 'Rechallenge', seriousness_death: 'Death', seriousness_life_threatening: 'Life-threatening', seriousness_hospitalization: 'Hospitalisation',
  seriousness_disability: 'Disability', seriousness_congenital_anomaly: 'Congenital anomaly', seriousness_other_medically_important: 'Other medically important', seriousness_other_detail: 'Other medically important: description', seriousness_unknown: 'Seriousness: not sure',
}

const norm = (v) => (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) ? null : v)
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))

function changedFields(a, b, section, title) {
  return Object.keys(FIELD_LABELS)
    .filter((k) => (k in (a || {}) || k in (b || {})) && !same(a?.[k], b?.[k]))
    .map((k) => ({ section, title, field: k, label: FIELD_LABELS[k], before: norm(a?.[k]), after: norm(b?.[k]) }))
}

// A copied row remembers the row it came from (source_row_id), so an edited product reads as edited, not as one removed
// and another added. A row's own chain is followed through the versions in between by the caller's resolved ids.
function diffRows(before, after, section, idKey, nameKey) {
  const out = []
  const rest = new Map((before || []).map((x) => [x[idKey], x]))
  for (const row of after || []) {
    const old = rest.get(row.source_row_id)
    if (old) {
      rest.delete(row.source_row_id)
      out.push(...changedFields(old, row, section, row[nameKey] || old[nameKey] || section))
    } else out.push({ section, title: row[nameKey] || section, field: null, label: 'Added', before: null, after: row[nameKey] || section })
  }
  for (const old of rest.values()) out.push({ section, title: old[nameKey] || section, field: null, label: 'Removed', before: old[nameKey] || section, after: null })
  return out
}

export function diffVersions(before, after) {
  return [
    ...changedFields(before?.report, after?.report, 'Report', 'Report'),
    ...diffRows(before?.products, after?.products, 'Medicine', 'product_id', 'product_brand_name'),
    ...diffRows(before?.meds, after?.meds, 'Other medicine', 'med_id', 'name'),
    ...diffRows(before?.reactions, after?.reactions, 'Reaction', 'reaction_id', 'reaction_description'),
  ]
}

export function displayValue(v) {
  if (v === null || v === undefined) return 'Not recorded'
  if (v === true) return 'Yes'
  if (v === false) return 'No'
  if (Array.isArray(v)) return v.map((x) => String(x).replace(/_/g, ' ')).join(', ')
  return String(v)
}
