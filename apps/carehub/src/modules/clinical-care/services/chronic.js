// Chronic Disease Management (phase A4.2): a patient's long-term conditions with their baseline, care and monitoring
// plan (targets, what is monitored, the review interval, goals) and their reviews over time. Pure functions only: the
// options the forms offer, what each form must hold before saving (the database checks the same and decides), the
// details sent to the database functions, and how saved records read. Docs: Pharmacy-Clinical-Care.md §11.
// Keep the keys and ranges in step with carehub_20270312_pharmacy_chronic_care (the database refuses any other).
import { ADHERENCE_OPTIONS } from './consultationForm'
import { MG_PER_MMOL, chartUnit, measureByKey, seriesFor } from './vitals'
import { splitMedications } from './medications'
import { orderFollowUps } from './followUps'
import { sortProgrammes } from './treatments'

// trends: the vital-signs series drawn on the condition's page (seriesKey of services/vitals), in order.
// readings: the measures its enrolment and review forms ask for. targets: the targets its plan offers.
export const CONDITIONS = [
  { key: 'hypertension', label: 'Hypertension (high blood pressure)', short: 'Hypertension', trends: ['blood_pressure', 'pulse', 'weight'],
    readings: ['blood_pressure', 'pulse', 'weight'], targets: ['bp', 'weight_kg'] },
  { key: 'diabetes', label: 'Diabetes', short: 'Diabetes', trends: ['blood_glucose', 'hba1c', 'blood_pressure', 'weight'],
    readings: ['blood_glucose', 'hba1c', 'blood_pressure', 'weight'], targets: ['glucose_fasting_max', 'glucose_random_max', 'hba1c_max', 'bp', 'weight_kg'] },
  { key: 'asthma', label: 'Asthma', short: 'Asthma', trends: ['other:peak flow', 'oxygen_saturation', 'respiratory_rate'],
    readings: ['other', 'oxygen_saturation', 'pulse', 'respiratory_rate'], targets: ['peak_flow_min'] },
  { key: 'heart_disease', label: 'Cardiovascular (heart) disease', short: 'Heart disease', trends: ['blood_pressure', 'pulse', 'weight', 'cholesterol_total'],
    readings: ['blood_pressure', 'pulse', 'weight', 'cholesterol_total'], targets: ['bp', 'weight_kg'] },
  { key: 'sickle_cell', label: 'Sickle cell disease', short: 'Sickle cell', trends: ['temperature', 'pulse', 'oxygen_saturation'],
    readings: ['temperature', 'pulse', 'oxygen_saturation', 'weight'], targets: ['weight_kg'] },
  { key: 'epilepsy', label: 'Epilepsy', short: 'Epilepsy', trends: ['weight'], readings: ['blood_pressure', 'weight'], targets: ['weight_kg'] },
  { key: 'thyroid', label: 'Thyroid disorder', short: 'Thyroid', trends: ['weight', 'pulse'], readings: ['weight', 'pulse', 'blood_pressure'], targets: ['weight_kg'] },
  { key: 'kidney', label: 'Chronic kidney disease', short: 'Kidney disease', trends: ['blood_pressure', 'weight'],
    readings: ['blood_pressure', 'weight', 'blood_glucose'], targets: ['bp', 'weight_kg'] },
  { key: 'other', label: 'Other chronic condition', short: 'Other', trends: ['blood_pressure', 'weight'], readings: ['blood_pressure', 'blood_glucose', 'weight', 'other'],
    targets: ['bp', 'glucose_fasting_max', 'weight_kg'] },
]
export const conditionByKey = (key) => CONDITIONS.find((c) => c.key === key) || CONDITIONS[CONDITIONS.length - 1]

// The name on the condition's card: "Hypertension", "Diabetes: type 2", "Gout" (an other condition by its name).
export function conditionName(c) {
  const label = t(c?.condition_label)
  if (c?.condition === 'other') return label || 'Other condition'
  return conditionByKey(c?.condition).short + (label ? ': ' + label : '')
}

export const STATUSES = [
  { key: 'active', label: 'Active' },
  { key: 'in_remission', label: 'In remission' },
  { key: 'resolved', label: 'Resolved' },
]
export const STATUS_LABEL = Object.fromEntries(STATUSES.map((s) => [s.key, s.label]))

export const CONTROLS = [
  { key: 'well', label: 'Well controlled' },
  { key: 'partly', label: 'Partly controlled' },
  { key: 'poorly', label: 'Poorly controlled' },
  { key: 'not_assessed', label: 'Not assessed' },
]
export const CONTROL_LABEL = Object.fromEntries(CONTROLS.map((c) => [c.key, c.label]))
export const ADHERENCE_RATINGS = ADHERENCE_OPTIONS

export const INTERVALS = [
  { days: 14, label: 'Every 2 weeks' },
  { days: 30, label: 'Monthly' },
  { days: 60, label: 'Every 2 months' },
  { days: 90, label: 'Every 3 months' },
  { days: 180, label: 'Every 6 months' },
  { days: 365, label: 'Yearly' },
]
export const intervalLabel = (days) => INTERVALS.find((i) => i.days === Number(days))?.label || `Every ${days} days`

// The plan's targets: number fields with the database's ranges (whole: a whole number). 'bp' is the pair.
export const TARGETS = {
  bp_systolic_max: { label: 'Systolic below', unit: 'mmHg', min: 80, max: 250, whole: true },
  bp_diastolic_max: { label: 'Diastolic below', unit: 'mmHg', min: 40, max: 150, whole: true },
  glucose_fasting_max: { label: 'Fasting glucose up to', unit: 'mmol/L', min: 3, max: 20 },
  glucose_random_max: { label: 'Random glucose up to', unit: 'mmol/L', min: 3, max: 30 },
  hba1c_max: { label: 'HbA1c up to', unit: '%', min: 4, max: 14 },
  weight_kg: { label: 'Target weight', unit: 'kg', min: 20, max: 300 },
  peak_flow_min: { label: 'Peak flow at least', unit: 'L/min', min: 50, max: 900, whole: true },
}
export const TARGET_FIELDS = (condition) => conditionByKey(condition).targets.flatMap((k) => (k === 'bp' ? ['bp_systolic_max', 'bp_diastolic_max'] : [k]))

export const LIMITS = { label: 100, diagnosed_by: 120, text: 2000, other_target: 500, reason: 1000, referral_to: 200, note: 4000, note_reason: 500 }

const t = (v) => String(v ?? '').trim()
// A real calendar day written YYYY-MM-DD (the round trip refuses 2026-02-30, which Date.parse accepts).
const isDay = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t(v))) return false
  const d = new Date(t(v) + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t(v)
}
export const addDays = (day, n) => {
  const d = new Date(t(day) + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + Number(n))
  return d.toISOString().slice(0, 10)
}
const num = (v) => (t(v) === '' ? null : Number(t(v).replace(',', '.')))

// ── Targets ──────────────────────────────────────────────────────────────────
// The form holds every target as text; returns the problems by field.
export function targetErrors(form) {
  const e = {}
  for (const [k, def] of Object.entries(TARGETS)) {
    const raw = t(form[k])
    if (!raw) continue
    const n = num(raw)
    if (!Number.isFinite(n)) e[k] = 'Enter a number.'
    else if (n < def.min || n > def.max) e[k] = `Between ${def.min} and ${def.max} ${def.unit}.`
    else if (def.whole && !Number.isInteger(n)) e[k] = 'Enter a whole number.'
  }
  const sys = t(form.bp_systolic_max)
  const dia = t(form.bp_diastolic_max)
  if (!e.bp_systolic_max && !e.bp_diastolic_max) {
    if (!!sys !== !!dia) e[sys ? 'bp_diastolic_max' : 'bp_systolic_max'] = 'Give both the systolic and the diastolic target.'
    else if (sys && num(sys) <= num(dia)) e.bp_systolic_max = 'The systolic target must be higher than the diastolic.'
  }
  if (t(form.other_target).length > LIMITS.other_target) e.other_target = `At most ${LIMITS.other_target} characters.`
  return e
}

export function targetsFromForm(form) {
  const out = {}
  for (const k of Object.keys(TARGETS)) if (t(form[k])) out[k] = num(form[k])
  if (t(form.other_target)) out.other = t(form.other_target)
  return out
}

export const targetsToForm = (targets = {}) => ({
  ...Object.fromEntries(Object.keys(TARGETS).map((k) => [k, targets[k] === undefined || targets[k] === null ? '' : String(targets[k])])),
  other_target: t(targets.other),
})

// "Blood pressure below 140/90 mmHg · Fasting glucose up to 7 mmol/L · Other: walk daily".
export function targetsText(targets = {}) {
  const parts = []
  if (targets.bp_systolic_max != null) parts.push(`Blood pressure below ${targets.bp_systolic_max}/${targets.bp_diastolic_max} mmHg`)
  for (const k of ['glucose_fasting_max', 'glucose_random_max', 'hba1c_max', 'weight_kg', 'peak_flow_min']) {
    if (targets[k] != null) parts.push(`${TARGETS[k].label} ${targets[k]} ${TARGETS[k].unit}`)
  }
  if (t(targets.other)) parts.push(t(targets.other))
  return parts.join(' · ')
}

// The dashed target lines a trend chart adds for the condition, in the chart's unit (glucose may be drawn in mg/dL).
export function targetLines(seriesKey, targets = {}, unit = '') {
  const lines = []
  if (seriesKey === 'blood_pressure' && targets.bp_systolic_max != null) {
    lines.push({ value: Number(targets.bp_systolic_max), label: 'Target ' + targets.bp_systolic_max })
    lines.push({ value: Number(targets.bp_diastolic_max), label: 'Target ' + targets.bp_diastolic_max })
  }
  if (seriesKey === 'blood_glucose') {
    const conv = (v) => (unit === 'mg/dL' ? Math.round(Number(v) * MG_PER_MMOL.blood_glucose) : Number(v))
    if (targets.glucose_fasting_max != null) lines.push({ value: conv(targets.glucose_fasting_max), label: 'Fasting target ' + conv(targets.glucose_fasting_max) })
    if (targets.glucose_random_max != null) lines.push({ value: conv(targets.glucose_random_max), label: 'Random target ' + conv(targets.glucose_random_max) })
  }
  if (seriesKey === 'hba1c' && targets.hba1c_max != null) lines.push({ value: Number(targets.hba1c_max), label: 'Target ' + targets.hba1c_max })
  if (seriesKey === 'weight' && targets.weight_kg != null) lines.push({ value: Number(targets.weight_kg), label: 'Target ' + targets.weight_kg })
  if (seriesKey === 'other:peak flow' && targets.peak_flow_min != null) lines.push({ value: Number(targets.peak_flow_min), label: 'Target ' + targets.peak_flow_min })
  return lines
}

// Whether a reading meets the plan's target: { met, text }, or null when the plan has no target for it.
export function targetCheck(reading, targets = {}) {
  if (!reading) return null
  const v = Number(reading.value)
  const mmol = reading.measure === 'blood_glucose' && reading.unit === 'mg/dL' ? v / MG_PER_MMOL.blood_glucose : v
  const verdict = (met) => ({ met, text: met ? 'Within target' : 'Above target' })
  switch (reading.measure) {
    case 'blood_pressure':
      if (targets.bp_systolic_max == null) return null
      return verdict(v < targets.bp_systolic_max && Number(reading.value2) < targets.bp_diastolic_max)
    case 'blood_glucose': {
      const max = reading.context === 'fasting' ? targets.glucose_fasting_max : targets.glucose_random_max
      return max == null ? null : verdict(Math.round(mmol * 10) / 10 <= max)
    }
    case 'hba1c': return targets.hba1c_max == null ? null : verdict(v <= targets.hba1c_max)
    case 'other':
      if (t(reading.label).toLowerCase() !== 'peak flow' || targets.peak_flow_min == null) return null
      return v >= targets.peak_flow_min ? { met: true, text: 'Within target' } : { met: false, text: 'Below target' }
    default: return null
  }
}

// ── Recording a condition ────────────────────────────────────────────────────
export const EMPTY_CONDITION = {
  condition: '', condition_label: '', diagnosed_date: '', diagnosed_by: '', baseline_notes: '', monitoring: '', goals: '',
  review_interval_days: '30', next_review_date: '', ...targetsToForm(),
}

// conditions: the patient's existing records (an open one of the same condition and detail is refused).
export function conditionErrors(form, today, conditions = []) {
  const e = targetErrors(form)
  if (!CONDITIONS.some((c) => c.key === form.condition)) e.condition = 'Choose the condition.'
  if (form.condition === 'other' && !t(form.condition_label)) e.condition_label = 'Name the condition.'
  if (t(form.condition_label).length > LIMITS.label) e.condition_label = `At most ${LIMITS.label} characters.`
  if (!e.condition && !e.condition_label && conditions.some((c) => c.status !== 'resolved' && c.condition === form.condition
    && t(c.condition_label).toLowerCase() === t(form.condition_label).toLowerCase())) {
    e.condition = 'This condition is already on the patient’s list. Review it or change its plan there.'
  }
  Object.assign(e, planFieldErrors(form, today))
  if (t(form.baseline_notes).length > LIMITS.text) e.baseline_notes = `At most ${LIMITS.text} characters.`
  return e
}

function planFieldErrors(form, today) {
  const e = {}
  if (t(form.diagnosed_date) && (!isDay(form.diagnosed_date) || t(form.diagnosed_date) > today || t(form.diagnosed_date) < '1900-01-01')) {
    e.diagnosed_date = 'Choose a date up to today.'
  }
  if (t(form.diagnosed_by).length > LIMITS.diagnosed_by) e.diagnosed_by = `At most ${LIMITS.diagnosed_by} characters.`
  for (const k of ['monitoring', 'goals']) if (t(form[k]).length > LIMITS.text) e[k] = `At most ${LIMITS.text} characters.`
  const days = Number(t(form.review_interval_days))
  if (!t(form.review_interval_days) || !Number.isInteger(days) || days < 7 || days > 365) e.review_interval_days = 'Choose a review interval of 7 to 365 days.'
  if (t(form.next_review_date) && (!isDay(form.next_review_date) || t(form.next_review_date) < today || t(form.next_review_date) > addDays(today, 366))) {
    e.next_review_date = 'Choose a date from today, within a year.'
  }
  return e
}

// readings: those taken now (services/vitals readingsFromEntry), saved with the record under sessionId.
export function conditionDetails(form, readings = [], sessionId = '') {
  const d = { condition: form.condition, review_interval_days: Number(t(form.review_interval_days)) }
  for (const k of ['condition_label', 'diagnosed_date', 'diagnosed_by', 'baseline_notes', 'monitoring', 'goals', 'next_review_date']) {
    if (t(form[k])) d[k] = t(form[k])
  }
  const targets = targetsFromForm(form)
  if (Object.keys(targets).length) d.targets = targets
  if (readings.length) { d.readings = readings; d.vital_session_id = sessionId }
  return d
}

// ── Changing the plan or the status ──────────────────────────────────────────
export const planToForm = (c) => ({
  condition_label: c.condition_label || '', diagnosed_date: c.diagnosed_date || '', diagnosed_by: c.diagnosed_by || '',
  monitoring: c.monitoring || '', goals: c.goals || '', review_interval_days: String(c.review_interval_days || ''),
  next_review_date: c.next_review_date || '', ...targetsToForm(c.targets), reason: '',
})

const sameTargets = (a = {}, b = {}) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

// What the form changes, compared with the condition as saved (targets are sent whole when any changed).
export function planDetails(c, form) {
  const d = {}
  for (const k of ['condition_label', 'diagnosed_by', 'monitoring', 'goals']) if (t(form[k]) !== t(c[k])) d[k] = t(form[k])
  if (t(form.diagnosed_date) !== t(c.diagnosed_date)) d.diagnosed_date = t(form.diagnosed_date) || null
  if (Number(t(form.review_interval_days)) !== Number(c.review_interval_days)) d.review_interval_days = Number(t(form.review_interval_days))
  if (t(form.next_review_date) && t(form.next_review_date) !== t(c.next_review_date)) d.next_review_date = t(form.next_review_date)
  const targets = targetsFromForm(form)
  if (!sameTargets(targets, c.targets || {})) d.targets = targets
  return d
}

export function planErrors(c, form, today) {
  const e = { ...targetErrors(form), ...planFieldErrors(form, today) }
  if (c.condition === 'other' && !t(form.condition_label)) e.condition_label = 'Name the condition.'
  if (t(form.condition_label).length > LIMITS.label) e.condition_label = `At most ${LIMITS.label} characters.`
  if (!t(form.reason)) e.reason = 'Give the reason for the change.'
  else if (t(form.reason).length > LIMITS.reason) e.reason = `At most ${LIMITS.reason} characters.`
  if (!Object.keys(e).length && !Object.keys(planDetails(c, form)).length) e.form = 'Change at least one detail of the plan.'
  return e
}

export function statusErrors(c, form) {
  const e = {}
  if (!STATUSES.some((s) => s.key === form.status) || form.status === c.status) e.status = 'Choose the new status.'
  if (!t(form.reason)) e.reason = 'Give the reason for the change.'
  else if (t(form.reason).length > LIMITS.reason) e.reason = `At most ${LIMITS.reason} characters.`
  return e
}

// What a change was, in words.
const FIELD_LABEL = { condition_label: 'Detail', diagnosed_date: 'Diagnosed', diagnosed_by: 'Diagnosed by', monitoring: 'Monitoring',
  goals: 'Goals', review_interval_days: 'Review', next_review_date: 'Next review', targets: 'Targets' }
const fieldValue = (k, v) => {
  if (k === 'targets') return targetsText(v || {}) || '(none)'
  if (k === 'review_interval_days') return intervalLabel(v).toLowerCase()
  if (k === 'status') return STATUS_LABEL[v] || v
  return t(v) || '(none)'
}
export function changeText(c) {
  if (c.action === 'created') return 'Recorded'
  if (c.action === 'status_changed') return `Status: ${fieldValue('status', c.before?.status)} → ${fieldValue('status', c.after?.status)}`
  return Object.keys(c.after || {}).map((k) => `${FIELD_LABEL[k] || k}: ${fieldValue(k, c.before?.[k])} → ${fieldValue(k, c.after[k])}`).join('; ')
}

// ── Reviews ──────────────────────────────────────────────────────────────────
export const EMPTY_REVIEW = {
  review_date: '', control: '', adherence: '', symptoms: '', lifestyle: '', education: '', interventions: '', medication_entry_ids: [],
  referral_to: '', referral_reason: '', outcome: '', next_review_date: '',
}

// The next review a review sets unless another date is chosen: its date plus the plan's interval.
export const defaultNextReview = (c, reviewDate) => addDays(reviewDate, c.review_interval_days)

export function reviewErrors(c, form, today) {
  const e = {}
  const date = t(form.review_date) || today
  if (!isDay(date) || date > today || date < addDays(today, -366)) e.review_date = 'Choose a date within the last year, up to today.'
  if (!CONTROLS.some((x) => x.key === form.control)) e.control = 'Choose how well the condition is controlled.'
  if (form.adherence && !ADHERENCE_RATINGS.includes(form.adherence)) e.adherence = 'Choose how well the patient takes the medicines.'
  const next = t(form.next_review_date)
  if (next && (!isDay(next) || next <= date || next < today || next > addDays(today, 366))) e.next_review_date = 'Choose a date after this review, from today, within a year.'
  if (!next && !e.review_date && defaultNextReview(c, date) < today) e.next_review_date = 'Choose the next review: the usual interval from this date has passed.'
  for (const k of ['symptoms', 'lifestyle', 'education', 'interventions', 'outcome']) if (t(form[k]).length > LIMITS.text) e[k] = `At most ${LIMITS.text} characters.`
  if (t(form.referral_to).length > LIMITS.referral_to) e.referral_to = `At most ${LIMITS.referral_to} characters.`
  if (t(form.referral_reason).length > LIMITS.reason) e.referral_reason = `At most ${LIMITS.reason} characters.`
  if (t(form.referral_to) && !t(form.referral_reason)) e.referral_reason = 'Give the reason for the referral.'
  if (!t(form.referral_to) && t(form.referral_reason)) e.referral_to = 'Say who the patient is referred to.'
  if ((form.medication_entry_ids || []).length > 20) e.medication_entry_ids = 'Link at most 20 medication records.'
  return e
}

export function reviewDetails(form, readings = [], sessionId = '') {
  const d = { control: form.control }
  for (const k of ['review_date', 'adherence', 'symptoms', 'lifestyle', 'education', 'interventions', 'referral_to', 'referral_reason', 'outcome', 'next_review_date']) {
    if (t(form[k])) d[k] = t(form[k])
  }
  if ((form.medication_entry_ids || []).length) d.medication_entry_ids = [...form.medication_entry_ids]
  if (readings.length) { d.readings = readings; d.vital_session_id = sessionId }
  return d
}

export const sortReviews = (reviews = []) => reviews.slice()
  .sort((a, b) => String(b.review_date).localeCompare(String(a.review_date)) || String(b.created_at).localeCompare(String(a.created_at)))

// ── Lists ────────────────────────────────────────────────────────────────────
// When the next review is: overdue (before today), due (within `soon` days) or later. Resolved conditions have none.
export function reviewState(c, today, soon = 7) {
  if (!c || c.status === 'resolved' || !c.next_review_date) return null
  if (c.next_review_date < today) return 'overdue'
  if (c.next_review_date <= addDays(today, soon)) return 'due'
  return 'later'
}

// Open first (active before in remission, then by name), resolved last.
export function splitConditions(list = []) {
  const byName = (a, b) => conditionName(a).localeCompare(conditionName(b))
  const rank = { active: 0, in_remission: 1 }
  return {
    open: list.filter((c) => c.status !== 'resolved').sort((a, b) => rank[a.status] - rank[b.status] || byName(a, b)),
    resolved: list.filter((c) => c.status === 'resolved').sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || byName(a, b)),
  }
}

// The business's reviews due by `until`, overdue first (oldest first).
export const dueList = (list = []) => list.filter((c) => c.status !== 'resolved')
  .sort((a, b) => String(a.next_review_date).localeCompare(String(b.next_review_date)) || conditionName(a).localeCompare(conditionName(b)))

export function chronicErrorMessage(error, fallback = 'The chronic care record could not be saved. Check your connection and try again.') {
  const m = String(error?.message || '')
  const said = (code) => {
    const s = m.split(code + ':')[1].trim()
    return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.')
  }
  if (m.includes('CHRONIC_INVALID:')) return said('CHRONIC_INVALID')
  if (m.includes('VITALS_INVALID:')) return said('VITALS_INVALID')
  if (/CHRONIC_LINK/.test(m)) return 'A linked medication record is not this patient’s. Choose again.'
  if (/CHRONIC_STALE/.test(m)) return 'This condition was changed by someone else since you opened it. Reload and try again.'
  if (/CHRONIC_DUPLICATE/.test(m)) return 'This condition is already on the patient’s list. Review it or change its plan there.'
  if (/CHRONIC_RESOLVED/.test(m)) return 'This condition is resolved. Make it active again first.'
  if (/CHRONIC_CONFLICT|VITALS_CONFLICT/.test(m)) return 'This was already saved with other details. Close the form and try again.'
  if (/CHRONIC_NOT_FOUND/.test(m)) return 'That chronic care record was not found.'
  if (/CHRONIC_FIXED/.test(m)) return 'Chronic care records cannot be changed or deleted once saved.'
  if (/CLINICAL_PATIENT/.test(m)) return 'That patient was not found in this business.'
  if (/CLINICAL_AUTH|Session expired/i.test(m)) return 'Your session has expired. Sign in again.'
  return fallback
}

// ── Readings taken with a condition ──────────────────────────────────────────
// The readings form starts with the peak flow named for asthma (the measure its plan targets); a name alone, with no
// value typed, is not a reading.
export const PEAK_FLOW = { label: 'Peak flow', unit: 'L/min' }
export const startEntry = (condition, empty) => (condition === 'asthma' ? { ...empty, other_label: PEAK_FLOW.label, other_unit: PEAK_FLOW.unit } : empty)
export const effectiveEntry = (e) => (!t(e.other_value) && t(e.other_label) === PEAK_FLOW.label ? { ...e, other_label: '', other_unit: '' } : e)

// The condition's trends from the patient's readings (services/vitals flattenSessions): each series of the condition
// with data, with the chart's unit, the plan's target lines and whether the latest reading meets its target.
export function conditionTrends(c, readings = []) {
  return conditionByKey(c?.condition).trends.map((key) => {
    const series = seriesFor(readings, key)
    if (!series.length) return null
    const unit = chartUnit(series)
    const latest = series[series.length - 1]
    const measure = key.startsWith('other:') ? 'other' : key
    return { key, measure, label: key.startsWith('other:') ? latest.label : measureByKey(key).label, series,
      unit: MG_PER_MMOL[key] ? unit : '', targets: targetLines(key, c.targets, unit), latest, check: targetCheck(latest, c.targets) }
  }).filter(Boolean)
}

// ── Records linked to a condition ────────────────────────────────────────────
// Medicines, follow-ups and treatment programmes name their condition in free text (a medicine's indication, a
// follow-up's condition and reason, a programme's condition and title), so the condition page finds them by the words
// a pharmacist writes for it. Whole words only: "dm" matches "DM type 2", never "admitted". A named other condition
// is found by its name. Hard links count as well: medicines named in the medication records linked to the condition's
// reviews, and follow-ups and medicines that belong to a programme found here.
export const CONDITION_TERMS = {
  hypertension: ['hypertension', 'hypertensive', 'high blood pressure', 'blood pressure', 'hbp', 'htn', 'bp'],
  diabetes: ['diabetes', 'diabetic', 'dm', 't1dm', 't2dm', 'blood sugar', 'hyperglycaemia', 'hyperglycemia'],
  asthma: ['asthma', 'asthmatic', 'wheeze', 'wheezing'],
  heart_disease: ['heart', 'cardiac', 'cardiovascular', 'cvd', 'angina', 'ihd', 'chd', 'heart failure', 'arrhythmia'],
  sickle_cell: ['sickle', 'sickle cell', 'scd', 'sca'],
  epilepsy: ['epilepsy', 'epileptic', 'seizure', 'seizures', 'convulsion', 'convulsions'],
  thyroid: ['thyroid', 'hypothyroid', 'hypothyroidism', 'hyperthyroid', 'hyperthyroidism', 'goitre', 'goiter'],
  kidney: ['kidney', 'renal', 'ckd', 'nephropathy'],
  other: [],
}

const words = (v) => ' ' + String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' '

// The words that name the condition: its own terms, and for an other condition its name.
export function conditionTerms(c) {
  const own = CONDITION_TERMS[c?.condition] || []
  const label = c?.condition === 'other' ? [t(c?.condition_label)] : []
  return [...new Set([...own, ...label].map((w) => words(w)).filter((w) => w.trim()))]
}

// Whether any of the texts names the condition.
export function mentionsCondition(c, ...texts) {
  const terms = conditionTerms(c)
  if (!terms.length) return false
  return texts.some((x) => {
    const text = words(x)
    return text.trim() !== '' && terms.some((w) => text.includes(w))
  })
}

// The patient's records linked to one condition, each list in the order its own screen uses.
// medications: { medications, entries } as the medication repository returns them; followUps and programmes: lists.
export function linkedRecords(c, { medications = [], entries = [], followUps = [], programmes = [] } = {}, today) {
  const reviewed = new Set((c?.reviews || []).flatMap((r) => r.medication_entry_ids || []))
  const fromEntries = new Set(entries.filter((e) => reviewed.has(e.id)).flatMap((e) => e.medication_ids || []))
  const progs = programmes.filter((p) => mentionsCondition(c, p.condition, p.title))
  const progIds = new Set(progs.map((p) => p.id))
  const meds = medications.filter((m) => fromEntries.has(m.id) || (m.programme_id && progIds.has(m.programme_id)) || mentionsCondition(c, m.indication))
  const fus = followUps.filter((f) => (f.programme_id && progIds.has(f.programme_id)) || mentionsCondition(c, f.condition, f.reason))
  const { current, previous } = splitMedications(meds)
  return { medications: [...current, ...previous], followUps: orderFollowUps(fus, today), programmes: sortProgrammes(progs, today) }
}
