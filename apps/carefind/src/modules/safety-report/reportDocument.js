import { FIELD_LABELS, assessSeriousness, criterionAnswer, seriousnessLabel, SERIOUSNESS_CRITERIA } from '@care-ecosystem/shared-pharmacovigilance'
import { pdfFileName } from '../../lib/documents'

const words = (v) => (v ? String(v).replace(/_/g, ' ') : '')
const numbered = (title, i, n) => (n > 1 ? `${title} ${i + 1}` : title)
const answers = (r, answer) => SERIOUSNESS_CRITERIA.filter((c) => criterionAnswer(r, c) === answer).map((c) => c.label)

// The reporter's own copy of their report, to keep and to read from while filling in NAFDAC's form.
export function reportSummaryDocument(report) {
  const { products = [], reactions = [], meds = [] } = report
  const fields = (title, row, keys) => ({ type: 'fields', title, rows: keys.map((k) => [FIELD_LABELS[k] || words(k), k === 'patient_gender' || k === 'reporter_qualification' || k === 'severity' || k === 'outcome' || k === 'patient_age_group' ? words(row[k]) : row[k]]) })
  return {
    title: 'Safety report summary',
    fileName: pdfFileName('safety-report', report.report_number || 'draft'),
    subject: [['Reference in CareFindHub', report.report_number]],
    intro: 'Your copy of the report saved in CareFindHub. It is not proof that NAFDAC received a report.',
    generatedAt: new Date().toISOString(),
    blocks: [
      fields('Reporter', report, ['reporter_name', 'reporter_qualification', 'reporter_facility_name', 'reporter_phone', 'reporter_email']),
      fields('Person affected', report, ['patient_identifier', 'patient_gender', 'patient_age', 'patient_dob', 'patient_age_group', 'patient_weight_kg', 'patient_medical_history', 'comorbidities']),
      ...products.map((p, i) => fields(numbered('Suspected product', i, products.length), p, ['product_brand_name', 'product_generic_name', 'manufacturer', 'batch_lot_number', 'expiry_date', 'dose', 'route', 'frequency', 'start_date', 'stop_date', 'indication'])),
      ...reactions.map((r, i) => {
        const block = fields(numbered('Reaction', i, reactions.length), r, ['reaction_description', 'onset_date', 'duration', 'severity', 'outcome'])
        block.rows.push(['Seriousness', seriousnessLabel(assessSeriousness([r]).serious)], ['Led to', answers(r, 'yes')], ['Not sure about', answers(r, 'not_sure')])
        return block
      }),
      ...(meds.length ? [{ type: 'table', title: 'Other medicines', head: ['Medicine', 'Dose'], rows: meds.map((m) => [m.name, m.dose]) }] : []),
      ...(report.case_narrative_summary ? [{ type: 'heading', text: 'Notes' }, { type: 'text', text: report.case_narrative_summary }] : []),
    ],
  }
}
