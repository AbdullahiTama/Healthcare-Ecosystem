import { csvCell as safeCsvCell } from '../../lib/carefindhubExports'
import { CAUSALITY_LABELS } from './types'
import { assessSeriousness } from '@care-ecosystem/shared-pharmacovigilance'

/**
 * ADR export services (Phase 2, Item 2).
 *
 * Data transports, pure and unit-testable: the E2B XML message for the
 * industry module and the CSV exports. The printable documents (NAFDAC case,
 * combined export, analytics) are documents of the shared model in
 * documents.js, shown in the document preview (Part D).
 *
 * The one DOM step (downloading a file) is kept behind a tiny wrapper so every
 * builder stays testable in isolation.
 */

// ── XML helpers ───────────────────────────────────────────────────────────────

function xmlEscape(value) {
  if (value === null || value === undefined) return ''
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// ISO-8601 date (YYYY-MM-DD) for E2B date elements; falls back to the raw value.
function isoDate(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toISOString().slice(0, 10)
}

function isoDateTime(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toISOString()
}

// Patient sex: 1 male, 2 female. Unknown is left out.
const E2B_SEX = { male: '1', female: '2' }

// Age units of the older message
const E2B_AGE_UNIT = { year: '801', month: '802', week: '803', day: '804', hour: '805' }

// Outcome codes that go with the older element names used below (6 unknown; E2B(R3) uses 0)
const E2B_OUTCOME = {
  recovered: '1',
  recovering: '2',
  not_recovered: '3',
  recovered_with_sequelae: '4',
  fatal: '5',
  unknown: '6',
}

// Reporter qualification codes (1 physician ... 5 consumer)
const E2B_QUALIFICATION = {
  physician: '1',
  pharmacist: '2',
  nurse: '3',
  other_hcp: '3',
  lawyer: '4',
  consumer: '5',
  caregiver: '5',
}

// Emits a single XML element, escaping content. Empty/unknown values are
// omitted entirely — E2B only requires elements you actually know.
function tag(name, content) {
  if (content === undefined || content === null || content === '') return ''
  return `  <${name}>${xmlEscape(content)}</${name}>\n`
}

// ── E2B XML (industry) ─────────────────────────────────────────────────────────

// A preparation file: our data under the element names of the older ICH message, for a person to work from. It is NOT
// E2B(R3): that is an HL7 message with its own structure, code systems and national profile, none of which is applied
// here (see e2bReadiness.js for the gaps). It is never validated, no gateway is behind it, and downloading it changes no
// status. What we do not know, or hold only as words where a code belongs, is left out rather than filled in.
export const E2B_FORMAT_NOTE =
  'XML for regulatory preparation only. It is not a valid E2B(R3) message, has not been validated against the schema, and is not a submission to NAFDAC or any authority.'

const SERIOUS_TAGS = {
  death: 'seriousnessdeath', life_threatening: 'seriousnesslifethreatening', hospitalization: 'seriousnesshospitalization',
  disability: 'seriousnessdisabling', congenital_anomaly: 'seriousnesscongenitalanomali', other_medically_important: 'seriousnessother',
}

/** Never throws on missing data, and never emits unescaped user content. */
export function buildE2bXml({ report, products = [], meds = [], reactions = [] }) {
  if (!report) return ''
  const { serious, met } = assessSeriousness(reactions)
  const named = report.reporter_given_name || report.reporter_family_name
  const reporterParts = (report.reporter_name || '').split(/\s+/).filter(Boolean)
  const causality = CAUSALITY_LABELS[report.causality_assessment || reactions.find(r => r.causality_assessment)?.causality_assessment]

  const reactionXml = reactions
    .map(r =>
      `  <reaction>\n` +
      tag('primarysourcereaction', r.reaction_description) +
      tag('reactionoutcome', E2B_OUTCOME[r.outcome]) +
      tag('reactionstartdate', isoDate(r.onset_date)) +
      tag('reactionenddate', isoDate(r.end_date)) +
      `  </reaction>\n`
    )
    .join('')

  // 1: suspected, 2: taken at the same time
  const drugXml = [...products.map(p => ({ ...p, role: '1' })), ...meds.map(m => ({ ...m, role: '2', product_brand_name: m.name, stop_date: m.end_date }))]
    .map(p =>
      `  <drug>\n` +
      tag('drugcharacterization', p.role) +
      tag('medicinalproduct', p.product_brand_name) +
      tag('drugbatchnumb', p.batch_lot_number) +
      // The route is a word here and a code in the standard: it stays with the dosage text.
      tag('drugdosagetext', [p.dose, p.frequency, p.route].filter(Boolean).join(' ')) +
      tag('drugstartdate', isoDate(p.start_date)) +
      tag('drugenddate', isoDate(p.stop_date)) +
      tag('drugindication', p.indication) +
      `  </drug>\n`
    )
    .join('')

  const summary = tag('narrativeincludeclinical', report.case_narrative_summary) + tag('sendercomment', causality ? `Causality assessment: ${causality}` : '')

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!-- ${E2B_FORMAT_NOTE} -->\n` +
    `<ichicsr>\n` +
    `  <ichicsrmessageheader>\n` +
    tag('messagetype', 'ICSR') +
    tag('messagenumber', report.report_number || report.report_id) +
    tag('datecreated', isoDateTime(new Date())) +
    `  </ichicsrmessageheader>\n` +
    `  <ichicsrbody>\n` +
    `    <safetyreport>\n` +
    // The first report is version 1, follow-up 1 is version 2.
    tag('safetyreportversion', String(report.follow_up_of_report_id ? (report.follow_up_version_number || 1) + 1 : 1)) +
    tag('safetyreportid', report.report_number || report.report_id) +
    tag('reporttype', '1') +
    // Not established is neither yes (1) nor no (2).
    tag('serious', serious === null ? '' : serious ? '1' : '2') +
    met.map(c => tag(SERIOUS_TAGS[c.key], '1')).join('') +
    `      <primarysource>\n` +
    tag('reportergivenname', named ? report.reporter_given_name : reporterParts[0]) +
    tag('reporterfamilyname', named ? report.reporter_family_name : reporterParts.slice(1).join(' ')) +
    tag('reporterorganization', report.reporter_facility_name) +
    tag('reportercountry', 'NG') +
    tag('qualification', E2B_QUALIFICATION[report.reporter_qualification]) +
    `      </primarysource>\n` +
    `      <sender>\n` +
    // 1: a pharmaceutical company, 3: a health professional. Public reports have neither.
    tag('sendertype', report.module_type === 'industry' ? '1' : report.report_source === 'public' ? '' : '3') +
    tag('senderorganization', report.reporter_facility_name) +
    `      </sender>\n` +
    `      <patient>\n` +
    tag('patientinitial', report.patient_identifier) +
    tag('patientbirthdate', isoDate(report.patient_dob)) +
    tag('patientage', report.patient_age != null ? String(report.patient_age) : '') +
    tag('patientonsetageunit', report.patient_age != null ? E2B_AGE_UNIT[report.patient_age_unit] : '') +
    tag('patientsex', E2B_SEX[report.patient_gender]) +
    tag('patientmedicalhistorytext', report.patient_medical_history) +
    reactionXml +
    drugXml +
    (summary ? `  <summary>\n${summary}  </summary>\n` : '') +
    `      </patient>\n` +
    `    </safetyreport>\n` +
    `  </ichicsrbody>\n` +
    `</ichicsr>\n`
  )
}

// ── CSV exports (Phase 7) ─────────────────────────────────────────────────────

// Shared with the admin exports: quotes as needed and neutralises spreadsheet formulas in reporter-typed text.
const csvCell = safeCsvCell

function csvLine(cells) {
  return cells.map(csvCell).join(',')
}

// Flattens loaded case aggregates into one CSV input row per reaction (case
// columns repeated; reaction-less cases yield a single blank-reaction row).
// Seriousness comes from the shared rule: true, false, or null when an answer is open.
export function csvRowsFromCases(cases) {
  const rows = []
  const list = cases || []
  list.forEach(kase => {
    const products = kase.adr_products && kase.adr_products.length > 0 ? kase.adr_products : [{}]
    const reactions = kase.adr_reactions && kase.adr_reactions.length > 0 ? kase.adr_reactions : [{}]
    products.forEach(p => {
      reactions.forEach(r => {
        rows.push({
          report_number: kase.report_number || kase.report_id || '',
          report_source: kase.report_source || 'unknown',
          status: kase.status || kase.report_status || '',
          reporter_name: kase.reporter_name || '',
          reporter_phone: kase.reporter_phone || '',
          product_brand_name: p.product_brand_name || '',
          product_generic_name: p.product_generic_name || '',
          batch_lot_number: p.batch_lot_number || '',
          reaction_description: r.reaction_description || '',
          severity: r.severity || '',
          outcome: r.outcome || '',
          serious: assessSeriousness([r]).serious,
          patient_age: kase.patient_age ?? '',
          patient_age_unit: kase.patient_age_unit || '',
          patient_gender: kase.patient_gender || '',
        })
      })
    })
  })
  return rows
}

// One row per reaction (case columns repeated). Tracker mode (the default)
// excludes reporter identity/contact and the patient identifier — companies
// never hold that data, so it must never appear in their files. Hub mode
// includes the reporter context the Hub already prints on its own documents.
export function buildAdrCsv(rows, { includeReporter = false } = {}) {
  const header = [
    'report_number', 'report_source', 'status',
    ...(includeReporter ? ['reporter_name', 'reporter_phone'] : []),
    'product_brand', 'product_generic', 'batch_lot',
    'reaction', 'severity', 'outcome', 'serious',
    'patient_age', 'patient_age_unit', 'patient_gender',
  ]
  const lines = [csvLine(header)]
  rows.forEach(r => {
    lines.push(csvLine([
      r.report_number || r.report_id || '',
      r.report_source || 'unknown',
      r.status || '',
      ...(includeReporter ? [r.reporter_name || '', r.reporter_phone || ''] : []),
      r.product_brand_name || '',
      r.product_generic_name || '',
      r.batch_lot_number || '',
      r.reaction_description || '',
      r.severity || '',
      r.outcome || '',
      r.serious === true ? 'yes' : r.serious === false ? 'no' : 'not established',
      r.patient_age ?? '',
      r.patient_age_unit || '',
      r.patient_gender || '',
    ]))
  })
  return lines
}

// ── DOM wrapper (kept tiny so builders stay pure) ─────────────────────────────

/** Triggers a browser download for a generated file (e.g. the E2B XML). */
export function downloadTextFile(filename, content, mimeType = 'application/xml') {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

/** Builds a safe filename for an export from the report number. */
export function exportFilename(report, ext) {
  const base = (report.report_number || report.report_id || 'adr-report').replace(/[^A-Za-z0-9._-]/g, '-')
  return `${base}.${ext}`
}

