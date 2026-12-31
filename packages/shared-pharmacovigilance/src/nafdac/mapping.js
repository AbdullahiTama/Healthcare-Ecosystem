// A CareFindHub report as the answers of NAFDAC's e-Reporting form.
//
// Nothing is guessed, translated or left out in silence:
//   issues  stop an automated submission. Each names the field, for a person to settle:
//             missing     an answer the report must have
//             invalid     an answer that cannot be right (an end before its start)
//             unmappable  an answer the form has no known place for
//             unverified  an answer with no option on the form that is known to mean the same
//   gaps    answers that were not given. The form is left empty there.
// An issue's `recorded` is what the report holds, for the person who settles it. safeIssues() is the same list without it.
import { assessSeriousness } from '../seriousness.js'
import { COUNTRIES } from './countries.js'
import { AGE_UNITS, ALL_PROFESSIONS, ALL_ROUTES, DURATION_UNITS, MEDICINE_ACTIONS, REACTION_OUTCOMES, SERIOUSNESS_LABELS, SEXES } from './options.js'

export const NAFDAC_FORM_VERSION = 'ng-adr-2026-12-31' // the day its definition was read
export const NAFDAC_MAPPING_VERSION = 'nafdac-mapping-2'

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const blank = (v) => v === null || v === undefined || String(v).trim() === ''
const text = (v) => (blank(v) ? null : String(v)) // as written: wording is never touched
const join = (sep, ...parts) => parts.filter((p) => !blank(p)).join(sep) || null

function isoDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v))
  if (!m) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/**
 * @param {{report: object, products?: object[], meds?: object[], reactions?: object[]}} bundle database rows. `products` are the
 *   suspected medicines and `meds` the others: the form's "Probably causing the reaction" is which of the two a medicine is in.
 * @param {{today?: string}} opts today as YYYY-MM-DD, to refuse dates that have not happened
 */
export function mapToNafdac({ report, products = [], meds = [], reactions = [] }, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const r = report || {}
  const issues = []
  const gaps = []
  const at = (section, index) => {
    const add = (code, field, label, message, recorded = null) => issues.push({ code, section, index, field, label, message, recorded })
    const gap = (field, label) => { gaps.push({ section, index, field, label }); return null }
    return {
      add, gap,
      free: (row, field, label) => text(row[field]) ?? gap(field, label),
      choice(options, value, field, label) {
        if (blank(value)) return gap(field, label)
        const o = options.find((x) => x.value === value)
        if (o?.nafdac) return o.nafdac
        if (o) add('unverified', field, label, 'No option on NAFDAC’s form is known to mean the same.', o.label)
        else add('unmappable', field, label, 'This answer is not one of the options of NAFDAC’s form.', String(value))
        return null
      },
      date(row, field, label) {
        if (blank(row[field])) return gap(field, label)
        if (!isoDate(row[field])) { add('invalid', field, label, 'This is not a complete date.', String(row[field])); return null }
        if (row[field] > today) { add('invalid', field, label, 'This date has not happened yet.', row[field]); return null }
        return row[field]
      },
      number(value, field, label) {
        if (blank(value)) return gap(field, label)
        const n = Number(value)
        if (Number.isFinite(n) && n >= 0) return n
        add('invalid', field, label, 'This is not a number.', String(value))
        return null
      },
      duration(row, label) {
        if (blank(row.duration_value)) {
          if (!blank(row.duration)) add('unmappable', 'duration_value', label, 'The duration is in words. The form needs a number and a unit.', String(row.duration))
          else if (!blank(row.duration_unit)) add('missing', 'duration_value', label, 'There is a unit without a number.')
          else gap('duration_value', label)
          return { durationValue: null, durationUnit: null }
        }
        const durationValue = this.number(row.duration_value, 'duration_value', label)
        if (blank(row.duration_unit)) add('missing', 'duration_unit', `${label} unit`, 'The duration has no unit.')
        return { durationValue, durationUnit: blank(row.duration_unit) ? null : this.choice(DURATION_UNITS, row.duration_unit, 'duration_unit', `${label} unit`) }
      },
      order(start, end, field, label) { if (start && end && end < start) add('invalid', field, label, 'The end is before the start.', end) },
    }
  }

  // A. Patient
  const p = at('patient', null)
  if (blank(r.patient_identifier)) p.add('missing', 'patient_identifier', 'Initials', 'The patient’s initials are missing.')
  if (blank(r.patient_gender)) p.add('missing', 'patient_gender', 'Sex', 'The patient’s sex is missing.')
  const patient = {
    initials: text(r.patient_identifier),
    sex: blank(r.patient_gender) ? null : p.choice(SEXES, String(r.patient_gender).toLowerCase(), 'patient_gender', 'Sex'),
    pregnant: r.patient_gender === 'female' || r.patient_pregnant ? r.patient_pregnant ?? null : null,
    lactating: r.patient_gender === 'female' || r.patient_lactating ? r.patient_lactating ?? null : null,
    weightKg: p.number(r.patient_weight_kg, 'patient_weight_kg', 'Weight (kg)'),
    dateOfBirth: p.date(r, 'patient_dob', 'Date of birth'),
    age: p.number(r.patient_age, 'patient_age', 'Age at time of reaction'),
    ageUnit: null,
    country: null,
  }
  if (blank(r.patient_age) && blank(r.patient_dob)) p.add('missing', 'patient_age', 'Age or date of birth', 'Give a complete date of birth, or an age with its unit.', text(r.patient_age_group))
  if (!blank(r.patient_age)) {
    if (blank(r.patient_age_unit)) p.add('missing', 'patient_age_unit', 'Age unit', 'The age has no unit. It is not assumed to be in years.', String(r.patient_age))
    else patient.ageUnit = p.choice(AGE_UNITS, r.patient_age_unit, 'patient_age_unit', 'Age unit')
  }
  // The form shows the two only after Female, as boxes: No and not answered are both an empty box there.
  if (r.patient_gender !== 'female' && (r.patient_pregnant || r.patient_lactating)) p.add('invalid', 'patient_pregnant', 'Pregnant or lactating', 'The patient is not recorded as female.')
  // Left empty, the form would keep the country it starts with, and the report would say something nobody did.
  if (blank(r.reaction_country)) p.add('missing', 'reaction_country', 'Country where the reaction started', 'Not recorded. The form starts with a country already chosen: check it.')
  else patient.country = p.choice(COUNTRIES, r.reaction_country, 'reaction_country', 'Country where the reaction started')

  // B. What happened
  const description = text(r.case_narrative_summary)
  if (!description) at('description', null).add('missing', 'case_narrative_summary', 'What happened', 'The form needs a description of what happened.')
  if (!reactions.length) at('reactions', null).add('missing', 'reaction_description', 'Reaction', 'There is no reaction.')
  const mappedReactions = reactions.map((x, i) => {
    const f = at('reactions', i)
    if (blank(x.reaction_description)) f.add('missing', 'reaction_description', 'Reaction', 'The reaction is not described.')
    if (blank(x.onset_date)) f.add('missing', 'onset_date', 'Reaction start', 'The form needs the day the reaction started.')
    const { serious, met } = assessSeriousness([x])
    if (serious === null) f.add('missing', 'seriousness', 'Serious', 'Whether this reaction was serious is not established. The form asks for Yes or No.')
    const out = {
      reaction: text(x.reaction_description),
      startDate: blank(x.onset_date) ? null : f.date(x, 'onset_date', 'Reaction start'),
      endDate: f.date(x, 'end_date', 'Reaction end'),
      ...f.duration(x, 'Reaction duration'),
      outcome: f.choice(REACTION_OUTCOMES, x.outcome, 'outcome', 'Outcome'),
      serious: serious === null ? null : serious ? 'Yes' : 'No',
      // Only for a serious reaction: the form shows them after Yes.
      criteria: serious ? Object.keys(SERIOUSNESS_LABELS).filter((k) => met.some((m) => m.key === k)).map((k) => SERIOUSNESS_LABELS[k]) : [],
      otherDetail: null,
    }
    if (out.criteria.includes(SERIOUSNESS_LABELS.other_medically_important)) out.otherDetail = f.free(x, 'seriousness_other_detail', 'Other medically important condition')
    f.order(out.startDate, out.endDate, 'end_date', 'Reaction end')
    return out
  })

  // C. Medicines: the suspected ones first
  const all = [
    ...products.map((m) => ({ ...m, suspected: true, medicine: m.product_brand_name, end: 'stop_date' })),
    ...meds.map((m) => ({ ...m, suspected: false, medicine: m.name, end: 'end_date' })),
  ]
  if (!products.length) at('medicines', null).add('missing', 'medicines', 'Medicine', 'No medicine is marked as probably causing the reaction.')
  const medicines = all.map((m, i) => {
    const f = at('medicines', i)
    if (blank(m.medicine)) f.add('missing', 'name', 'Medicine name', 'The medicine has no name.')
    const out = {
      name: text(m.medicine),
      suspected: m.suspected,
      producer: f.free(m, 'manufacturer', 'Producer'),
      batch: f.free(m, 'batch_lot_number', 'Batch number'),
      dosage: join(', ', m.dose, m.frequency) ?? f.gap('dose', 'Dosage'),
      route: f.choice(ALL_ROUTES, m.route, 'route', 'Route'),
      startDate: f.date(m, 'start_date', 'Medicine start'),
      endDate: f.date(m, m.end, 'Medicine end'),
      ...f.duration(m, 'Medicine duration'),
      reason: f.free(m, 'indication', 'Reason for use'),
      actionTaken: f.choice(MEDICINE_ACTIONS, m.action_taken, 'action_taken', 'Action taken'),
    }
    f.order(out.startDate, out.endDate, m.end, 'Medicine end')
    return out
  })

  // D. Two separate answers
  const history = join('\n', r.patient_medical_history, r.comorbidities)
  const comments = text(r.additional_comments)

  // E. Reporter
  const w = at('reporter', null)
  if (blank(r.reporter_qualification)) w.add('missing', 'reporter_qualification', 'Profession', 'The reporter’s profession is missing.')
  const reporter = {
    profession: blank(r.reporter_qualification) ? null : w.choice(ALL_PROFESSIONS, r.reporter_qualification, 'reporter_qualification', 'Profession'),
    givenName: w.free(r, 'reporter_given_name', 'Given name'),
    familyName: w.free(r, 'reporter_family_name', 'Family name'),
    healthFacility: w.free(r, 'reporter_facility_name', 'Health facility'),
    email: w.free(r, 'reporter_email', 'E-mail'),
    telephone: w.free(r, 'reporter_phone', 'Telephone'),
    emailReceipt: r.reporter_email_receipt === true,
  }
  if (!reporter.givenName && !reporter.familyName && !blank(r.reporter_name)) {
    w.add('unmappable', 'reporter_name', 'Reporter name', 'The name is in one piece. The form asks for the given and the family name.', String(r.reporter_name))
  }
  if (!reporter.email && !reporter.telephone) w.add('missing', 'reporter_phone', 'Telephone or e-mail', 'The form needs a telephone number or an e-mail address.')
  if (reporter.email && !EMAIL.test(reporter.email.trim())) w.add('invalid', 'reporter_email', 'E-mail', 'This is not an e-mail address.', reporter.email)
  if (reporter.emailReceipt && !reporter.email) w.add('missing', 'reporter_email', 'E-mail', 'A receipt by e-mail was asked for, without an e-mail address.')

  return { formVersion: NAFDAC_FORM_VERSION, mappingVersion: NAFDAC_MAPPING_VERSION, patient, description, reactions: mappedReactions, medicines, history, comments, reporter, issues, gaps, ready: issues.length === 0 }
}

// For logs and the database: which field and why, never what the report says.
export const safeIssues = (mapping) => mapping.issues.map(({ code, section, index, field }) => ({ code, section, index, field }))
export const issueSummary = (mapping) => {
  const s = safeIssues(mapping).map((i) => `${i.code}:${i.section}${i.index === null ? '' : `[${i.index}]`}.${i.field}`).join(' ')
  return s.length > 300 ? `${s.slice(0, 280).replace(/ \S*$/, '')} … ${mapping.issues.length} in all` : s
}

// The same answers in the order of the form, for a person who fills it in by hand. A value with a `note` needs their decision.
export function entrySheet(mapping) {
  const yesNo = (v) => (v === null ? null : v ? 'Yes' : 'No')
  const noteFor = (section, index, ...fields) => mapping.issues.find((i) => i.section === section && i.index === index && fields.includes(i.field))
  const row = (label, value, section, index, ...fields) => {
    const issue = noteFor(section, index, ...fields)
    return { label, value: value ?? issue?.recorded ?? null, note: issue?.message || null }
  }
  const { patient: p, reporter: w } = mapping
  const duration = (x) => (x.durationValue === null ? null : `${x.durationValue} ${x.durationUnit || ''}`.trim())
  return [
    { title: 'Patient', rows: [
      row('Initials', p.initials, 'patient', null, 'patient_identifier'), row('Sex', p.sex, 'patient', null, 'patient_gender'),
      row('Pregnant', yesNo(p.pregnant), 'patient', null, 'patient_pregnant'), row('Lactating', yesNo(p.lactating), 'patient', null, 'patient_lactating'),
      row('Weight (kg)', p.weightKg, 'patient', null, 'patient_weight_kg'), row('Date of birth', p.dateOfBirth, 'patient', null, 'patient_dob'),
      row('Age at time of reaction', p.age, 'patient', null, 'patient_age'), row('Age unit', p.ageUnit, 'patient', null, 'patient_age_unit'),
      row('Country where the reaction started', p.country, 'patient', null, 'reaction_country')] },
    { title: 'What happened', rows: [row('Description', mapping.description, 'description', null, 'case_narrative_summary')] },
    ...mapping.reactions.map((x, i) => ({ title: `Reaction ${i + 1}`, rows: [
      row('Reaction', x.reaction, 'reactions', i, 'reaction_description'), row('Start date', x.startDate, 'reactions', i, 'onset_date'), row('End date', x.endDate, 'reactions', i, 'end_date'),
      row('Duration', duration(x), 'reactions', i, 'duration_value', 'duration_unit'), row('Outcome', x.outcome, 'reactions', i, 'outcome'),
      row('Serious', x.serious, 'reactions', i, 'seriousness'), ...(x.serious === 'Yes' ? [row('Seriousness criteria', x.criteria.join('; '), 'reactions', i, 'criteria')] : []), ...(x.otherDetail ? [row('Other medically important condition', x.otherDetail)] : [])] })),
    ...mapping.medicines.map((m, i) => ({ title: `Medicine ${i + 1}`, rows: [
      row('Name', m.name, 'medicines', i, 'name'), row('Probably causing the reaction', yesNo(m.suspected), 'medicines', i, 'suspected'), row('Producer', m.producer, 'medicines', i, 'manufacturer'),
      row('Batch number', m.batch, 'medicines', i, 'batch_lot_number'), row('Dosage', m.dosage, 'medicines', i, 'dose'), row('Route', m.route, 'medicines', i, 'route'),
      row('Start date', m.startDate, 'medicines', i, 'start_date'), row('End date', m.endDate, 'medicines', i, 'stop_date', 'end_date'), row('Duration', duration(m), 'medicines', i, 'duration_value', 'duration_unit'),
      row('Reason for use', m.reason, 'medicines', i, 'indication'), row('Action taken', m.actionTaken, 'medicines', i, 'action_taken')] })),
    { title: 'Other information', rows: [row('Current and previous illnesses', mapping.history), row('Additional comments', mapping.comments)] },
    { title: 'Reporter', rows: [
      row('Profession', w.profession, 'reporter', null, 'reporter_qualification'), row('Given name', w.givenName, 'reporter', null, 'reporter_name'), row('Family name', w.familyName),
      row('Health facility', w.healthFacility), row('E-mail', w.email, 'reporter', null, 'reporter_email'), row('Telephone', w.telephone, 'reporter', null, 'reporter_phone'), row('Send a receipt by e-mail', yesNo(w.emailReceipt))] },
  ]
}

