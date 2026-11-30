import { asList } from './index'

// Clinical report templates (carehub_20270217): keys and scope, a starting layout, block editing, the logo, version
// groups, the four-eyes rule as the screen explains it, and file upload/download. Pure functions for Hospital Setup ›
// Report templates. The approved fields come from the database (hospital_report_fields); the database checks every
// definition when it is submitted and approved (hospital_config_shape_problem) and renders the preview.
// docs/architecture/Hospital-Radiology-and-Reports.md

const str = (v) => (v == null ? '' : String(v)).trim()

export const REPORT_TYPES = [
  { key: 'radiology', label: 'Radiology reports' },
  { key: 'laboratory', label: 'Laboratory reports' },
]
export const TEMPLATE_STATUS_LABEL = { draft: 'Draft', in_review: 'In review', approved: 'Approved', active: 'Active', retired: 'Retired' }
export const TEMPLATE_STATUS_TONE = { draft: 'amber', in_review: 'purple', approved: 'blue', active: 'green', retired: 'gray' }
export const PAGE_SIZES = ['A4', 'A5', 'Letter', 'Legal']
export const BLOCK_TYPES = {
  fields: 'Fields',
  text: 'Long text',
  results_table: 'Results table',
  static: 'Fixed text',
  signatures: 'Signatures',
}
// The logo is kept inside the template version (a PNG or JPEG data URI), so an issued report never depends on a file
// that could change. The database accepts up to 200,000 characters of data URI, about 145 KB of image.
export const LOGO_MAX_BYTES = 140 * 1024

/** report.<type>, or report.<type>.unit.<unit id> for one department. */
export function templateKey(type, unitId = null) {
  return unitId ? `report.${type}.unit.${unitId}` : `report.${type}`
}
export function parseTemplateKey(key) {
  const m = /^report\.(laboratory|radiology)(?:\.unit\.([0-9a-f-]{36}))?$/.exec(str(key))
  return m ? { type: m[1], unitId: m[2] || null } : null
}

/** A starting layout with everything a report must show (the hospital then adjusts it). No clinical content. */
export function defaultTemplate(type) {
  const base = {
    report_type: type,
    title: type === 'laboratory' ? 'Laboratory report' : 'Radiology report',
    page: { size: 'A4', orientation: 'portrait', margins_mm: { top: 18, right: 15, bottom: 18, left: 15 }, numbering: true },
    letterhead: { name: '', lines: [], logo: null, logo_position: 'left', accent: '#0f766e' },
    header: '',
    footer: 'This report was issued electronically.',
  }
  const patient = { type: 'fields', title: 'Patient', columns: 3, fields: [
    { field: 'patient.full_name' }, { field: 'patient.patient_id' }, { field: 'encounter.reg_no' },
    { field: 'patient.sex' }, { field: 'patient.age' }, { field: 'order.requested_by' }] }
  if (type === 'laboratory') {
    return { ...base, blocks: [
      patient,
      { type: 'fields', title: 'Request', columns: 3, fields: [{ field: 'request.tests' }, { field: 'specimen.types' }, { field: 'specimen.collected_at' }, { field: 'report.status' }] },
      { type: 'results_table', title: 'Results', columns: [{ field: 'result.test' }, { field: 'result.component' }, { field: 'result.value' }, { field: 'result.unit' },
        { field: 'result.range' }, { field: 'result.flag' }] },
      { type: 'text', field: 'report.comments' },
      { type: 'signatures', fields: [{ field: 'report.performed_by' }, { field: 'report.validated_by' }, { field: 'report.released_at' }, { field: 'report.number' }] },
    ] }
  }
  return { ...base, blocks: [
    patient,
    { type: 'fields', title: 'Examination', columns: 3, fields: [{ field: 'exam.name' }, { field: 'exam.modality' }, { field: 'exam.body_region' },
      { field: 'exam.accession_no' }, { field: 'exam.performed_at' }, { field: 'order.priority' }] },
    { type: 'text', field: 'exam.indication' },
    { type: 'text', field: 'report.technique' },
    { type: 'text', field: 'report.findings' },
    { type: 'text', field: 'report.impression' },
    { type: 'signatures', fields: [{ field: 'report.reported_by' }, { field: 'report.verified_by' }, { field: 'report.released_at' }, { field: 'report.number' }] },
  ] }
}

/** The approved fields of a kind (value, text or column), as select options. */
export function fieldOptions(fields, kind) {
  return asList(fields).filter((f) => f.kind === kind).map((f) => ({ value: f.key, label: f.label }))
}

/** A new block of a type, with the first approved field of the right kind where it needs one. */
export function newBlock(type, fields) {
  const first = (kind) => fieldOptions(fields, kind)[0]?.value || ''
  if (type === 'fields') return { type, title: '', columns: 2, fields: [{ field: first('value') }] }
  if (type === 'signatures') return { type, fields: [{ field: 'report.released_at' }] }
  if (type === 'text') return { type, field: first('text') }
  if (type === 'results_table') return { type, title: 'Results', columns: [{ field: 'result.test' }, { field: 'result.value' }] }
  return { type: 'static', text: '' }
}

/** The blocks with one moved up (-1) or down (+1); unchanged at the ends. */
export function moveItem(list, index, step) {
  const to = index + step
  if (to < 0 || to >= list.length) return list
  const next = [...list]
  const [x] = next.splice(index, 1)
  next.splice(to, 0, x)
  return next
}

/** '' when an image file may be the logo, else the reason. */
export function logoProblem(file) {
  if (!file) return 'Choose an image.'
  if (!['image/png', 'image/jpeg'].includes(file.type)) return 'The logo must be a PNG or JPEG image.'
  if (file.size > LOGO_MAX_BYTES) return 'The logo is too large; use an image under 140 KB.'
  return ''
}

/** report_layout versions grouped by key: the active, the one in review, the approved, the latest draft, the history. */
export function templateGroups(rows) {
  const groups = new Map()
  for (const v of asList(rows)) {
    const scope = parseTemplateKey(v?.config_key)
    if (!scope) continue
    const g = groups.get(v.config_key) || { key: v.config_key, ...scope, active: null, review: null, approved: null, draft: null, versions: [] }
    g.versions.push(v)
    if (v.status === 'active') g.active = v
    if (v.status === 'in_review') g.review = v
    if (v.status === 'approved' && (!g.approved || v.version > g.approved.version)) g.approved = v
    if (v.status === 'draft' && (!g.draft || v.version > g.draft.version)) g.draft = v
    groups.set(v.config_key, g)
  }
  return [...groups.values()].sort((a, b) => a.type.localeCompare(b.type) || (a.unitId ? 1 : 0) - (b.unitId ? 1 : 0))
}

/** Whether the signed-in member wrote, changed or submitted the version (the database's `mine`): then someone else must approve it. */
export function isAuthor(version) {
  return !!version?.mine
}

/** A downloaded template file's name. */
export function templateFileName(key, version) {
  return `${str(key).replace(/[^a-z0-9.-]+/gi, '-')}-v${version || 'draft'}.json`
}

/** The definition in an uploaded file, for a given type; throws a message the screen can show. */
export function parseTemplateFile(text, type) {
  let def
  try {
    def = JSON.parse(text)
  } catch {
    throw new Error('The file is not a report template (it is not valid JSON).')
  }
  if (!def || typeof def !== 'object' || Array.isArray(def)) throw new Error('The file is not a report template.')
  if (def.report_type !== type) throw new Error(`The file is a ${def.report_type || 'different'} template, not a ${type} template.`)
  return def
}
