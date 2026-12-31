// ── ADR reports as documents (Part D) ─────────────────────────────────────────
// The NAFDAC case report, the combined case export and the PV analytics report as documents of the shared model
// (lib/documents/model.js): shown in full first, then printed, saved as a PDF or shared only when chosen. They replace
// the print-window HTML builders of exports.js. Every value is data: the HTML and PDF renderers escape it, so text a
// reporter typed (including on the public, unauthenticated form) can never become markup.
// Reporter identity is included as given: callers pass only rows the reader may see (masked view data for
// companies, own rows for the Hub), as before.
import { MEDICINE_ACTIONS, ageText, assessSeriousness, countryName, durationText, optionLabel, seriousnessLabel } from '@care-ecosystem/shared-pharmacovigilance'
import { ADR_FORM } from './formEngine'
import { sourceBadge } from './pvWorkflow'
import { pdfFileName } from '../../lib/documents/model'
import {
  ADR_MODULE_TYPES, ACTION_TAKEN_LABELS, CAUSALITY_LABELS, DECHALLENGE_LABELS, QUALIFICATION_LABELS,
  REACTION_OUTCOME_LABELS, REACTION_SEVERITY_LABELS, RECHALLENGE_LABELS, PATIENT_GENDER_LABELS, PATIENT_AGE_GROUP_LABELS,
} from './types'

// Same cap as before: large sets export as CSV, and the document says what it holds and what it leaves out.
export const BULK_PDF_CAP = 200

const SERIOUSNESS = ['death', 'life_threatening', 'hospitalization', 'disability', 'congenital_anomaly', 'other_medically_important']
const seriousnessOf = (r) => SERIOUSNESS.filter((k) => r['seriousness_' + k]).map((k) => k.replace(/_/g, ' ')).join(', ') || seriousnessLabel(assessSeriousness([r]).serious)
const attached = (value) => (value ? 'Attached in CareFindHub' : null)
const yesNo = (v) => (v === null || v === undefined ? '' : v ? 'Yes' : 'No')
const label = (map, v) => (v ? map[v] || v : '')

export function exportDate(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toLocaleDateString('en-NG', { year: 'numeric', month: 'long', day: 'numeric' })
}

const medDetails = (m) => [m.product_generic_name, m.manufacturer, m.batch_lot_number && `Batch ${m.batch_lot_number}`, m.expiry_date && `Expires ${m.expiry_date}`, m.frequency, m.route,
  m.start_date && `Started ${m.start_date}`, m.end_date && `Stopped ${m.end_date}`, durationText(m), m.indication && `For ${m.indication}`, optionLabel(MEDICINE_ACTIONS, m.action_taken)].filter(Boolean).join('; ')

const numbered = (title, i, n) => (n > 1 ? title + ' ' + (i + 1) : title)

// The case's sections, in the order of the NAFDAC form. Empty values are left out by the renderers; a section with
// nothing recorded says so.
export function adrCaseBlocks({ report, products = [], meds = [], reactions = [], reactionExpected = null }) {
  if (!report) return []
  const moduleType = report.module_type || ADR_MODULE_TYPES.COMMUNITY_PHARMACY
  const adrLabel = ADR_FORM.getTerminology(moduleType).adrLabel
  const none = (what) => ({ type: 'text', tone: 'muted', text: what + ': none recorded.' })
  return [
    { type: 'fields', title: 'Reporter', rows: [
      ['Name', report.reporter_name], ['Given name', report.reporter_given_name], ['Family name', report.reporter_family_name], ['Profession', label(QUALIFICATION_LABELS, report.reporter_qualification)],
      ['Facility', report.reporter_facility_name], ['Phone', report.reporter_phone], ['Email', report.reporter_email],
      ['License', report.reporter_license_number], ['Receipt by e-mail', report.reporter_email_receipt ? 'Yes' : ''],
    ] },
    { type: 'fields', title: 'Patient', rows: [
      ['Identifier', report.patient_identifier], ['Age', ageText(report)], ['DOB', report.patient_dob],
      ['Age group', label(PATIENT_AGE_GROUP_LABELS, report.patient_age_group)], ['Gender', label(PATIENT_GENDER_LABELS, report.patient_gender)],
      ['Pregnant', yesNo(report.patient_pregnant)], ['Lactating', yesNo(report.patient_lactating)],
      ['Weight (kg)', report.patient_weight_kg], ['Country where the reaction started', countryName(report.reaction_country)], ['Medical history', report.patient_medical_history],
    ] },
    // An industry report shows its narrative under its regulatory details.
    report.case_narrative_summary && moduleType !== ADR_MODULE_TYPES.INDUSTRY ? { type: 'fields', title: 'What happened', rows: [['Description', report.case_narrative_summary]] } : null,
    ...(products.length ? products.map((p, i) => ({ type: 'fields', title: numbered('Suspect product', i, products.length), rows: [
      ['Brand', p.product_brand_name], ['Generic', p.product_generic_name], ['Manufacturer', p.manufacturer],
      ['Active ingredients', p.active_ingredients], ['Strength', p.strength], ['Dosage form', p.dosage_form],
      ['Batch/lot', p.batch_lot_number], ['Expiry', p.expiry_date], ['Dose', p.dose], ['Route', p.route], ['Frequency', p.frequency],
      ['Started', p.start_date], ['Stopped', p.stop_date], ['Duration', durationText(p)], ['Indication', p.indication],
      ['Action taken', optionLabel(MEDICINE_ACTIONS, p.action_taken)],
    ] })) : [none('Suspect products')]),
    meds.length ? { type: 'table', title: 'Concomitant medications', head: ['Medicine', 'Dose', 'Details'], rows: meds.map((m) => [m.name, m.dose, medDetails(m)]) } : none('Concomitant medications'),
    reactionExpected === null ? null : { type: 'fields', title: adrLabel, rows: [['Expected / Unexpected', reactionExpected ? 'Expected' : 'Unexpected']] },
    ...(reactions.length ? reactions.map((r, i) => ({ type: 'fields', title: numbered(adrLabel, i, reactions.length), rows: [
      ['Reaction', r.reaction_description], ['Onset', r.onset_date], ['Ended', r.end_date], ['Duration', durationText(r)],
      ['Severity', label(REACTION_SEVERITY_LABELS, r.severity)], ['Outcome', label(REACTION_OUTCOME_LABELS, r.outcome)],
      ['Action taken', label(ACTION_TAKEN_LABELS, r.action_taken)], ['Causality', label(CAUSALITY_LABELS, r.causality_assessment)],
      ['De-challenge', label(DECHALLENGE_LABELS, r.dechallenge_result)], ['Re-challenge', label(RECHALLENGE_LABELS, r.rechallenge_result)],
      ['Seriousness', seriousnessOf(r)], ['Medically important condition', r.seriousness_other_detail],
    ] })) : [none(adrLabel)]),
    report.additional_comments ? { type: 'fields', title: 'Additional comments', rows: [['Comments', report.additional_comments]] } : null,
    moduleType === ADR_MODULE_TYPES.INDUSTRY ? { type: 'fields', title: 'Regulatory details', rows: [
      ['Batch/lot', report.batch_lot_number], ['Causality', label(CAUSALITY_LABELS, report.causality_assessment)],
      ['Naranjo', report.naranjo_score], ['Case narrative', report.case_narrative_summary],
      ['Distribution notes', report.distribution_batch_trace_notes], ['New safety signal', report.new_safety_signal ? 'Yes' : 'No'],
    ] } : null,
    moduleType === ADR_MODULE_TYPES.SKINCARE ? { type: 'fields', title: 'Cosmetic details', rows: [
      ['Application site', report.application_site], ['Reaction type', report.cosmetic_reaction_type], ['Onset timing', report.onset_timing],
      ['Resolution status', report.resolution_status], ['Discontinued use', yesNo(report.discontinued_use)],
    ] } : null,
    moduleType === ADR_MODULE_TYPES.HOSPITAL ? { type: 'fields', title: 'Clinical details', rows: [
      ['Ward/department', report.ward_department], ['Attending physician', report.attending_physician],
      ['Lab investigation notes', report.lab_investigation_notes], ['Comorbidities', report.comorbidities],
      ['ICU admission', report.icu_admission ? 'Yes' : 'No'], ['Treatment given', report.treatment_given_for_reaction],
      ['Lab attachment', attached(report.lab_attachment_url)], ['Discharge summary', attached(report.discharge_summary_attachment_url)],
    ] } : null,
    { type: 'text', tone: 'muted', text: 'Made from the record kept in CareFindHub. It is not proof that NAFDAC received this report.' },
    { type: 'fields', title: 'Deadline', rows: [['Submission deadline', exportDate(report.submission_deadline)]] },
  ].filter(Boolean)
}

const caseSubject = (report) => [
  ['Report', ADR_FORM.formatReportNumber(report.report_number)],
  ['Status', ADR_FORM.getStatusLabel(report.status)],
  ['Source', sourceBadge(report.report_source).label],
]

// One case, as the reporting business submits it to NAFDAC. `orgName`: who produced the document (the business, or
// the platform for the admin console).
export function adrCaseDocument(bundle, { orgName = '', generatedAt = new Date().toISOString() } = {}) {
  const report = bundle?.report
  if (!report) return null
  return {
    title: ADR_FORM.getModuleTitle(report.module_type || ADR_MODULE_TYPES.COMMUNITY_PHARMACY),
    fileName: pdfFileName(report.report_number || report.report_id || 'adr-report'),
    brand: { name: orgName || 'CareHub', details: '', logoUrl: '' },
    subject: caseSubject(report),
    generatedAt,
    blocks: adrCaseBlocks(bundle),
  }
}

// Several cases in one document: what was selected, the filters, and what was left out when over the cap.
export function adrBulkDocument({ cases, filtersLabel = 'All', orgName = '', cap = BULK_PDF_CAP, generatedAt = new Date() } = {}) {
  const list = Array.isArray(cases) ? cases : []
  const shown = list.slice(0, Math.max(cap, 0))
  const truncated = list.length - shown.length
  return {
    title: 'ADR case export',
    fileName: pdfFileName('adr-cases', generatedAt.toISOString().slice(0, 10)),
    brand: { name: orgName || 'CareHub', details: '', logoUrl: '' },
    subject: [['Cases', shown.length + ' of ' + list.length + ' selected'], ['Filters', filtersLabel]],
    generatedAt: generatedAt.toISOString(),
    blocks: [
      list.length === 0 ? { type: 'text', text: 'No cases matched the selected filters. Nothing was exported.' } : null,
      truncated > 0 ? { type: 'text', tone: 'warning', text: 'This document is truncated to the first ' + shown.length + ' cases (' + truncated +
        (truncated === 1 ? ' further case is' : ' further cases are') + ' available). Export as CSV for the full set.' } : null,
      ...shown.flatMap((bundle) => [
        { type: 'heading', text: ADR_FORM.formatReportNumber(bundle.report.report_number) },
        { type: 'record', title: ADR_FORM.getModuleTitle(bundle.report.module_type || ADR_MODULE_TYPES.COMMUNITY_PHARMACY),
          meta: 'Source: ' + sourceBadge(bundle.report.report_source).label + ' · Status: ' + ADR_FORM.getStatusLabel(bundle.report.status) },
        ...adrCaseBlocks(bundle),
      ]),
    ].filter(Boolean),
  }
}

// The PV Tracker's figures as tables (no chart images): disclaimer, period, filters, denominators and suppression.
export function adrAnalyticsDocument({ figures, filtersLabel = 'All', periodLabel = '', orgName = '', generatedAt = new Date() } = {}) {
  const f = figures || {}
  const terms = f.terms || []
  const outcomes = Object.entries(f.outcomes || {})
  return {
    title: 'PV analytics report',
    fileName: pdfFileName('pv-analytics', generatedAt.toISOString().slice(0, 10)),
    brand: { name: orgName || 'CareHub', details: '', logoUrl: '' },
    subject: [['Period', periodLabel], ['Filters', filtersLabel], ['Authorized cases', 'n = ' + (f.total ?? 0)]],
    generatedAt: generatedAt.toISOString(),
    blocks: [
      { type: 'text', text: 'These figures describe reports of suspected reactions. They do not establish that any product caused any outcome. Small groups are suppressed for privacy; unknown values are never imputed.' },
      { type: 'fields', title: 'Serious reports', rows: [['Serious', f.serious ?? 0], ['Denominator (cases)', f.total ?? 0]] },
      outcomes.length ? { type: 'table', title: 'Outcomes', head: ['Outcome', 'Cases'], rows: outcomes } : { type: 'text', tone: 'muted', text: 'Outcomes: no data.' },
      terms.length
        ? { type: 'table', title: 'Most reported reactions', head: ['Reaction', 'Cases'], rows: terms.map((t) => [t.label, t.suppressed ? 'suppressed for privacy' : t.count]) }
        : { type: 'text', tone: 'muted', text: 'Most reported reactions: no data.' },
    ],
  }
}
