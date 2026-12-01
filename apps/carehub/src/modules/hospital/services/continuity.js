// Continuity of care and communication (carehub_20270219): labels, the actions each screen offers, and the checks a
// form makes before asking the database (which decides every rule again). Pure functions for Care Coordination.
// docs/architecture/Hospital-Continuity-and-Communication.md

const str = (v) => (v == null ? '' : String(v)).trim()
const list = (v) => (Array.isArray(v) ? v : [])
const has = (modules, ...m) => m.some((x) => list(modules).includes(x))

// ── Appointments ────────────────────────────────────────────────────────────────────────────────────────────────────

export const APPT_STATUS_LABEL = {
  pending: 'Requested', confirmed: 'Booked', arrived: 'Arrived', checked_in: 'Checked in', completed: 'Completed', cancelled: 'Cancelled', missed: 'Missed',
}
export const APPT_STATUS_TONE = {
  pending: 'amber', confirmed: 'blue', arrived: 'purple', checked_in: 'teal', completed: 'green', cancelled: 'gray', missed: 'red',
}
export const VISIT_TYPES = [
  { value: 'outpatient', label: 'Outpatient' }, { value: 'specialist', label: 'Specialist' }, { value: 'follow_up', label: 'Follow-up' }, { value: 'review', label: 'Review' },
]
export const APPT_EVENT_LABEL = {
  booked: 'Booked', confirmed: 'Confirmed', rescheduled: 'Moved', cancelled: 'Cancelled', arrived: 'Arrived', checked_in: 'Checked in',
  missed: 'Missed', completed: 'Completed', rebooked: 'Booked again',
}

/** The calendar day (YYYY-MM-DD) of an instant in the browser's time. */
export function dayOf(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** A YYYY-MM-DD n days after another. */
export function addDays(day, n) {
  const d = new Date(`${day}T12:00:00`)
  d.setDate(d.getDate() + n)
  return dayOf(d.toISOString())
}

/**
 * What a member may do with an appointment now: reception runs the front desk (confirm a request, arrival, check-in,
 * move, cancel, missed, book again); a doctor moves, cancels and books again. The database checks each again.
 */
export function appointmentActions(a, { modules = [], now = new Date() } = {}) {
  if (!a) return []
  const reception = has(modules, 'reception')
  const doctor = has(modules, 'doctor')
  const start = new Date(a.starts_at)
  const startedDay = !Number.isNaN(start.getTime()) && dayOf(a.starts_at) <= dayOf(now.toISOString())
  const past = !Number.isNaN(start.getTime()) && start <= now
  const out = []
  if (a.status === 'pending' && reception) out.push('confirm', 'cancel')
  if (a.status === 'confirmed') {
    if (reception && startedDay) out.push('arrive', 'check_in')
    if (reception || doctor) out.push('move', 'cancel')
    if (reception && past) out.push('missed')
  }
  if (a.status === 'arrived' && reception) out.push('check_in', 'cancel')
  if (a.status === 'missed' && !a.rebooked && (reception || doctor)) out.push('rebook')
  return out
}

export const APPT_ACTION_LABEL = {
  confirm: 'Confirm request', arrive: 'Arrived', check_in: 'Check in', move: 'Move', cancel: 'Cancel', missed: 'Mark missed', rebook: 'Book again',
}

/** '' when a booking form can be sent; otherwise what is missing. */
export function bookingProblem(form, now = new Date()) {
  if (!str(form?.clientId)) return 'Choose the patient.'
  const when = new Date(form?.startsAt)
  if (!str(form?.startsAt) || Number.isNaN(when.getTime())) return 'Choose the date and time.'
  if (when < now) return 'An appointment cannot be booked in the past.'
  if (!str(form?.unitId) && !str(form?.clinicianStaffId)) return 'Choose the department or the clinician.'
  const dur = Number(form?.durationMinutes || 15)
  if (!Number.isInteger(dur) || dur < 5 || dur > 480) return 'An appointment lasts 5 to 480 minutes.'
  return ''
}

/** Appointments grouped for the book: open requests, then the day's by status order. */
export function appointmentBook(data) {
  const rows = list(data?.appointments)
  return {
    requests: list(data?.requests),
    upcoming: rows.filter((a) => ['confirmed', 'arrived'].includes(a.status)),
    inClinic: rows.filter((a) => a.status === 'checked_in'),
    done: rows.filter((a) => ['completed', 'cancelled', 'missed'].includes(a.status)),
  }
}

// ── Patient communication ───────────────────────────────────────────────────────────────────────────────────────────

export const CHANNELS = [
  { key: 'in_app', label: 'CareFind app' }, { key: 'email', label: 'Email' }, { key: 'sms', label: 'SMS' },
]
export const CHANNEL_LABEL = Object.fromEntries(CHANNELS.map((c) => [c.key, c.label]))
export const CONSENT_SOURCES = [
  { value: 'in_person', label: 'In person' }, { value: 'phone', label: 'By phone' }, { value: 'written', label: 'In writing' }, { value: 'portal', label: 'Through the portal' },
]
export const COMM_PURPOSE_LABEL = {
  appointment_booked: 'Appointment booked', appointment_changed: 'Appointment moved', appointment_cancelled: 'Appointment cancelled',
  appointment_reminder: 'Appointment reminder', missed_outreach: 'Missed appointment', post_consultation: 'After the consultation',
  post_discharge: 'After discharge', review_reminder: 'Review reminder',
}
export const COMM_STATUS_LABEL = {
  scheduled: 'Scheduled', sent: 'Sent', delivered: 'Delivered', retry_wait: 'Will retry', failed: 'Failed', cancelled: 'Stopped', skipped: 'Not sent',
}
export const COMM_STATUS_TONE = {
  scheduled: 'blue', sent: 'teal', delivered: 'green', retry_wait: 'amber', failed: 'red', cancelled: 'gray', skipped: 'gray',
}
export const ATTEMPT_CODE_LABEL = {
  sms_not_configured: 'SMS is not set up', no_app_account: 'No CareFind account', no_email_address: 'No email address',
  email_disabled: 'Hospital emails are switched off',
}

/** One row per channel: consent now (who, when, how) and whether it can actually be used. */
export function consentRows(profile) {
  const current = Object.fromEntries(list(profile?.current).map((c) => [c.channel, c]))
  return CHANNELS.map((c) => ({
    channel: c.key,
    label: c.label,
    granted: !!profile?.consent?.[c.key],
    recordedBy: current[c.key]?.recorded_by_name || '',
    recordedAt: current[c.key]?.recorded_at || '',
    source: current[c.key]?.source || '',
    usable: !!profile?.channels?.[c.key]?.usable,
    reason: profile?.channels?.[c.key]?.reason || '',
    contact: profile?.channels?.[c.key]?.contact || '',
  }))
}

/** Whether any consented channel can be used; else why nothing will reach the patient. */
export function reachability(profile) {
  if (!profile) return { ok: false, text: '' }
  if (profile.do_not_contact) return { ok: false, text: 'The patient asked not to be contacted. Nothing is sent.' }
  const rows = consentRows(profile)
  if (!rows.some((r) => r.granted)) return { ok: false, text: 'No consent recorded: nothing is sent until the patient agrees to a channel.' }
  if (!rows.some((r) => r.granted && r.usable)) return { ok: false, text: 'The patient agreed only to channels that cannot be used now.' }
  return { ok: true, text: `Messages go by ${rows.filter((r) => r.granted && r.usable).map((r) => r.label).join(' or ')}.` }
}

/** A channel order with every channel once. */
export function moveChannel(order, key, dir) {
  const o = list(order).slice()
  const i = o.indexOf(key)
  const j = i + dir
  if (i < 0 || j < 0 || j >= o.length) return o
  ;[o[i], o[j]] = [o[j], o[i]]
  return o
}

/** A short explanation of a message's attempts ("SMS is not set up → Email sent"). */
export function attemptSummary(m) {
  return list(m?.tries).map((t) => {
    const ch = CHANNEL_LABEL[t.channel] || t.channel
    if (t.outcome === 'skipped') return `${ch}: ${ATTEMPT_CODE_LABEL[t.code] || 'not used'}`
    if (t.outcome === 'failed') return `${ch} failed`
    return `${ch} ${t.outcome}`
  }).join(' → ')
}

/** What reception may do with a message. */
export function commActions(m, modules = []) {
  if (!has(modules, 'reception')) return []
  if (['failed', 'skipped'].includes(m?.status)) return ['retry']
  if (['scheduled', 'retry_wait'].includes(m?.status)) return ['stop']
  return []
}

/** The reminders job as reception sees it: one line and a tone. */
export function jobHealth(h) {
  if (!h) return { tone: 'gray', text: '' }
  if (!h.last_run) return { tone: 'amber', text: h.scheduled ? 'Scheduled, has not run yet.' : 'Not scheduled: reminders and retries are not sent automatically.' }
  if (h.stale) return { tone: 'red', text: 'The reminders job has not run for more than 20 minutes.' }
  if (h.last_run.status === 'failed') return { tone: 'red', text: 'The last run failed.' }
  if (h.failed_runs_24h > 0) return { tone: 'amber', text: `${h.failed_runs_24h} run(s) had a problem in the last 24 hours.` }
  return { tone: 'green', text: 'Running normally.' }
}

// ── Tasks ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PRIORITIES = [
  { value: 'low', label: 'Low' }, { value: 'normal', label: 'Normal' }, { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' },
]
export const PRIORITY_TONE = { low: 'gray', normal: 'blue', high: 'amber', urgent: 'red' }
export const TASK_STATUS_LABEL = { open: 'Open', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' }
export const TASK_STATUS_TONE = { open: 'blue', in_progress: 'purple', completed: 'green', cancelled: 'gray' }

/** What the signed-in member may do with a task: the owner starts and completes; the creator or an administrator cancels; any of them reassigns. */
export function taskActions(t, { canConfigure = false } = {}) {
  if (!t || !['open', 'in_progress'].includes(t.status)) return []
  const out = []
  if (t.mine && t.status === 'open') out.push('start')
  if (t.mine) out.push('complete')
  if (t.mine || t.created_by_me || canConfigure) out.push('reassign')
  if (t.created_by_me || canConfigure) out.push('cancel')
  return out
}
export const TASK_ACTION_LABEL = { start: 'Start', complete: 'Complete', reassign: 'Pass on', cancel: 'Cancel' }

export function taskProblem(form, now = new Date()) {
  if (!str(form?.title)) return 'Give the task a title.'
  if (str(form.title).length > 160) return 'Keep the title to 160 characters.'
  const due = new Date(form?.dueAt)
  if (!str(form?.dueAt) || Number.isNaN(due.getTime())) return 'Choose when it is due.'
  if (due < new Date(now.getTime() - 5 * 60000)) return 'The due time cannot be in the past.'
  if (str(form?.detail).length > 2000) return 'Keep the detail to 2,000 characters.'
  return ''
}

// ── Work queues ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const QUEUES = [
  { key: 'pending_consultations', label: 'Pending consultations', empty: 'Nobody is waiting for a doctor.' },
  { key: 'unreviewed_results', label: 'Unreviewed results', empty: 'Every released result has been reviewed.' },
  { key: 'unsigned_notes', label: 'Unsigned notes', empty: 'No notes are waiting to be signed.' },
  { key: 'outstanding_orders', label: 'Outstanding orders', empty: 'No orders are waiting.' },
  { key: 'follow_up_actions', label: 'Follow-up actions', empty: 'No follow-up needs action.' },
]
export const FOLLOW_UP_KIND_LABEL = {
  follow_up_unbooked: 'Follow-up not booked', missed_appointment: 'Missed appointment', message_failed: 'Message not delivered', task_overdue: 'Your overdue task',
}
export const ORDER_KIND_LABEL = { lab: 'Lab', imaging: 'Imaging', prescription: 'Prescription' }

/** The queues the database returned, in display order, each with count and items. */
export function queueSections(data) {
  return QUEUES.filter((q) => data && data[q.key]).map((q) => ({ ...q, count: Number(data[q.key].count || 0), items: list(data[q.key].items),
    byKind: data[q.key].by_kind || {}, critical: Number(data[q.key].critical || 0) }))
}

// ── Handover ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const SHIFTS = [{ value: 'morning', label: 'Morning' }, { value: 'afternoon', label: 'Afternoon' }, { value: 'night', label: 'Night' }]
export const RISKS = [{ value: 'routine', label: 'Routine' }, { value: 'watch', label: 'Watch' }, { value: 'high', label: 'High' }]
export const RISK_TONE = { routine: 'gray', watch: 'amber', high: 'red' }
export const HANDOVER_STATUS_LABEL = { draft: 'Draft', given: 'Given', acknowledged: 'Acknowledged' }
export const HANDOVER_STATUS_TONE = { draft: 'amber', given: 'blue', acknowledged: 'green' }

/** '' when a handover entry can be saved. SBAR: situation and recommendation are required. */
export function handoverItemProblem(item) {
  if (!str(item?.patientId)) return 'Choose the patient.'
  if (!str(item?.situation)) return 'Describe the situation.'
  if (!str(item?.recommendation)) return 'Say what the receiver should do.'
  if (str(item.situation).length > 500) return 'Keep the situation to 500 characters.'
  for (const k of ['background', 'assessment', 'recommendation']) if (str(item?.[k]).length > 1000) return `Keep the ${k} to 1,000 characters.`
  if (!!str(item?.taskTitle) !== !!str(item?.taskDueAt)) return 'A task for the receiver needs both a title and a due time.'
  return ''
}

// ── Staff messages ──────────────────────────────────────────────────────────────────────────────────────────────────

export const NOT_THE_RECORD = 'Care messages are for coordination. They are not part of the clinical record: write findings, decisions and plans in the patient\'s notes.'

/** The colleagues a member can write to (everyone but themself). */
export function messageRecipients(members) {
  return list(members).filter((m) => !m.me)
}

export function messageProblem({ recipients = [], body = '' } = {}) {
  if (!list(recipients).length) return 'Choose who the message is for.'
  if (list(recipients).length > 10) return 'Send to up to ten colleagues.'
  if (!str(body)) return 'Write the message.'
  if (str(body).length > 2000) return 'Keep the message to 2,000 characters.'
  return ''
}

/** Which Care Coordination tabs a member sees. */
export function careTabs(modules = [], canConfigure = false) {
  const clinical = has(modules, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
  if (!clinical) return []
  const tabs = [{ key: 'today', label: 'Today' }]
  if (has(modules, 'reception', 'triage', 'doctor')) tabs.push({ key: 'appointments', label: 'Appointments' })
  tabs.push({ key: 'tasks', label: 'Tasks' })
  if (has(modules, 'triage', 'doctor') || canConfigure) tabs.push({ key: 'handover', label: 'Handover' })
  tabs.push({ key: 'messages', label: 'Messages' })
  if (has(modules, 'reception', 'triage', 'doctor')) tabs.push({ key: 'contact', label: 'Patient contact' })
  return tabs
}
