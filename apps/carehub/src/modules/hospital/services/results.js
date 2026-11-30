import { asList } from './index'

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

export const LINE_STATUS_LABEL = { ordered: 'Waiting for results', resulted: 'Waiting for release', released: 'Released', cancelled: 'Cancelled' }
export const SCAN_STATUS_LABEL = { pending: 'Waiting for the report', reported: 'Waiting for release', completed: 'Released', cancelled: 'Cancelled' }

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

/** Mirrors hospital_config_shape_problem for the catalogue and release setting ('' when fine). */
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
  } else if (type === 'workflow' && key === 'results_release') {
    if (typeof def.two_person_release !== 'boolean') return 'Say whether results need a second person to release them.'
  }
  return ''
}

/** A lab line from hospital_lab_item_json: the latest entry, earlier entries, acknowledgement of the current version. */
export function labLine(raw) {
  const entries = asList(raw?.entries).map((e) => ({
    entryNo: e.entry_no, reason: str(e.reason), by: str(e.by), role: str(e.role), at: str(e.at),
    values: asList(e.values).map((v) => ({
      code: v.code, label: str(v.label), kind: v.kind, unit: str(v.unit), flag: v.flag || null, range: v.range || null,
      value: v.kind === 'numeric' && v.value_numeric != null ? String(v.value_numeric) : str(v.value_text),
    })),
  }))
  const acks = asList(raw?.acknowledgements)
  const version = Number(raw?.result_version || 0)
  return {
    id: raw?.id, name: str(raw?.test_name), status: raw?.status || '', critical: !!raw?.critical, version,
    catalogued: !!raw?.catalogued, definition: raw?.definition || null, catalogueVersion: raw?.catalogue_version ?? null,
    resultedBy: str(raw?.resulted_by_name), resultedById: raw?.resulted_by_id || null, releasedBy: str(raw?.released_by_name), releasedAt: str(raw?.released_at),
    cancelledBy: str(raw?.cancelled_by_name), cancelReason: str(raw?.cancel_reason),
    latest: entries[0] || null, earlier: entries.slice(1), amended: version > 1 || (raw?.status === 'resulted' && version >= 1),
    acknowledged: version > 0 && acks.some((a) => Number(a.version) === version), acks,
    priority: raw?.priority || '', orderedAt: str(raw?.ordered_at), requestedBy: str(raw?.requested_by),
  }
}

/** A scan from hospital_imaging_json. */
export function scanFrom(raw) {
  const reports = asList(raw?.reports).map((r) => ({
    entryNo: r.entry_no, technique: str(r.technique), findings: str(r.findings), impression: str(r.impression), url: str(r.report_url),
    reason: str(r.reason), by: str(r.by), at: str(r.at),
  }))
  const version = Number(raw?.result_version || 0)
  const acks = asList(raw?.acknowledgements)
  return {
    id: raw?.id, patientId: raw?.patient_id, name: [str(raw?.scan_type), str(raw?.body_part)].filter(Boolean).join(' · ') || 'Scan',
    modality: str(raw?.modality), clinicalInfo: str(raw?.clinical_info), preparation: str(raw?.preparation), status: raw?.status || '',
    catalogued: !!raw?.catalogued, requestedBy: str(raw?.requested_by), createdAt: str(raw?.created_at),
    reportedBy: str(raw?.reported_by_name), releasedBy: str(raw?.released_by_name), releasedAt: str(raw?.released_at),
    cancelledBy: str(raw?.cancelled_by_name), cancelReason: str(raw?.cancel_reason), version,
    latest: reports[0] || null, earlier: reports.slice(1), acknowledged: version > 0 && acks.some((a) => Number(a.version) === version), acks,
  }
}

/** hospital_visit_results for the Doctor. */
export function visitResults(raw) {
  const lab = asList(raw?.lab).map(labLine)
  const imaging = asList(raw?.imaging).map(scanFrom)
  const open = [...lab.filter((l) => l.status === 'ordered' || l.status === 'resulted'), ...imaging.filter((s) => s.status === 'pending' || s.status === 'reported')]
  return { lab, imaging, pending: open.length }
}

/** hospital_results_inbox rows: critical first (the database's order), grouped by patient for display. */
export function inboxGroups(rows) {
  const groups = new Map()
  for (const r of asList(rows)) {
    if (!r?.subject_id) continue
    const g = groups.get(r.patient_id) || { patientId: r.patient_id, patientName: str(r.patient_name) || 'Patient', regNo: str(r.reg_no), status: r.encounter_status, critical: false, items: [] }
    g.items.push({ type: r.subject_type, id: r.subject_id, name: str(r.name), critical: !!r.critical, abnormal: !!r.abnormal, amended: !!r.amended,
      releasedAt: str(r.released_at), releasedBy: str(r.released_by) })
    g.critical = g.critical || !!r.critical
    groups.set(r.patient_id, g)
  }
  return [...groups.values()].sort((a, b) => Number(b.critical) - Number(a.critical))
}

/** The lab worklist (hospital_lab_worklist) by view: results to enter, to release, or done. */
export function labWorklist(rows, view = 'enter') {
  const list = asList(rows).map((r) => ({
    id: r.id, patientId: r.patient_id, patientName: str(r.patient_name) || 'Patient', regNo: str(r.reg_no), priority: r.priority || 'routine',
    notes: str(r.notes), status: r.status, requestedBy: str(r.requested_by), createdAt: str(r.created_at),
    items: asList(r.items).map((i) => ({ id: i.id, name: str(i.name), status: i.status, critical: !!i.critical, catalogued: !!i.catalogued })),
  }))
  const has = (r, s) => r.items.some((i) => i.status === s)
  if (view === 'enter') return list.filter((r) => has(r, 'ordered'))
  if (view === 'release') return list.filter((r) => has(r, 'resulted'))
  return list.filter((r) => !has(r, 'ordered') && !has(r, 'resulted'))
}

/** The imaging worklist (hospital_imaging_worklist) by view. */
export function imagingWorklist(rows, view = 'report') {
  const list = asList(rows).map((r) => ({
    id: r.id, patientId: r.patient_id, patientName: str(r.patient_name) || 'Patient', regNo: str(r.reg_no), status: r.status,
    name: [str(r.scan_type), str(r.body_part)].filter(Boolean).join(' · ') || 'Scan', modality: str(r.modality), requestedBy: str(r.requested_by),
    createdAt: str(r.created_at), catalogued: !!r.catalogued,
  }))
  if (view === 'report') return list.filter((r) => r.status === 'pending')
  if (view === 'release') return list.filter((r) => r.status === 'reported')
  return list.filter((r) => r.status === 'completed' || r.status === 'cancelled')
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
