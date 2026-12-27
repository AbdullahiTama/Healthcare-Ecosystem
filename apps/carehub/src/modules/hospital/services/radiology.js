import { asList } from './index'

// Radiology (carehub_20270217): the examination lifecycle, the worklist views and what the signed-in member can do
// next. Pure functions shared by the Radiology workspace, the Doctor and the patient record. The database decides;
// these only choose which actions to offer and explain why one is not offered.
// docs/architecture/Hospital-Radiology-and-Reports.md

const str = (v) => (v == null ? '' : String(v)).trim()

export const EXAM_STATUS_LABEL = {
  requested: 'Requested', scheduled: 'Scheduled', performed: 'Performed', draft: 'Report draft', verification: 'Awaiting verification',
  released: 'Released', cancelled: 'Cancelled',
}
export const EXAM_STATUS_TONE = {
  requested: 'amber', scheduled: 'blue', performed: 'purple', draft: 'purple', verification: 'teal', released: 'green', cancelled: 'gray',
}
/** The steps in order, for the progress shown on an examination. */
export const EXAM_STEPS = ['requested', 'scheduled', 'performed', 'draft', 'verification', 'released']

/** With arrival and start recorded (carehub_20270438). Neither is a status of the database's: the examination stays scheduled. */
export const EXAM_STEPS_DETAILED = ['requested', 'scheduled', 'arrived', 'started', 'performed', 'draft', 'verification', 'released']
const STAGE = { arrived: { label: 'Patient arrived', tone: 'purple' }, started: { label: 'In progress', tone: 'purple' } }
/** Where an examination stands: its status, or arrived or started while it is still to be performed. extra: diagnostic_imaging_extras. */
export function examStage(status, extra) {
  const key = ['requested', 'scheduled'].includes(status) ? (extra?.started_at ? 'started' : extra?.arrived_at ? 'arrived' : status) : status
  return { key, label: STAGE[key]?.label || EXAM_STATUS_LABEL[key] || key, tone: STAGE[key]?.tone || EXAM_STATUS_TONE[key] || 'gray' }
}
export const examStepLabel = (key) => STAGE[key]?.label || EXAM_STATUS_LABEL[key]

/** The examination's lifecycle from either column (exam_status since carehub_20270217; the earlier status otherwise). */
export function examStatusOf(raw = {}) {
  if (raw.exam_status) return raw.exam_status
  return { reported: 'verification', completed: 'released', cancelled: 'cancelled' }[raw.status] || 'requested'
}

/** The hospital's radiology workflow with the defaults the owner chose (hospital_imaging_lifecycle). */
export function imagingLifecycleFrom(raw = {}) {
  const r = raw || {}
  return {
    requireScheduling: r.require_scheduling === true,
    verifierMustDiffer: r.verifier_must_differ !== false,
    verifierRoles: Array.isArray(r.verifier_roles) ? r.verifier_roles.map(str).filter(Boolean) : [],
  }
}

export const RADIOLOGY_VIEWS = [
  { key: 'book', label: 'To schedule or perform', empty: 'No examinations waiting to be scheduled or performed' },
  { key: 'report', label: 'To report', empty: 'No examinations waiting for a report' },
  { key: 'verify', label: 'To verify', empty: 'No reports waiting for verification' },
  { key: 'done', label: 'Recently released', empty: 'Nothing released recently' },
]
const VIEW_STATUSES = { book: ['requested', 'scheduled'], report: ['performed', 'draft'], verify: ['verification'], done: ['released', 'cancelled'] }

/** hospital_imaging_worklist rows for a view (the database's order: open first, urgent first, by booking time). */
export function radiologyWorklist(rows, view = 'book') {
  const list = asList(rows).map((r) => ({
    id: r.id, patientId: r.patient_id, patientName: str(r.patient_name) || 'Patient', regNo: str(r.reg_no),
    name: [str(r.scan_type), str(r.body_part)].filter(Boolean).join(' · ') || 'Scan', modality: str(r.modality),
    examStatus: examStatusOf(r), priority: r.priority === 'urgent' ? 'urgent' : 'routine', accessionNo: str(r.accession_no),
    scheduledFor: str(r.scheduled_for), scheduledLocation: str(r.scheduled_location), performedAt: str(r.performed_at),
    requestedBy: str(r.requested_by), createdAt: str(r.created_at), catalogued: !!r.catalogued, pendingAmendment: !!r.pending_amendment,
    latestEntryById: r.latest_entry_by_id || null, draftBy: str(r.draft_by),
  }))
  const statuses = VIEW_STATUSES[view] || VIEW_STATUSES.book
  return list.filter((r) => statuses.includes(r.examStatus))
}

/**
 * What the signed-in member can do with an examination (exam: scanFrom(detail.scan)), and why verification is not
 * offered when it is not. me: the member's user id; canVerify: the database's answer for their role.
 */
export function examActions({ exam, lifecycle, canVerify = false, me = null, hasDraft = false }) {
  const s = exam?.examStatus || 'requested'
  const lc = lifecycle || imagingLifecycleFrom()
  const own = !!me && !!exam?.latestEntryById && exam.latestEntryById === me
  const released = Number(exam?.version || 0) > 0
  let verifyBlocked = ''
  if (s === 'verification') {
    if (!canVerify) verifyBlocked = 'Your role does not verify reports at this hospital.'
    else if (lc.verifierMustDiffer && own) verifyBlocked = 'Another member of imaging must verify a report you wrote.'
  }
  return {
    schedule: s === 'requested' || s === 'scheduled',
    perform: s === 'scheduled' || (s === 'requested' && !lc.requireScheduling),
    performNeedsSchedule: s === 'requested' && lc.requireScheduling,
    write: s === 'performed' || s === 'draft' || s === 'released',
    amend: s === 'released' || (s === 'draft' && released),
    submit: s === 'draft' && hasDraft,
    verify: s === 'verification' && !verifyBlocked,
    returnToDraft: s === 'verification' && canVerify,
    verifyBlocked,
    cancel: !released && !['released', 'cancelled'].includes(s),
    attachStudy: ['performed', 'draft', 'verification', 'released'].includes(s),
  }
}

/** A datetime-local value (the member's local time) as an ISO instant for the database, or '' when empty or invalid. */
export function instantFromLocal(local) {
  if (!str(local)) return ''
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

/** '' when a DICOM Study Instance UID is acceptable (digits separated by dots, up to 64 characters) or empty. */
export function studyUidProblem(uid) {
  const v = str(uid)
  if (!v) return ''
  return /^[0-9]+(\.[0-9]+)*$/.test(v) && v.length <= 64 ? '' : 'A study UID is digits separated by dots, up to 64 characters.'
}

/** A short time for lists: "30 Nov 14:05" in the member's locale, or ''. */
export function shortTime(iso) {
  if (!str(iso)) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}
