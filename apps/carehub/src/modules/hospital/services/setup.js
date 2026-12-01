// Hospital Setup: pure rules (no data access; see ../repositories/setup.js). Each mirrors a check the database makes
// (carehub_20270208_hospital_foundation), so the screen explains a problem before sending, and the database still
// decides. docs/architecture/Hospital-Phase-1-Foundation.md

/** The clinical services a facility can switch on or off: only those with a working module today. */
export const SERVICES = [
  { key: 'outpatient', label: 'Outpatient care', modules: 'Reception, Triage and Doctor' },
  { key: 'pharmacy', label: 'Pharmacy', modules: 'Rx Inbox' },
  { key: 'laboratory', label: 'Laboratory', modules: 'Laboratory' },
  { key: 'radiology', label: 'Radiology', modules: 'Imaging' },
]

/** The extended services' states (carehub_20270220): a service with no row is off. */
export function extendedServiceStates(rows = [], keys = ['inpatient', 'procedures', 'referrals', 'chronic_care']) {
  const out = {}
  for (const k of keys) out[k] = false
  for (const r of rows || []) if (r && r.service in out) out[r.service] = r.enabled === true
  return out
}

/** Each service's state; a service with no row is on (hospital_service_enabled). */
export function serviceStates(rows = []) {
  const out = {}
  for (const s of SERVICES) out[s.key] = true
  for (const r of rows || []) if (r && r.service in out) out[r.service] = r.enabled !== false
  return out
}

export const UNIT_KINDS = [
  { key: 'department', label: 'Department' },
  { key: 'unit', label: 'Unit' },
  { key: 'service_point', label: 'Service point' },
  { key: 'ward', label: 'Ward' },
  { key: 'room', label: 'Room' },
  { key: 'bed', label: 'Bed' },
]
export const unitKindLabel = (kind) => (UNIT_KINDS.find((k) => k.key === kind) || { label: kind }).label

/** The units a new unit of this kind may be placed in (a bed only in a ward or room; nothing inside a bed). */
export function parentChoices(kind, units = []) {
  return (units || []).filter((u) => u.active !== false && u.kind !== 'bed' && (kind !== 'bed' || u.kind === 'ward' || u.kind === 'room'))
}

/** The reason a new unit cannot be added yet, or ''. */
export function unitProblem({ kind, name, parentId }, units = []) {
  const n = String(name || '').trim()
  if (!UNIT_KINDS.some((k) => k.key === kind)) return 'Choose what you are adding.'
  if (!n) return 'Enter a name.'
  if (n.length > 120) return 'Use a name of at most 120 characters.'
  if (kind === 'bed' && !parentId) return 'A bed must be placed in a ward or a room.'
  if (parentId) {
    const parent = (units || []).find((u) => u.id === parentId)
    if (!parent) return 'Choose where it belongs.'
    if (parent.kind === 'bed') return 'Nothing can be placed inside a bed.'
    if (kind === 'bed' && parent.kind !== 'ward' && parent.kind !== 'room') return 'A bed must be placed in a ward or a room.'
  }
  const clash = (units || []).some((u) => (u.parent_id || null) === (parentId || null) && u.kind === kind && u.name.trim().toLowerCase() === n.toLowerCase())
  if (clash) return 'There is already one with that name in the same place.'
  return ''
}

/** Units as a flat list in tree order, each with its depth, for an indented list. Orphans (parent not visible) are roots. */
export function unitTree(units = []) {
  const list = (units || []).filter(Boolean)
  const ids = new Set(list.map((u) => u.id))
  const children = new Map()
  for (const u of list) {
    const key = u.parent_id && ids.has(u.parent_id) ? u.parent_id : null
    if (!children.has(key)) children.set(key, [])
    children.get(key).push(u)
  }
  const order = (a, b) => a.name.localeCompare(b.name)
  const out = []
  const seen = new Set()
  const walk = (parent, depth) => {
    for (const u of (children.get(parent) || []).sort(order)) {
      if (seen.has(u.id)) continue
      seen.add(u.id)
      out.push({ ...u, depth })
      walk(u.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** The full path of a unit ("Medicine › Medical Ward"), for pickers. */
export function unitPath(unitId, units = []) {
  const byId = new Map((units || []).map((u) => [u.id, u]))
  const parts = []
  let cur = byId.get(unitId)
  let guard = 0
  while (cur && guard++ < 10) { parts.unshift(cur.name); cur = cur.parent_id ? byId.get(cur.parent_id) : null }
  return parts.join(' › ')
}

/** Units staff can be assigned to (hospital_config_row_validate): active departments, units, wards, service points. */
export const assignableUnits = (units = []) =>
  (units || []).filter((u) => u.active !== false && ['department', 'unit', 'ward', 'service_point'].includes(u.kind))

const EVENT_LABELS = {
  view: 'Viewed a record', create: 'Created', edit: 'Edited', sign: 'Signed', approve: 'Approved', release: 'Released',
  export: 'Exported', print: 'Printed', disclose: 'Disclosed', permission_change: 'Access changed', config_change: 'Setup changed',
  // carehub_20270217: report templates and issued reports.
  upload: 'Uploaded', submit: 'Submitted for review', return: 'Returned for changes', activate: 'Activated', generate: 'Generated',
  verify: 'Verified', reprint: 'Reprinted',
}
const SUBJECT_LABELS = {
  encounter: 'a visit', hospital_units: 'a department, ward or bed', hospital_services: 'a clinical service',
  hospital_facility_settings: 'the unit-scope setting', hospital_staff_assignments: 'a staff assignment', staff: 'a staff member',
  role: 'a role', config_version: 'a configuration version', issued_report: 'a report document', imaging_report: 'an imaging report',
  imaging_request: 'an examination', lab_request: 'a lab request',
}

/** One audit event in plain words. Detail holds no clinical content, only operation codes and column names. */
export function auditEventText(e = {}) {
  const what = EVENT_LABELS[e.event] || e.event || 'Event'
  const subject = SUBJECT_LABELS[e.subject_type] || String(e.subject_type || '').replace(/_/g, ' ')
  const d = e.detail && typeof e.detail === 'object' ? e.detail : {}
  const extra = []
  if (d.op) extra.push(String(d.op).replace(/_/g, ' '))
  if (Array.isArray(d.changed) && d.changed.length) extra.push('changed ' + d.changed.map((c) => String(c).replace(/_/g, ' ')).join(', '))
  if (d.role) extra.push('role ' + d.role + (d.previous_role && d.previous_role !== d.role ? ' (was ' + d.previous_role + ')' : ''))
  if (d.config_key) extra.push(d.config_key + (d.version ? ' v' + d.version : ''))
  if (d.report_no) extra.push(d.report_no + (d.print_no > 1 ? ' (print ' + d.print_no + ')' : ''))
  if (d.template_key) extra.push('template ' + d.template_key + (d.template_version ? ' v' + d.template_version : ''))
  if (d.failed) extra.push('failed (' + (d.sqlstate || 'error') + '); the result was still released')
  return { what, subject, extra: extra.join(' · ') }
}
