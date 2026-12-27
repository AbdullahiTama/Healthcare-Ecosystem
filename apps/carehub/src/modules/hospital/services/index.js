// Hospital Model: pure rules shared by the hospital screens (no data access; see ../repositories).
// docs/architecture/Hospital-Phase-0.md

/**
 * A jsonb list as the screens receive it. New rows hold a JSON array; rows written by the screens before Phase 0 hold a
 * JSON *string* of an array (they sent JSON.stringify(...) into a jsonb column). Both read as an array; anything
 * else reads as empty instead of throwing (CODE_AUDIT A36: JSON.parse on an array broke the Lab and Rx Inbox).
 */
export function asList(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

/** A lab test's display name, whether it was stored as { name } or a plain string. */
export const testName = (t) => (t && typeof t === 'object' ? t.name || '' : String(t ?? '')).trim()

/** The patient's name on a request row: the embedded patient (lab and imaging requests), else the stored name. */
export const patientNameOf = (row) => row?.patient?.full_name || row?.patient_name || 'Patient'

/**
 * A prescription line: only what the prescription needs. The Doctor screen builds lines from catalogue products,
 * which carry cost price, stock and supplier data that must not be copied into a clinical record; the product is
 * referenced by its id (product_id), never copied. Structured fields (carehub_20270214): strength, dosage form and the
 * quantity to supply.
 */
export function prescriptionLine(med) {
  const qty = String(med.quantity ?? '').trim()
  return {
    product_id: med.product_id ?? med.id ?? null,
    name: med.name || '',
    generic_name: med.generic_name || '',
    strength: String(med.strength || '').trim(),
    dosage_form: String(med.dosage_form || '').trim(),
    dose: med.dose || '',
    route: med.route || '',
    frequency: med.frequency || med.freq || '',
    duration: med.duration || med.dur || '',
    quantity: /^[0-9]+$/.test(qty) ? Number(qty) : qty,
    instructions: med.instructions || '',
  }
}

/** '' when a prescription line is complete, else the reason (mirrors hospital_write_prescription). */
export function prescriptionLineProblem(med = {}) {
  const name = String(med.name || '').trim() || 'this medicine'
  if (!String(med.name || '').trim()) return 'Name every medicine.'
  if (!String(med.dose || '').trim() || !String(med.frequency || med.freq || '').trim()) return `Enter the dose and frequency for ${name}.`
  const q = String(med.quantity ?? '').trim()
  if (!/^[0-9]{1,6}$/.test(q) || +q < 1 || +q > 100000) return `Enter the quantity to supply for ${name}, as a whole number.`
  return ''
}

/** A lab test to order: { key } from the catalogue, { name } otherwise, or null. */
function orderTest(t) {
  if (t && typeof t === 'object' && t.key) return { key: t.key }
  const name = testName(t)
  return name ? { name } : null
}
const isScanChosen = (i) => !!(i && (i.key || (i.scan_type || '').trim()))

/**
 * What the Doctor screen sends to complete_hospital_consultation, built from its form state. Destinations the
 * doctor did not tick send nothing, even if the form still holds medicines, tests or scans.
 */
export function consultationPayload({ consult = {}, meds = [], labTests = [], imagingRequests = [], destinations = {} }) {
  return {
    consultation: {
      hpi: consult.hpi || '',
      examination: consult.exam || '',
      primary_diagnosis: (consult.dx1 || '').trim(),
      secondary_diagnosis: consult.dx2 || '',
      clinical_notes: consult.notes || '',
      disposition: consult.disposition || 'Discharge',
      referral_dest: consult.refDest || '',
      referral_reason: consult.refReason || '',
      ward: consult.ward || '',
      counselling: consult.counselling || '',
      prescription_notes: consult.prescNotes || '',
    },
    medicines: destinations.pharmacy ? meds.map(prescriptionLine) : [],
    // A test or scan from the hospital's catalogue is sent by its key; one ordered by name, by name
    // (carehub_20270216). Plain names (the earlier form) are still accepted.
    lab: destinations.lab
      ? { tests: labTests.map(orderTest).filter(Boolean), priority: consult.labPriority === 'urgent' ? 'urgent' : 'routine', notes: consult.labNotes || '' }
      : { tests: [] },
    imaging: destinations.imaging
      ? imagingRequests.filter(isScanChosen).map((i) => (i.key
        ? { key: i.key, clinical_info: i.clinical_info || '' }
        : { scan_type: i.scan_type.trim(), body_part: i.body_part || '', clinical_info: i.clinical_info || '' }))
      : [],
  }
}

/** The reason the Doctor screen cannot send yet, or '' when it can. Mirrors the server's own checks. */
export function consultationProblem({ consult = {}, meds = [], labTests = [], imagingRequests = [], destinations = {} }) {
  if (!(consult.dx1 || '').trim()) return 'Please enter at least a primary diagnosis.'
  if (!destinations.pharmacy && !destinations.lab && !destinations.imaging) return 'Please select at least one destination: Pharmacy, Lab or Imaging.'
  if (destinations.pharmacy && meds.length === 0) return 'Add at least one medicine, or untick Pharmacy.'
  if (destinations.pharmacy) {
    const problem = meds.map(prescriptionLineProblem).find(Boolean)
    if (problem) return problem
  }
  if (destinations.lab && !labTests.map(orderTest).some(Boolean)) return 'Add at least one lab test, or untick Lab.'
  if (destinations.imaging && !imagingRequests.some(isScanChosen)) return 'Choose a scan, or untick Imaging.'
  return ''
}

// Reception's form fields and the client columns they hold (clients are the patient identity, CODE_AUDIT A38).
const CLIENT_FIELDS = [
  ['patName', 'full_name'], ['phone', 'phone'], ['dob', 'date_of_birth'], ['gender', 'gender'], ['address', 'address'],
  ['nokName', 'next_of_kin_name'], ['nokPhone', 'next_of_kin_phone'], ['insurance', 'insurance'],
]
const clean = (v) => (v == null ? '' : String(v).trim())

/** Reception's form filled from an existing client. */
export function formFromClient(client) {
  const form = {}
  for (const [field, column] of CLIENT_FIELDS) form[field] = client?.[column] || ''
  return form
}

/**
 * The client details register_hospital_visit should save: every filled field for a new patient; for an existing
 * client, only the fields Reception changed (so a visit never blanks or rewrites what it did not touch).
 */
export function clientDetailsToSave(form, existing = null) {
  const out = {}
  for (const [field, column] of CLIENT_FIELDS) {
    const value = clean(form[field])
    if (existing) {
      if (value !== clean(existing[column])) out[column] = value
    } else if (value) {
      out[column] = value
    }
  }
  return out
}

/** The reason Reception cannot register yet, or ''. Mirrors register_hospital_visit's own checks. */
export function registrationProblem(form) {
  if (!clean(form.patName) || !clean(form.phone)) return 'Please enter the patient\'s full name and phone number.'
  if (!/^[0-9]{7,15}$/.test(clean(form.phone).replace(/[^0-9]/g, ''))) return 'Enter a phone number of 7 to 15 digits.'
  return ''
}

// The messages the hospital database functions raise on purpose (carehub_20270125_hospital_identity_and_workflow).
// They are written for staff and are shown as they are; any other failure gets the caller's fallback, so a raw
// database error never reaches the screen.
const STAFF_MESSAGES = [
  // carehub_20270436: a required quality control
  / cannot be released: /,
  // carehub_20270437: booking a machine, and its appointment
  / is already booked at .* Choose another time or machine/, / is not in service and cannot be booked/, /Choose imaging equipment of this hospital/, /examination lasts 5 to 480 minutes/, /Book examinations up to a year ahead/,
  // carehub_20270438: the machines of a scan, the person booked, arrival and start
  / is done on: .* Choose one of these machines/, /^Choose an active member of imaging/, /^This examination is (booked for a later day|[a-z]+ and cannot be started)/, /^Schedule this examination before starting it/,
  /Imaging moves or cancels it/, /visit is already open\. Mark them arrived/,
  /^Only (reception|a doctor|the pharmacy) /,
  /^Enter /,
  /^Another patient of this business already has that phone number/,
  /^This patient already has an open visit/,
  /^This patient is not waiting for the doctor/,
  /^This prescription has already been dispensed/,
  /^That client is not a client of this business/,
  /^Unknown disposition/,
  // Phase 1 (carehub_20270208_hospital_foundation)
  /^Only (triage|the laboratory|imaging|the owner or a hospital administrator) /,
  /^This patient is not waiting for triage/,
  /^This lab request already has its results/,
  /^This scan has already been reported/,
  /^Choose an active department or service point/,
  /^That registration number is already in use/,
  /^You do not have access to this visit/,
  /^At a hospital, only reception or the owner/,
  /^A visit moves along only through/,
  /^Departments, wards and beds can only be set up/,
  /^A unit cannot be/,
  /^A bed must be placed/,
  /^Nothing can be placed inside a bed/,
  /^Units can be nested/,
  /^That (parent unit|unit) is not part of this facility/,
  /^That person is not a member of this facility/,
  /^Staff are assigned to/,
  /^An assignment cannot be moved/,
  // Phase 3 (carehub_20270211_hospital_clinical_record)
  /^Only a doctor of this hospital can add to this consultation/,
  /^Enter the addendum/,
  /^Keep an addendum to 4000 characters/,
  // Patient and encounter foundation (carehub_20270212_hospital_patient_record)
  /^Choose the kind of visit/,
  /^Choose how the patient arrived/,
  /^Enter who referred the patient/,
  /^A follow-up visit names the earlier visit/,
  /^That earlier visit is not this patient's/,
  /^This record was merged into another patient record/,
  /^Only reception, triage or a doctor of this hospital can route/,
  /^This visit is closed; register a new visit/,
  /^Enter the reason for/,
  /^Choose a department or a clinician to route/,
  /^Choose an active department or service point/,
  /^Only reception or the owner can review/,
  /^Only the owner can merge/,
  /^Choose two different patient records/,
  /^Both records must be current patients/,
  /^These two records have already been reviewed/,
  /^This record is also used for .* outside the hospital/,
  /^The record to merge has an open visit/,
  /^The decision is either distinct or merged/,
  /^Only triage or a doctor of this hospital can/,
  /^Enter the substance/,
  /^The status is active, inactive or entered in error/,
  /^Enter a title and the text of the document/,
  /^That document is not part of this visit/,
  /^A signed document cannot be edited/,
  /^Only the author can change a draft/,
  /^A draft is edited, not amended/,
  /^An amendment is an addendum or a correction/,
  /^Enter the text of the amendment/,
  /^A correction needs a reason/,
  /^You do not have access to this patient/,
  // Nursing and consultation workflows (carehub_20270213_hospital_nursing_consultation)
  /^Only triage at this hospital can/,
  /^Only a doctor of this hospital can respond/,
  /^Only clinical staff of this hospital/,
  /^Only a staff member can take a patient/,
  /^Choose a nurse/,
  /^This visit is closed\.$/,
  /^This patient is not under nursing care/,
  /^Choose the priority/,
  /^That priority is not on this hospital's triage scale/,
  /^Record at least one vital sign/,
  /^The pain score is a whole number/,
  /^The assessment time must be between/,
  /^Set the next reassessment between/,
  /^That observation is not on this hospital's list/,
  /^.+ must be between .+ and .+\.$/,
  /^An escalation needs its urgency/,
  /^This escalation is already/,
  /^This care plan item is already/,
  /^Choose what happened/,
  /^The review date cannot be in the past/,
  /^The follow-up date cannot be in the past/,
  /^That consultation template is not in use/,
  /^Complete the template section/,
  /^Keep .+ to 8000 characters/,
  /^A recorded .+ cannot be (changed|deleted)/,
  /^A care plan item cannot be/,
  /^An escalation is only acknowledged/,
  // Configuration shapes (hospital_config_shape_problem) and the Phase 1 configuration functions
  /^A triage scale has/,
  /^Each triage level/,
  /^The observation list has/,
  /^Each observation/,
  /^A consultation template has/,
  /^Each template section/,
  /^An approved configuration cannot be edited/,
  /^A (draft|approved|active|retired) version cannot be given the action/,
  // Prescription and hospital pharmacy (carehub_20270214_hospital_pharmacy)
  /^A prescription has 1 to 30 medicines/,
  /^Medicine \d+ is not/,
  /^Name medicine/,
  /^Only the pharmacy of this hospital can/,
  /^Only a doctor of this hospital can (prescribe|answer)/,
  /^Prescribe for a visit that is open/,
  /^That prescription (is not this visit's|has already been dispensed from or closed)/,
  /^This prescription is .+ (and cannot be|; it is dispensed once)/,
  /^This prescription has already been dispensed/,
  /^This prescription is closed/,
  /^Choose what to dispense/,
  /^A dispensing line does not name a medicine/,
  /^.+ has already been dispensed or recorded unavailable/,
  /^Only \d+ of .+ (is still to be dispensed|in stock)/,
  /^That product is not in this hospital's stock/,
  /^Choose the batch of/,
  /^A signed prescription cannot be changed/,
  /^You do not have access to this prescription/,
  // Catalogues, orders, results and review (carehub_20270216_hospital_orders_results)
  /^A lab test has/,
  /^Each component/,
  /^.+: (up to 10 reference ranges|each range has|the limits must be in order|a choice has|each answer)/,
  /^An imaging procedure has/,
  /^Say whether results need a second person/,
  /^Only (a doctor|a doctor or the laboratory|a doctor or imaging|the laboratory|imaging) (of|at) this hospital can/,
  /^That is not a lab test/,
  /^A (test|scan) ordered is no longer in this hospital's catalogue/,
  /^Order (up to|for a visit that is open)/,
  /^Choose (at least one test or scan|the results to|one of the answers for)/,
  /^This (test|scan) (was cancelled|is .+ and cannot be cancelled|has no report waiting)/,
  /^.+ has no results waiting for release/,
  /^"[^"]+" is not part of/,
  /^Another member of (the laboratory|imaging) must release/,
  /^A critical result needs a note/,
  /^A result to release was not found/,
  /^You do not have access to this (lab request|scan|visit's results)/,
  /^An ordered test cannot be/,
  /^A released result cannot be withdrawn/,
  // Continuity of care and communication (carehub_20270219): every message the new functions raise is written for staff.
  /^(A follow-up appointment|A handover that|A hospital appointment|A recipient does|A task (for|is|title)|Add at least|An appointment (cannot|is|lasts)) /,
  /^(Book appointments up|Choose (a clinician|a different|a patient|someone else|the (channel|date|department|kind|shift)|up to|when the)) /,
  /^(Describe the service|Enter a valid|Every recipient must|Give (at least|the task)|Hand over to|Keep the (detail|note|summary)|Link the request|List the channels) /,
  /^Only (a (booked|failed|handover|hospital|message|missed|requested)|clinical members|nurses|reception|the owner|the person|the task's|whoever) /,
  /^(Say (how|whether|why) the|Send the message|That earlier visit, follow-up|That person does|The (situation|background|assessment|recommendation) is too long) /,
  /^(The clinician already|The priority is|The receiver does|The risk is|This appointment (can|is)|This follow-up already|This task (has|is)) /,
  /^(Write (the message|what was)|You are not part|You can reply|You cannot change|You do not have access to (this|that|these)) /,
]

/** The staff-facing message for a failed hospital request. */
export function hospitalErrorMessage(error, fallback) {
  const raw = String(error?.message || '')
  const detail = raw.replace(/^Supabase error \(\d+\): /, '')
  if (detail === 'Session expired. Please log in again.') return detail
  if (/row-level security|permission denied/i.test(detail)) return 'You do not have permission to do this here. Ask the hospital\'s owner if you need it.'
  if (/hospital_units_sibling_name_key/.test(detail)) return 'There is already one with that name in the same place.'
  if (/hospital_staff_assignments_once/.test(detail)) return 'That person is already assigned there.'
  return STAFF_MESSAGES.some((re) => re.test(detail)) ? detail : fallback
}

/**
 * The database's answer from hospital_my_access, in the shape lib/permissions.js getNavItems takes as
 * context.hospitalAccess, or undefined when the answer is missing or malformed (the role registry then decides, as
 * before Phase 1; the database still enforces either way).
 */
export function hospitalAccessFrom(raw) {
  const a = Array.isArray(raw) ? raw[0] : raw
  if (!a || typeof a !== 'object' || !Array.isArray(a.modules)) return undefined
  return {
    modules: a.modules.filter((m) => typeof m === 'string'),
    canConfigure: a.can_configure === true,
    // The extended services the hospital provides (carehub_20270220); absent before that migration.
    services: Array.isArray(a.services) ? a.services.filter((s) => typeof s === 'string') : [],
  }
}

/** The vitals record_hospital_triage takes, from Triage's form fields. */
export function triageVitals(form = {}) {
  const v = (k) => String(form[k] ?? '').trim()
  return {
    weight: v('weight'), height: v('height'), bp: v('bp'), pulse: v('pulse'), temperature: v('temp'), rr: v('rr'),
    spo2: v('spo2'), blood_sugar: v('bs'), chief_complaint: v('complaint'), allergies: v('allergies'),
  }
}

/** '' when an imaging link is acceptable (empty, or https://…), else the reason. Mirrors the database's check. */
export function reportUrlProblem(url) {
  const u = String(url || '').trim()
  if (!u) return ''
  return /^https:\/\/\S+$/i.test(u) ? '' : 'Enter a link that starts with https://, or leave it empty.'
}

/** A link safe to put in an href: only https URLs (older rows were stored before the database checked). */
export function safeReportHref(url) {
  const u = String(url || '').trim()
  return /^https:\/\/\S+$/i.test(u) ? u : ''
}

/**
 * Reception's department choices: the facility's configured departments and service points when it has any (with
 * their ids, so the visit records its unit), else the built-in list (names only, as before Phase 1).
 */
export function departmentOptions(units = [], fallback = []) {
  const configured = (units || []).filter((u) => u && u.id && u.name)
  if (configured.length === 0) return { configured: false, options: fallback }
  return {
    configured: true,
    options: configured.map((u) => ({ value: u.id, label: u.kind === 'service_point' ? `${u.name} (service point)` : u.name })),
  }
}

/**
 * Reception's attending-doctor choice (Hospital Model Phase 2): the hospital's clinicians from hospital_clinicians
 * as options, or none (the free-text field stays, as before, when the hospital has none listed or the list fails).
 */
export function clinicianOptions(rows = []) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.staff_id && r.full_name)
    .map((r) => ({ value: r.staff_id, label: r.full_name }))
}


/**
 * The patient's record at this hospital for the Doctor's chart (Phase 3): earlier visits (the current one is left out,
 * the chart shows it), newest first, each with its signed consultations and their addenda. Malformed input reads as none.
 */
export function chartHistory(summary) {
  return asList(summary?.history)
    .filter((e) => e && !e.current)
    .map((e) => ({
      id: e.id,
      regNo: String(e.reg_no || ''),
      status: String(e.status || ''),
      department: String(e.department || ''),
      date: String(e.created_at || '').slice(0, 10),
      consultations: asList(e.consultations).map((c) => ({
        id: c?.id,
        diagnosis: [c?.primary_diagnosis, c?.secondary_diagnosis].filter(Boolean).join('; '),
        disposition: String(c?.disposition || ''),
        notes: String(c?.clinical_notes || ''),
        signedBy: String(c?.signed_by_name || c?.doctor_name || ''),
        signedAt: String(c?.signed_at || '').slice(0, 16).replace('T', ' '),
        addenda: asList(c?.addenda).map((a) => ({ id: a?.id, note: String(a?.note || ''), by: String(a?.author_name || ''), at: String(a?.created_at || '').slice(0, 16).replace('T', ' ') })),
      })),
    }))
}

/** Plain-language status of a visit, for queues and toasts. */
export const VISIT_STATUS_LABEL = {
  at_reception: 'At reception',
  at_triage: 'At triage',
  at_doctor: 'Waiting for the doctor',
  at_lab: 'At the lab / imaging',
  at_pharmacy: 'At the pharmacy',
  admitted: 'Admitted',
  referred: 'Referred out',
  transferred: 'Emergency transfer',
  discharged: 'Discharged',
}
