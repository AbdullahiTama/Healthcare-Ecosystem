// Pharmacy consultation: the form model, which sections a consultation type shows, what signing needs, and the
// payload a draft is saved as. Pure functions only; the screens and the autosave hook build on these.
//
// The form state IS the stored shape: `data` is exactly what consultation_forms.data holds (the same keys the
// pharmacy form has saved since carehub_20260803, plus the new ones below). A draft restored from the database or
// from the device is therefore the form exactly as it was typed, with no mapping step that could drop a field.
// Old consultations keep reading correctly: every new key is optional on display.
import { consultationVitalsErrors, MEASURES } from './vitals'

export const CONSULTATION_TYPES = [
  // `new_symptom_otc` keeps its stored key (consultations saved before 2026-12 use it); it always meant a new symptom.
  { key: 'new_symptom_otc', label: 'Acute symptoms / minor ailment', hint: 'A new symptom or minor illness' },
  { key: 'otc_request', label: 'OTC product request', hint: 'The patient asks for a specific product' },
  { key: 'medication_review', label: 'Medication therapy review', hint: 'Review of current medicines' },
  { key: 'chronic_disease', label: 'Chronic disease review', hint: 'Hypertension, diabetes, asthma and others' },
  { key: 'other', label: 'Other pharmacy service', hint: 'Screening, counselling, family planning and others' },
]
export const CONSULTATION_TYPE_LABEL = Object.fromEntries(CONSULTATION_TYPES.map((t) => [t.key, t.label]))

export const SEVERITY_OPTIONS = ['Mild', 'Moderate', 'Severe']
export const RED_FLAG_OPTIONS = ['Fever >3 days', 'Difficulty breathing', 'Chest pain', 'Severe vomiting/diarrhea', 'Blood in stool/urine/vomit', 'Pregnant', 'Child under 2 years', 'None of the above']
export const ADHERENCE_OPTIONS = ['Always', 'Sometimes Misses', 'Often Misses']
export const ISSUE_OPTIONS = ['Side effects', 'Missed doses', 'Ran out early', 'Cost/affordability', 'Confused about instructions', 'Duplicate therapy', 'Dose too high/low', 'None']
export const MEDICAL_OPTIONS = ['Diabetes', 'High Blood Pressure', 'Asthma', 'Heart Disease', 'Sickle Cell Disease', 'Thyroid Disorder', 'Epilepsy', 'Kidney Disease', 'Liver Disease', 'Peptic Ulcer', 'HIV', 'None', 'Other']
export const CHRONIC_CONDITIONS = ['High Blood Pressure', 'Diabetes', 'Asthma', 'Heart Disease', 'Sickle Cell Disease', 'Epilepsy', 'Thyroid Disorder', 'Other']
export const CONTROL_OPTIONS = ['Well controlled', 'Partly controlled', 'Poorly controlled', 'Not assessed']
export const RECOMMENDATION_TYPES = ['OTC Product Recommended', 'Prescription Dispensed', 'Non-Drug Advice Only', 'Treatment / Service Provided', 'Referred to Doctor or Hospital']
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown']

const isoDay = (d = new Date()) => d.toISOString().split('T')[0]

// A medication row, with an id so React keys and removals stay stable.
export function emptyMedicationRow(makeId = () => Date.now() + '-' + Math.random().toString(36).slice(2)) {
  return { id: makeId(), drug: '', dose: '', frequency: '', prescriber: '', indication: '', start_date: '', adherence: '' }
}

export function emptyConsultation({ staffName = '', today = isoDay() } = {}) {
  return {
    consultation_date: today,
    data: {
      client_info: { dob: '', age: '', gender: '', phone: '', email: '', address: '', occupation: '', weight: '', height: '', blood_group: '' },
      type_of_consultation: { selected: [], other_text: '' },
      presenting_complaint: { symptom: '', duration: '', severity: '', associated: '', self_treatment: '', red_flags: [] },
      med_review: { rows: [], issues: [], interactions: '' },
      chronic_review: { conditions: [], control: '', readings: '', adherence: '', lifestyle: '', plan: '' },
      medical_history: { selected: [], other: '', surgical: '' },
      allergies: { none_on_file: false, drug_allergies: '', food_allergies: '', other_allergies: '' },
      female: { pregnant: '', breastfeeding: '' },
      // bp_systolic/bp_diastolic and glucose with its unit and context are numbers since phase A2 (signing records them as
      // vital signs). `bp` is the free text of consultations before that: kept and shown as written, never converted.
      vitals: { bp: '', bp_systolic: '', bp_diastolic: '', glucose: '', glucose_unit: '', glucose_context: '', temp: '', pulse: '', resp_rate: '', spo2: '' },
      assessment: {
        problem: '', recommendation_type: '', products: [], treatment_provided: '', counseling: '',
        referral_yesno: '', referral_to: '', referral_reason: '', followup_yesno: '', followup_date: '', followup_plan: '',
      },
      charge: { enabled: false, fee_product_id: '', dispense_ref: '', sale_id: null },
      consent: { agreed: false, date: today, signature: '' },
      pharmacist: { name: staffName, license: '', signature: '' },
    },
  }
}

// The patient's details and clinical baseline, copied into a new consultation so they are reviewed rather than
// re-typed. Nothing already typed in the consultation is overwritten.
export function prefillFromPatient(content, client, profile) {
  const fillBlank = (current, value) => (current === '' || current === undefined || current === null ? (value ?? '') : current)
  const d = content.data
  const ci = { ...d.client_info }
  if (client) {
    ci.phone = fillBlank(ci.phone, client.phone)
    ci.email = fillBlank(ci.email, client.email)
    ci.address = fillBlank(ci.address, client.address)
    ci.dob = fillBlank(ci.dob, client.date_of_birth)
    ci.gender = fillBlank(ci.gender, client.gender)
  }
  const next = { ...content, data: { ...d, client_info: ci } }
  if (!profile) return next
  ci.blood_group = fillBlank(ci.blood_group, profile.blood_group)
  const mh = d.medical_history || {}
  next.data.medical_history = {
    ...mh,
    selected: mh.selected?.length ? mh.selected : [...(profile.medical_conditions || [])],
    other: fillBlank(mh.other, profile.medical_other),
    surgical: fillBlank(mh.surgical, profile.surgical_history),
  }
  const al = d.allergies || {}
  const typedAllergy = al.drug_allergies || al.food_allergies || al.other_allergies || al.none_on_file
  next.data.allergies = typedAllergy ? al : {
    none_on_file: !!profile.no_known_allergies,
    drug_allergies: profile.drug_allergies || '',
    food_allergies: profile.food_allergies || '',
    other_allergies: profile.other_allergies || '',
  }
  return next
}

// Which optional sections the selected consultation types show. Current medications, history, allergies, vitals,
// the assessment, consent and the pharmacist are always shown.
export function visibleSections(selected = []) {
  const has = (k) => selected.includes(k)
  return {
    presenting: has('new_symptom_otc') || has('otc_request'),
    redFlags: has('new_symptom_otc') || has('otc_request'),
    medicationReview: has('medication_review') || has('chronic_disease'),
    chronic: has('chronic_disease'),
    otherService: has('other'),
  }
}

// "Where appropriate": the pregnancy and breastfeeding questions are hidden only when the patient is recorded male.
export const asksPregnancy = (gender) => !/^m(ale)?$/i.test(String(gender || '').trim())

export function bmi(weightKg, heightCm) {
  const w = parseFloat(weightKg)
  const h = parseFloat(heightCm) / 100
  if (!(w > 0) || !(h > 0)) return null
  const value = Math.round((w / (h * h)) * 10) / 10
  const band = value < 18.5 ? 'Underweight' : value < 25 ? 'Healthy weight' : value < 30 ? 'Overweight' : 'Obese'
  return { value, band }
}

// What signing needs. Mirrors sign_consultation_form (carehub_20270307); the database decides, this only tells the
// pharmacist before they press the button. Keep the two in step.
export function missingForSigning(content, client) {
  const d = content?.data || {}
  const missing = []
  if (!client) missing.push('patient')
  if (!(d.type_of_consultation?.selected || []).length) missing.push('type of consultation')
  if (!String(d.pharmacist?.name || '').trim()) missing.push('pharmacist name')
  if (!String(d.pharmacist?.license || '').trim()) missing.push('licence number')
  if (d.consent?.agreed !== true) missing.push('patient consent')
  if (d.assessment?.followup_yesno === 'yes' && !String(d.assessment?.followup_date || '').trim()) missing.push('follow-up date')
  return missing
}

// Values that stop signing although nothing is missing: an impossible vital sign, or a follow-up date before the
// consultation. Mirrors sign_consultation_form's CONSULT_INVALID (carehub_20270309). Returns a sentence or ''.
export function signingProblem(content) {
  const d = content?.data || {}
  const errors = consultationVitalsErrors(d)
  const label = (k) => (k === 'weight' ? 'Weight' : k === 'height' ? 'Height' : MEASURES.find((m) => m.key === k)?.label || k)
  const keys = Object.keys(errors)
  if (keys.length) return 'Correct the vital signs: ' + keys.map((k) => label(k) + ': ' + errors[k].replace(/\.$/, '')).join('; ') + '.'
  const fu = String(d.assessment?.followup_date || '')
  if (d.assessment?.followup_yesno === 'yes' && fu && content.consultation_date && fu < content.consultation_date) {
    return 'The follow-up date is before the consultation date.'
  }
  return ''
}

const isService = (p) => (p.cat || p.category) === 'Services'
export const splitProducts = (products = []) => ({
  services: products.filter(isService),
  stock: products.filter((p) => !isService(p)),
})

// The lines of the sale a charged consultation logs: the fee product (if any) and the dispensed products.
export function chargeLines(content, services = []) {
  const d = content.data
  if (!d.charge?.enabled) return []
  const lines = []
  const fee = d.charge.fee_product_id ? services.find((p) => p.id === d.charge.fee_product_id) : null
  if (fee) lines.push({ id: fee.id, name: fee.name, price: fee.price || 0, qty: 1, cat: 'Services', source: 'dispensed' })
  ;(d.assessment?.products || []).forEach((x) => lines.push({ id: x.id, name: x.name, price: x.price || 0, qty: x.qty || 1, source: 'dispensed' }))
  return lines
}
export const linesTotal = (lines) => lines.reduce((s, l) => s + (Number(l.price) || 0) * (Number(l.qty) || 0), 0)

// The record as it is signed: the patient's name and the charge summary are written into `data`, as the pharmacy
// form always stored them, so the detail view, the print-out and older readers show the same consultation.
export function finalizeForSigning(content, client, services = [], saleId = null) {
  const d = content.data
  const lines = chargeLines(content, services)
  const fee = d.charge?.enabled && d.charge.fee_product_id ? services.find((p) => p.id === d.charge.fee_product_id) : null
  return {
    ...content,
    data: {
      ...d,
      client_info: { ...d.client_info, full_name: client?.full_name || d.client_info?.full_name || '' },
      charge: {
        ...d.charge,
        fee_product_name: fee?.name || '',
        fee_amount: fee?.price || 0,
        sale_total: linesTotal(lines),
        sale_id: saleId ?? d.charge?.sale_id ?? null,
      },
    },
  }
}

// The draft as save_consultation_draft takes it.
export function toDraftPayload(content) {
  const d = content.data
  const source = d.charge?.enabled && (d.assessment?.products || []).length ? 'dispensed' : 'recommended'
  return {
    consultation_date: content.consultation_date || isoDay(),
    consultation_type: 'pharmacy',
    provider_name: String(d.pharmacist?.name || ''),
    recommended_products: (d.assessment?.products || []).map((p) => ({ id: p.id, name: p.name, price: p.price || 0, qty: p.qty || 1, source })),
    data: d,
  }
}

// A stored row back into form content. Fills keys added since the row was saved so the form never reads undefined.
export function fromRow(row, { staffName = '' } = {}) {
  const base = emptyConsultation({ staffName, today: row?.consultation_date || isoDay() })
  const stored = row?.data && typeof row.data === 'object' ? row.data : {}
  const data = { ...base.data }
  Object.keys(base.data).forEach((k) => {
    if (stored[k] && typeof stored[k] === 'object' && !Array.isArray(stored[k])) data[k] = { ...base.data[k], ...stored[k] }
  })
  return { consultation_date: row?.consultation_date || base.consultation_date, data }
}

// Error codes raised by carehub_20270307 → what the pharmacist reads.
export function consultationErrorMessage(error, fallback = 'Could not save the consultation. Please try again.') {
  const m = String(error?.message || '')
  if (m.includes('CONSULT_INCOMPLETE:')) return 'Before completing, add: ' + m.split('CONSULT_INCOMPLETE:')[1].trim().replace(/[".]+$/, '') + '.'
  if (/DRAFT_CONFLICT/.test(m)) return 'This draft was changed on another tab or device since you opened it.'
  if (/CONSULT_SIGNED/.test(m)) return 'This consultation has already been completed and signed. It can no longer be edited; add an addendum or a correction instead.'
  if (/CONSULT_NOT_FOUND/.test(m)) return 'This consultation draft was not found. It may have been discarded.'
  if (/CONSULT_CLIENT/.test(m)) return 'That patient was not found in this business.'
  if (/CONSULT_SALE/.test(m)) return 'The sale for this consultation was not found. Nothing was signed.'
  if (/CONSULT_REASON/.test(m)) return 'A correction needs a reason.'
  if (/CONSULT_TOO_LARGE/.test(m)) return 'This consultation is too large to save. Clear and redraw the signatures, then try again.'
  if (/CONSULT_NOT_SIGNED/.test(m)) return 'Only a completed consultation can be amended.'
  if (/CONSULT_INVALID/.test(m) && /no known allergies/i.test(m)) return '"No known allergies" cannot be ticked while an allergy is recorded. Clear one of them.'
  if (/CONSULT_INVALID: vital signs:/.test(m)) return 'Correct the vital signs: ' + m.split('CONSULT_INVALID: vital signs:')[1].trim().replace(/[".]+$/, '') + '.'
  if (/CONSULT_INVALID/.test(m) && /follow-up date/i.test(m)) return 'The follow-up date must be on or after the consultation date.'
  if (/CONSULT_INVALID/.test(m)) return 'Some details were not accepted. Check them and try again.'
  if (/CONSULT_NOT_AUTHOR/.test(m)) return 'Only the pharmacist who started this draft can change or complete it.'
  if (/CONSULT_AUTH|Session expired/i.test(m)) return 'Your session has expired. Sign in again; your draft is kept on this device.'
  return fallback
}
