// ── Patient clinical report (phase A5.1) ──────────────────────────────────────
// The patient's clinical record as one readable document for continuity of care, handover and the patient's own
// records: the whole history, chosen sections, or the records of a date range. Built from what the member can already
// read (the same repositories as the screens; nothing new is fetched or shown), each section in date order, oldest
// first, and every record with who recorded or signed it and when. Drafts are never in a report.
//
// loadReportData reads; buildClinicalReport is pure (tested without a network) and returns the document
// (lib/documents/model.js) and how many records it holds.
import { brandHeader, documentDate, pdfFileName } from '../../../lib/documents/model.js'
import { pharmacyConsultationBlocks, parseConsultationData } from '../../consultation/consultationDocument.js'
import { CONSULTATION_TYPE_LABEL } from './consultationForm.js'
import { ageInYears, formatReading, measureByKey } from './vitals.js'
import { PROGRESS_LABEL } from './followUps.js'
import { SESSION_STATUS_LABEL, PROGRAMME_STATUS_LABEL, KIND_LABEL, CHANGE_LABEL as PROGRAMME_CHANGE_LABEL, scheduleLabel, durationLabel } from './treatments.js'
import { SOURCE_LABEL, ENTRY_LABEL, medicationLine, changeText as medicationChangeText, entryLine, outcomeLabel, optionLabel, RECONCILIATION_SOURCES } from './medications.js'
import { conditionName, STATUS_LABEL as CONDITION_STATUS_LABEL, CONTROL_LABEL, intervalLabel, targetsText, changeText as conditionChangeText } from './chronic.js'

export const REPORT_SECTIONS = [
  { key: 'profile', label: 'Patient summary', description: 'Who the patient is, Patient ID, blood group, conditions, surgical history and allergies.' },
  { key: 'consultations', label: 'Consultations', description: 'Signed consultations, each with its addenda and corrections.' },
  { key: 'vitals', label: 'Vital signs', description: 'Every reading, with those entered in error marked so.' },
  { key: 'follow_ups', label: 'Follow-ups and appointments', description: 'Scheduled, attended, missed and cancelled, with findings and outcomes.' },
  { key: 'treatments', label: 'Treatment and procedures', description: 'Programmes, every session and who attended, changes and notes.' },
  { key: 'medications', label: 'Medication management', description: 'Medicines with their changes, and reconciliation, adherence, adverse reactions, problems and interventions.' },
  { key: 'chronic', label: 'Chronic disease management', description: 'Each condition’s plan and targets, its changes and reviews.' },
]
export const ALL_SECTIONS = REPORT_SECTIONS.map((s) => s.key)
const SECTION_LABEL = Object.fromEntries(REPORT_SECTIONS.map((s) => [s.key, s.label]))

const t = (v) => String(v ?? '').trim()
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(t(v)) && !Number.isNaN(new Date(t(v) + 'T00:00:00Z').getTime()) &&
  new Date(t(v) + 'T00:00:00Z').toISOString().slice(0, 10) === t(v)
const dayOf = (v) => (t(v) ? t(v).slice(0, 10) : '')
const day = (iso) => (isDay(dayOf(iso)) ? new Date(dayOf(iso) + 'T00:00:00Z').toLocaleDateString('en-NG', { dateStyle: 'medium', timeZone: 'UTC' }) : '')
const at = documentDate
const hhmm = (v) => (v ? String(v).slice(0, 5) : '')
const by = (verb, name, when) => (t(name) ? [verb + ' ' + t(name), when].filter(Boolean).join(' · ') : when ? verb + ' ' + when : '')
const asc = (...keys) => (a, b) => {
  for (const k of keys) {
    const c = String(k(a) ?? '').localeCompare(String(k(b) ?? ''))
    if (c) return c
  }
  return 0
}

// ── Choosing ─────────────────────────────────────────────────────────────────
// range: { from, to } as YYYY-MM-DD, either may be empty (the whole history on that side).
export function reportChoiceErrors({ sections = [], from = '', to = '' } = {}, today) {
  const e = {}
  if (!sections.some((s) => ALL_SECTIONS.includes(s))) e.sections = 'Choose at least one part of the record.'
  if (t(from) && !isDay(from)) e.from = 'Choose a valid date.'
  if (t(to) && !isDay(to)) e.to = 'Choose a valid date.'
  if (!e.from && !e.to && t(from) && t(to) && t(from) > t(to)) e.to = 'The end date is before the start date.'
  if (!e.from && t(from) && today && t(from) > today) e.from = 'Choose a date up to today.'
  return e
}

// A day is in the range when it is on or after `from` and on or before `to` (both optional).
export const inRange = (d, { from = '', to = '' } = {}) => {
  const x = dayOf(d)
  if (!x) return !t(from) && !t(to)
  return (!t(from) || x >= t(from)) && (!t(to) || x <= t(to))
}
// A span [start, end] (end empty: still running) overlaps the range.
const overlaps = (start, end, { from = '', to = '' } = {}) => (!t(to) || !dayOf(start) || dayOf(start) <= t(to)) && (!t(from) || !dayOf(end) || dayOf(end) >= t(from))

export const rangeText = ({ from = '', to = '' } = {}) => {
  if (t(from) && t(to)) return `Records dated ${day(from)} to ${day(to)}.`
  if (t(from)) return `Records dated from ${day(from)}.`
  if (t(to)) return `Records dated up to ${day(to)}.`
  return 'The whole clinical history.'
}

// ── Reading ──────────────────────────────────────────────────────────────────
// The patient, their profile and the chosen sections' records. Throws REPORT_PATIENT_NOT_FOUND for a patient who is
// not this business's or was merged into another record (as the patient record says "Patient not found").
export async function loadReportData({ clientId, businessId, sections }, repos) {
  const want = new Set(sections)
  const none = async () => null
  const [patient, profile, consultations, vitals, followUps, treatments, medications, chronic] = await Promise.all([
    repos.patients.getPatient(clientId, businessId),
    repos.patients.getProfile(clientId),
    want.has('consultations') ? repos.consultations.getPatientConsultations(clientId, businessId) : none(),
    want.has('vitals') ? repos.vitals.listForPatient(clientId, businessId) : none(),
    want.has('follow_ups') ? repos.followUps.listForPatient(clientId, businessId) : none(),
    want.has('treatments') ? repos.treatments.listForPatient(clientId, businessId) : none(),
    // The medicines are also needed to name them in chronic reviews' linked medication records.
    want.has('medications') || want.has('chronic') ? repos.medications.listForPatient(clientId, businessId) : none(),
    want.has('chronic') ? repos.chronic.listForPatient(clientId, businessId) : none(),
  ])
  if (!patient || patient.merged_into_client_id) {
    const e = new Error('REPORT_PATIENT_NOT_FOUND: that patient was not found')
    e.code = 'REPORT_PATIENT_NOT_FOUND'
    throw e
  }
  const signed = (consultations || []).filter((c) => c.status === 'signed')
  let amendments = []
  if (signed.length) {
    const ids = signed.map((c) => c.id)
    for (let i = 0; i < ids.length; i += 100) amendments = amendments.concat((await repos.consultations.getAmendments(ids.slice(i, i + 100))) || [])
  }
  return { patient, profile, consultations: signed, amendments, vitals: vitals || [], followUps: followUps || [], treatments: treatments || [],
    medications: medications || { medications: [], entries: [] }, chronic: chronic || [] }
}

// ── Sections ─────────────────────────────────────────────────────────────────
function profileBlocks(patient, profile, today) {
  const age = ageInYears(patient.date_of_birth, today ? new Date(today + 'T00:00:00Z') : new Date())
  const conditions = [...(profile?.medical_conditions || []).filter((c) => c !== 'Other' && c !== 'None'), profile?.medical_other].filter((x) => t(x))
  const allergies = profile?.no_known_allergies ? 'No known allergies'
    : [t(profile?.drug_allergies) && 'Drugs: ' + t(profile.drug_allergies), t(profile?.food_allergies) && 'Food: ' + t(profile.food_allergies),
        t(profile?.other_allergies) && 'Other: ' + t(profile.other_allergies)].filter(Boolean).join('; ')
  return [
    { type: 'fields', title: 'Allergies', rows: [['Allergies', allergies || 'None recorded on the profile']] },
    { type: 'fields', title: 'Patient', rows: [
      ['Full name', patient.full_name], ['Patient ID', profile?.patient_no || 'Not assigned'], ['Date of birth', day(patient.date_of_birth)],
      ['Age', age == null ? '' : age + ' years'], ['Sex', patient.gender], ['Phone', patient.phone], ['Email', patient.email],
      ['Address', patient.address], ['Next of kin', [patient.next_of_kin_name, patient.next_of_kin_phone].filter((x) => t(x)).join(' · ')],
    ] },
    { type: 'fields', title: 'Clinical profile', rows: [
      ['Blood group', profile?.blood_group], ['Medical conditions', conditions], ['Surgical history', profile?.surgical_history],
      ['Notes', profile?.notes], ['Profile last updated', by('by', profile?.updated_by_name, at(profile?.updated_at))],
    ] },
  ]
}

function consultationSection({ consultations, amendments }, range) {
  const list = consultations.filter((c) => inRange(c.consultation_date || c.signed_at, range))
    .sort(asc((c) => c.consultation_date || dayOf(c.signed_at), (c) => c.signed_at, (c) => c.id))
  const blocks = list.flatMap((c) => {
    const d = parseConsultationData(c)
    const types = (d.type_of_consultation?.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k] || k).join(', ')
    return [
      { type: 'record', title: [day(c.consultation_date) || day(c.signed_at), 'Consultation', types].filter(Boolean).join(' · '),
        meta: by('Signed by', c.signed_by_name || c.provider_name, at(c.signed_at)) },
      ...pharmacyConsultationBlocks(c, { amendments: amendments.filter((a) => a.consultation_id === c.id) }),
    ]
  })
  return { blocks, count: list.length }
}

const readingName = (r) => (r.measure === 'other' ? t(r.label) || 'Other' : measureByKey(r.measure)?.label || r.measure)
const readingText = (r) => {
  const v = readingName(r) + ' ' + formatReading(r)
  return r.voided_at ? v + ' [entered in error' + (t(r.void_reason) ? ': ' + t(r.void_reason) : '') + (t(r.voided_by_name) ? ', by ' + t(r.voided_by_name) : '') + ']' : v
}
const SESSION_SOURCE = { reading: 'Monitoring visit', consultation: 'Consultation', follow_up: 'Follow-up' }

function vitalsSection(sessions, range) {
  const list = sessions.filter((s) => inRange(s.measured_at, range)).sort(asc((s) => s.measured_at, (s) => s.id))
  const rows = list.map((s) => [at(s.measured_at), (s.readings || []).slice().sort(asc((r) => r.measure, (r) => r.id)).map(readingText).join('; '),
    [SESSION_SOURCE[s.source] || s.source, t(s.notes)].filter(Boolean).join(': '), s.recorded_by_name])
  return { blocks: rows.length ? [{ type: 'table', head: ['Measured', 'Readings', 'Visit', 'Recorded by'], rows }] : [], count: list.length }
}

const FOLLOW_UP_STATUS = { scheduled: 'Scheduled', attended: 'Attended', missed: 'Missed', cancelled: 'Cancelled' }
function followUpSection(list, range) {
  const kept = list.filter((f) => inRange(f.due_date, range)).sort(asc((f) => f.due_date, (f) => f.due_time, (f) => f.created_at))
  const blocks = kept.flatMap((f) => [
    { type: 'record', title: [day(f.due_date) + (f.due_time ? ' at ' + hhmm(f.due_time) : ''), 'Follow-up', FOLLOW_UP_STATUS[f.status] || f.status].join(' · '),
      meta: [by('Scheduled by', f.created_by_name, at(f.created_at)),
        f.status !== 'scheduled' ? by(f.status === 'attended' ? 'Recorded by' : f.status === 'missed' ? 'Marked missed by' : 'Cancelled by', f.closed_by_name,
          at(f.attended_at || f.missed_at || f.cancelled_at)) : ''].filter(Boolean).join('; ') },
    { type: 'fields', rows: [
      ['Reason', f.reason], ['Condition', f.condition], ['From', f.consultation ? 'Consultation of ' + day(f.consultation.consultation_date) : f.programme ? 'Programme: ' + f.programme.title : ''],
      ['Rescheduled', f.reschedule_count ? f.reschedule_count + (f.reschedule_count === 1 ? ' time' : ' times') : ''],
      ['Findings', f.findings], ['Progress', PROGRESS_LABEL[f.progress] || f.progress], ['Outcome', f.outcome],
      [f.status === 'cancelled' ? 'Reason for cancelling' : 'Note', f.note],
    ] },
  ])
  return { blocks, count: kept.length }
}

function notesRows(notes = []) {
  return notes.slice().sort(asc((n) => n.created_at)).map((n) => [[n.kind === 'correction' ? 'Correction' : 'Addendum', n.author_name, at(n.created_at)].filter(Boolean).join(' · '),
    n.body + (n.kind === 'correction' && t(n.reason) ? ' (Reason: ' + t(n.reason) + ')' : '')])
}

function sessionText(s) {
  if (s.status === 'completed') {
    return [s.treatment_performed, [s.medication, s.dose_administered && 'dose ' + s.dose_administered, s.route, s.site && 'site ' + s.site].filter((x) => t(x)).join(', '),
      s.observations && 'Observations: ' + s.observations, s.patient_response && 'Response: ' + s.patient_response,
      s.instructions_given && 'Instructions: ' + s.instructions_given, s.adverse_reaction ? 'Adverse reaction: ' + (t(s.adverse_reaction_details) || 'yes') : '',
      s.notes && 'Notes: ' + s.notes].filter((x) => t(x)).join('. ')
  }
  return [s.reason && 'Reason: ' + s.reason, s.notes && 'Notes: ' + s.notes].filter((x) => t(x)).join('. ')
}

function treatmentSection(programmes, range, today) {
  const kept = programmes.filter((p) => overlaps(p.start_date, p.status === 'active' ? '' : p.closed_at || today, range))
    .sort(asc((p) => p.start_date, (p) => p.created_at))
  let count = 0
  const blocks = kept.flatMap((p) => {
    const sessions = (p.sessions || []).filter((s) => inRange(s.performed_at || s.planned_date, range))
      .sort(asc((s) => s.planned_date, (s) => s.planned_time, (s) => s.sequence))
    const changes = (p.changes || []).filter((c) => c.action !== 'created' && inRange(c.created_at, range)).sort(asc((c) => c.revision))
    const notes = (p.notes || []).filter((n) => sessions.some((s) => s.id === n.session_id))
    count += 1 + sessions.length
    return [
      { type: 'record', title: [day(p.start_date), KIND_LABEL[p.kind] || 'Treatment', p.title, PROGRAMME_STATUS_LABEL[p.status] || p.status].join(' · '),
        meta: [by('Started by', p.created_by_name, at(p.created_at)), p.status !== 'active' ? by((PROGRAMME_STATUS_LABEL[p.status] || 'Closed') + ' by', p.closed_by_name, at(p.closed_at)) : '']
          .filter(Boolean).join('; ') },
      { type: 'fields', rows: [
        ['Medicine or product', [p.medication, p.dose, p.route].filter((x) => t(x)).join(', ')], ['Schedule', scheduleLabel(p)], ['Length', durationLabel(p)],
        ['Expected end', day(p.expected_end_date)], ['Condition', p.condition], ['Prescriber', p.prescriber], ['Instructions', p.instructions], ['Outcome', p.outcome],
      ] },
      { type: 'table', title: 'Sessions', head: ['Planned', 'Status', 'What was done', 'Attended by', 'Recorded'],
        rows: sessions.map((s) => [day(s.planned_date) + (s.planned_time ? ' ' + hhmm(s.planned_time) : ''), SESSION_STATUS_LABEL[s.status] || s.status,
          sessionText(s), [s.attending_name, s.attending_designation].filter((x) => t(x)).join(', '),
          by('by', s.recorded_by_name, at(s.recorded_at || s.performed_at))]) },
      { type: 'fields', title: 'Changes to the programme', rows: changes.map((c) => [[PROGRAMME_CHANGE_LABEL[c.action] || c.action, c.author_name, at(c.created_at)].filter(Boolean).join(' · '), c.reason]) },
      { type: 'fields', title: 'Session notes', rows: notesRows(notes) },
    ]
  })
  return { blocks, count }
}

function entryRows(e, medsById) {
  const d = e.details || {}
  const items = (d.items || []).map((i) => (medsById[i.medication_id]?.drug_name || 'A medicine') + ': ' + (i.status === 'discrepancy' ? 'discrepancy' + (t(i.note) ? ' (' + t(i.note) + ')' : '') : 'confirmed'))
  return [
    ['Summary', e.summary], ['Details', entryLine(e, medsById)],
    ['Sources checked', (d.sources || []).map((s) => optionLabel(RECONCILIATION_SOURCES, s))], ['Medicines checked', items],
    ['Barriers', d.barriers], ['Plan', d.plan], ['Onset', day(d.onset_date)], ['Reaction outcome', d.reaction_outcome],
    ['Recommendation', d.recommendation || d.recommendations], ['Management', d.management], ['Findings', d.findings],
    ['Linked Pharmacovigilance report', e.adr_report_id ? 'Yes' : ''],
    ['Outcome', e.outcome ? [outcomeLabel(e), e.outcome_detail, by('recorded by', e.outcome_by_name, at(e.outcome_at))].filter((x) => t(x)).join(' · ') : e.status === 'open' ? 'Waiting for the outcome' : ''],
    ...notesRows(e.notes),
  ]
}

function medicationSection({ medications, entries }, range, today) {
  const meds = medications.filter((m) => overlaps(m.start_date, m.stop_date || (m.status === 'active' ? '' : today), range))
    .sort(asc((m) => m.start_date, (m) => m.drug_name))
  const medsById = Object.fromEntries(medications.map((m) => [m.id, m]))
  const records = entries.filter((e) => inRange(e.entry_date, range)).sort(asc((e) => e.entry_date, (e) => e.created_at))
  const blocks = []
  if (meds.length) {
    blocks.push({ type: 'table', title: 'Medicines', head: ['Medicine', 'Started', 'Status', 'Indication · prescriber', 'Source'],
      rows: meds.map((m) => [medicationLine(m) + (t(m.duration) ? ' · ' + t(m.duration) : ''), day(m.start_date),
        m.status === 'active' ? 'Current' : ['Stopped ' + day(m.stop_date), m.stop_reason, by('by', m.stopped_by_name, '')].filter((x) => t(x)).join(': '),
        [m.indication, m.prescriber].filter((x) => t(x)).join(' · '), [SOURCE_LABEL[m.source] || m.source, by('recorded by', m.created_by_name, '')].filter(Boolean).join(', ')]) })
    const changes = meds.flatMap((m) => (m.changes || []).filter((c) => c.action === 'modified' && inRange(c.effective_date || c.created_at, range))
      .map((c) => ({ ...c, drug: m.drug_name }))).sort(asc((c) => c.effective_date, (c) => c.created_at))
    blocks.push({ type: 'table', title: 'Changes to medicines', head: ['From', 'Medicine', 'Change', 'Reason', 'By'],
      rows: changes.map((c) => [day(c.effective_date), c.drug, medicationChangeText(c), c.reason, [c.author_name, at(c.created_at)].filter((x) => t(x)).join(' · ')]) })
  }
  for (const e of records) {
    blocks.push({ type: 'record', title: [day(e.entry_date), ENTRY_LABEL[e.kind] || e.kind].join(' · '), meta: by('Recorded by', e.author_name, at(e.created_at)) })
    blocks.push({ type: 'fields', rows: entryRows(e, medsById) })
  }
  return { blocks, count: meds.length + records.length }
}

function chronicSection(conditions, entries, range) {
  const kept = conditions.filter((c) => overlaps(c.created_at, c.status === 'resolved' ? c.updated_at : '', range))
    .sort(asc((c) => c.created_at, (c) => c.id))
  const entryById = Object.fromEntries((entries || []).map((e) => [e.id, e]))
  let count = 0
  const blocks = kept.flatMap((c) => {
    const reviews = (c.reviews || []).filter((r) => inRange(r.review_date, range)).sort(asc((r) => r.review_date, (r) => r.created_at))
    const changes = (c.changes || []).filter((x) => x.action !== 'created' && inRange(x.created_at, range)).sort(asc((x) => x.revision))
    count += 1 + reviews.length
    return [
      { type: 'record', title: [conditionName(c), CONDITION_STATUS_LABEL[c.status] || c.status].join(' · '), meta: by('Recorded by', c.created_by_name, at(c.created_at)) },
      { type: 'fields', rows: [
        ['Diagnosed', [day(c.diagnosed_date), c.diagnosed_by].filter((x) => t(x)).join(', by ')], ['Baseline', c.baseline_notes],
        ['Targets', targetsText(c.targets || {})], ['Monitoring', c.monitoring], ['Reviews', intervalLabel(c.review_interval_days)],
        ['Next review', c.status === 'resolved' ? '' : day(c.next_review_date)], ['Goals', c.goals],
        ['Last review', c.last_review_date ? day(c.last_review_date) + (c.last_control ? ': ' + (CONTROL_LABEL[c.last_control] || c.last_control) : '') : ''],
      ] },
      { type: 'fields', title: 'Changes to the plan and status', rows: changes.map((x) => [[x.author_name, at(x.created_at)].filter(Boolean).join(' · '), conditionChangeText(x) + (t(x.reason) ? ' (Reason: ' + t(x.reason) + ')' : '')]) },
      ...reviews.flatMap((r) => [
        { type: 'record', title: [day(r.review_date), 'Review of ' + conditionName(c), CONTROL_LABEL[r.control] || r.control].join(' · '), meta: by('Reviewed by', r.author_name, at(r.created_at)) },
        { type: 'fields', rows: [
          ['Adherence', r.adherence], ['Symptoms', r.symptoms], ['Lifestyle', r.lifestyle], ['Education and counselling', r.education],
          ['Interventions', r.interventions],
          ['Linked medication records', (r.medication_entry_ids || []).map((id) => entryById[id] ? (ENTRY_LABEL[entryById[id].kind] || '') + ' of ' + day(entryById[id].entry_date) : '').filter(Boolean)],
          ['Referral', t(r.referral_to) ? r.referral_to + ': ' + r.referral_reason : ''], ['Outcome', r.outcome], ['Next review', day(r.next_review_date)],
          ['Readings', r.vital_session_id ? 'Saved with the vital signs of ' + day(r.review_date) : ''],
          ...notesRows(r.notes),
        ] },
      ]),
    ]
  })
  return { blocks, count }
}

// ── The document ─────────────────────────────────────────────────────────────
// choice: { sections, from, to }. today: YYYY-MM-DD. preparedBy: the member's name, shown under the title.
export function buildClinicalReport(data, { brand, choice, today, preparedBy = '', generatedAt = new Date().toISOString() }) {
  const range = { from: t(choice.from), to: t(choice.to) }
  const sections = ALL_SECTIONS.filter((k) => choice.sections.includes(k))
  const { patient, profile } = data
  const blocks = []
  let records = 0
  const empty = { type: 'text', tone: 'muted', text: range.from || range.to ? 'Nothing recorded in this period.' : 'Nothing recorded.' }
  for (const key of sections) {
    blocks.push({ type: 'heading', text: SECTION_LABEL[key] })
    let part
    if (key === 'profile') part = { blocks: profileBlocks(patient, profile, today), count: 0 }
    if (key === 'consultations') part = consultationSection(data, range)
    if (key === 'vitals') part = vitalsSection(data.vitals, range)
    if (key === 'follow_ups') part = followUpSection(data.followUps, range)
    if (key === 'treatments') part = treatmentSection(data.treatments, range, today)
    if (key === 'medications') part = medicationSection(data.medications, range, today)
    if (key === 'chronic') part = chronicSection(data.chronic, data.medications?.entries, range)
    records += part.count
    blocks.push(...(part.blocks.length ? part.blocks : [empty]))
  }
  const whole = sections.length === ALL_SECTIONS.length
  const document = {
    title: 'Patient Clinical Report',
    fileName: pdfFileName('clinical-report', profile?.patient_no || patient.full_name, range.from && range.to ? range.from + '-to-' + range.to : '', dayOf(generatedAt)),
    brand: brandHeader(brand),
    subject: [['Patient', patient.full_name], ['Patient ID', profile?.patient_no], ['Date of birth', day(patient.date_of_birth)]],
    intro: [rangeText(range), whole ? 'All parts of the record.' : 'Includes: ' + sections.map((k) => SECTION_LABEL[k]).join(', ') + '.',
      preparedBy ? 'Prepared by ' + preparedBy + '.' : '', 'Each part is in date order, oldest first; drafts are not included.'].filter(Boolean).join(' '),
    generatedAt,
    footer: 'Generated by CareHub · Confidential clinical record',
    blocks,
  }
  return { document, records, sections, range }
}

export function reportErrorMessage(error, fallback = 'The report could not be prepared. Check your connection and try again.') {
  const m = String(error?.message || '')
  if (error?.code === 'REPORT_PATIENT_NOT_FOUND' || /CLINICAL_PATIENT|REPORT_PATIENT_NOT_FOUND/.test(m)) return 'This patient was not found. They may have been merged into another record.'
  if (/CLINICAL_AUTH|JWT|401/.test(m)) return 'Your session has ended. Sign in again to prepare the report.'
  if (/REPORT_INVALID/.test(m)) return 'The report choices were not accepted. Check the dates and parts and try again.'
  return fallback
}

