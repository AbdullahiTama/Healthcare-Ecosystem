import { csvCell as safeCsvCell } from '../../lib/carefindhubExports'
import { CAUSALITY_LABELS, RECHALLENGE_LABELS } from './types'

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

// E2B coded values — patient sex (0 unknown / 1 female / 2 male)
const E2B_SEX = { male: '2', female: '1', unknown: '0' }

// E2B reaction outcome codes (1 recovered ... 6 unknown)
const E2B_OUTCOME = {
  recovered: '1',
  recovering: '2',
  not_recovered: '3',
  recovered_with_sequelae: '4',
  fatal: '5',
  unknown: '6',
}

// E2B reporter qualification codes (1 physician ... 6 other)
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

// ICH E2B(R3)-flavoured elements for regulatory preparation ONLY. This output
// is not validated against the ICH XSD and there is no submission gateway
// behind it: downloading it is preparation, never a filing with NAFDAC or
// any other authority. Confirm the supported E2B version and the actual
// submission workflow with the PV/regulatory lead before representing any
// file as a valid submission.
export const E2B_FORMAT_NOTE =
  'ICH E2B(R3)-flavoured XML for regulatory preparation only. It has not been validated against the schema, and it is not a submission to NAFDAC or any authority.'

/**
 * Builds an ICH E2B-flavoured XML message for an ICSR. Never throws on missing
 * data — optional elements are simply omitted, matching the E2B "send only what
 * you know" rule. Never emits unescaped user content.
 */
export function buildE2bXml({ report, products = [], reactions = [] }) {
  if (!report) return ''

  const seriousFlags = reactions.reduce((acc, r) => {
    acc.seriousnessdeath = acc.seriousnessdeath || !!r.seriousness_death
    acc.seriousnesslifethreatening = acc.seriousnesslifethreatening || !!r.seriousness_life_threatening
    acc.seriousnesshospitalization = acc.seriousnesshospitalization || !!r.seriousness_hospitalization
    acc.seriousnessdisabling = acc.seriousnessdisabling || !!r.seriousness_disability
    acc.seriousnesscongenitalanomali = acc.seriousnesscongenitalanomali || !!r.seriousness_congenital_anomaly
    acc.seriousnessother = acc.seriousnessother || !!r.seriousness_other_medically_important
    return acc
  }, {})
  const serious = Object.values(seriousFlags).some(Boolean)

  const nameParts = (report.patient_identifier || '').split(/\s+/).filter(Boolean)
  const reporterParts = (report.reporter_name || '').split(/\s+/).filter(Boolean)

  const reactionXml = reactions
    .map(r => {
      const relatedness = report.causality_assessment
        ? CAUSALITY_LABELS[report.causality_assessment]
        : r.causality_assessment
          ? CAUSALITY_LABELS[r.causality_assessment]
          : ''
      return (
        `  <reaction>\n` +
        tag('primarysourcereaction', r.reaction_description) +
        tag('reactionmeddrapt', r.reaction_description) +
        tag('reactionoutcome', E2B_OUTCOME[r.outcome]) +
        tag('reactionfirsttime', isoDate(r.onset_date)) +
        tag('reactionlasttime', isoDate(r.onset_date)) +
        tag('reactionrelatedness', relatedness) +
        `  </reaction>\n`
      )
    })
    .join('')

  const drugXml = products
    .map(p =>
      `  <drug>\n` +
      tag('drugcharacterization', '1') +
      tag('medicinalproduct', p.product_brand_name) +
      tag('drugbatchnumb', p.batch_lot_number) +
      tag('drugdosagetext', [p.dose, p.frequency].filter(Boolean).join(' ')) +
      tag('drugadministrationroute', p.route) +
      tag('drugstartdate', isoDate(p.start_date)) +
      tag('drugenddate', isoDate(p.stop_date)) +
      tag('drugindication', p.indication) +
      tag('drugrecurreadministration', p.rechallenge_result ? RECHALLENGE_LABELS[p.rechallenge_result] : '') +
      tag('drugreactionrelatedness', p.causality_assessment ? CAUSALITY_LABELS[p.causality_assessment] : '') +
      `  </drug>\n`
    )
    .join('')

  const medicalHistory = report.patient_medical_history
    ? `  <patientmedicalhistory>\n${tag('medicalhistorytext', report.patient_medical_history)}  </patientmedicalhistory>\n`
    : ''

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!-- E2B(R3) preparation file: ${E2B_FORMAT_NOTE} -->\n` +
    `<ichicsr>\n` +
    `  <ichicsrmessageheader>\n` +
    tag('messagetype', 'ICSR') +
    tag('messageformatversion', '3.0') +
    tag('messagenumber', report.report_number || report.report_id) +
    tag('messageformat', 'ICHICSR') +
    tag('senderidentifier', report.reporter_facility_name || report.reporter_name || 'CareHub') +
    tag('receiveridentifier', 'NAFDAC') +
    tag('datecreated', isoDateTime(new Date())) +
    `  </ichicsrmessageheader>\n` +
    `  <ichicsrbody>\n` +
    `    <safetyreport>\n` +
    tag('safetyreportversion', report.follow_up_version_number || '1') +
    tag('safetyreportid', report.report_number || report.report_id) +
    tag('reporttype', '1') +
    tag('reportduedate', isoDate(report.submission_deadline)) +
    tag('serious', serious ? '1' : '2') +
    Object.entries(seriousFlags)
      .filter(([, v]) => v)
      .map(([k]) => tag(k, '1'))
      .join('') +
    `      <primarysource>\n` +
    tag('reportergivenname', reporterParts[0]) +
    tag('reporterfamilyname', reporterParts.slice(1).join(' ')) +
    tag('reporterorganization', report.reporter_facility_name) +
    tag('reportercountry', 'NG') +
    tag('qualification', E2B_QUALIFICATION[report.reporter_qualification]) +
    `      </primarysource>\n` +
    `      <sender>\n` +
    tag('senderidentifier', report.reporter_facility_name || 'CareHub') +
    tag('sendertype', '1') +
    `      </sender>\n` +
    `      <patient>\n` +
    (nameParts.length > 0
      ? `        <patientname>\n` +
        tag('patientgivenname', nameParts[0]) +
        (nameParts.length > 1 ? tag('patientfamilyname', nameParts.slice(1).join(' ')) : '') +
        `        </patientname>\n`
      : '') +
    tag('patientinitial', report.patient_identifier) +
    tag('patientbirthdate', isoDate(report.patient_dob)) +
    tag('patientage', report.patient_age != null ? String(report.patient_age) : '') +
    tag('patientagegroup', report.patient_age_group) +
    tag('patientsex', E2B_SEX[report.patient_gender]) +
    medicalHistory +
    reactionXml +
    drugXml +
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
// Seriousness is derived from the six flags, mirroring the server bool_or.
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
          serious: Boolean(
            r.seriousness_death || r.seriousness_life_threatening || r.seriousness_hospitalization ||
            r.seriousness_disability || r.seriousness_congenital_anomaly || r.seriousness_other_medically_important
          ),
          patient_age: kase.patient_age ?? '',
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
    'patient_age', 'patient_gender',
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
      r.serious ? 'yes' : 'no',
      r.patient_age ?? '',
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

