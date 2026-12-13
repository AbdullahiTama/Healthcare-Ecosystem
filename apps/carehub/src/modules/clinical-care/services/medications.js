// Medication Management (phase A4.1): the medication list and the clinical medication records. Pure functions only:
// the options the forms offer, what each form must hold before saving (the database checks the same and decides),
// the details sent to the database functions, and how saved records read. Docs: Pharmacy-Clinical-Care.md §11.
// Keep the option keys in step with carehub_20270311_pharmacy_medications (the database refuses any other).
import { ADHERENCE_OPTIONS } from './consultationForm'

export const SOURCES = [
  { key: 'reported', label: 'Reported by the patient' },
  { key: 'dispensed', label: 'Dispensed here' },
  { key: 'prescription', label: 'Prescription' },
  { key: 'discharge', label: 'Hospital discharge' },
  { key: 'consultation', label: 'From a consultation' },
  { key: 'other', label: 'Other' },
]
export const SOURCE_LABEL = Object.fromEntries(SOURCES.map((s) => [s.key, s.label]))

export const ENTRY_KINDS = [
  { key: 'reconciliation', label: 'Medication reconciliation', short: 'Reconciliation' },
  { key: 'adherence', label: 'Adherence assessment', short: 'Adherence' },
  { key: 'adr', label: 'Adverse drug reaction', short: 'Adverse reaction' },
  { key: 'drp', label: 'Drug-related problem', short: 'Drug-related problem' },
  { key: 'interaction', label: 'Potential interaction', short: 'Interaction' },
  { key: 'intervention', label: 'Pharmacist intervention', short: 'Intervention' },
  { key: 'therapy_review', label: 'Therapy review', short: 'Therapy review' },
]
export const ENTRY_LABEL = Object.fromEntries(ENTRY_KINDS.map((k) => [k.key, k.label]))
export const OPEN_KINDS = ['drp', 'intervention']

const options = (pairs) => pairs.map(([value, label]) => ({ value, label }))
export const RECONCILIATION_SOURCES = options([['patient', 'Patient'], ['carer', 'Carer or family'], ['prescription', 'Prescription'],
  ['discharge', 'Hospital discharge letter'], ['other_pharmacy', 'Another pharmacy'], ['records', 'Clinical records']])
export const ADHERENCE_RATINGS = ADHERENCE_OPTIONS
export const ADR_SEVERITIES = options([['mild', 'Mild'], ['moderate', 'Moderate'], ['severe', 'Severe'], ['life_threatening', 'Life-threatening']])
export const ADR_ACTIONS = options([['none', 'No change'], ['dose_reduced', 'Dose reduced'], ['stopped', 'Medicine stopped'], ['treated', 'Reaction treated'], ['other', 'Other']])
export const ADR_OUTCOMES = options([['recovered', 'Recovered'], ['recovering', 'Recovering'], ['not_recovered', 'Not recovered'], ['unknown', 'Unknown'], ['fatal', 'Fatal']])
export const DRP_CATEGORIES = options([['indication', 'Indication (untreated, or no indication)'], ['effectiveness', 'Effectiveness (wrong drug or dose too low)'],
  ['safety', 'Safety (dose too high, side effect)'], ['adherence', 'Adherence'], ['interaction', 'Interaction'], ['other', 'Other']])
export const INTERACTION_SEVERITIES = options([['minor', 'Minor'], ['moderate', 'Moderate'], ['major', 'Major']])
export const INTERVENTION_TYPES = options([['counselling', 'Counselling'], ['dose_change', 'Dose change advised'], ['stop_advised', 'Stop advised'],
  ['start_advised', 'New medicine advised'], ['referral', 'Referral'], ['prescriber_contact', 'Contacted the prescriber'], ['other', 'Other']])
export const INTERVENTION_RECIPIENTS = options([['patient', 'Patient'], ['carer', 'Carer'], ['prescriber', 'Prescriber'], ['other', 'Other']])
export const OUTCOMES = {
  drp: options([['resolved', 'Resolved'], ['partly_resolved', 'Partly resolved'], ['not_resolved', 'Not resolved'], ['not_accepted', 'Recommendation not accepted']]),
  intervention: options([['accepted', 'Accepted'], ['declined', 'Declined'], ['no_response', 'No response']]),
}
const labelOf = (list, value) => list.find((o) => o.value === value)?.label || value || ''

export const LIMITS = { drug: 200, strength: 100, dose: 100, frequency: 100, route: 60, duration: 100, prescriber: 120, indication: 200,
  reason: 1000, summary: 4000, text: 2000, note: 500 }

const t = (v) => String(v ?? '').trim()
// A real calendar day written YYYY-MM-DD (the round trip refuses 2026-02-30, which Date.parse accepts).
const isDay = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t(v))) return false
  const d = new Date(t(v) + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t(v)
}

// One line for a medicine: "Amlodipine 5 mg · 1 tablet · Once daily · Oral".
export function medicationLine(m) {
  return [[t(m?.drug_name), t(m?.strength)].filter(Boolean).join(' '), t(m?.dose), t(m?.frequency), t(m?.route)].filter(Boolean).join(' · ')
}

// Current first (newest start first), then previous (most recently stopped first).
export function splitMedications(list = []) {
  const byStart = (a, b) => String(b.start_date).localeCompare(String(a.start_date)) || String(a.drug_name).localeCompare(String(b.drug_name))
  return {
    current: list.filter((m) => m.status === 'active').sort(byStart),
    previous: list.filter((m) => m.status !== 'active').sort((a, b) => String(b.stop_date).localeCompare(String(a.stop_date)) || byStart(a, b)),
  }
}

export const EMPTY_MEDICATION = { drug_name: '', strength: '', dose: '', frequency: '', route: '', duration: '', prescriber: '', indication: '',
  start_date: '', source: 'reported', consultation_id: '', consultation_row_id: '', programme_id: '' }

export function medicationErrors(form, today) {
  const e = {}
  if (!t(form.drug_name)) e.drug_name = 'Enter the medicine.'
  if (!t(form.start_date)) e.start_date = 'Choose when it was started.'
  else if (!isDay(form.start_date)) e.start_date = 'Enter a valid date.'
  else if (t(form.start_date) > today) e.start_date = 'The start date cannot be in the future.'
  for (const [k, max] of [['drug_name', LIMITS.drug], ['strength', LIMITS.strength], ['dose', LIMITS.dose], ['frequency', LIMITS.frequency],
    ['route', LIMITS.route], ['duration', LIMITS.duration], ['prescriber', LIMITS.prescriber], ['indication', LIMITS.indication]]) {
    if (t(form[k]).length > max) e[k] = `At most ${max} characters.`
  }
  return e
}

export function medicationDetails(form) {
  const d = { drug_name: t(form.drug_name), start_date: t(form.start_date), source: form.source || 'reported' }
  for (const k of ['strength', 'dose', 'frequency', 'route', 'duration', 'prescriber', 'indication']) if (t(form[k])) d[k] = t(form[k])
  for (const k of ['consultation_id', 'consultation_row_id', 'programme_id']) if (t(form[k])) d[k] = t(form[k])
  return d
}

// A consultation's medication row as the start form: what was written, linked to the consultation and the row.
export function formFromConsultationRow(consultation, row, today) {
  const start = isDay(row.start_date) && t(row.start_date) <= today ? t(row.start_date) : (consultation.consultation_date || today)
  return { ...EMPTY_MEDICATION, drug_name: t(row.drug).slice(0, LIMITS.drug), dose: t(row.dose), frequency: t(row.frequency),
    prescriber: t(row.prescriber), indication: t(row.indication), start_date: start, source: 'consultation',
    consultation_id: consultation.id, consultation_row_id: String(row.id) }
}

// The medication rows of the patient's signed consultations that are not on the list yet (each row is added once).
export function consultationRowsToAdd(consultations = [], medications = []) {
  const added = new Set(medications.filter((m) => m.consultation_row_id).map((m) => m.consultation_id + '/' + m.consultation_row_id))
  const out = []
  for (const c of consultations) {
    if (c.status !== 'signed') continue
    for (const row of c.data?.med_review?.rows || []) {
      if (row?.id == null || !t(row.drug) || added.has(c.id + '/' + row.id)) continue
      out.push({ consultation: c, row })
    }
  }
  return out
}

// Modify: what the form changes, compared with the medicine as saved.
export const MODIFIABLE = ['strength', 'dose', 'frequency', 'route', 'duration', 'prescriber', 'indication']
export function modifyDetails(med, form) {
  const d = {}
  for (const k of MODIFIABLE) if (t(form[k]) !== t(med[k])) d[k] = t(form[k])
  if (t(form.effective_date)) d.effective_date = t(form.effective_date)
  return d
}
export function changeErrors(action, med, form, today) {
  const e = {}
  const dateKey = action === 'stop' ? 'stop_date' : 'effective_date'
  const date = t(form[dateKey])
  if (date && !isDay(date)) e[dateKey] = 'Enter a valid date.'
  else if (date && (date < med.start_date || date > today)) e[dateKey] = 'Choose a date from the start of the medicine up to today.'
  if (!t(form.reason)) e.reason = action === 'stop' ? 'Give the reason it was stopped.' : 'Give the reason for the change.'
  else if (t(form.reason).length > LIMITS.reason) e.reason = `At most ${LIMITS.reason} characters.`
  if (action === 'modify') {
    if (!MODIFIABLE.some((k) => t(form[k]) !== t(med[k]))) e.form = 'Change at least one detail.'
    for (const k of MODIFIABLE) if (t(form[k]).length > LIMITS[k]) e[k] = `At most ${LIMITS[k]} characters.`
  }
  return e
}

// What a change was, in words: "Dose: 1 tablet → 2 tablets; Frequency: Once daily → Twice daily".
const FIELD_LABEL = { strength: 'Strength', dose: 'Dose', frequency: 'Frequency', route: 'Route', duration: 'Duration', prescriber: 'Prescriber', indication: 'Indication' }
export function changeText(c) {
  if (c.action === 'started') return 'Started'
  if (c.action === 'stopped') return 'Stopped'
  return Object.keys(c.after || {}).map((k) => `${FIELD_LABEL[k] || k}: ${t(c.before?.[k]) || '(none)'} → ${t(c.after[k]) || '(none)'}`).join('; ')
}

// ── Clinical medication records ──────────────────────────────────────────────
export const EMPTY_ENTRY = {
  summary: '', entry_date: '', medication_ids: [], consultation_id: '', programme_id: '',
  sources: [], items: {}, rating: '', barriers: '', plan: '',
  reaction: '', onset_date: '', severity: '', action: '', reaction_outcome: '', suspected_drug: '', adr_report_id: '',
  category: '', recommendation: '', other_drug: '', management: '', type: '', recipient: '',
  findings: '', recommendations: '', next_review_date: '',
}

// items (reconciliation): { [medication_id]: { status: 'confirmed' | 'discrepancy' | '', note } }.
export function entryErrors(kind, form, today) {
  const e = {}
  if (!t(form.summary)) e.summary = kind === 'reconciliation' ? 'Write the outcome of the reconciliation.' : 'Write a short description.'
  else if (t(form.summary).length > LIMITS.summary) e.summary = `At most ${LIMITS.summary} characters.`
  if (t(form.entry_date) && (!isDay(form.entry_date) || t(form.entry_date) > today)) e.entry_date = 'Choose a date up to today.'
  const meds = form.medication_ids || []
  if (kind === 'reconciliation') {
    if (!(form.sources || []).length) e.sources = 'Choose the sources checked.'
    for (const [id, item] of Object.entries(form.items || {})) {
      if (item?.status === 'discrepancy' && !t(item.note)) e['item_' + id] = 'Describe the discrepancy.'
      if (t(item?.note).length > LIMITS.note) e['item_' + id] = `At most ${LIMITS.note} characters.`
    }
  }
  if (kind === 'adherence' && !ADHERENCE_RATINGS.includes(form.rating)) e.rating = 'Choose how well the patient takes the medicines.'
  if (kind === 'adr') {
    if (!t(form.reaction)) e.reaction = 'Describe the reaction.'
    if (!form.severity) e.severity = 'Choose the severity.'
    if (!form.action) e.action = 'Choose the action taken.'
    if (!meds.length && !t(form.suspected_drug)) e.suspected_drug = 'Choose the suspected medicine, or name it.'
    if (t(form.onset_date) && (!isDay(form.onset_date) || t(form.onset_date) > today)) e.onset_date = 'Choose a date up to today.'
  }
  if (kind === 'drp' && !form.category) e.category = 'Choose the category.'
  if (kind === 'interaction') {
    if (!form.severity) e.severity = 'Choose the severity.'
    if (meds.length + (t(form.other_drug) ? 1 : 0) < 2) e.medication_ids = 'Choose two medicines, or one and name the other.'
  }
  if (kind === 'intervention') {
    if (!form.type) e.type = 'Choose what the intervention was.'
    if (!form.recipient) e.recipient = 'Choose who it was made to.'
  }
  if (kind === 'therapy_review' && t(form.next_review_date) && (!isDay(form.next_review_date) || t(form.next_review_date) < today)) {
    e.next_review_date = 'Choose a date from today on.'
  }
  for (const k of ['barriers', 'plan', 'recommendation', 'management']) if (t(form[k]).length > LIMITS.text) e[k] = `At most ${LIMITS.text} characters.`
  return e
}

const KIND_KEYS = {
  reconciliation: [], adherence: ['rating', 'barriers', 'plan'],
  adr: ['reaction', 'onset_date', 'severity', 'action', 'reaction_outcome', 'suspected_drug', 'adr_report_id'],
  drp: ['category', 'recommendation'], interaction: ['severity', 'other_drug', 'management'], intervention: ['type', 'recipient'],
  therapy_review: ['findings', 'recommendations', 'next_review_date'],
}
export function entryDetails(kind, form) {
  const d = { summary: t(form.summary) }
  if (t(form.entry_date)) d.entry_date = t(form.entry_date)
  if ((form.medication_ids || []).length) d.medication_ids = [...form.medication_ids]
  for (const k of ['consultation_id', 'programme_id']) if (t(form[k])) d[k] = t(form[k])
  for (const k of KIND_KEYS[kind]) if (t(form[k])) d[k] = t(form[k])
  if (kind === 'reconciliation') {
    d.sources = [...(form.sources || [])]
    d.items = Object.entries(form.items || {}).filter(([, i]) => i?.status)
      .map(([id, i]) => ({ medication_id: id, status: i.status, ...(t(i.note) ? { note: t(i.note) } : {}) }))
  }
  return d
}

const discrepancies = (n) => (n ? `${n} discrepanc${n === 1 ? 'y' : 'ies'}` : 'no discrepancy')

// One line describing a saved record, with the medicines it concerns by name.
export function entryLine(entry, medsById = {}) {
  const d = entry.details || {}
  const names = (entry.medication_ids || []).map((id) => medsById[id]?.drug_name).filter(Boolean)
  const parts = {
    reconciliation: () => [`${(d.items || []).length} medicine${(d.items || []).length === 1 ? '' : 's'} checked`,
      discrepancies((d.items || []).filter((i) => i.status === 'discrepancy').length)],
    adherence: () => [d.rating, ...names],
    adr: () => [d.reaction, labelOf(ADR_SEVERITIES, d.severity), [...names, d.suspected_drug].filter(Boolean).join(', ')],
    drp: () => [labelOf(DRP_CATEGORIES, d.category).split(' (')[0], ...names],
    interaction: () => [[...names, d.other_drug].filter(Boolean).join(' + '), labelOf(INTERACTION_SEVERITIES, d.severity)],
    intervention: () => [labelOf(INTERVENTION_TYPES, d.type), 'to the ' + labelOf(INTERVENTION_RECIPIENTS, d.recipient).toLowerCase()],
    therapy_review: () => [names.length ? names.join(', ') : '', d.next_review_date ? 'next review ' + d.next_review_date : ''],
  }
  return (parts[entry.kind]?.() || []).filter(Boolean).join(' · ')
}
export const outcomeLabel = (entry) => labelOf(OUTCOMES[entry.kind] || [], entry.outcome)
export const optionLabel = labelOf

// Open drug-related problems and interventions, oldest first.
export const openEntries = (entries = []) => entries.filter((e) => e.status === 'open').sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))

// The adverse reactions on record, newest first (shown with the allergies).
export const adverseReactions = (entries = []) => entries.filter((e) => e.kind === 'adr').sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date)))

export function medicationErrorMessage(error, fallback = 'The medication record could not be saved. Check your connection and try again.') {
  const m = String(error?.message || '')
  const said = (code) => {
    const s = m.split(code + ':')[1].trim()
    return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.')
  }
  if (m.includes('MEDICATION_INVALID:')) return said('MEDICATION_INVALID')
  if (m.includes('MEDICATION_LINK:')) return said('MEDICATION_LINK')
  if (/MEDICATION_STALE/.test(m)) return 'This medicine was changed by someone else since you opened it. Reload and try again.'
  if (/MEDICATION_STOPPED/.test(m)) return 'This medicine has been stopped. To take it again, add it as a new medicine.'
  if (/MEDICATION_ENTRY_CLOSED/.test(m)) return 'Its outcome is already recorded. Refresh to see it; add a note to say more.'
  if (/MEDICATION_CONFLICT/.test(m)) return 'This was already saved with other details. Close the form and try again.'
  if (/MEDICATION_NOT_FOUND/.test(m)) return 'That medication record was not found.'
  if (/MEDICATION_FIXED/.test(m)) return 'Medication records cannot be changed or deleted once saved.'
  if (/CLINICAL_PATIENT/.test(m)) return 'That patient was not found in this business.'
  if (/CLINICAL_AUTH|Session expired/i.test(m)) return 'Your session has expired. Sign in again.'
  return fallback
}
