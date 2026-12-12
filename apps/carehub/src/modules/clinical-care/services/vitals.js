// Vital signs: the measure catalogue, what an entry form turns into, flags against adult reference ranges, and the
// series the trend charts draw. Pure functions, no imports, so the database test (apps/carefind) can load this file.
//
// The plausible ranges (min/max: what a real measurement can be, not what is normal) mirror
// pharmacy_vital_reading_normalise in supabase/migrations/carehub_20270309_pharmacy_vitals_follow_ups.sql; the
// database test compares the two at every boundary. Keep them in step.
//
// Flags inform, they do not diagnose. Sources of the thresholds: blood pressure ISH 2020 (normal < 130/85,
// high-normal 130-139/85-89, hypertension >= 140/90, >= 180/110 severe); glucose WHO 2006/ADA (fasting impaired
// 6.1-6.9, diabetes range >= 7.0; 2-hour 7.8-11.0 impaired, >= 11.1 diabetes range; < 3.9 low, < 3.0 very low);
// BMI WHO; HbA1c ADA (5.7-6.4 prediabetes range, >= 6.5 diabetes range); total cholesterol NCEP ATP III (< 5.2
// desirable, 5.2-6.1 borderline, >= 6.2 high); waist WHO/IDF (men 94/102 cm, women 80/88 cm); pulse, respiratory
// rate, temperature and SpO2 by common adult ranges in line with NEWS2 bands.

export const GLUCOSE_CONTEXTS = [
  { key: 'fasting', label: 'Fasting' },
  { key: 'random', label: 'Random' },
  { key: 'post_meal', label: '2 hours after a meal' },
]
export const GLUCOSE_CONTEXT_LABEL = Object.fromEntries(GLUCOSE_CONTEXTS.map((c) => [c.key, c.label]))

// mg/dL per mmol/L.
export const MG_PER_MMOL = { blood_glucose: 18.016, cholesterol_total: 38.67 }

// adultOnly: adult reference ranges do not apply to children, so no flag below 18 years.
export const MEASURES = [
  { key: 'blood_pressure', label: 'Blood pressure', short: 'BP', unit: 'mmHg', min: 40, max: 300, whole: true, min2: 20, max2: 200, adultOnly: true },
  { key: 'blood_glucose', label: 'Blood glucose', short: 'Glucose', units: { 'mmol/L': { min: 0.5, max: 60 }, 'mg/dL': { min: 9, max: 1100 } } },
  { key: 'weight', label: 'Weight', unit: 'kg', min: 0.5, max: 350 },
  { key: 'height', label: 'Height', unit: 'cm', min: 30, max: 250 },
  { key: 'pulse', label: 'Pulse', unit: 'bpm', min: 20, max: 250, whole: true, adultOnly: true },
  { key: 'temperature', label: 'Temperature', short: 'Temp', unit: '°C', min: 30, max: 45 },
  { key: 'respiratory_rate', label: 'Respiratory rate', short: 'Resp. rate', unit: '/min', min: 4, max: 80, whole: true, adultOnly: true },
  { key: 'oxygen_saturation', label: 'Oxygen saturation', short: 'SpO2', unit: '%', min: 50, max: 100, whole: true },
  { key: 'waist', label: 'Waist circumference', short: 'Waist', unit: 'cm', min: 30, max: 250, adultOnly: true },
  { key: 'hba1c', label: 'HbA1c', unit: '%', min: 3, max: 20 },
  { key: 'cholesterol_total', label: 'Total cholesterol', short: 'Cholesterol', units: { 'mmol/L': { min: 1, max: 20 }, 'mg/dL': { min: 39, max: 775 } }, adultOnly: true },
]
export const OTHER_LIMITS = { min: -1000000, max: 1000000, label: 60, unit: 20 }
export const BMI_MEASURE = { key: 'bmi', label: 'BMI', unit: 'kg/m²', derived: true, adultOnly: true }

export const measureByKey = (key) => (key === 'bmi' ? BMI_MEASURE : MEASURES.find((m) => m.key === key) || null)

// The entry form's fields for each measure. The consultation stores the same keys in data.vitals (and weight and
// height in data.client_info), so its Vital signs section is this form.
export const ENTRY_FIELDS = {
  blood_pressure: ['bp_systolic', 'bp_diastolic'],
  blood_glucose: ['glucose', 'glucose_unit', 'glucose_context'],
  weight: ['weight'],
  height: ['height'],
  temperature: ['temp'],
  pulse: ['pulse'],
  respiratory_rate: ['resp_rate'],
  oxygen_saturation: ['spo2'],
  waist: ['waist'],
  hba1c: ['hba1c'],
  cholesterol_total: ['cholesterol', 'cholesterol_unit'],
  other: ['other_label', 'other_value', 'other_unit'],
}
export const ALL_ENTRY_MEASURES = Object.keys(ENTRY_FIELDS)
// The consultation's Vital signs section (weight and height are asked in Patient information, beside the BMI).
export const CONSULTATION_ENTRY_MEASURES = ['blood_pressure', 'blood_glucose', 'temperature', 'pulse', 'respiratory_rate', 'oxygen_saturation']

export const emptyEntry = () => Object.fromEntries(Object.values(ENTRY_FIELDS).flat().map((f) => [f, '']))

const blank = (v) => v === undefined || v === null || String(v).trim() === ''
const fmt = (n) => String(n)

// A number as the database accepts it: a finite JSON number, or a string holding only a decimal number
// (up to 7 digits and 3 decimals). Else null.
export function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string') return null
  const t = v.trim()
  return /^-?[0-9]{1,7}(\.[0-9]{1,3})?$/.test(t) ? Number(t) : null
}

function rangeError(value, min, max, unit, whole) {
  if (value === null) return 'Enter a number.'
  if (value < min || value > max) return `Must be between ${fmt(min)} and ${fmt(max)}${unit ? ' ' + unit : ''}.`
  if (whole && !Number.isInteger(value)) return 'Enter a whole number.'
  return null
}

// One reading as the database takes it → the problem with it, or null. Mirrors pharmacy_vital_reading_normalise.
export function readingError(r) {
  if (!r || typeof r !== 'object') return 'Not a reading.'
  if (r.measure === 'other') {
    const label = String(r.label || '').trim()
    if (!label || label.length > OTHER_LIMITS.label) return 'Name the measurement (up to 60 characters).'
    if (String(r.unit || '').trim().length > OTHER_LIMITS.unit) return 'The unit is too long.'
    return rangeError(parseNumber(r.value), OTHER_LIMITS.min, OTHER_LIMITS.max, String(r.unit || '').trim(), false)
  }
  const m = MEASURES.find((x) => x.key === r.measure)
  if (!m) return 'Unknown measurement.'
  let range = m
  let unit = m.unit
  if (m.units) {
    range = m.units[r.unit]
    unit = r.unit
    if (!range) return 'Choose mmol/L or mg/dL.'
  }
  if (m.key === 'blood_glucose' && !GLUCOSE_CONTEXT_LABEL[r.context]) return 'Choose fasting, random or 2 hours after a meal.'
  const err = rangeError(parseNumber(r.value), range.min, range.max, unit, m.whole)
  if (err) return m.key === 'blood_pressure' ? 'Systolic: ' + err.charAt(0).toLowerCase() + err.slice(1) : err
  if (m.key === 'blood_pressure') {
    const v2 = parseNumber(r.value2)
    if (v2 === null) return 'Enter the diastolic pressure.'
    const e2 = rangeError(v2, m.min2, m.max2, unit, true)
    if (e2) return 'Diastolic: ' + e2.charAt(0).toLowerCase() + e2.slice(1)
    if (v2 >= parseNumber(r.value)) return 'The systolic must be higher than the diastolic.'
  }
  return null
}

// The field a reading's problem is shown beside (readingError's wording names it), so the message sits next to the
// value to correct: the diastolic, the unit or context chosen, the name of an other measurement; else the value.
export function errorFieldFor(measure, message) {
  const m = String(message || '')
  if (measure === 'blood_pressure') return /^Diastolic|diastolic pressure/.test(m) ? 'bp_diastolic' : 'bp_systolic'
  if (measure === 'blood_glucose') return /^Choose mmol/.test(m) ? 'glucose_unit' : /^Choose fasting/.test(m) ? 'glucose_context' : 'glucose'
  if (measure === 'cholesterol_total') return /^Choose mmol/.test(m) ? 'cholesterol_unit' : 'cholesterol'
  if (measure === 'other') return /^Name the measurement/.test(m) ? 'other_label' : /unit is too long/.test(m) ? 'other_unit' : 'other_value'
  return ENTRY_FIELDS[measure]?.[0] || null
}

// Is anything typed for this measure? (A glucose or cholesterol unit chosen with no value is nothing entered.)
function entered(measure, e) {
  if (measure === 'blood_pressure') return !blank(e.bp_systolic) || !blank(e.bp_diastolic)
  if (measure === 'blood_glucose') return !blank(e.glucose)
  if (measure === 'cholesterol_total') return !blank(e.cholesterol)
  if (measure === 'other') return !blank(e.other_label) || !blank(e.other_value)
  return !blank(e[ENTRY_FIELDS[measure][0]])
}

function readingFromEntry(measure, e) {
  const t = (v) => (blank(v) ? '' : String(v).trim())
  switch (measure) {
    case 'blood_pressure': return { measure, value: t(e.bp_systolic), value2: t(e.bp_diastolic) }
    case 'blood_glucose': return { measure, value: t(e.glucose), unit: t(e.glucose_unit), context: t(e.glucose_context) }
    case 'cholesterol_total': return { measure, value: t(e.cholesterol), unit: t(e.cholesterol_unit) }
    case 'other': return { measure, label: t(e.other_label), value: t(e.other_value), unit: t(e.other_unit) }
    default: return { measure, value: t(e[ENTRY_FIELDS[measure][0]]) }
  }
}

// The entry form → the readings to save and the problems, by measure. Only measures with something typed count.
export function readingsFromEntry(entry, measures = ALL_ENTRY_MEASURES) {
  const e = entry || {}
  const readings = []
  const errors = {}
  measures.forEach((measure) => {
    if (!entered(measure, e)) return
    const r = readingFromEntry(measure, e)
    const err = readingError(r)
    if (err) errors[measure] = err
    else readings.push(r)
  })
  return { readings, errors }
}

// The consultation's vital signs (data.vitals and the weight and height in data.client_info) → the problems that
// stop it being signed. Mirrors pharmacy_vitals_from_consultation(data, strict): the old free-text blood pressure is
// never a problem (it is kept as written); text in the glucose field without a unit is (it is the same field).
export function consultationVitalsErrors(data) {
  const v = { ...(data?.vitals || {}) }
  const ci = data?.client_info || {}
  const entry = { ...v, weight: ci.weight, height: ci.height }
  const { errors } = readingsFromEntry(entry, [...CONSULTATION_ENTRY_MEASURES, 'weight', 'height'])
  if (!errors.blood_glucose && !blank(v.glucose) && blank(v.glucose_unit)) errors.blood_glucose = 'Choose mmol/L or mg/dL.'
  return errors
}

// ── Values and units ──────────────────────────────────────────────────────────
export const readingValue = (r) => Number(r?.value)

// A glucose or cholesterol reading in the asked unit (the chart's); others unchanged.
export function inUnit(r, unit) {
  const v = Number(r.value)
  const f = MG_PER_MMOL[r.measure]
  if (!f || !unit || r.unit === unit) return v
  return unit === 'mg/dL' ? Math.round(v * f) : Math.round((v / f) * 10) / 10
}
const toMmol = (r) => inUnit(r, 'mmol/L')

export function bmiValue(weightKg, heightCm) {
  const w = Number(weightKg)
  const h = Number(heightCm) / 100
  if (!(w > 0) || !(h > 0)) return null
  return Math.round((w / (h * h)) * 10) / 10
}

export function formatReading(r) {
  if (!r) return ''
  if (r.measure === 'bmi') return `${fmt(Number(r.value))} kg/m²`
  const unit = r.unit || measureByKey(r.measure)?.unit || ''
  const v = r.measure === 'blood_pressure' ? `${fmt(Number(r.value))}/${fmt(Number(r.value2))}` : fmt(Number(r.value))
  const ctx = r.measure === 'blood_glucose' && r.context ? ` (${(GLUCOSE_CONTEXT_LABEL[r.context] || r.context).toLowerCase()})` : ''
  return `${v}${unit ? (unit === '%' || unit === '°C' ? '' : ' ') + unit : ''}${ctx}`
}

// ── Flags ─────────────────────────────────────────────────────────────────────
// level: very_low | low | normal | raised | high | very_high. Returns null when no adult range applies (a child for
// adult-only measures, or a measure without a reference range).
const flag = (level, label) => ({ level, label })

export function flagFor(r, { ageYears = null, sex = '' } = {}) {
  if (!r) return null
  const m = measureByKey(r.measure)
  if (!m) return null
  if (m.adultOnly && ageYears !== null && ageYears !== undefined && ageYears < 18) return null
  const v = Number(r.value)
  switch (r.measure) {
    case 'blood_pressure': {
      const s = v
      const d = Number(r.value2)
      if (s >= 180 || d >= 110) return flag('very_high', 'Very high')
      if (s >= 140 || d >= 90) return flag('high', 'High')
      if (s >= 130 || d >= 85) return flag('raised', 'High-normal')
      if (s < 90 || d < 60) return flag('low', 'Low')
      return flag('normal', 'Normal')
    }
    case 'blood_glucose': {
      const g = toMmol(r)
      if (g < 3.0) return flag('very_low', 'Very low')
      if (g < 3.9) return flag('low', 'Low')
      if (g >= 16.7) return flag('very_high', 'Very high')
      if (r.context === 'fasting') {
        if (g >= 7.0) return flag('high', 'Diabetes range')
        if (g >= 6.1) return flag('raised', 'Raised')
        return flag('normal', 'Normal')
      }
      if (g >= 11.1) return flag('high', 'Diabetes range')
      if (g >= 7.8) return flag('raised', 'Raised')
      return flag('normal', 'Normal')
    }
    case 'bmi':
      if (v < 18.5) return flag('low', 'Underweight')
      if (v < 25) return flag('normal', 'Healthy weight')
      if (v < 30) return flag('raised', 'Overweight')
      return flag('high', 'Obese')
    case 'pulse':
      if (v < 50) return flag('very_low', 'Very low')
      if (v < 60) return flag('low', 'Low')
      if (v <= 100) return flag('normal', 'Normal')
      if (v <= 130) return flag('high', 'High')
      return flag('very_high', 'Very high')
    case 'temperature':
      if (v < 35) return flag('low', 'Low')
      if (v < 37.5) return flag('normal', 'Normal')
      if (v < 38) return flag('raised', 'Raised')
      if (v < 40) return flag('high', 'Fever')
      return flag('very_high', 'Very high')
    case 'respiratory_rate':
      if (v <= 8) return flag('very_low', 'Very low')
      if (v < 12) return flag('low', 'Low')
      if (v <= 20) return flag('normal', 'Normal')
      if (v <= 24) return flag('raised', 'Raised')
      return flag('high', 'High')
    case 'oxygen_saturation':
      if (v < 92) return flag('very_low', 'Very low')
      if (v < 95) return flag('low', 'Low')
      return flag('normal', 'Normal')
    case 'waist': {
      const male = /^m(ale)?$/i.test(String(sex || '').trim())
      const female = /^f(emale)?$/i.test(String(sex || '').trim())
      if (!male && !female) return null
      const [raised, high] = male ? [94, 102] : [80, 88]
      if (v >= high) return flag('high', 'High')
      if (v >= raised) return flag('raised', 'Raised')
      return flag('normal', 'Normal')
    }
    case 'hba1c':
      if (v >= 6.5) return flag('high', 'Diabetes range')
      if (v >= 5.7) return flag('raised', 'Prediabetes range')
      return flag('normal', 'Normal')
    case 'cholesterol_total': {
      const c = toMmol(r)
      if (c >= 6.2) return flag('high', 'High')
      if (c >= 5.2) return flag('raised', 'Borderline high')
      return flag('normal', 'Desirable')
    }
    default:
      return null
  }
}

// The thresholds a trend chart marks with dashed reference lines, in the chart's unit. Empty when no adult range
// applies. Glucose thresholds depend on when it was taken: contexts (those in the series drawn) choose the lines, so
// a line never disagrees with a reading's flag (fasting: diabetes range from 7.0; random or after a meal: from 11.1).
export function referenceLines(measure, { unit = '', ageYears = null, sex = '', contexts = ['random'] } = {}) {
  const m = measureByKey(measure)
  if (!m || (m.adultOnly && ageYears !== null && ageYears !== undefined && ageYears < 18)) return []
  const conv = (mmol) => (unit === 'mg/dL' ? Math.round(mmol * MG_PER_MMOL[measure]) : mmol)
  switch (measure) {
    case 'blood_pressure': return [{ value: 140, label: 'High systolic 140' }, { value: 90, label: 'High diastolic 90' }]
    case 'blood_glucose': {
      const lines = [{ value: conv(3.9), label: 'Low ' + conv(3.9) }]
      const fasting = contexts.includes('fasting')
      const other = contexts.some((c) => c !== 'fasting')
      if (fasting) lines.push({ value: conv(7.0), label: (other ? 'Fasting high ' : 'High ') + conv(7.0) })
      if (other || !fasting) lines.push({ value: conv(11.1), label: (fasting ? 'Random high ' : 'High ') + conv(11.1) })
      return lines
    }
    case 'bmi': return [{ value: 25, label: 'Overweight 25' }, { value: 30, label: 'Obese 30' }]
    case 'pulse': return [{ value: 60, label: 'Low 60' }, { value: 100, label: 'High 100' }]
    case 'temperature': return [{ value: 38, label: 'Fever 38' }]
    case 'respiratory_rate': return [{ value: 12, label: 'Low 12' }, { value: 20, label: 'High 20' }]
    case 'oxygen_saturation': return [{ value: 95, label: 'Low 95' }]
    case 'hba1c': return [{ value: 5.7, label: 'Prediabetes 5.7' }, { value: 6.5, label: 'Diabetes 6.5' }]
    case 'cholesterol_total': return [{ value: conv(5.2), label: 'Borderline ' + conv(5.2) }, { value: conv(6.2), label: 'High ' + conv(6.2) }]
    case 'waist': {
      const male = /^m(ale)?$/i.test(String(sex || '').trim())
      const female = /^f(emale)?$/i.test(String(sex || '').trim())
      if (!male && !female) return []
      return [{ value: male ? 94 : 80, label: 'Raised ' + (male ? 94 : 80) }]
    }
    default: return []
  }
}

// Age in whole years from a date of birth (YYYY-MM-DD), or null when unknown.
export function ageInYears(dob, today = new Date()) {
  if (!dob) return null
  const b = new Date(dob)
  if (Number.isNaN(b.getTime())) return null
  let age = today.getFullYear() - b.getFullYear()
  if (today.getMonth() < b.getMonth() || (today.getMonth() === b.getMonth() && today.getDate() < b.getDate())) age -= 1
  return age >= 0 ? age : null
}

// ── Series ────────────────────────────────────────────────────────────────────
// Sessions (with their readings) → readings carrying their session's source, link, notes and who recorded them.
export function flattenSessions(sessions = []) {
  const out = []
  sessions.forEach((s) => (s.readings || []).forEach((r) => out.push({
    ...r,
    measured_at: r.measured_at || s.measured_at,
    source: s.source, consultation_id: s.consultation_id, follow_up_id: s.follow_up_id,
    notes: s.notes || '', recorded_by_name: s.recorded_by_name || '',
  })))
  return out
}

// The key a reading is trended under: the measure, or "other:<name>" for a named other measurement.
export const seriesKey = (r) => (r.measure === 'other' ? 'other:' + String(r.label || '').trim().toLowerCase() : r.measure)

const byTime = (a, b) => new Date(a.measured_at) - new Date(b.measured_at) || String(a.id || '').localeCompare(String(b.id || ''))

// Every reading of a series that was not marked entered in error, oldest first. 'bmi' is calculated: each weight with
// the latest height measured at or before it (else the first height after it; an adult's height does not change).
export function seriesFor(readings, key) {
  const valid = readings.filter((r) => !r.voided_at)
  if (key === 'bmi') {
    const heights = valid.filter((r) => r.measure === 'height').sort(byTime)
    if (!heights.length) return []
    return valid.filter((r) => r.measure === 'weight').sort(byTime).map((w) => {
      const before = heights.filter((h) => new Date(h.measured_at) <= new Date(w.measured_at)).pop()
      const h = before || heights[0]
      const value = bmiValue(w.value, h.value)
      return value === null ? null : { ...w, id: 'bmi-' + w.id, measure: 'bmi', value, unit: 'kg/m²', height_cm: Number(h.value) }
    }).filter(Boolean)
  }
  return valid.filter((r) => seriesKey(r) === key).sort(byTime)
}

// The series a patient has data for, in catalogue order (BMI after height, named others last), each with its
// latest and previous readings.
export function latestBySeries(readings) {
  const keys = []
  MEASURES.forEach((m) => {
    if (seriesFor(readings, m.key).length) keys.push(m.key)
    if (m.key === 'height' && seriesFor(readings, 'bmi').length) keys.push('bmi')
  })
  const others = [...new Set(readings.filter((r) => r.measure === 'other' && !r.voided_at).map(seriesKey))].sort()
  return [...keys, ...others].map((key) => {
    const s = seriesFor(readings, key)
    const latest = s[s.length - 1]
    return { key, label: key.startsWith('other:') ? latest.label : measureByKey(key).label, latest, previous: s[s.length - 2] || null, count: s.length }
  })
}

// The change from the previous reading to the latest, in the latest's unit: "+6", "−0.4", "+6/−2" for blood
// pressure, "No change"; '' without a previous reading.
export function changeSince(latest, previous) {
  if (!latest || !previous) return ''
  const diff = (a, b) => Math.round((a - b) * 10) / 10
  const signed = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0')
  if (latest.measure === 'blood_pressure') {
    const s = diff(Number(latest.value), Number(previous.value))
    const d = diff(Number(latest.value2), Number(previous.value2))
    return s === 0 && d === 0 ? 'No change' : `${signed(s)}/${signed(d)}`
  }
  const unit = MG_PER_MMOL[latest.measure] ? latest.unit : ''
  const n = diff(inUnit(latest, unit), inUnit(previous, unit))
  return n === 0 ? 'No change' : signed(n)
}

// The unit a glucose or cholesterol chart is drawn in: that of the latest reading.
export const chartUnit = (series) => (series.length ? series[series.length - 1].unit || '' : '')

// Readings in a period: '3m', '12m' or 'all'.
export function inPeriod(series, period, now = new Date()) {
  if (period === 'all') return series
  const months = period === '3m' ? 3 : 12
  const from = new Date(now)
  from.setMonth(from.getMonth() - months)
  return series.filter((r) => new Date(r.measured_at) >= from)
}

// ── Times typed on the device ─────────────────────────────────────────────────
// A date and time as a datetime-local input holds it (YYYY-MM-DDTHH:MM, the device's local time).
export function toDateTimeInput(date = new Date()) {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

// The problem with a typed time, or null. Mirrors the database: never more than 10 minutes ahead of now (clock
// differences), never before `earliest` (default 1 Jan 2000).
export function dateTimeInputError(value, { now = new Date(), earliest = new Date('2000-01-01T00:00:00Z'), earliestMessage = 'Choose a later date.' } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(value || ''))) return 'Choose the date and time.'
  const t = new Date(value).getTime()
  if (Number.isNaN(t)) return 'Choose the date and time.'
  if (t > new Date(now).getTime() + 10 * 60000) return 'The time cannot be in the future.'
  if (t < new Date(earliest).getTime()) return earliestMessage
  return null
}

// Errors raised by carehub_20270309 for vital signs → what the user reads.
export function vitalsErrorMessage(error, fallback = 'The readings could not be saved. Check your connection and try again.') {
  const m = String(error?.message || '')
  if (m.includes('VITALS_INVALID:')) {
    const t = m.split('VITALS_INVALID:')[1].trim()
    return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.')
  }
  if (/VITALS_CONFLICT/.test(m)) return 'These readings were already saved with other values. Close the form and record them again.'
  if (/VITALS_NOT_FOUND/.test(m)) return 'That reading was not found.'
  if (/VITALS_VOIDED/.test(m)) return 'This reading is already marked as entered in error.'
  if (/VITALS_REASON/.test(m)) return 'Say why the reading is wrong.'
  if (/CLINICAL_PATIENT/.test(m)) return 'That patient was not found in this business.'
  if (/CLINICAL_AUTH|Session expired/i.test(m)) return 'Your session has expired. Sign in again.'
  return fallback
}

// A consultation's blood pressure and glucose as the detail view and the print-out show them: the numbers since
// phase A2, or the text written before it, as written.
export function consultationVitalsText(vt = {}) {
  const v = vt || {}
  const bp = !blank(v.bp_systolic) || !blank(v.bp_diastolic)
    ? `${String(v.bp_systolic || '').trim()}/${String(v.bp_diastolic || '').trim()} mmHg`
    : String(v.bp || '')
  const glucose = !blank(v.glucose) && !blank(v.glucose_unit)
    ? `${String(v.glucose).trim()} ${v.glucose_unit}${v.glucose_context ? ' (' + (GLUCOSE_CONTEXT_LABEL[v.glucose_context] || v.glucose_context).toLowerCase() + ')' : ''}`
    : String(v.glucose || '')
  return { bp, glucose }
}
