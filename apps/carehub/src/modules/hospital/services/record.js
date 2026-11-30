// Hospital Model: pure rules of the Patient Records screen (carehub_20270212; no data access).
// docs/architecture/Hospital-Patient-and-Encounter-Foundation.md
import { asList } from './index'

/** Kinds of visit Reception may open (inpatient comes with the inpatient module). */
export const ENCOUNTER_TYPES = [
  { value: 'outpatient', label: 'Outpatient' },
  { value: 'emergency', label: 'Emergency' },
  { value: 'specialist', label: 'Specialist visit' },
  { value: 'follow_up', label: 'Follow-up' },
]
export const ENCOUNTER_TYPE_LABEL = { ...Object.fromEntries(ENCOUNTER_TYPES.map((t) => [t.value, t.label])), inpatient: 'Inpatient' }

/** How the patient arrived. */
export const ENCOUNTER_SOURCES = [
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'appointment', label: 'Appointment' },
  { value: 'referral', label: 'Referral' },
  { value: 'follow_up', label: 'Booked follow-up' },
  { value: 'transfer_in', label: 'Transferred in' },
]
export const ENCOUNTER_SOURCE_LABEL = Object.fromEntries(ENCOUNTER_SOURCES.map((s) => [s.value, s.label]))

/** '' when the visit details can be sent, else the reason (mirrors register_hospital_visit). */
export function encounterProblem({ encounterType = 'outpatient', source = 'walk_in', referralSource = '', previousEncounterId = '' } = {}) {
  if (!ENCOUNTER_TYPE_LABEL[encounterType] || encounterType === 'inpatient') return 'Choose the kind of visit.'
  if (!ENCOUNTER_SOURCE_LABEL[source]) return 'Choose how the patient arrived.'
  if (source === 'referral' && !String(referralSource).trim()) return 'Enter who referred the patient.'
  if (encounterType === 'follow_up' && !previousEncounterId) return 'Choose the earlier visit this follow-up is for.'
  return ''
}

/** What register_hospital_visit takes in p_visit for the encounter fields (merged with department and attending). */
export function encounterFields({ encounterType = 'outpatient', source = 'walk_in', referralSource = '', previousEncounterId = '' } = {}) {
  return {
    encounter_type: encounterType,
    source,
    ...(source === 'referral' ? { referral_source: String(referralSource).trim() } : {}),
    ...(encounterType === 'follow_up' && previousEncounterId ? { previous_encounter_id: previousEncounterId } : {}),
  }
}

/** Timeline kinds with their label and pill colour (always shown with text). */
export const TIMELINE_KIND = {
  encounter: { label: 'Visit', type: 'teal' },
  routing: { label: 'Routing', type: 'gray' },
  observation: { label: 'Observation', type: 'blue' },
  consultation: { label: 'Consultation', type: 'purple' },
  note: { label: 'Note', type: 'purple' },
  procedure: { label: 'Procedure', type: 'purple' },
  amendment: { label: 'Amendment', type: 'amber' },
  order: { label: 'Order', type: 'blue' },
  result: { label: 'Result', type: 'green' },
  prescription: { label: 'Prescription', type: 'teal' },
  dispense: { label: 'Dispensed', type: 'green' },
  admission: { label: 'Admission', type: 'amber' },
  discharge: { label: 'Discharge', type: 'gray' },
  referral: { label: 'Referral', type: 'amber' },
  follow_up: { label: 'Follow-up', type: 'gray' },
  allergy: { label: 'Allergy', type: 'red' },
}

const when = (v) => String(v || '').slice(0, 16).replace('T', ' ')

/** hospital_patient_timeline rows for display (unknown kinds keep their name; nothing throws on odd rows). */
export function timelineEntries(rows) {
  return asList(rows).map((r, i) => ({
    key: `${r?.kind || 'x'}-${r?.ref_id || i}`,
    kind: String(r?.kind || ''),
    label: TIMELINE_KIND[r?.kind]?.label || String(r?.kind || 'Event'),
    pill: TIMELINE_KIND[r?.kind]?.type || 'gray',
    at: when(r?.at),
    title: String(r?.title || ''),
    detail: String(r?.detail || ''),
    author: String(r?.author || ''),
    encounterId: r?.encounter_id || null,
  }))
}

/** The kinds present, in TIMELINE_KIND order, for the filter. */
export function timelineKinds(entries) {
  const present = new Set(entries.map((e) => e.kind))
  return Object.keys(TIMELINE_KIND).filter((k) => present.has(k))
}

/** hospital_patient_encounters for display. */
export function encounterRows(raw) {
  return asList(raw).map((e) => ({
    id: e?.id,
    regNo: String(e?.reg_no || ''),
    status: String(e?.status || ''),
    open: !e?.closed_at,
    type: ENCOUNTER_TYPE_LABEL[e?.encounter_type] || 'Outpatient',
    source: ENCOUNTER_SOURCE_LABEL[e?.source] || '',
    referralSource: String(e?.referral_source || ''),
    previousEncounterId: e?.previous_encounter_id || null,
    unitId: e?.unit_id || null,
    department: String(e?.department || ''),
    attending: String(e?.assigned_doctor || ''),
    startedAt: when(e?.created_at),
    closedAt: when(e?.closed_at),
    routes: asList(e?.routes).map((r) => ({
      from: String(r?.from_department || ''), to: String(r?.to_department || ''), reason: String(r?.reason || ''),
      by: String(r?.routed_by_name || ''), at: when(r?.created_at),
    })),
  }))
}

export const NOTE_TYPES = [
  { value: 'clinical_note', label: 'Clinical note' },
  { value: 'progress_note', label: 'Progress note' },
  { value: 'nursing_note', label: 'Nursing note' },
  { value: 'procedure_note', label: 'Procedure note' },
  { value: 'referral_note', label: 'Referral note' },
]
export const NOTE_TYPE_LABEL = Object.fromEntries(NOTE_TYPES.map((t) => [t.value, t.label]))

/** hospital_patient_documents for display: the signed text exactly as signed, with its amendments in order. */
export function documentRows(raw) {
  return asList(raw).map((d) => ({
    id: d?.id,
    encounterId: d?.patient_id,
    noteType: String(d?.note_type || 'clinical_note'),
    typeLabel: NOTE_TYPE_LABEL[d?.note_type] || 'Note',
    title: String(d?.title || ''),
    body: String(d?.body || ''),
    signed: d?.status === 'signed',
    mine: d?.mine === true || d?.mine === 'true',
    author: [d?.author_name, d?.author_role].filter(Boolean).join(', '),
    createdAt: when(d?.created_at),
    signedBy: String(d?.signed_by_name || ''),
    signedAt: when(d?.signed_at),
    amendments: asList(d?.amendments).map((a) => ({
      id: a?.id, kind: a?.kind === 'correction' ? 'correction' : 'addendum', body: String(a?.body || ''), reason: String(a?.reason || ''),
      author: [a?.author_name, a?.author_role].filter(Boolean).join(', '), at: when(a?.created_at),
    })),
  }))
}

/** '' when a document can be saved, else the reason. */
export function documentProblem({ title = '', body = '' } = {}) {
  if (!String(title).trim()) return 'Enter a title.'
  if (!String(body).trim()) return 'Enter the text of the document.'
  if (String(body).length > 20000) return 'Keep a document to 20,000 characters.'
  return ''
}

/** '' when an amendment can be added, else the reason (a correction needs a reason). */
export function amendmentProblem({ kind = 'addendum', body = '', reason = '' } = {}) {
  if (!String(body).trim()) return 'Enter the text of the amendment.'
  if (kind === 'correction' && !String(reason).trim()) return 'A correction needs a reason.'
  return ''
}

export const SEVERITIES = [{ value: 'mild', label: 'Mild' }, { value: 'moderate', label: 'Moderate' }, { value: 'severe', label: 'Severe' }]
export const CRITICALITIES = [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }, { value: 'unable_to_assess', label: 'Unable to assess' }]
export const ALLERGY_STATUS_LABEL = { active: 'Active', inactive: 'Inactive', entered_in_error: 'Entered in error' }

/** patient_allergies rows, active ones first. */
export function allergyRows(raw) {
  const order = { active: 0, inactive: 1, entered_in_error: 2 }
  return asList(raw)
    .map((a) => ({
      id: a?.id, substance: String(a?.substance || ''), reaction: String(a?.reaction || ''), severity: String(a?.severity || ''),
      criticality: String(a?.criticality || ''), status: String(a?.status || 'active'), statusReason: String(a?.status_reason || ''),
      by: [a?.recorded_by_name, a?.recorded_role].filter(Boolean).join(', '), at: when(a?.recorded_at),
    }))
    .sort((x, y) => (order[x.status] ?? 3) - (order[y.status] ?? 3))
}

const REASON_TEXT = {
  same_phone: 'same phone number',
  same_name_and_birth_date: 'same name and date of birth',
  same_name_similar_phone: 'same name, phone ending the same',
  same_birth_date_similar_phone: 'same date of birth, phone ending the same',
}

/** hospital_find_possible_duplicates rows for display. */
export function duplicateRows(raw) {
  return asList(raw).map((d) => ({
    clientId: d?.client_id,
    fullName: String(d?.full_name || ''),
    phone: String(d?.phone || ''),
    dateOfBirth: String(d?.date_of_birth || ''),
    gender: String(d?.gender || ''),
    exact: d?.exact === true,
    reasons: asList(d?.reasons).map((r) => REASON_TEXT[r] || String(r)),
    lastVisit: String(d?.last_visit || '').slice(0, 10),
  }))
}

/**
 * Which parts of the record a person sees, from their clinical modules (hospital_my_access). The database filters
 * again; this only avoids offering a tab that would load nothing.
 */
export function recordSections(modules = [], { isOwner = false } = {}) {
  const has = (...m) => isOwner || m.some((x) => modules.includes(x))
  return {
    timeline: has('reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging'),
    encounters: has('reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging'),
    documents: has('triage', 'doctor'),
    writeDocuments: has('triage', 'doctor'),
    allergies: has('triage', 'doctor', 'rx_inbox', 'lab', 'imaging'),
    medications: has('doctor', 'rx_inbox'),
    results: has('doctor'),
    writeAllergies: has('triage', 'doctor'),
    route: has('reception', 'triage', 'doctor'),
    duplicates: has('reception'),
    merge: isOwner,
  }
}
