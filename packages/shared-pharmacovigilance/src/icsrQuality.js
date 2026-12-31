// ICSR data quality: one set of rules behind every screen that says a report is complete.
//
// Four separate questions, answered separately:
//   draft                 can it be saved?                            always
//   internal submission   will CareFindHub accept it?                 submit_adr_report / adr_icsr_missing decide
//   minimum ICSR          are the four elements of a valid case here? `minimum`
//   destination           what a given regulator asks for             `destination`
//
// Nothing here blocks a submission: the database gate does that. A technical standard having a field is not a reason to
// demand it, so gaps outside the four minimum elements are reported as missing information or warnings.
import { assessSeriousness } from './seriousness.js'

export const ICSR_RULE_VERSION = 'icsr-quality-1'

const PLACEHOLDER = /^[\s.\-_/]*$|^\(?\s*(unknown|not known|unspecified( product)?|not specified|not sure|none|nil|n\/?a|na|not applicable|not available|tbd|test|\?+|x+)\s*\)?\.?$/i

export function isMeaningful(v) {
  if (v === null || v === undefined) return false
  if (typeof v === 'number') return Number.isFinite(v)
  return !PLACEHOLDER.test(String(v))
}

const anyOf = (row, keys) => keys.some((k) => isMeaningful(row?.[k]))
const gender = (r) => String(r?.patient_gender || '').trim().toLowerCase()

// The guidance published by NAFDAC for reporters asks for the patient's initials, age and sex, the reaction with its start
// date, the suspected medicine and the reporter's name. The portal's own mandatory fields are not published to us.
const NAFDAC_BASIS = 'NAFDAC pharmacovigilance FAQ. The portal may ask for more: its form decides.'

/**
 * @param {{report: object, products?: object[], reactions?: object[]}} bundle database-shaped rows
 * @param {{submissionMissing?: string[]|null, reporterIdentifiable?: boolean}} opts
 *   submissionMissing: what the database gate still asks for (null when not asked);
 *   reporterIdentifiable: the server's answer, for viewers who see the reporter masked.
 */
export function assessIcsrQuality({ report = {}, products = [], reactions = [] }, { submissionMissing = null, reporterIdentifiable } = {}) {
  const r = report || {}
  const prods = products || []
  const reacts = reactions || []

  const patientOk = anyOf(r, ['patient_identifier', 'patient_age', 'patient_dob', 'patient_age_group']) || ['male', 'female'].includes(gender(r))
  const reporterOk = reporterIdentifiable ?? anyOf(r, ['reporter_qualification', 'reporter_name', 'reporter_facility_name', 'reporter_phone', 'reporter_email', 'reporter_license_number'])
  const productOk = prods.some((p) => anyOf(p, ['product_brand_name', 'product_generic_name', 'active_ingredients']))
  const reactionOk = reacts.some((x) => isMeaningful(x.reaction_description))

  const minimum = [
    { id: 'patient', label: 'An identifiable patient', met: patientOk, field: 'patient_identifier', message: 'Tell us something that identifies the patient: initials, age or sex is enough.' },
    { id: 'reporter', label: 'An identifiable reporter', met: reporterOk, field: 'reporter_qualification', message: 'Tell us who is reporting.' },
    { id: 'reaction', label: 'A suspected reaction', met: reactionOk, field: 'reaction_description', message: 'Describe what happened to the patient.' },
    { id: 'product', label: 'A suspected medicine', met: productOk, field: 'products_section', message: 'Name the medicine that may have caused the reaction.' },
  ]

  const missingClinical = []
  const missingRegulatory = []
  const warnings = []
  const need = (list, met, field, label, message) => { if (!met) list.push({ field, label, message }) }

  need(missingClinical, anyOf(r, ['patient_age', 'patient_dob', 'patient_age_group']), 'patient_age', 'Patient age', 'Add the patient’s age or age group.')
  if (isMeaningful(r.patient_age) && !isMeaningful(r.patient_age_unit) && 'patient_age_unit' in r) need(missingClinical, false, 'patient_age_unit', 'Age unit', 'Say whether the age is in years, months, weeks, days or hours.')
  need(missingClinical, ['male', 'female'].includes(gender(r)), 'patient_gender', 'Patient sex', 'Add the patient’s sex if you know it.')
  need(missingClinical, reacts.length === 0 || reacts.every((x) => isMeaningful(x.onset_date)), 'reaction_onset', 'Reaction start date', 'Add the date the reaction started.')
  need(missingClinical, reacts.length === 0 || reacts.every((x) => x.outcome && x.outcome !== 'unknown'), 'outcome', 'Outcome', 'Tell us how the patient is now.')
  need(missingClinical, prods.length === 0 || prods.every((p) => isMeaningful(p.dose)), 'product_dose', 'Dose', 'Add the dose that was taken.')
  need(missingClinical, prods.length === 0 || prods.every((p) => isMeaningful(p.start_date)), 'product_start_date', 'Medicine start date', 'Add the date the medicine was started.')
  need(missingClinical, prods.length === 0 || prods.every((p) => isMeaningful(p.indication)), 'product_indication', 'Reason for use', 'Add what the medicine was taken for.')

  need(missingRegulatory, prods.length === 0 || prods.every((p) => isMeaningful(p.batch_lot_number)), 'product_batch', 'Batch or lot number', 'Add the batch number from the pack if you have it.')
  need(missingRegulatory, prods.length === 0 || prods.every((p) => isMeaningful(p.manufacturer)), 'product_manufacturer', 'Manufacturer', 'Add the manufacturer named on the pack.')
  need(missingRegulatory, prods.length === 0 || prods.every((p) => isMeaningful(p.product_generic_name) || isMeaningful(p.active_ingredients)), 'product_generic', 'Generic name or active ingredient', 'Add the generic name from the pack.')
  need(missingRegulatory, prods.length === 0 || prods.every((p) => isMeaningful(p.route)), 'product_route', 'Route of administration', 'Add how the medicine was given.')

  const seriousness = assessSeriousness(reacts)
  if (reacts.length > 0 && seriousness.serious === null) {
    warnings.push({ code: 'seriousness_undecided', field: 'seriousness_fields', message: `Not established: ${seriousness.undecided.map((c) => c.label).join(', ')}.` })
  }
  for (const x of reacts) {
    const name = isMeaningful(x.reaction_description) ? `“${String(x.reaction_description).slice(0, 60)}”` : 'A reaction'
    if (x.outcome === 'fatal' && x.seriousness_death !== true) warnings.push({ code: 'fatal_without_death', field: 'seriousness_fields', message: `${name} has a fatal outcome but death is not marked as a seriousness criterion. Check both.` })
    if (x.seriousness_death === true && x.outcome && x.outcome !== 'fatal') warnings.push({ code: 'death_without_fatal', field: 'outcome', message: `${name} is marked as resulting in death but its outcome is not fatal. Check both.` })
    if (x.severity === 'severe' && assessSeriousness([x]).serious === false) warnings.push({ code: 'severe_not_serious', field: 'seriousness_fields', message: `${name} is severe and marked not serious. That can be right: severity and seriousness are different. Check the criteria were answered.` })
    for (const p of prods) {
      if (x.onset_date && p.start_date && String(x.onset_date) < String(p.start_date)) {
        warnings.push({ code: 'onset_before_start', field: 'reaction_onset', message: `${name} started before ${p.product_brand_name || 'the medicine'} was started. Check the dates.` })
      }
    }
  }
  for (const x of reacts) {
    if (x.onset_date && x.end_date && String(x.end_date) < String(x.onset_date)) warnings.push({ code: 'end_before_onset', field: 'reaction_onset', message: 'A reaction ended before it started. Check the dates.' })
  }
  for (const p of prods) {
    if (p.start_date && p.stop_date && String(p.stop_date) < String(p.start_date)) warnings.push({ code: 'stop_before_start', field: 'product_start_date', message: `${p.product_brand_name || 'A medicine'} was stopped before it was started. Check the dates.` })
  }

  const destinationMissing = []
  need(destinationMissing, isMeaningful(r.patient_identifier), 'patient_identifier', 'Patient name or initials')
  need(destinationMissing, anyOf(r, ['patient_age', 'patient_dob', 'patient_age_group']), 'patient_age', 'Patient age')
  need(destinationMissing, ['male', 'female'].includes(gender(r)), 'patient_gender', 'Patient sex')
  need(destinationMissing, reactionOk, 'reaction_description', 'Description of the reaction')
  need(destinationMissing, reacts.some((x) => isMeaningful(x.onset_date)), 'reaction_onset', 'Reaction start date')
  need(destinationMissing, productOk, 'products_section', 'Suspected medicine')
  if (reporterIdentifiable === undefined) need(destinationMissing, isMeaningful(r.reporter_name), 'reporter_name', 'Reporter name')

  const missingMinimum = minimum.filter((m) => !m.met)
  const minimumMet = missingMinimum.length === 0
  const overall = !minimumMet ? 'incomplete' : (missingClinical.length || missingRegulatory.length || warnings.length) ? 'minimum_met' : 'complete'

  return {
    ruleVersion: ICSR_RULE_VERSION,
    overall,
    minimum,
    minimumMet,
    missingMinimum,
    missingClinical,
    missingRegulatory,
    warnings,
    seriousness,
    submission: submissionMissing === null ? null : { ready: submissionMissing.length === 0, missing: submissionMissing },
    destination: { id: 'nafdac_public_ereporting', ready: destinationMissing.length === 0, missing: destinationMissing, basis: NAFDAC_BASIS },
    fields: [...new Set([...missingMinimum, ...missingClinical, ...missingRegulatory, ...warnings].map((x) => x.field))],
  }
}

export const QUALITY_LABELS = {
  incomplete: { label: 'Incomplete: not yet a valid case', tone: 'red' },
  minimum_met: { label: 'Valid case, details missing', tone: 'amber' },
  complete: { label: 'Valid case, no gaps found', tone: 'green' },
}
