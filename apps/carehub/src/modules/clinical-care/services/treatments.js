// Treatment and procedure programmes (item 7): the schedule, what a programme's dashboard counts, what each form must
// hold, and the database's errors in words. Pure functions: the screens pass today's business date (lib/utils todayDate).
// The database (carehub_20270310) checks the same rules and is the authority; these only tell staff before they press
// the button. planSlots is the same schedule as pharmacy_treatment_slots: the database test compares the two.

import { daysBetween } from './followUps'

export const SESSION_STATUSES = [
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'completed', label: 'Completed' },
  { key: 'missed', label: 'Missed' },
  { key: 'delayed', label: 'Delayed' },
  { key: 'withheld', label: 'Withheld' },
  { key: 'cancelled', label: 'Cancelled' },
]
export const SESSION_STATUS_LABEL = Object.fromEntries(SESSION_STATUSES.map((s) => [s.key, s.label]))
// What staff can record against a planned session (scheduled is where it starts).
export const RECORDABLE_STATUSES = SESSION_STATUSES.filter((s) => s.key !== 'scheduled')

export const PROGRAMME_STATUS_LABEL = { active: 'Active', completed: 'Completed', discontinued: 'Discontinued' }
export const KIND_LABEL = { treatment: 'Treatment', procedure: 'Procedure' }
export const ORIGIN_LABEL = {
  plan: 'Planned', added: 'Added', replacement: 'Rescheduled', ongoing: 'Planned (ongoing)', change: 'Planned after a change',
}
export const CHANGE_LABEL = {
  created: 'Started', modified: 'Modified', extended: 'Extended', discontinued: 'Discontinued', completed: 'Completed',
}

// Quick choices for how often; any whole number of days from 1 to 365 is allowed.
export const INTERVAL_PRESETS = [
  { days: 1, label: 'Daily' },
  { days: 2, label: 'Alternate days' },
  { days: 7, label: 'Weekly' },
]

export const LIMITS = { intervalDays: 365, timesPerDay: 6, sessions: 1000 }
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

const parseDay = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').slice(0, 10))
  if (!m) return NaN
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3])
  return new Date(t).toISOString().slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}` ? t : NaN
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)
export const addDays = (iso, n) => isoDay(parseDay(iso) + n * 86400000)
const hhmm = (t) => (t ? String(t).slice(0, 5) : null)

// Distinct HH:MM times, sorted (as the database keeps them).
export const normaliseTimes = (times = []) => [...new Set(times.map((t) => String(t || '').trim()).filter(Boolean))].sort()

// The schedule: from the anchor every `interval` days, at each time of the day (or once, untimed), in order; the first
// `count` strictly after (afterDate, afterTime) when afterDate is given. Same rules as pharmacy_treatment_slots.
export function planSlots(anchor, interval, times, count, afterDate = null, afterTime = null) {
  const out = []
  const a = parseDay(anchor)
  if (!count || count <= 0 || !interval || interval < 1 || Number.isNaN(a)) return out
  const list = normaliseTimes(times)
  const after = afterDate ? parseDay(afterDate) : null
  const afterT = hhmm(afterTime)
  let k = after !== null && after > a ? Math.floor(Math.round((after - a) / 86400000) / interval) : 0
  for (;;) {
    const day = a + k * interval * 86400000
    for (const t of list.length ? list : [null]) {
      if (after === null || day > after || (day === after && t !== null && (afterT === null || t > afterT))) {
        out.push({ planned_date: isoDay(day), planned_time: t })
        if (out.length >= count) return out
      }
    }
    k += 1
  }
}

// How many sessions an every-N-days schedule has from its start up to an end date (inclusive), capped at 1,001 so
// "more than 1,000" can be told.
export function sessionsUntil(start, interval, times, endDate) {
  if (Number.isNaN(parseDay(start)) || Number.isNaN(parseDay(endDate)) || parseDay(endDate) < parseDay(start)) return 0
  return planSlots(start, interval, times, LIMITS.sessions + 1).filter((s) => s.planned_date <= endDate).length
}

const dayName = (iso) => new Date(parseDay(iso)).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
export const formatDay = (iso) => (Number.isNaN(parseDay(iso)) ? '' : dayName(iso))
export const formatSlot = (s) => formatDay(s.planned_date) + (s.planned_time ? ' at ' + hhmm(s.planned_time) : '')

// "Daily at 08:00 and 20:00", "Every 3 days", "Weekly", "Arranged one session at a time".
export function scheduleLabel(p) {
  if (p.schedule === 'manual') return 'Arranged one session at a time' + (p.times?.length ? ` (usually at ${hhmm(p.times[0])})` : '')
  const preset = INTERVAL_PRESETS.find((x) => x.days === p.interval_days)
  const base = preset ? preset.label : `Every ${p.interval_days} days`
  const times = (p.times || []).map(hhmm)
  if (!times.length) return base
  const list = times.length === 1 ? times[0] : times.slice(0, -1).join(', ') + ' and ' + times[times.length - 1]
  return `${base} at ${list}`
}

export function durationLabel(p) {
  if (p.total_sessions == null) return 'Ongoing (no set end)'
  return p.total_sessions === 1 ? '1 session' : `${p.total_sessions} sessions`
}

const bySlot = (a, b) => String(a.planned_date).localeCompare(String(b.planned_date))
  || String(a.planned_time || '').localeCompare(String(b.planned_time || '')) || (a.sequence || 0) - (b.sequence || 0)

// The dashboard of one programme. remaining: prescribed sessions not yet completed (null when ongoing); notPlanned:
// of those, how many have no planned date yet (after a missed session without a make-up).
export function programmeSummary(p, today) {
  const sessions = [...(p.sessions || [])].sort(bySlot)
  const count = (st) => sessions.filter((s) => s.status === st).length
  const completed = count('completed')
  const scheduled = sessions.filter((s) => s.status === 'scheduled')
  const total = p.total_sessions ?? null
  const remaining = total === null ? null : Math.max(total - completed, 0)
  const overdue = scheduled.filter((s) => today && daysBetween(today, s.planned_date) < 0)
  const next = scheduled.find((s) => !today || daysBetween(today, s.planned_date) >= 0) || null
  const lastCompleted = [...sessions].reverse().find((s) => s.status === 'completed') || null
  return {
    total,
    completed,
    remaining,
    missed: count('missed'),
    delayed: count('delayed'),
    withheld: count('withheld'),
    cancelled: count('cancelled'),
    scheduled: scheduled.length,
    notPlanned: remaining === null ? 0 : Math.max(remaining - scheduled.length, 0),
    overdue: overdue.length,
    next,
    lastCompleted,
    adverse: sessions.filter((s) => s.adverse_reaction).length,
    progress: total ? Math.min(completed / total, 1) : null,
  }
}

// Planned sessions due on or before today across programmes (the "Due today" queue), longest waiting first.
export function dueSessions(programmes = [], today) {
  const out = []
  programmes.filter((p) => p.status === 'active').forEach((p) => {
    (p.sessions || []).forEach((s) => {
      if (s.status === 'scheduled' && daysBetween(today, s.planned_date) <= 0) out.push({ session: s, programme: p })
    })
  })
  return out.sort((a, b) => bySlot(a.session, b.session))
}

// "Today", "Tomorrow", "In 3 days", "2 days overdue"; recorded sessions show their date.
export function sessionDueLabel(s, today) {
  if (s.status !== 'scheduled') return formatSlot(s)
  const n = daysBetween(today, s.planned_date)
  const at = s.planned_time ? ' at ' + hhmm(s.planned_time) : ''
  if (n === 0) return 'Today' + at
  if (n === 1) return 'Tomorrow' + at
  if (n > 1) return n <= 60 ? `In ${n} days` : formatSlot(s)
  return n === -1 ? '1 day overdue' : `${-n} days overdue`
}

// The programme a staff member starts, as the database takes it (p_details of create_treatment_programme).
// form.duration: 'sessions' | 'end_date' | 'ongoing'.
export function programmeDetails(form) {
  const d = {
    kind: form.kind || 'treatment',
    title: String(form.title || '').trim(),
    medication: String(form.medication || '').trim(),
    dose: String(form.dose || '').trim(),
    route: String(form.route || '').trim(),
    schedule: form.schedule || 'interval',
    times: normaliseTimes(form.times),
    start_date: form.start_date,
    instructions: String(form.instructions || '').trim(),
    prescriber: String(form.prescriber || '').trim(),
    condition: String(form.condition || '').trim(),
  }
  if (d.schedule === 'interval') d.interval_days = Number(form.interval_days)
  if (form.duration === 'ongoing') d.ongoing = true
  else if (form.duration === 'end_date') d.end_date = form.end_date
  else d.total_sessions = Number(form.total_sessions)
  if (form.consultation_id) d.consultation_id = form.consultation_id
  return d
}

const wholeIn = (v, min, max) => /^\d+$/.test(String(v ?? '').trim()) && Number(v) >= min && Number(v) <= max
const tooLong = (v, max) => String(v || '').trim().length > max

// What the start-programme form needs; today is the business date (a start up to a year either side is allowed).
export function programmeErrors(form, today) {
  const e = {}
  if (!String(form.title || '').trim()) e.title = 'Name the treatment or procedure.'
  else if (tooLong(form.title, 200)) e.title = 'Up to 200 characters.'
  if (tooLong(form.medication, 200)) e.medication = 'Up to 200 characters.'
  if (tooLong(form.dose, 100)) e.dose = 'Up to 100 characters.'
  if (tooLong(form.route, 60)) e.route = 'Up to 60 characters.'
  if (tooLong(form.instructions, 4000)) e.instructions = 'Up to 4,000 characters.'
  if (tooLong(form.prescriber, 120)) e.prescriber = 'Up to 120 characters.'
  if (tooLong(form.condition, 120)) e.condition = 'Up to 120 characters.'
  const times = normaliseTimes(form.times)
  if (times.some((t) => !TIME.test(t))) e.times = 'Use HH:MM for each time.'
  const manual = form.schedule === 'manual'
  if (manual && times.length > 1) e.times = 'One usual time at most when sessions are arranged one at a time.'
  if (!manual && times.length > LIMITS.timesPerDay) e.times = `At most ${LIMITS.timesPerDay} times a day.`
  if (!manual && !wholeIn(form.interval_days, 1, LIMITS.intervalDays)) e.interval_days = 'Every 1 to 365 days.'
  if (!DATE.test(String(form.start_date || '')) || Number.isNaN(parseDay(form.start_date))) e.start_date = 'Choose the start date.'
  else if (today && Math.abs(daysBetween(today, form.start_date)) > 366) e.start_date = 'Choose a date within a year of today.'
  if (form.duration === 'end_date') {
    if (manual) e.end_date = 'Give the number of sessions, or make it ongoing.'
    else if (!DATE.test(String(form.end_date || '')) || Number.isNaN(parseDay(form.end_date))) e.end_date = 'Choose the end date.'
    else if (!e.start_date && form.end_date < form.start_date) e.end_date = 'The end date is before the start date.'
    else if (!e.start_date && !e.interval_days && sessionsUntil(form.start_date, Number(form.interval_days), times, form.end_date) > LIMITS.sessions) {
      e.end_date = 'That is more than 1,000 sessions.'
    }
  } else if (form.duration !== 'ongoing' && !wholeIn(form.total_sessions, 1, LIMITS.sessions)) {
    e.total_sessions = 'From 1 to 1,000 sessions.'
  }
  return e
}

// What recording a session needs. form.performed_at is a local "YYYY-MM-DDTHH:MM"; now is a Date (for the future check).
export function sessionErrors(status, form, { today, now = new Date() } = {}) {
  const e = {}
  const reason = String(form.reason || '').trim()
  if (status === 'completed') {
    if (!form.confirmed_performed) e.confirmed_performed = 'Confirm that the treatment was actually performed.'
    const at = new Date(form.performed_at)
    if (!form.performed_at || Number.isNaN(at.getTime())) e.performed_at = 'Give the date and time it was performed.'
    else if (at.getTime() > now.getTime() + 10 * 60000) e.performed_at = 'The time cannot be in the future.'
    if (!String(form.treatment_performed || '').trim()) e.treatment_performed = 'Record the treatment or procedure performed.'
    else if (tooLong(form.treatment_performed, 200)) e.treatment_performed = 'Up to 200 characters.'
    if (!form.attending) e.attending = 'Choose the staff member who attended to the patient.'
    if (form.adverse_reaction && !String(form.adverse_reaction_details || '').trim()) e.adverse_reaction_details = 'Describe the reaction.'
    ;[['dose_administered', 100], ['prescribed_dose', 100], ['medication', 200], ['route', 60], ['site', 100], ['designation', 80],
      ['instructions_given', 4000], ['observations', 4000], ['patient_response', 4000], ['notes', 4000], ['adverse_reaction_details', 2000]]
      .forEach(([k, max]) => { if (!e[k] && tooLong(form[k], max)) e[k] = `Up to ${max.toLocaleString('en')} characters.` })
    return e
  }
  if (!reason) e.reason = status === 'cancelled' ? 'Say why it is cancelled.' : `Give the reason it was ${status}.`
  else if (reason.length > 500) e.reason = 'Up to 500 characters.'
  if (status === 'delayed' && !form.new_date) e.new_date = 'Choose the date it is delayed to.'
  if (form.new_date) {
    if (Number.isNaN(parseDay(form.new_date))) e.new_date = 'Choose a valid date.'
    else if (today && daysBetween(today, form.new_date) < 0) e.new_date = 'Choose today or a later date.'
    else if (today && daysBetween(today, form.new_date) > 366) e.new_date = 'Choose a date within a year.'
  }
  if (form.new_time && !TIME.test(form.new_time)) e.new_time = 'Use HH:MM.'
  if (tooLong(form.notes, 4000)) e.notes = 'Up to 4,000 characters.'
  return e
}

// Missed and withheld are for sessions that are due (from the planned date; a day of grace for time zones).
export const canMarkNotDone = (s, today) => s.status === 'scheduled' && daysBetween(today, s.planned_date) <= 1

// p_details of record_treatment_session from the form; the attending value is "owner" or a staff id.
export function sessionDetails(status, form) {
  const attending = form.attending === 'owner' ? { owner: true } : form.attending ? { staff_id: form.attending } : null
  const text = (k) => String(form[k] || '').trim()
  if (status === 'completed') {
    const d = {
      confirmed_performed: true,
      performed_at: new Date(form.performed_at).toISOString(),
      treatment_performed: text('treatment_performed'),
      attending,
      adverse_reaction: !!form.adverse_reaction,
    }
    ;['designation', 'medication', 'prescribed_dose', 'dose_administered', 'route', 'site', 'instructions_given',
      'observations', 'patient_response', 'notes'].forEach((k) => { if (text(k)) d[k] = text(k) })
    if (form.signature) d.signature = form.signature
    if (form.adverse_reaction) d.adverse_reaction_details = text('adverse_reaction_details')
    return d
  }
  const d = { reason: text('reason') }
  if (text('notes')) d.notes = text('notes')
  if (attending) d.attending = attending
  if (form.new_date) {
    d.new_date = form.new_date
    if (form.new_time) d.new_time = form.new_time
    if (form.replacement_id) d.replacement_id = form.replacement_id
  }
  return d
}

// Who can be chosen as having attended: the active staff of the business, and the owner when the owner's name is
// recorded. value: the staff id, or "owner".
export function attendingOptions(staff = [], ownerName = '') {
  const list = staff.filter((s) => s.status === 'active' && String(s.full_name || '').trim())
    .map((s) => ({ value: s.id, label: s.full_name, designation: s.role || '' }))
    .sort((a, b) => a.label.localeCompare(b.label))
  if (String(ownerName || '').trim()) list.unshift({ value: 'owner', label: `${ownerName.trim()} (owner)`, designation: 'Owner' })
  return list
}

// The extend form: add sessions, a new end date (every-N-days only) or make it ongoing.
export function extendErrors(p, form) {
  const e = {}
  if (form.mode === 'sessions' && !wholeIn(form.add_sessions, 1, LIMITS.sessions - (p.total_sessions || 0))) {
    e.add_sessions = `From 1 to ${Math.max(LIMITS.sessions - (p.total_sessions || 0), 0)} more sessions.`
  }
  if (form.mode === 'end_date') {
    if (p.schedule !== 'interval') e.end_date = 'Add sessions instead: this programme is arranged one session at a time.'
    else if (Number.isNaN(parseDay(form.end_date))) e.end_date = 'Choose the new end date.'
    else if (p.expected_end_date && form.end_date <= p.expected_end_date) e.end_date = 'Choose a date after the current end.'
  }
  if (!String(form.reason || '').trim()) e.reason = 'Give the reason for the change.'
  else if (tooLong(form.reason, 2000)) e.reason = 'Up to 2,000 characters.'
  return e
}

export function extendDetails(form) {
  if (form.mode === 'ongoing') return { ongoing: true }
  if (form.mode === 'end_date') return { end_date: form.end_date }
  return { add_sessions: Number(form.add_sessions) }
}

// The modify form: only what differs from the programme is sent; a new schedule starts from from_date.
export function modifyDetails(p, form) {
  const d = {}
  ;['kind', 'title', 'medication', 'dose', 'route', 'instructions', 'prescriber', 'condition'].forEach((k) => {
    const v = k === 'kind' ? form.kind : String(form[k] || '').trim()
    if (v !== (p[k] || '')) d[k] = v
  })
  if (p.schedule === 'interval') {
    if (Number(form.interval_days) !== p.interval_days) d.interval_days = Number(form.interval_days)
    const times = normaliseTimes(form.times)
    if (times.join() !== normaliseTimes((p.times || []).map(hhmm)).join()) d.times = times
    if (d.interval_days !== undefined || d.times) d.from_date = form.from_date
  }
  return d
}

export function modifyErrors(p, form, today) {
  const e = {}
  if (!String(form.title || '').trim()) e.title = 'Name the treatment or procedure.'
  ;[['title', 200], ['medication', 200], ['dose', 100], ['route', 60], ['instructions', 4000], ['prescriber', 120], ['condition', 120]]
    .forEach(([k, max]) => { if (!e[k] && tooLong(form[k], max)) e[k] = `Up to ${max.toLocaleString('en')} characters.` })
  if (p.schedule === 'interval') {
    if (!wholeIn(form.interval_days, 1, LIMITS.intervalDays)) e.interval_days = 'Every 1 to 365 days.'
    const times = normaliseTimes(form.times)
    if (times.some((t) => !TIME.test(t))) e.times = 'Use HH:MM for each time.'
    else if (times.length > LIMITS.timesPerDay) e.times = `At most ${LIMITS.timesPerDay} times a day.`
    const d = modifyDetails(p, form)
    if (d.from_date !== undefined) {
      if (Number.isNaN(parseDay(form.from_date))) e.from_date = 'Choose when the new schedule starts.'
      else if (today && (daysBetween(today, form.from_date) < 0 || daysBetween(today, form.from_date) > 366)) e.from_date = 'From today up to a year ahead.'
    }
  }
  if (!Object.keys(e).length && !Object.keys(modifyDetails(p, form)).length) e.form = 'Nothing has been changed.'
  if (!String(form.reason || '').trim()) e.reason = 'Give the reason for the change.'
  else if (tooLong(form.reason, 2000)) e.reason = 'Up to 2,000 characters.'
  return e
}

// The patient's programmes, active first (soonest next session first), then closed (newest first).
export function sortProgrammes(list = [], today) {
  const next = (p) => programmeSummary(p, today).next?.planned_date || '9999-12-31'
  const active = list.filter((p) => p.status === 'active').sort((a, b) => next(a).localeCompare(next(b)) || a.title.localeCompare(b.title))
  const closed = list.filter((p) => p.status !== 'active').sort((a, b) => String(b.closed_at || '').localeCompare(String(a.closed_at || '')))
  return [...active, ...closed]
}

// Errors raised by carehub_20270310 → what the user reads.
export function treatmentErrorMessage(error, fallback = 'The treatment record could not be saved. Check your connection and try again.') {
  const m = String(error?.message || '')
  const said = (code) => {
    const t = m.split(code + ':')[1].trim()
    return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.')
  }
  if (m.includes('TREATMENT_INVALID:')) return said('TREATMENT_INVALID')
  if (m.includes('TREATMENT_ATTENDING:')) return said('TREATMENT_ATTENDING')
  if (/TREATMENT_UNCONFIRMED/.test(m)) return 'Confirm that the treatment was actually performed.'
  if (/TREATMENT_NOT_DUE/.test(m)) return 'A session that is not due yet cannot be marked missed or withheld. Delay or cancel it instead.'
  if (/TREATMENT_STALE/.test(m)) return 'This programme was changed by someone else since you opened it. Reload it and try again.'
  if (/TREATMENT_SESSION_CLOSED/.test(m)) return 'This session has already been recorded. Refresh to see it.'
  if (/TREATMENT_CLOSED/.test(m)) return 'This programme is closed. Refresh to see its outcome.'
  if (/TREATMENT_CONFLICT/.test(m)) return 'This was already saved with other details. Close the form and try again.'
  if (/TREATMENT_NOT_FOUND/.test(m)) return 'That treatment programme or session was not found.'
  if (/TREATMENT_LINK/.test(m)) return 'The linked consultation does not belong to this patient.'
  if (/TREATMENT_FIXED/.test(m)) return 'Treatment records cannot be changed or deleted once saved.'
  if (/CLINICAL_PATIENT/.test(m)) return 'That patient was not found in this business.'
  if (/CLINICAL_AUTH|Session expired/i.test(m)) return 'Your session has expired. Sign in again.'
  return fallback
}
