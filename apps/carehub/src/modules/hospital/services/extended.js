// Extended hospital services (carehub_20270220): labels, the actions each screen offers, and the checks a form makes
// before asking the database (which decides every rule again). Pure functions for the inpatient, procedure,
// referral, chronic care and setup screens.
// docs/architecture/Hospital-Extended-Services.md
import { brandHeader, documentDate, pdfFileName } from '../../../lib/documents/model'

const str = (v) => (v == null ? '' : String(v)).trim()
const list = (v) => (Array.isArray(v) ? v : [])
const has = (modules, ...m) => m.some((x) => list(modules).includes(x))

export const EXTENDED_SERVICES = [
  { key: 'inpatient', label: 'Inpatient services', help: 'Admission, wards and beds, transfers, medication administration, discharge.' },
  { key: 'procedures', label: 'Procedures', help: 'Requests, scheduling, pre-procedure assessment, consent, procedure notes.' },
  { key: 'referrals', label: 'Referrals', help: 'Referrals within the hospital and to other facilities, with acknowledgement and outcome.' },
  { key: 'chronic_care', label: 'Chronic care', help: 'Longitudinal registers, care gaps and recalls, as your clinical lead configures them.' },
]

export const URGENCY = [{ value: 'routine', label: 'Routine' }, { value: 'urgent', label: 'Urgent' }, { value: 'emergency', label: 'Emergency' }]
export const URGENCY_TONE = { routine: 'gray', urgent: 'amber', emergency: 'red' }
export const label = (options, value) => options.find((o) => o.value === value)?.label || str(value).replace(/_/g, ' ')

// ── Admission, beds, transfers ──────────────────────────────────────────────────────────────────────────────────────

export const ADMISSION_STATUS_LABEL = { requested: 'Waiting for a decision', declined: 'Declined', cancelled: 'Withdrawn', admitted: 'Admitted', discharged: 'Discharged' }
export const ADMISSION_STATUS_TONE = { requested: 'amber', declined: 'gray', cancelled: 'gray', admitted: 'blue', discharged: 'green' }
export const BED_STATES = [{ value: 'available', label: 'Available' }, { value: 'cleaning', label: 'Being cleaned' }, { value: 'out_of_service', label: 'Out of service' }]
export const BED_STATE_TONE = { available: 'green', cleaning: 'amber', out_of_service: 'gray' }
export const DESTINATIONS = [
  { value: 'home', label: 'Home' }, { value: 'other_facility', label: 'Another facility' },
  { value: 'against_advice', label: 'Left against advice' }, { value: 'deceased', label: 'Deceased' },
]

/** The tabs of Wards & Inpatients. Everyone with the screen sees both; the database filters each. */
export function inpatientTabs(modules = []) {
  if (!has(modules, 'reception', 'triage', 'doctor')) return []
  return [{ key: 'patients', label: 'Inpatients' }, { key: 'beds', label: 'Bed board' }]
}

/**
 * What a member may do with an admission now. The approval rule (a doctor, the Owner, or the ward's lead nurse) is
 * finally the database's; nurses are offered it and may be refused.
 */
export function admissionActions(a, { modules = [], isOwner = false } = {}) {
  if (!a) return []
  const doctor = has(modules, 'doctor')
  const nurse = has(modules, 'triage')
  const desk = has(modules, 'reception', 'triage', 'doctor')
  const out = []
  if (a.status === 'requested') {
    if (doctor || nurse || isOwner) out.push('approve', 'decline')
    if (doctor) out.push('withdraw')
  }
  if (a.status === 'admitted') {
    if (desk) out.push(a.bed_unit_id ? 'transfer' : 'allocate')
    if (desk && a.bed_unit_id) out.push('release')
    if (doctor || nurse || has(modules, 'rx_inbox')) out.push('chart')
    if (doctor || nurse) out.push('summary')
    if ((doctor || nurse) && a.summary_status === 'signed') out.push('discharge')
  }
  if (a.status === 'discharged' && (doctor || nurse)) out.push('summary')
  return out
}

export const ADMISSION_ACTION_LABEL = {
  approve: 'Approve', decline: 'Decline', withdraw: 'Withdraw request', allocate: 'Allocate a bed', transfer: 'Transfer', release: 'Release bed (error)',
  chart: 'Medication chart', summary: 'Discharge summary', discharge: 'Discharge',
}

export function admissionRequestProblem(form = {}) {
  if (!form.patient?.patientId) return 'Choose the patient and their open visit.'
  if (!str(form.reason)) return 'Give the reason for admission.'
  if (str(form.reason).length > 1000) return 'The reason is up to 1000 characters.'
  return ''
}

export function transferProblem(form = {}, currentWardId) {
  const wardChanges = !!form.toWardId && form.toWardId !== currentWardId
  if (!wardChanges && !form.toBedId) return 'Choose another ward or another bed.'
  if (!str(form.reason)) return 'Give the reason for the transfer.'
  if (wardChanges && !str(form.conditionSummary)) return "Describe the patient's condition at transfer."
  return ''
}

/** The beds of a ward that can take a patient now (available and empty). */
export function freeBeds(board, wardId) {
  const ward = list(board?.wards).find((w) => w.id === wardId)
  return list(ward?.beds).filter((b) => !b.occupied && b.state === 'available')
}

// ── Medication administration ───────────────────────────────────────────────────────────────────────────────────────

export const MAR_OUTCOMES = [
  { value: 'given', label: 'Given' }, { value: 'held', label: 'Held' }, { value: 'refused', label: 'Refused' },
  { value: 'omitted', label: 'Omitted' }, { value: 'not_available', label: 'Not available' },
]
export const MAR_TONE = { given: 'green', held: 'amber', refused: 'red', omitted: 'gray', not_available: 'purple' }

/** Whether a ward item can be charted, and why not: the database repeats each rule. */
export function chartableReason(item) {
  if (!item) return 'Choose a medicine.'
  if (['pending', 'clarification_requested'].includes(item.prescription_status)) return 'Waiting for the pharmacy to verify it.'
  if (['rejected', 'cancelled'].includes(item.prescription_status)) return 'This prescription is no longer active.'
  return ''
}

export function administrationProblem(form = {}, item) {
  const reason = chartableReason(item)
  if (reason) return reason
  if (!MAR_OUTCOMES.some((o) => o.value === form.outcome)) return 'Choose what happened to the dose.'
  if (form.outcome === 'given' && !['partially_dispensed', 'dispensed'].includes(item.prescription_status)) {
    return 'The pharmacy has not supplied this medicine yet; it cannot be charted as given.'
  }
  if (form.outcome !== 'given' && !str(form.reason)) return 'Give the reason the dose was not given.'
  return ''
}

// ── Discharge summary ───────────────────────────────────────────────────────────────────────────────────────────────

export const ITEM_KINDS = [
  { value: 'diagnosis', label: 'Diagnosis' }, { value: 'procedure', label: 'Procedure' },
  { value: 'referral', label: 'Referral' }, { value: 'follow_up', label: 'Follow-up' },
]
export const MED_SOURCES = [
  { value: 'ward', label: 'Ward prescription' }, { value: 'take_home', label: 'Take-home prescription' },
  { value: 'pre_admission', label: 'Taken before admission' }, { value: 'new', label: 'New at discharge' },
]
export const MED_DECISIONS = [
  { value: 'continue', label: 'Continue' }, { value: 'change', label: 'Change' }, { value: 'stop', label: 'Stop' }, { value: 'new', label: 'New' },
]

/**
 * What still stops a draft from being signed, worked out from the form (the database checks again, including that
 * every medicine prescribed during the stay is in the reconciliation).
 */
export function summaryProblems(draft = {}) {
  const out = []
  const items = list(draft.items)
  const dx = items.filter((i) => i.kind === 'diagnosis' && str(i.description))
  if (dx.length === 0) out.push('Add at least one diagnosis.')
  else if (dx.filter((i) => i.role === 'principal').length !== 1) out.push('Mark exactly one diagnosis as principal.')
  if (!str(draft.instructions)) out.push('Write the discharge instructions.')
  if (!str(draft.follow_up_plan) && !items.some((i) => i.kind === 'follow_up' && str(i.description))) {
    out.push('Add the follow-up (a follow-up line or the plan, which may say none is needed).')
  }
  const meds = list(draft.medications)
  const undecided = meds.filter((m) => !m.decision).map((m) => m.medicine_name)
  if (undecided.length) out.push(`Decide each medicine (continue, change, stop or new): ${undecided.join(', ')}.`)
  const noReason = meds.filter((m) => ['change', 'stop'].includes(m.decision) && !str(m.reason)).map((m) => m.medicine_name)
  if (noReason.length) out.push(`Give the reason for each change or stop: ${noReason.join(', ')}.`)
  return out
}

/** The payload hospital_save_discharge_summary takes, from the editor's draft (blank lines dropped). */
export function summaryPayload(draft = {}) {
  const t = (v) => (str(v) ? str(v) : null)
  return {
    hospital_course: t(draft.hospital_course),
    instructions: t(draft.instructions),
    follow_up_plan: t(draft.follow_up_plan),
    items: list(draft.items).filter((i) => str(i.description)).map((i) => ({
      kind: i.kind, role: i.kind === 'diagnosis' ? (i.role || 'secondary') : null, description: str(i.description), detail: t(i.detail), source_id: i.source_id || null,
    })),
    medications: list(draft.medications).filter((m) => str(m.medicine_name)).map((m) => ({
      prescription_item_id: m.prescription_item_id || null, source: m.source, medicine_name: str(m.medicine_name), dose: t(m.dose), route: t(m.route),
      frequency: t(m.frequency), duration: t(m.duration), decision: m.decision || null, reason: t(m.reason), instructions: t(m.instructions),
    })),
  }
}

/**
 * The signed discharge summary as a document (lib/documents/model.js), shown in full first and then printed, saved as
 * a PDF or shared (Part D, docs/architecture/Document-Handling.md). The summary itself does not name the patient, so
 * the admission it belongs to supplies who, where and when; a printed summary must identify its patient.
 */
export function dischargeSummaryDocument(summary, { admission = {}, brand = null, generatedAt = new Date().toISOString() } = {}) {
  const s = summary || {}
  const a = admission || {}
  const by = (k) => list(s.items).filter((i) => i.kind === k)
  const itemText = (i) => `${str(i.description)}${i.role === 'principal' ? ' (principal)' : ''}${str(i.detail) ? ` · ${str(i.detail)}` : ''}`
  const signed = s.status === 'signed'
  return {
    title: 'Discharge Summary',
    fileName: pdfFileName('discharge-summary', a.patient_name || 'patient', a.reg_no || a.source_reg_no, (s.signed_at || generatedAt).slice(0, 10)),
    brand: brandHeader(brand),
    subject: [['Patient', a.patient_name], ['Visit', a.reg_no || a.source_reg_no], ['Ward', [a.ward || a.requested_ward, a.bed].filter(Boolean).join(' · ')]],
    generatedAt,
    blocks: [
      { type: 'fields', title: 'Stay', rows: [
        ['Admitted', documentDate(a.admitted_at)],
        ['Discharged', a.discharged_at ? `${documentDate(a.discharged_at)}${a.discharge_destination ? ` · ${label(DESTINATIONS, a.discharge_destination)}` : ''}` : ''],
        ['Attending', a.attending_name],
        ['Status', signed ? `Signed ${documentDate(s.signed_at)} by ${str(s.signed_by_name)}` : 'Draft (not signed)'],
      ] },
      signed ? null : { type: 'text', tone: 'warning', text: 'This summary has not been signed by a doctor.' },
      ...[['diagnosis', 'Diagnoses'], ['procedure', 'Procedures'], ['referral', 'Referrals'], ['follow_up', 'Follow-up']]
        .filter(([k]) => by(k).length).map(([k, t]) => ({ type: 'table', title: t, head: [], rows: by(k).map((i) => [itemText(i)]) })),
      { type: 'fields', title: 'Course and instructions', rows: [['Course in hospital', s.hospital_course], ['Instructions', s.instructions], ['Follow-up plan', s.follow_up_plan]] },
      list(s.medications).length
        ? { type: 'table', title: 'Medicines', head: ['Medicine', 'Decision', 'Detail'], widths: ['*', 'auto', '*'],
          rows: list(s.medications).map((m) => [`${str(m.medicine_name)}\n${label(MED_SOURCES, m.source)}`, m.decision ? label(MED_DECISIONS, m.decision) : 'Not decided',
            [m.dose, m.route, m.frequency, m.duration, m.reason && `Reason: ${m.reason}`, m.instructions].filter(Boolean).join(' · ')]) }
        : { type: 'text', tone: 'muted', text: 'No medicines were reconciled.' },
      list(s.addenda).length
        ? { type: 'table', title: 'Addenda and corrections', head: ['When', 'Kind', 'By', 'Text'], widths: ['auto', 'auto', 'auto', '*'],
          rows: list(s.addenda).map((x) => [documentDate(x.created_at), x.kind === 'correction' ? 'Correction' : 'Addendum', x.author_name,
            `${str(x.body)}${str(x.reason) ? `\nReason: ${str(x.reason)}` : ''}`]) }
        : null,
      signed ? { type: 'signatures', items: [{ label: 'Signed by', name: s.signed_by_name, date: documentDate(s.signed_at) }] } : null,
    ].filter(Boolean),
  }
}

// ── Procedures ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const PROCEDURE_STATUS_LABEL = { requested: 'Requested', scheduled: 'Scheduled', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' }
export const PROCEDURE_STATUS_TONE = { requested: 'amber', scheduled: 'blue', in_progress: 'purple', completed: 'green', cancelled: 'gray' }
export const PROCEDURE_EVENT_LABEL = {
  requested: 'Requested', scheduled: 'Scheduled', rescheduled: 'Moved', assessed: 'Assessed', consented: 'Consent recorded',
  consent_withdrawn: 'Consent withdrawn', started: 'Started', completed: 'Completed', cancelled: 'Cancelled', observed: 'Observations',
}
export const CONSENT_BY = [{ value: 'patient', label: 'The patient' }, { value: 'guardian', label: 'A guardian' }, { value: 'representative', label: 'A representative' }]
export const CONSENT_METHOD = [{ value: 'written', label: 'Written' }, { value: 'verbal', label: 'Verbal' }]

/** What a member may do with a procedure now; the database decides each again. */
export function procedureActions(p, { modules = [] } = {}) {
  if (!p) return []
  const doctor = has(modules, 'doctor')
  const nurse = has(modules, 'triage')
  const desk = has(modules, 'reception')
  const out = []
  if (['requested', 'scheduled'].includes(p.status)) {
    if (doctor || desk) out.push('schedule')
    if (doctor || nurse) out.push('assess')
    if (doctor) out.push('consent')
    if (doctor && p.status === 'scheduled') out.push('start')
    if (doctor || desk) out.push('cancel')
  }
  if (p.status === 'in_progress') {
    if (doctor) out.push('complete', 'cancel')
    if (doctor || nurse) out.push('observe')
  }
  if (p.status === 'completed' && (doctor || nurse)) out.push('observe')
  return out
}
export const PROCEDURE_ACTION_LABEL = {
  schedule: 'Schedule', assess: 'Pre-procedure assessment', consent: 'Record consent', start: 'Start', cancel: 'Cancel',
  complete: 'Complete with note', observe: 'Post-procedure observations',
}

export function procedureRequestProblem(form = {}) {
  if (!form.patient?.patientId) return 'Choose the patient and their open visit.'
  if (!str(form.name)) return 'Name the procedure.'
  if (!str(form.indication)) return 'Give the indication.'
  return ''
}

export function scheduleProblem(form = {}, { rescheduling = false, now = new Date() } = {}) {
  const start = new Date(form.startsAt)
  if (!form.startsAt || Number.isNaN(start.getTime())) return 'Choose the date and time.'
  if (start < new Date(now.getTime() - 5 * 60000)) return 'Choose a time that is not in the past.'
  const d = Number(form.durationMinutes || 60)
  if (!Number.isInteger(d) || d < 5 || d > 1440) return 'The duration is 5 to 1440 minutes.'
  if (!form.performerStaffId) return 'Choose the doctor who will perform it.'
  if (rescheduling && !str(form.reason)) return 'Say why it is being moved.'
  return ''
}

/** Answers for the hospital's checklist: '' or the first problem. */
export function checklistProblem(items = [], answers = {}) {
  for (const it of list(items)) {
    const v = answers[it.code]
    if (v == null || v === '') {
      if (it.required) return `Answer "${it.label}".`
    } else if (it.kind === 'yes_no' && typeof v !== 'boolean') {
      return `${it.label}: answer yes or no.`
    }
  }
  return ''
}

// ── Referrals ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const REFERRAL_STATUS_LABEL = { sent: 'Sent', acknowledged: 'Acknowledged', accepted: 'Accepted', declined: 'Declined', completed: 'Completed', cancelled: 'Cancelled' }
export const REFERRAL_STATUS_TONE = { sent: 'amber', acknowledged: 'blue', accepted: 'teal', declined: 'gray', completed: 'green', cancelled: 'gray' }

/** What a member may do with a referral now (r.referring / r.receiving come from the database). */
export function referralActions(r) {
  if (!r) return []
  const answers = r.destination_kind === 'internal' ? !!r.receiving : !!r.referring
  const out = []
  if (answers && r.status === 'sent') out.push('acknowledge')
  if (answers && ['sent', 'acknowledged'].includes(r.status)) out.push('accept', 'decline')
  if (answers && r.status === 'accepted') out.push('complete')
  if (r.referring && ['sent', 'acknowledged', 'accepted'].includes(r.status)) out.push('cancel')
  return out
}
export const REFERRAL_ACTION_LABEL = { acknowledge: 'Acknowledge', accept: 'Accept', decline: 'Decline', complete: 'Record outcome', cancel: 'Cancel' }
/** Whether the action needs a note, and its label. */
export const REFERRAL_ACTION_NOTE = {
  acknowledge: { required: false, label: 'Note' }, accept: { required: false, label: 'Note' }, decline: { required: true, label: 'Reason' },
  complete: { required: true, label: 'Outcome' }, cancel: { required: true, label: 'Reason' },
}

export function referralProblem(form = {}) {
  if (!form.patient?.patientId) return 'Choose the patient and their open visit.'
  if (form.destinationKind === 'internal' && !form.destinationUnitId) return 'Choose the department or unit.'
  if (form.destinationKind === 'external' && !str(form.destinationName)) return 'Name the facility or clinician.'
  if (!['internal', 'external'].includes(form.destinationKind)) return 'Refer within this hospital or to another facility.'
  if (!str(form.reason)) return 'Give the reason for referral.'
  if (!str(form.clinicalSummary)) return 'Write the clinical summary.'
  return ''
}

// ── Chronic care registers ──────────────────────────────────────────────────────────────────────────────────────────

export const ENTRY_KINDS = [
  { value: 'review', label: 'Review' }, { value: 'measure', label: 'Measure' }, { value: 'screening', label: 'Screening' },
  { value: 'immunisation', label: 'Immunisation' }, { value: 'education', label: 'Education' },
]
const KIND_FIELD = { measure: 'measures', screening: 'screenings', immunisation: 'immunisations', education: 'education' }
export const RECALL_STATUS_LABEL = { due: 'Due', booked: 'Booked', done: 'Done', cancelled: 'Cancelled' }
export const RECALL_STATUS_TONE = { due: 'amber', booked: 'blue', done: 'green', cancelled: 'gray' }

/** The items a register lets you record for a kind ([] for a review, which has none). */
export function registerItems(def, kind) {
  return kind === 'review' ? [] : list(def?.[KIND_FIELD[kind]])
}

export function entryProblem(form = {}, def) {
  if (!ENTRY_KINDS.some((k) => k.value === form.kind)) return 'Choose what to record.'
  if (form.kind !== 'review' && !registerItems(def, form.kind).some((i) => i.code === form.itemCode)) return 'Choose an item of this register.'
  if (form.kind === 'measure' && !str(form.value)) return 'Enter the value.'
  if (form.kind === 'review' && !str(form.note)) return 'Write the review note.'
  if (!str(form.value) && !str(form.note)) return 'Enter a value or a note.'
  return ''
}

/** A register key from a name: register.<a-z0-9_>. */
export function registerKey(name) {
  const slug = str(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)
  return slug ? `register.${slug}` : ''
}

/**
 * The register's shape, as the database checks it at approval: a name, items with a code and label, optional
 * intervals of 1 to 3650 days (none on education), and at least one item or a review interval. Nothing clinical.
 */
export function registerShapeProblem(def = {}) {
  if (!str(def.name) || str(def.name).length > 80) return 'A register has a name (up to 80 characters).'
  const interval = (v) => v == null || v === '' || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 3650)
  if (!interval(def.review_interval_days)) return 'The review interval is 1 to 3650 days, or empty.'
  let count = 0
  for (const field of ['measures', 'screenings', 'immunisations', 'education']) {
    const codes = new Set()
    for (const it of list(def[field])) {
      if (!/^[a-z0-9_]{1,30}$/.test(str(it.code)) || !str(it.label)) return `Each item has a code (a-z, 0-9, _) and a label (${field}).`
      if (field === 'education' && it.interval_days != null && it.interval_days !== '') return 'Education topics have no interval.'
      if (!interval(it.interval_days)) return `Intervals are 1 to 3650 days, or empty (${field}).`
      if (codes.has(it.code)) return `Each item needs its own code (${field}).`
      codes.add(it.code)
      count += 1
    }
  }
  if (count === 0 && (def.review_interval_days == null || def.review_interval_days === '')) return 'Track at least one item or set a review interval.'
  return ''
}

/** A clean definition for hospital_config_create_draft: empty intervals removed, numbers as numbers. */
export function registerDefinition(def = {}) {
  const n = (v) => (v == null || v === '' ? undefined : Number(v))
  const items = (xs, withInterval = true) => list(xs).map((it) => {
    const o = { code: str(it.code), label: str(it.label) }
    if (str(it.unit)) o.unit = str(it.unit)
    if (withInterval && n(it.interval_days) !== undefined) o.interval_days = n(it.interval_days)
    return o
  })
  const out = { name: str(def.name) }
  if (str(def.description)) out.description = str(def.description)
  if (n(def.review_interval_days) !== undefined) out.review_interval_days = n(def.review_interval_days)
  out.measures = items(def.measures)
  out.screenings = items(def.screenings)
  out.immunisations = items(def.immunisations)
  out.education = items(def.education, false)
  return out
}

/**
 * The blank examples Hospital Setup offers (owner decision 2026-12-01): only the items to track, with no intervals,
 * targets or schedules. The clinical lead completes and approves them.
 */
export const REGISTER_EXAMPLES = [
  {
    key: 'register.hypertension',
    definition: {
      name: 'Hypertension', description: 'Example to complete: add intervals and items as your clinical lead decides.',
      measures: [{ code: 'bp', label: 'Blood pressure', unit: 'mmHg' }, { code: 'weight', label: 'Weight', unit: 'kg' }],
      screenings: [], immunisations: [], education: [],
    },
  },
  {
    key: 'register.diabetes',
    definition: {
      name: 'Diabetes', description: 'Example to complete: add intervals and items as your clinical lead decides.',
      measures: [{ code: 'hba1c', label: 'HbA1c' }, { code: 'fasting_glucose', label: 'Fasting glucose' }, { code: 'weight', label: 'Weight', unit: 'kg' }],
      screenings: [{ code: 'foot_check', label: 'Foot check' }, { code: 'eye_check', label: 'Eye check' }], immunisations: [], education: [],
    },
  },
]

/** The procedure checklist's shape (form/procedure_checklist), as the database checks it at approval. */
export function checklistShapeProblem(def = {}) {
  const items = list(def.items)
  if (items.length < 1 || items.length > 40) return 'A procedure checklist has 1 to 40 items.'
  const codes = new Set()
  for (const it of items) {
    if (!/^[a-z0-9_]{1,30}$/.test(str(it.code)) || !str(it.label) || !['yes_no', 'text'].includes(it.kind)) {
      return 'Each checklist item has a code (a-z, 0-9, _), a label and a kind (yes/no or text).'
    }
    if (codes.has(it.code)) return 'Each checklist item needs its own code.'
    codes.add(it.code)
  }
  return ''
}
