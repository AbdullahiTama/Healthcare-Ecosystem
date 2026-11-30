// Hospital Model: pure rules of the nursing and doctor workspaces and of the clinical forms configuration
// (carehub_20270213; no data access). The database checks the same rules; these only explain them before sending.
// docs/architecture/Hospital-Nursing-and-Consultation.md
import { asList } from './index'
import { catalogueProblem } from './results'

const str = (v) => (v == null ? '' : String(v)).trim()
const when = (v) => String(v || '').slice(0, 16).replace('T', ' ')

// ── Configuration in use ──────────────────────────────────────────────────────

/** hospital_clinical_forms → { configured, levels (most urgent first), observations, templates }. Bad input reads as empty. */
export function clinicalForms(raw) {
  const f = raw && typeof raw === 'object' ? raw : {}
  const levels = asList(f.triage_scale?.levels)
    .filter((l) => l && l.code && l.label)
    .map((l) => ({ code: String(l.code), label: String(l.label), rank: Number(l.rank) || 99,
      reassessMinutes: Number.isInteger(l.reassess_minutes) ? l.reassess_minutes : null }))
    .sort((a, b) => a.rank - b.rank)
  const observations = asList(f.observations?.items)
    .filter((o) => o && o.code && o.label)
    .map((o) => ({ code: String(o.code), label: String(o.label), unit: str(o.unit), kind: o.kind === 'number' ? 'number' : 'text',
      min: typeof o.min === 'number' ? o.min : null, max: typeof o.max === 'number' ? o.max : null }))
  const templates = asList(f.templates)
    .filter((t) => t && t.key)
    .map((t) => ({ key: String(t.key), name: str(t.name), specialty: str(t.specialty), versionId: t.version_id || null,
      sections: asList(t.sections).filter((s) => s && s.key).map((s) => ({ key: String(s.key), label: str(s.label), hint: str(s.hint), required: s.required === true })) }))
  return { configured: f.triage_scale?.configured === true, levels, observations, templates }
}

// ── Triage assessment ────────────────────────────────────────────────────────

export const CORE_VITALS = [
  { key: 'bp', label: 'Blood pressure', placeholder: 'e.g. 120/80' },
  { key: 'pulse', label: 'Pulse (bpm)', placeholder: 'e.g. 72' },
  { key: 'temperature', label: 'Temperature (°C)', placeholder: 'e.g. 37.2' },
  { key: 'rr', label: 'Respiratory rate (/min)', placeholder: 'e.g. 16' },
  { key: 'spo2', label: 'Oxygen saturation (%)', placeholder: 'e.g. 98' },
  { key: 'weight', label: 'Weight (kg)', placeholder: 'e.g. 68' },
  { key: 'height', label: 'Height (cm)', placeholder: 'e.g. 170' },
  { key: 'blood_sugar', label: 'Blood sugar', placeholder: 'e.g. 5.6 mmol/L' },
]
const REQUIRED_ONE_OF = ['bp', 'pulse', 'temperature', 'rr', 'spo2']

/** '' when the assessment can be sent, else the reason (mirrors record_triage_assessment). */
export function assessmentProblem(form = {}, { initial = true, forms = { levels: [], observations: [] } } = {}) {
  if (initial && !str(form.presenting_concern)) return 'Enter the presenting concern.'
  if (!str(form.priority_code)) return 'Choose the priority.'
  if (!forms.levels.some((l) => l.code === form.priority_code)) return 'That priority is not on this hospital\'s triage scale.'
  if (CORE_VITALS.some((v) => str(form[v.key]).length > 40)) return 'Enter shorter vital sign values.'
  if (str(form.pain_score) && !/^(10|[0-9])$/.test(str(form.pain_score))) return 'The pain score is a whole number from 0 to 10.'
  if (str(form.reassess_in_minutes) && !(/^[0-9]{1,4}$/.test(str(form.reassess_in_minutes)) && +form.reassess_in_minutes >= 5 && +form.reassess_in_minutes <= 1440)) {
    return 'Set the next reassessment between 5 minutes and 24 hours.'
  }
  for (const o of forms.observations) {
    const v = str(form.observations?.[o.code])
    if (!v) continue
    if (o.kind === 'number') {
      if (!/^-?[0-9]{1,9}(\.[0-9]{1,4})?$/.test(v)) return `Enter a number for ${o.label}.`
      if ((o.min != null && +v < o.min) || (o.max != null && +v > o.max)) return `${o.label} must be between ${o.min ?? '-'} and ${o.max ?? '-'}.`
    }
  }
  const anyObservation = forms.observations.some((o) => str(form.observations?.[o.code]))
  if (!REQUIRED_ONE_OF.some((k) => str(form[k])) && !anyObservation) {
    return 'Record at least one vital sign (blood pressure, pulse, temperature, respiratory rate or oxygen saturation) or observation.'
  }
  if (form.escalate && !str(form.escalation_reason)) return 'Enter the reason for escalating to the doctor.'
  return ''
}

/** What record_triage_assessment takes, from the form. Only filled fields are sent. */
export function assessmentPayload(form = {}, { forms = { observations: [] } } = {}) {
  const out = {}
  for (const k of ['presenting_concern', 'relevant_history', 'pain_location', 'pain_character', 'priority_code', ...CORE_VITALS.map((v) => v.key)]) {
    if (str(form[k])) out[k] = str(form[k])
  }
  if (str(form.pain_score)) out.pain_score = Number(form.pain_score)
  if (str(form.reassess_in_minutes)) out.reassess_in_minutes = Number(form.reassess_in_minutes)
  if (str(form.assessed_at)) out.assessed_at = new Date(form.assessed_at).toISOString()
  const observations = forms.observations.filter((o) => str(form.observations?.[o.code])).map((o) => ({ code: o.code, value: str(form.observations[o.code]) }))
  if (observations.length) out.observations = observations
  if (form.escalate) out.escalation = { urgency: form.escalation_urgency === 'emergency' ? 'emergency' : 'urgent', reason: str(form.escalation_reason) }
  return out
}

export const TRIAGE_STATUS_LABEL = { waiting: 'Waiting for triage', in_progress: 'Being triaged', triaged: 'Triaged' }

/** hospital_nursing_queue rows for display. `now` makes "due" testable. */
export function nursingQueueRows(raw, now = new Date()) {
  return asList(raw).map((r) => {
    const due = r?.reassess_due_at ? new Date(r.reassess_due_at) : null
    const minutes = due ? Math.round((due - now) / 60000) : null
    return {
      id: r?.patient_id,
      clientId: r?.client_id,
      name: str(r?.full_name) || 'Patient',
      regNo: str(r?.reg_no),
      emergency: r?.encounter_type === 'emergency',
      status: str(r?.status),
      department: str(r?.department),
      arrivedAt: when(r?.arrived_at),
      nurse: str(r?.assigned_nurse),
      nurseId: r?.assigned_nurse_staff_id || null,
      triageStatus: str(r?.triage_status),
      triageStatusLabel: TRIAGE_STATUS_LABEL[r?.triage_status] || str(r?.triage_status),
      priority: str(r?.priority_label),
      priorityRank: r?.priority_rank ?? null,
      lastAssessedAt: when(r?.last_assessed_at),
      reassessDueAt: when(r?.reassess_due_at),
      reassessOverdue: r?.reassessment_overdue === true,
      reassessText: minutes == null ? '' : minutes <= 0 ? `Reassessment overdue by ${Math.abs(minutes)} min` : `Reassess in ${minutes} min`,
      escalations: Number(r?.open_escalations) || 0,
      escalationUrgency: str(r?.escalation_urgency),
      reviewsDue: Number(r?.care_plan_reviews_due) || 0,
    }
  })
}

/** Filters of the nursing workspace. */
export const NURSING_VIEWS = [
  { key: 'waiting', label: 'Waiting for triage', test: (r) => r.status === 'at_triage' },
  { key: 'due', label: 'Reassessment due', test: (r) => r.reassessOverdue },
  { key: 'escalated', label: 'Escalated', test: (r) => r.escalations > 0 },
  { key: 'all', label: 'All under care', test: () => true },
]

// ── Care plans ───────────────────────────────────────────────────────────────

export const CARE_EVENT_LABEL = { done: 'Done', delayed: 'Delayed', omitted: 'Omitted', evaluation: 'Evaluation', completed: 'Completed', discontinued: 'Discontinued' }

export function carePlanItemProblem(item = {}) {
  if (!str(item.need) || !str(item.goal) || !str(item.intervention)) return 'Enter the identified need, the goal and the intervention.'
  if (str(item.review_date) && str(item.review_date) < new Date().toISOString().slice(0, 10)) return 'The review date cannot be in the past.'
  return ''
}

export function carePlanEventProblem({ kind, note, reason } = {}) {
  if (!CARE_EVENT_LABEL[kind]) return 'Choose what happened.'
  if (['delayed', 'omitted', 'discontinued'].includes(kind) && !str(reason)) return `Enter the reason it was ${kind}.`
  if (kind === 'evaluation' && !str(note)) return 'Enter the evaluation.'
  return ''
}

/** hospital_care_plan for display. */
export function carePlanRows(raw) {
  return asList(raw).map((i) => ({
    id: i?.id, need: str(i?.need), goal: str(i?.goal), intervention: str(i?.intervention), rationale: str(i?.rationale), frequency: str(i?.frequency),
    responsible: str(i?.responsible_name), reviewDate: str(i?.review_date), reviewDue: i?.review_due === true, status: str(i?.status) || 'active',
    by: [i?.created_by_name, i?.created_role].filter(Boolean).join(', '), at: when(i?.created_at),
    events: asList(i?.events).map((e) => ({ id: e?.id, kind: str(e?.kind), label: CARE_EVENT_LABEL[e?.kind] || str(e?.kind), note: str(e?.note), reason: str(e?.reason),
      by: [e?.recorded_by_name, e?.recorded_role].filter(Boolean).join(', '), at: when(e?.created_at) })),
  }))
}

// ── Doctor workspace ─────────────────────────────────────────────────────────

/** hospital_doctor_queue rows for display. */
export function doctorQueueRows(raw) {
  return asList(raw).map((r) => ({
    id: r?.patient_id, clientId: r?.client_id, name: str(r?.full_name) || 'Patient', regNo: str(r?.reg_no), phone: str(r?.phone),
    emergency: r?.encounter_type === 'emergency', department: str(r?.department), doctor: str(r?.assigned_doctor), arrivedAt: when(r?.arrived_at),
    priority: str(r?.priority_label), priorityRank: r?.priority_rank ?? null, concern: str(r?.presenting_concern),
    escalations: Number(r?.open_escalations) || 0, escalationUrgency: str(r?.escalation_urgency),
  }))
}

/**
 * The doctor's clinical context from hospital_encounter_summary: only what bears on this consultation. Active
 * allergies; current medicines (not dispensed, or dispensed in this visit) as one line each; the latest assessment
 * and the previous one for trend; open escalations; active care plan items.
 */
export function clinicalContext(summary) {
  const s = summary && typeof summary === 'object' ? summary : {}
  const assessments = asList(s.assessments).map((a) => ({
    id: a?.id, kind: a?.assessment_kind === 'reassessment' ? 'Reassessment' : 'Triage', at: when(a?.assessed_at || a?.created_at), by: str(a?.nurse_name),
    priority: str(a?.priority_label), concern: str(a?.chief_complaint), history: str(a?.relevant_history),
    pain: a?.pain_score == null ? '' : `${a.pain_score}/10${a.pain_location ? ' ' + a.pain_location : ''}`,
    vitals: [['BP', a?.bp], ['Pulse', a?.pulse], ['Temp', a?.temperature], ['RR', a?.rr], ['SpO2', a?.spo2], ['Weight', a?.weight]]
      .filter(([, v]) => str(v)).map(([l, v]) => ({ label: l, value: str(v) })),
    observations: asList(a?.observations).map((o) => ({ label: str(o?.label), value: `${str(o?.value)}${o?.unit ? ' ' + o.unit : ''}` })),
    amendments: asList(a?.amendments).map((m) => ({ id: m?.id, kind: m?.kind === 'correction' ? 'Correction' : 'Addendum', body: str(m?.body), reason: str(m?.reason),
      by: [m?.author_name, m?.author_role].filter(Boolean).join(', '), at: when(m?.created_at) })),
  }))
  const medicines = asList(s.medicines)
    .filter((r) => r?.status !== 'dispensed' || r?.current_visit)
    .flatMap((r) => asList(r?.medicines).map((m, i) => ({
      key: `${r?.id}-${i}`, name: str(m?.name), detail: [m?.dose, m?.freq, m?.dur].map(str).filter(Boolean).join(' · '),
      status: r?.status === 'dispensed' ? 'Dispensed' : 'Prescribed', at: when(r?.created_at).slice(0, 10) })))
  return {
    allergies: asList(s.allergies).map((a) => ({ id: a?.id, substance: str(a?.substance), detail: [a?.reaction, a?.severity].map(str).filter(Boolean).join(' · ') })),
    medicines,
    latest: assessments[0] || null,
    previous: assessments[1] || null,
    assessments,
    escalations: asList(s.escalations).filter((x) => x?.status !== 'resolved').map((x) => ({
      id: x?.id, urgency: str(x?.urgency), reason: str(x?.reason), status: str(x?.status), by: str(x?.raised_by_name), at: when(x?.raised_at) })),
    carePlan: asList(s.care_plan).filter((i) => i?.status === 'active').map((i) => ({ id: i?.id, need: str(i?.need), intervention: str(i?.intervention) })),
    encounterType: str(s.visit?.encounter_type),
  }
}

/** The structured consultation's fields for complete_hospital_consultation (merged into the existing payload). */
export function structuredConsultation(consult = {}, template = null) {
  const out = {
    presenting_complaint: str(consult.pc), review_of_systems: str(consult.ros), assessment: str(consult.assessment), management_plan: str(consult.plan),
  }
  if (str(consult.fuDate)) Object.assign(out, { follow_up_date: str(consult.fuDate), follow_up_clinic: str(consult.fuClinic), follow_up_reason: str(consult.fuReason) })
  if (template) {
    out.template_key = template.key
    out.sections = Object.fromEntries(template.sections.map((s) => [s.key, str(consult.sections?.[s.key])]).filter(([, v]) => v))
  }
  return out
}

/** '' when the structured part is complete, else the reason (mirrors complete_hospital_consultation). */
export function structuredConsultationProblem(consult = {}, { template = null, triageComplaint = '' } = {}) {
  if (!str(consult.pc) && !str(triageComplaint)) return 'Enter the presenting complaint.'
  if (!str(consult.plan)) return 'Enter the management plan.'
  if (consult.disposition === 'Refer to Specialist' && !str(consult.refDest)) return 'Enter where the patient is referred.'
  if (str(consult.fuDate) && str(consult.fuDate) < new Date().toISOString().slice(0, 10)) return 'The follow-up date cannot be in the past.'
  const missing = template?.sections.find((s) => s.required && !str(consult.sections?.[s.key]))
  if (missing) return `Complete the template section "${missing.label}".`
  return ''
}

// ── Clinical forms configuration (Hospital Setup) ────────────────────────────

const CODE = /^[a-z0-9_-]{1,20}$/
const KEY = /^[a-z0-9_]{1,40}$/

/** A label → a code (lower case, a-z 0-9 _), for new levels, observations and sections. */
export const codeFrom = (label, max = 20) => str(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max) || 'item'

/** '' when a definition has the shape the database accepts (hospital_config_shape_problem), else the reason. */
export function definitionProblem(type, key, def = {}) {
  if (type === 'form' && key === 'triage_scale') {
    const levels = asList(def.levels)
    if (levels.length < 1 || levels.length > 10) return 'A triage scale has 1 to 10 levels.'
    for (const l of levels) {
      if (!CODE.test(str(l.code)) || !str(l.label) || str(l.label).length > 60 || !Number.isInteger(l.rank) || l.rank < 1 || l.rank > 10) {
        return 'Each triage level has a code, a label, and a rank from 1 (most urgent) to 10.'
      }
      if (l.reassess_minutes != null && !(Number.isInteger(l.reassess_minutes) && l.reassess_minutes >= 5 && l.reassess_minutes <= 1440)) {
        return 'A reassessment interval is 5 to 1440 minutes.'
      }
    }
    if (new Set(levels.map((l) => l.code)).size !== levels.length || new Set(levels.map((l) => l.rank)).size !== levels.length) {
      return 'Each triage level needs its own code and its own rank.'
    }
  } else if (type === 'form' && key === 'nursing_observations') {
    const items = asList(def.items)
    if (items.length > 40) return 'The observation list has up to 40 items.'
    for (const o of items) {
      if (!/^[a-z0-9_]{1,30}$/.test(str(o.code)) || !str(o.label) || str(o.label).length > 60 || !['number', 'text'].includes(o.kind) || str(o.unit).length > 20) {
        return 'Each observation has a code, a label, and a kind (number or text).'
      }
    }
    if (new Set(items.map((o) => o.code)).size !== items.length) return 'Each observation needs its own code.'
  } else if (type === 'template' && key.startsWith('consultation.')) {
    if (!str(def.name) || !str(def.specialty)) return 'A consultation template has a name and a specialty.'
    const sections = asList(def.sections)
    if (sections.length < 1 || sections.length > 30) return 'A consultation template has 1 to 30 sections.'
    for (const s of sections) if (!KEY.test(str(s.key)) || !str(s.label) || str(s.label).length > 80) return 'Each template section has a key and a label.'
    if (new Set(sections.map((s) => s.key)).size !== sections.length) return 'Each template section needs its own key.'
  } else {
    return catalogueProblem(type, key, def)
  }
  return ''
}

/** hospital_config_versions rows grouped by key: the active version, the latest draft, and the history. */
export function configGroups(rows) {
  const groups = new Map()
  for (const v of asList(rows)) {
    if (!v?.config_key) continue
    const g = groups.get(v.config_key) || { key: v.config_key, type: v.config_type, active: null, draft: null, approved: null, versions: [] }
    g.versions.push(v)
    if (v.status === 'active') g.active = v
    if (v.status === 'draft' && (!g.draft || v.version > g.draft.version)) g.draft = v
    if (v.status === 'approved' && (!g.approved || v.version > g.approved.version)) g.approved = v
    groups.set(v.config_key, g)
  }
  return [...groups.values()]
}
