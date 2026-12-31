// The choices of NAFDAC's e-Reporting form, and CareFindHub's value for each.
//
//   value   what CareFindHub stores
//   label   what a person reads in CareFindHub
//   nafdac  the exact text of the option on NAFDAC's form, or null when none is known to mean the same. The mapping never guesses:
//           a stored value whose `nafdac` is null stops an automated submission and is given to a person.
//
// Read on 2026-12-31 from the definition the form itself loads (see checklist.js).

const same = (value, label) => ({ value, label, nafdac: label })
const unverified = (value, label) => ({ value, label, nafdac: null })

export const SEXES = [same('male', 'Male'), same('female', 'Female'), same('unknown', 'Unknown')]

export const AGE_UNITS = [same('year', 'Year'), same('month', 'Month'), same('week', 'Week'), same('day', 'Day'), same('hour', 'Hour')]

// For a reaction the form also has Second, which CareFindHub does not offer.
export const DURATION_UNITS = [...AGE_UNITS, same('minute', 'Minute')]

export const PROFESSIONS = [
  same('physician', 'Physician'), same('pharmacist', 'Pharmacist'), same('other_hcp', 'Other Health Professional'),
  same('consumer', 'Consumer or other Non-Health Professional'),
]
// Values earlier forms stored. They are kept as they were chosen, and belong to one of the four on NAFDAC's form.
const EARLIER_PROFESSIONS = [
  { value: 'nurse', label: 'Nurse', nafdac: 'Other Health Professional' },
  { value: 'caregiver', label: 'Caregiver / family member', nafdac: 'Consumer or other Non-Health Professional' },
  { value: 'lawyer', label: 'Lawyer', nafdac: 'Consumer or other Non-Health Professional' },
]
export const ALL_PROFESSIONS = [...PROFESSIONS, ...EARLIER_PROFESSIONS]

// Stored as its text, which is the form's.
export const ROUTES = [
  'Oral', 'Injection into muscle (Intramuscular)', 'Injection into vein (Intravenous)', 'Injection under skin (Subcutaneous)',
  'Inhalation (Respiratory)', 'Into eye (Ophthalmic)', 'Nasal', 'Onto skin (Cutaneous)',
  'Rectal', 'Vaginal', 'Other', 'Unknown',
].map((x) => same(x, x))
// What CareHub's form stored before. "Topical" can mean more than the skin, so it is left to a person.
const EARLIER_ROUTES = [
  { value: 'IV', label: 'IV', nafdac: 'Injection into vein (Intravenous)' },
  { value: 'IM', label: 'IM', nafdac: 'Injection into muscle (Intramuscular)' },
  { value: 'Inhalation', label: 'Inhalation', nafdac: 'Inhalation (Respiratory)' },
  { value: 'Subcutaneous', label: 'Subcutaneous', nafdac: 'Injection under skin (Subcutaneous)' },
  { value: 'Ophthalmic', label: 'Ophthalmic', nafdac: 'Into eye (Ophthalmic)' },
  unverified('Topical', 'Topical'),
]
export const ALL_ROUTES = [...ROUTES, ...EARLIER_ROUTES]

export const MEDICINE_ACTIONS = [
  same('stopped', 'Stopped taking the medicine'), same('dose_reduced', 'Dose reduced'), same('dose_increased', 'Dose increased'),
  same('dose_not_changed', 'Dose not changed'), same('unknown', 'Unknown'), same('not_applicable', 'Not applicable'),
]

export const REACTION_OUTCOMES = [
  { value: 'recovered', label: 'Recovered', nafdac: 'Recovered/Resolved' }, { value: 'recovering', label: 'Recovering', nafdac: 'Recovering/Resolving' },
  { value: 'not_recovered', label: 'Not recovered', nafdac: 'Not Recovered/Not Resolved' },
  { value: 'recovered_with_sequelae', label: 'Recovered with sequelae', nafdac: 'Recovered with some lasting effects' }, same('fatal', 'Fatal'), same('unknown', 'Unknown'),
]

// By the key of SERIOUSNESS_CRITERIA, in the order of the form.
export const SERIOUSNESS_LABELS = {
  life_threatening: 'Life threatening',
  death: 'Death',
  hospitalization: 'Caused/prolonged hospitalisation',
  disability: 'Disabling/incapacitating',
  congenital_anomaly: 'Congenital anomaly/birth defect',
  other_medically_important: 'Other medically important condition',
}

export const optionLabel = (options, value) => options.find((o) => o.value === value)?.label || (value ? String(value).replace(/_/g, ' ') : '')
// The choices to offer, with a stored value that is no longer one of them kept selectable: opening a report must not change it.
export const withStored = (options, value) => (!value || options.some((o) => o.value === value) ? options : [...options, { value, label: optionLabel([...ALL_PROFESSIONS, ...ALL_ROUTES], value), nafdac: null }])

export const durationText = (row) => {
  const v = row?.duration_value
  if (v !== null && v !== undefined && v !== '') return `${v} ${row.duration_unit || '(unit not recorded)'}${Number(v) === 1 || !row.duration_unit ? '' : 's'}`
  return row?.duration || ''
}
// An age saved before the unit was asked says so: it is not assumed to be in years.
export const ageText = (row) => {
  const v = row?.patient_age
  if (v === null || v === undefined || v === '') return ''
  return row.patient_age_unit ? `${v} ${row.patient_age_unit}${Number(v) === 1 ? '' : 's'}` : `${v} (unit not recorded)`
}
