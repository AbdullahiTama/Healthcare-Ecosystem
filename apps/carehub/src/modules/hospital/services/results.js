import { asList } from './index'
import { examStatusOf } from './radiology'

// Catalogues, orders, results and review (carehub_20270216_hospital_orders_results). Pure functions shared by the setup
// screen, the Doctor, the Lab and Imaging. The database is the authority on flags; flagPreview mirrors its rule only so
// the bench can show a flag before saving. docs/architecture/Hospital-Orders-and-Results.md

const str = (v) => (v == null ? '' : String(v)).trim()
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const CODE = /^[a-z0-9_]{1,30}$/
const LIMITS = ['low', 'high', 'critical_low', 'critical_high']

export const FLAG_LABEL = {
  normal: 'Within range', low: 'Low', high: 'High', critical_low: 'Critically low', critical_high: 'Critically high',
  abnormal: 'Abnormal', critical: 'Critical',
}
export const FLAG_TONE = { normal: 'green', low: 'amber', high: 'amber', abnormal: 'amber', critical_low: 'red', critical_high: 'red', critical: 'red' }
export const isCritical = (flag) => flag === 'critical' || flag === 'critical_low' || flag === 'critical_high'

// The laboratory lifecycle (carehub_20270216); which optional steps are used is the hospital's workflow / lab_lifecycle.
export const LINE_STATUS_LABEL = {
  requested: 'Requested', accepted: 'Accepted', collected: 'Sample collected', processing: 'Processing', completed: 'Completed',
  validated: 'Validated', released: 'Released', reviewed: 'Reviewed', cancelled: 'Cancelled',
}
export const LINE_STATUS_TONE = {
  requested: 'amber', accepted: 'amber', collected: 'blue', processing: 'blue', completed: 'purple', validated: 'teal', released: 'green', reviewed: 'green', cancelled: 'gray',
}
const DONE = ['released', 'reviewed', 'cancelled']
export const SPECIMEN_STATUS_LABEL = { collected: 'Collected, not yet received', received: 'Received', rejected: 'Rejected' }

/** The hospital's laboratory workflow with its defaults (hospital_lab_lifecycle). */
export function lifecycleFrom(raw = {}) {
  const r = raw || {}
  const list = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [])
  return {
    requireAcceptance: r.require_acceptance === true, requireSpecimen: r.require_specimen !== false, processingStep: r.processing_step === true,
    releaseOnValidation: r.release_on_validation === true, validatorMustDiffer: r.validator_must_differ === true,
    validatorRoles: list(r.validator_roles), escalateToRoles: list(r.escalate_to_roles),
    criticalAckMinutes: isNum(r.critical_ack_minutes) ? r.critical_ack_minutes : null,
  }
}

/** What the laboratory can do next with a line, given the hospital's workflow and the line's specimen. */
export function nextSteps(line, lifecycle) {
  const lc = lifecycle || lifecycleFrom()
  const st = line?.status
  const received = line?.specimen?.status === 'received'
  return {
    accept: st === 'requested' && lc.requireAcceptance,
    collect: st === 'accepted' || (st === 'requested' && !lc.requireAcceptance),
    process: lc.processingStep && st === 'collected' && received,
    enter: (st === 'processing') || (st === 'collected' && received && !lc.processingStep)
      || (!lc.requireSpecimen && (st === 'accepted' || (st === 'requested' && !lc.requireAcceptance))),
    validate: st === 'completed',
    release: st === 'validated',
    change: st === 'completed' || st === 'validated',
    amend: st === 'released' || st === 'reviewed',
    cancel: !DONE.includes(st) && !(line?.version > 0),
  }
}

/** The hospital's active catalogue (hospital_catalogue) split into lab tests and imaging procedures. */
export function catalogueFrom(rows) {
  const all = asList(rows).filter((r) => r && r.key && r.definition)
  const entry = (r) => ({ key: r.key, versionId: r.version_id, version: r.version, name: str(r.name || r.definition?.name), definition: r.definition })
  return {
    lab: all.filter((r) => r.kind === 'lab').map(entry),
    imaging: all.filter((r) => r.kind === 'imaging').map(entry),
  }
}

/** Catalogue entries whose name contains the text (case-insensitive), up to `limit`. */
export function searchCatalogue(entries, text, limit = 8) {
  const q = str(text).toLowerCase()
  if (!q) return []
  return asList(entries).filter((e) => e.name.toLowerCase().includes(q)).slice(0, limit)
}

/**
 * The first range that applies: its sex is 'any' or the patient's recorded sex, and the patient's age is in its band
 * (from, up to but not including). A sex- or age-specific range never applies when that is unknown. (hospital_pick_range)
 */
export function pickRange(ranges, sex, ageYears) {
  return asList(ranges).find((r) => {
    if (!r || typeof r !== 'object') return false
    const s = r.sex || 'any'
    if (s !== 'any' && s !== sex) return false
    if (isNum(r.age_min) && !(isNum(ageYears) && ageYears >= r.age_min)) return false
    if (isNum(r.age_max) && !(isNum(ageYears) && ageYears < r.age_max)) return false
    return true
  }) || null
}

/** The flag for a number against a range; a value equal to a limit is inside it; no range or no limits: none. (hospital_numeric_flag) */
export function numericFlag(value, range) {
  if (!range || !isNum(value)) return null
  if (isNum(range.critical_low) && value < range.critical_low) return 'critical_low'
  if (isNum(range.critical_high) && value > range.critical_high) return 'critical_high'
  if (isNum(range.low) && value < range.low) return 'low'
  if (isNum(range.high) && value > range.high) return 'high'
  return LIMITS.some((k) => isNum(range[k])) ? 'normal' : null
}

/** The flag the database will give a component's value (for display before saving). */
export function flagPreview(component, raw, patient = {}) {
  const v = str(raw)
  if (!v || !component) return null
  if (component.kind === 'numeric') {
    if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(v)) return null
    return numericFlag(Number(v), pickRange(component.ranges, patient.sex, patient.ageYears))
  }
  if (component.kind === 'choice') {
    const c = asList(component.choices).find((x) => str(x.value).toLowerCase() === v.toLowerCase())
    if (!c) return null
    return c.flag && c.flag !== 'none' ? c.flag : 'normal'
  }
  return null
}

/** "10–20 u/L", "≥ 10", "critical < 5", or '' (for a range applied). */
export function rangeLabel(range, unit = '') {
  if (!range) return ''
  const u = unit ? ` ${unit}` : ''
  const parts = []
  if (isNum(range.low) && isNum(range.high)) parts.push(`${range.low}–${range.high}${u}`)
  else if (isNum(range.low)) parts.push(`≥ ${range.low}${u}`)
  else if (isNum(range.high)) parts.push(`≤ ${range.high}${u}`)
  const crit = [isNum(range.critical_low) ? `< ${range.critical_low}` : '', isNum(range.critical_high) ? `> ${range.critical_high}` : ''].filter(Boolean)
  if (crit.length) parts.push(`critical ${crit.join(' or ')}`)
  const who = [range.sex && range.sex !== 'any' ? range.sex : '', isNum(range.age_min) || isNum(range.age_max) ? `age ${range.age_min ?? 0}–${range.age_max ?? '…'}` : ''].filter(Boolean)
  return parts.join('; ') + (who.length ? ` (${who.join(', ')})` : '')
}

/**
 * Checks a value form before sending: { values, problem }. For a catalogued test, `form` is { code: text } and values
 * keeps the components given (numbers as numbers); for one not in the catalogue, `form` is { result, unit }.
 */
export function resultValues(definition, form = {}) {
  if (!definition) {
    const result = str(form.result)
    if (!result) return { values: null, problem: 'Enter the result.' }
    return { values: { result, ...(str(form.unit) ? { unit: str(form.unit) } : {}) }, problem: '' }
  }
  const values = {}
  for (const c of asList(definition.components)) {
    const v = str(form[c.code])
    if (!v) continue
    if (c.kind === 'numeric') {
      if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(v)) return { values: null, problem: `Enter ${c.label} as a number.` }
      values[c.code] = Number(v)
    } else if (c.kind === 'choice') {
      if (!asList(c.choices).some((x) => str(x.value).toLowerCase() === v.toLowerCase())) return { values: null, problem: `Choose one of the answers for ${c.label}.` }
      values[c.code] = v
    } else {
      values[c.code] = v
    }
  }
  if (!Object.keys(values).length) return { values: null, problem: 'Enter at least one result.' }
  return { values, problem: '' }
}

/** Per-component comments to send: only the non-empty ones, for components of the test (or 'result'). */
export function commentsFrom(definition, comments = {}) {
  const codes = definition ? asList(definition.components).map((c) => c.code) : ['result']
  const out = {}
  for (const code of codes) if (str(comments[code])) out[code] = str(comments[code])
  return out
}

/** Mirrors hospital_config_shape_problem for the catalogue and the workflows ('' when fine). */
export function catalogueProblem(type, key, def = {}) {
  if (type === 'terminology' && key.startsWith('lab_test.')) {
    if (!str(def.name) || str(def.name).length > 120) return 'A lab test has a name (up to 120 characters).'
    const comps = asList(def.components)
    if (comps.length < 1 || comps.length > 40) return 'A lab test has 1 to 40 components (one for a single result).'
    for (const c of comps) {
      if (!CODE.test(str(c.code)) || !str(c.label) || !['numeric', 'choice', 'text'].includes(c.kind) || str(c.unit).length > 20) {
        return 'Each component has a code, a label, a kind (numeric, choice or text), and optionally a unit.'
      }
      if (c.kind === 'numeric') {
        const ranges = asList(c.ranges)
        if (ranges.length > 10) return `${c.label}: up to 10 reference ranges.`
        for (const r of ranges) {
          if (!['any', 'male', 'female', undefined].includes(r.sex)) return `${c.label}: each range has a sex (any, male or female).`
          for (const k of ['age_min', 'age_max', ...LIMITS]) if (r[k] != null && !isNum(r[k])) return `${c.label}: limits and ages are numbers.`
          if (isNum(r.age_min) && isNum(r.age_max) && r.age_min >= r.age_max) return `${c.label}: an age band goes from a lower to a higher age.`
          const order = [r.critical_low, r.low, r.high, r.critical_high].filter(isNum)
          if (order.some((x, i) => i > 0 && x < order[i - 1]) || (isNum(r.critical_low) && isNum(r.critical_high) && r.critical_low >= r.critical_high)) {
            return `${c.label}: the limits must be in order (critical low, low, high, critical high).`
          }
        }
      }
      if (c.kind === 'choice') {
        const choices = asList(c.choices)
        if (choices.length < 1 || choices.length > 20) return `${c.label}: a choice has 1 to 20 answers.`
        if (choices.some((x) => !str(x.value) || str(x.value).length > 40)) return `${c.label}: each answer has a value.`
        if (new Set(choices.map((x) => str(x.value).toLowerCase())).size !== choices.length) return `${c.label}: each answer must be different.`
      }
    }
    if (new Set(comps.map((c) => c.code)).size !== comps.length) return 'Each component needs its own code.'
  } else if (type === 'terminology' && key.startsWith('imaging.')) {
    if (!str(def.name) || !str(def.modality)) return 'An imaging procedure has a name and a modality.'
  } else if (type === 'workflow' && key === 'imaging_lifecycle') {
    if (Object.keys(def).some((k) => !['require_scheduling', 'verifier_must_differ', 'verifier_roles'].includes(k))) {
      return 'The radiology workflow has: scheduling required, a second person to verify, and the roles that verify.'
    }
    for (const k of ['require_scheduling', 'verifier_must_differ']) if (def[k] != null && typeof def[k] !== 'boolean') return 'Each radiology workflow setting is on or off.'
    if (def.verifier_roles != null && (!Array.isArray(def.verifier_roles) || def.verifier_roles.length > 20 || def.verifier_roles.some((r) => !str(r) || str(r).length > 60))) {
      return 'Roles are listed by name (up to 20).'
    }
  } else if (type === 'workflow' && key === 'continuity') {
    const NUMS = { reminder_hours_before: [0, 168], missed_grace_minutes: [5, 1440], post_consultation_hours: [0, 720], post_discharge_hours: [0, 720],
      review_reminder_days_before: [0, 30], max_attempts: [1, 10], retry_minutes: [1, 1440], task_escalate_after_minutes: [5, 10080] }
    const SWITCHES = ['missed_outreach', 'notify_on_booking']
    if (Object.keys(def).some((k) => !(k in NUMS) && !SWITCHES.includes(k))) return 'The continuity settings are the reminder, missed, follow-up, retry and escalation settings.'
    for (const k of SWITCHES) if (def[k] != null && typeof def[k] !== 'boolean') return 'Missed-appointment outreach and booking notices are on or off.'
    for (const [k, [lo, hi]] of Object.entries(NUMS)) {
      if (def[k] != null && !(Number.isInteger(def[k]) && def[k] >= lo && def[k] <= hi)) return `Enter a whole number from ${lo} to ${hi} for each continuity setting.`
    }
  } else if (type === 'workflow' && key === 'imaging_integration') {
    if (typeof def.enabled !== 'boolean' || str(def.system).length > 60) return 'The imaging integration is on or off, with optionally the name of the system it feeds.'
  } else if (type === 'workflow' && key === 'lab_lifecycle') {
    for (const k of ['require_acceptance', 'require_specimen', 'processing_step', 'release_on_validation', 'validator_must_differ']) {
      if (def[k] != null && typeof def[k] !== 'boolean') return 'Each laboratory workflow step is on or off.'
    }
    for (const k of ['validator_roles', 'escalate_to_roles']) {
      if (def[k] != null && (!Array.isArray(def[k]) || def[k].length > 20 || def[k].some((r) => !str(r) || str(r).length > 60))) return 'Roles are listed by name (up to 20).'
    }
    const m = def.critical_ack_minutes
    if (m != null && !(Number.isInteger(m) && m >= 5 && m <= 1440)) return 'The time to acknowledge a critical result is 5 to 1440 minutes, or not set.'
  }
  return ''
}

/** A lab line from hospital_lab_item_json: status, specimen, latest and earlier entries, acknowledgement of the current version. */
export function labLine(raw) {
  const entries = asList(raw?.entries).map((e) => ({
    entryNo: e.entry_no, reason: str(e.reason), comment: str(e.comment), by: str(e.by), role: str(e.role), at: str(e.at),
    values: asList(e.values).map((v) => ({
      code: v.code, label: str(v.label), kind: v.kind, unit: str(v.unit), flag: v.flag || null, range: v.range || null, comment: str(v.comment),
      value: v.kind === 'numeric' && v.value_numeric != null ? String(v.value_numeric) : str(v.value_text),
    })),
  }))
  const acks = asList(raw?.acknowledgements)
  const version = Number(raw?.result_version || 0)
  const sp = raw?.specimen
  return {
    id: raw?.id, name: str(raw?.test_name), status: raw?.status || '', critical: !!raw?.critical, version,
    catalogued: !!raw?.catalogued, files: raw?.files ?? null, definition: raw?.definition || null, catalogueVersion: raw?.catalogue_version ?? null,
    specimen: sp ? { id: sp.id, accession: str(sp.accession_no), type: str(sp.type), status: sp.status, collectedAt: str(sp.collected_at), collectedBy: str(sp.collected_by),
      receivedAt: str(sp.received_at), receivedBy: str(sp.received_by) } : null,
    acceptedBy: str(raw?.accepted_by_name), processingBy: str(raw?.processing_by_name),
    resultedBy: str(raw?.resulted_by_name), resultedById: raw?.resulted_by_id || null, validatedBy: str(raw?.validated_by_name),
    releasedBy: str(raw?.released_by_name), releasedAt: str(raw?.released_at), reviewedBy: str(raw?.reviewed_by_name),
    cancelledBy: str(raw?.cancelled_by_name), cancelReason: str(raw?.cancel_reason),
    latest: entries[0] || null, earlier: entries.slice(1), pendingAmendment: !!raw?.pending_amendment,
    amended: version > 1 || !!raw?.pending_amendment,
    acknowledged: version > 0 && acks.some((a) => Number(a.version) === version), acks,
    alert: raw?.alert ? { id: raw.alert.id, status: raw.alert.status, dueAt: str(raw.alert.due_at), level: Number(raw.alert.level || 0), notifyName: str(raw.alert.notify_name) } : null,
    priority: raw?.priority || '', orderedAt: str(raw?.ordered_at), requestedBy: str(raw?.requested_by), regNo: str(raw?.reg_no),
  }
}

/** A scan from hospital_imaging_json. */
export function scanFrom(raw) {
  const reports = asList(raw?.reports).map((r) => ({
    entryNo: r.entry_no, technique: str(r.technique), findings: str(r.findings), impression: str(r.impression), url: str(r.report_url),
    reason: str(r.reason), by: str(r.by), role: str(r.role), at: str(r.at),
  }))
  const version = Number(raw?.result_version || 0)
  const acks = asList(raw?.acknowledgements)
  return {
    id: raw?.id, patientId: raw?.patient_id, name: [str(raw?.scan_type), str(raw?.body_part)].filter(Boolean).join(' · ') || 'Scan',
    examName: str(raw?.scan_type) || 'Scan', bodyRegion: str(raw?.body_part),
    modality: str(raw?.modality), clinicalInfo: str(raw?.clinical_info), preparation: str(raw?.preparation), status: raw?.status || '',
    examStatus: examStatusOf(raw || {}), priority: raw?.priority === 'urgent' ? 'urgent' : 'routine', accessionNo: str(raw?.accession_no),
    catalogued: !!raw?.catalogued, requestedBy: str(raw?.requested_by), requestingDepartment: str(raw?.requesting_department), createdAt: str(raw?.created_at),
    scheduledFor: str(raw?.scheduled_for), scheduledLocation: str(raw?.scheduled_location), scheduleNote: str(raw?.schedule_note),
    scheduledBy: str(raw?.scheduled_by_name), performedAt: str(raw?.performed_at), performedBy: str(raw?.performed_by_name),
    reportedBy: str(raw?.reported_by_name), verifiedBy: str(raw?.verified_by_name), verifiedAt: str(raw?.verified_at),
    releasedBy: str(raw?.released_by_name), releasedAt: str(raw?.released_at),
    studyUid: str(raw?.study_instance_uid), viewerUrl: str(raw?.viewer_url), latestEntryById: raw?.latest_entry_by_id || null,
    pendingAmendment: !!raw?.pending_amendment,
    cancelledBy: str(raw?.cancelled_by_name), cancelReason: str(raw?.cancel_reason), version,
    latest: reports[0] || null, earlier: reports.slice(1), acknowledged: version > 0 && acks.some((a) => Number(a.version) === version), acks,
  }
}

/** hospital_visit_results for the Doctor. */
export function visitResults(raw) {
  const lab = asList(raw?.lab).map(labLine)
  const imaging = asList(raw?.imaging).map(scanFrom)
  const open = [...lab.filter((l) => !DONE.includes(l.status)), ...imaging.filter((s) => !['released', 'cancelled'].includes(s.examStatus))]
  return { lab, imaging, pending: open.length }
}

/** hospital_results_inbox rows: critical first (the database's order), grouped by patient for display. */
export function inboxGroups(rows) {
  const groups = new Map()
  for (const r of asList(rows)) {
    if (!r?.subject_id) continue
    const g = groups.get(r.patient_id) || { patientId: r.patient_id, patientName: str(r.patient_name) || 'Patient', regNo: str(r.reg_no), status: r.encounter_status, critical: false, items: [] }
    g.items.push({ type: r.subject_type, id: r.subject_id, name: str(r.name), critical: !!r.critical, abnormal: !!r.abnormal, amended: !!r.amended,
      releasedAt: str(r.released_at), releasedBy: str(r.released_by), mine: !!r.mine })
    g.critical = g.critical || !!r.critical
    groups.set(r.patient_id, g)
  }
  return [...groups.values()].sort((a, b) => Number(b.critical) - Number(a.critical))
}

export const LAB_VIEWS = [
  { key: 'pending', label: 'Pending orders' }, { key: 'specimens', label: 'Specimens' }, { key: 'processing', label: 'Processing' },
  { key: 'validation', label: 'Validation' }, { key: 'release', label: 'Release' }, { key: 'done', label: 'Done' },
]
/** The queues the database counts and pages (diagnostic_lab_queue, carehub_20270438). */
export const LAB_QUEUE_VIEWS = [...LAB_VIEWS.slice(0, 2), { key: 'rejected', label: 'Rejected samples' }, ...LAB_VIEWS.slice(2), { key: 'cancelled', label: 'Cancelled' }]
/** Worklist rows as the screens use them; `extra` is what diagnostic_lab_queue adds. */
export const labRows = (rows) => asList(rows).map((r) => ({
  id: r.id, patientId: r.patient_id, patientName: str(r.patient_name) || 'Patient', regNo: str(r.reg_no), priority: r.priority || 'routine',
  notes: str(r.notes), status: r.status, requestedBy: str(r.requested_by), department: str(r.department), createdAt: str(r.created_at), ...(r.extra ? { extra: r.extra } : {}),
  items: asList(r.items).map((i) => ({ id: i.id, name: str(i.name), status: i.status, critical: !!i.critical, catalogued: !!i.catalogued,
    specimenStatus: i.specimen_status || null, version: Number(i.version || 0) })),
}))
/**
 * The lab worklist (hospital_lab_worklist) by view: pending orders (to accept or collect), specimens (collected, not
 * yet received), processing (received; results to enter), validation (completed), release (validated), done.
 */
export function labWorklist(rows, view = 'pending') {
  const list = labRows(rows)
  const match = {
    pending: (i) => i.status === 'requested' || i.status === 'accepted',
    specimens: (i) => i.status === 'collected' && i.specimenStatus === 'collected',
    processing: (i) => i.status === 'processing' || (i.status === 'collected' && i.specimenStatus === 'received'),
    validation: (i) => i.status === 'completed',
    release: (i) => i.status === 'validated',
  }[view]
  if (match) return list.filter((r) => r.items.some(match))
  return list.filter((r) => r.items.every((i) => DONE.includes(i.status)))
}

/** The lab and imaging parts of an order, from the picker's state, for place_orders or the consultation. */
export function orderPayload({ tests = [], scans = [], priority = 'routine', notes = '' }) {
  return {
    lab: { tests: asList(tests).map((t) => (t.key ? { key: t.key } : { name: str(t.name) })).filter((t) => t.key || t.name), priority, notes: str(notes) },
    imaging: asList(scans).filter((s) => s.key || str(s.scan_type)).map((s) => (s.key
      ? { key: s.key, clinical_info: str(s.clinical_info) }
      : { scan_type: str(s.scan_type), body_part: str(s.body_part), clinical_info: str(s.clinical_info) })),
  }
}

/** Open and escalated critical results (hospital_critical_alerts). */
export function criticalAlerts(rows) {
  return asList(rows).filter((a) => a && a.id).map((a) => ({
    id: a.id, itemId: a.item_id, patientId: a.patient_id, patientName: str(a.patient_name) || 'Patient', regNo: str(a.reg_no), test: str(a.test_name),
    status: a.status, level: Number(a.level || 0), dueAt: str(a.due_at), overdue: !!a.overdue, notifyName: str(a.notify_name), mine: !!a.mine,
    createdAt: str(a.created_at), events: asList(a.events).map((e) => ({ event: e.event, note: str(e.note), by: str(e.by), at: str(e.at) })),
  }))
}

/** A specimen from hospital_lab_request_detail. */
export function specimenFrom(s) {
  return { id: s?.id, accession: str(s?.accession_no), type: str(s?.specimen_type), status: s?.status, collectedAt: str(s?.collected_at),
    collectedBy: str(s?.collected_by_name), receivedAt: str(s?.received_at), receivedBy: str(s?.received_by_name), rejectedBy: str(s?.rejected_by_name),
    rejectionReason: str(s?.rejection_reason), site: str(s?.collection_site), condition: str(s?.received_condition) }
}

/** The specimen type to suggest for lines: the catalogue's, when every line names the same one. */
export function suggestedSpecimen(lines) {
  const types = [...new Set(asList(lines).map((l) => str(l?.definition?.specimen)))]
  return types.length === 1 ? types[0] : ''
}
