import { ALL_PROFESSIONS, FIELD_LABELS, MEDICINE_ACTIONS, ageText, assessSeriousness, countryName, durationText, optionLabel, criterionAnswer, seriousnessLabel, SERIOUSNESS_CRITERIA } from '@care-ecosystem/shared-pharmacovigilance'
import { pdfFileName } from '../../lib/documents'

const words = (v) => (v ? String(v).replace(/_/g, ' ') : '')
const numbered = (title, i, n) => (n > 1 ? `${title} ${i + 1}` : title)
const answers = (r, answer) => SERIOUSNESS_CRITERIA.filter((c) => criterionAnswer(r, c) === answer).map((c) => c.label)

// The reporter's own copy of their report, to keep and to read from while filling in NAFDAC's form.
export function reportSummaryDocument(report) {
  const { products = [], reactions = [], meds = [] } = report
  const show = (row, k) => {
    if (k === 'patient_age') return ageText(row)
    if (k === 'duration') return durationText(row)
    if (k === 'reaction_country') return countryName(row[k])
    if (k === 'reporter_qualification') return optionLabel(ALL_PROFESSIONS, row[k])
    if (k === 'action_taken') return optionLabel(MEDICINE_ACTIONS, row[k])
    if (typeof row[k] === 'boolean') return row[k] ? 'Yes' : 'No'
    return ['patient_gender', 'severity', 'outcome', 'patient_age_group'].includes(k) ? words(row[k]) : row[k]
  }
  const fields = (title, row, keys) => ({ type: 'fields', title, rows: keys.map((k) => [FIELD_LABELS[k] || words(k), show(row, k)]) })
  return {
    title: 'Safety report summary',
    fileName: pdfFileName('safety-report', report.report_number || 'draft'),
    subject: [['Reference in CareFindHub', report.report_number]],
    intro: 'Your copy of the report saved in CareFindHub. It is not proof that NAFDAC received a report.',
    generatedAt: new Date().toISOString(),
    blocks: [
      fields('Reporter', report, ['reporter_name', 'reporter_qualification', 'reporter_facility_name', 'reporter_phone', 'reporter_email']),
      fields('Person affected', report, ['patient_identifier', 'patient_gender', 'patient_age', 'patient_dob', 'patient_age_group', 'patient_pregnant', 'patient_lactating', 'patient_weight_kg', 'reaction_country', 'patient_medical_history', 'comorbidities']),
      ...products.map((p, i) => fields(numbered('Suspected product', i, products.length), p, ['product_brand_name', 'product_generic_name', 'manufacturer', 'batch_lot_number', 'expiry_date', 'dose', 'route', 'frequency', 'start_date', 'stop_date', 'duration', 'indication', 'action_taken'])),
      ...reactions.map((r, i) => {
        const block = fields(numbered('Reaction', i, reactions.length), r, ['reaction_description', 'onset_date', 'end_date', 'duration', 'severity', 'outcome', 'seriousness_other_detail'])
        block.rows.push(['Seriousness', seriousnessLabel(assessSeriousness([r]).serious)], ['Led to', answers(r, 'yes')], ['Not sure about', answers(r, 'not_sure')])
        return block
      }),
      ...meds.map((m, i) => fields(numbered('Other medicine', i, meds.length), m, ['name', 'product_generic_name', 'manufacturer', 'batch_lot_number', 'expiry_date', 'dose', 'route', 'frequency', 'start_date', 'end_date', 'duration', 'indication', 'action_taken'])),
      ...(report.case_narrative_summary ? [{ type: 'heading', text: 'What happened' }, { type: 'text', text: report.case_narrative_summary }] : []),
      ...(report.additional_comments ? [{ type: 'heading', text: 'Additional comments' }, { type: 'text', text: report.additional_comments }] : []),
    ],
  }
}
