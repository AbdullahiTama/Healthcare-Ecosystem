// Attendance: the pure rules the Attendance and My HR screens share. The calculation itself (hours, late, early,
// overtime, absence, overnight shifts, exceptions) is done by the database (attendance_day_rows), so a figure on
// screen is always the one payroll and the reports use. These helpers only filter, total, label and check forms.
import { ATTENDANCE_EXCEPTIONS } from '../../hr/services/hrService'

export const EVENT_TYPES = [['clock_in', 'Clock in'], ['clock_out', 'Clock out'], ['break_start', 'Break start'], ['break_end', 'Break end']]
export const CORRECTION_KINDS = [['add', 'Add a missing entry'], ['change', 'Change the time of an entry'], ['remove', 'Remove an entry made by mistake']]
export const CORRECTION_STATUS = { pending: ['Waiting', 'amber'], approved: ['Approved', 'green'], rejected: ['Declined', 'red'], cancelled: ['Withdrawn', 'gray'] }
export const METHOD_LABELS = { mobile: 'Phone', web: 'Computer', terminal: 'Terminal', correction: 'Correction' }
// ISO weekdays, as attendance_shifts.working_days stores them (1 = Monday).
export const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']]

// The UTC instant of a wall-clock date and time in a time zone (for example 2026-12-15 08:05 in Africa/Lagos).
// Corrections are stored as instants; the person types the time they would read on a clock at the workplace.
export function zonedInstant(date, time, tz = 'Africa/Lagos') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^\d{2}:\d{2}$/.test(String(time))) return null
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, h, mi)
  const offsetAt = (ms) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]))
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - ms
  }
  // Two passes settle the offset on either side of a daylight-saving change.
  let guess = wall - offsetAt(wall)
  guess = wall - offsetAt(guess)
  return new Date(guess).toISOString()
}

// What a correction form must hold before it is sent (the database checks again, including "not in the future").
export function correctionProblems(f, now = new Date()) {
  const p = {}
  if (!f.employee_id) p.employee_id = 'Choose the employee'
  if (!f.work_date) p.work_date = 'Choose the day'
  if (!CORRECTION_KINDS.some(([k]) => k === f.kind)) p.kind = 'Choose what to correct'
  if (f.kind === 'add' && !f.event_type) p.event_type = 'Choose the entry to add'
  if ((f.kind === 'change' || f.kind === 'remove') && !f.target_event_id) p.target_event_id = 'Choose the entry'
  if (f.kind === 'add' || f.kind === 'change') {
    if (!f.event_date || !f.time) p.time = 'Enter the date and time'
    else if (f.instant && new Date(f.instant) > now) p.time = 'A correction cannot be in the future'
  }
  if (String(f.reason || '').trim().length < 3) p.reason = 'Say why the record is wrong'
  return p
}

export function describeCorrection(c, tz, formatTime) {
  const type = (t) => (EVENT_TYPES.find(([k]) => k === t) || [null, t || ''])[1].toLowerCase()
  const at = (iso) => (iso ? formatTime(iso, tz) : '')
  if (c.kind === 'add') return `Add ${type(c.proposed_event_type)} at ${at(c.proposed_time)}`
  if (c.kind === 'remove') return `Remove ${type(c.original?.event_type)} at ${at(c.original?.occurred_at)}`
  return `Move ${type(c.original?.event_type)} from ${at(c.original?.occurred_at)} to ${at(c.proposed_time)}`
}

// Timesheet filters, applied to rows the database has already limited to what the caller may see.
export function filterDays(rows, { employee = '', department = '', status = '', exceptionsOnly = false } = {}) {
  return (rows || []).filter((r) => (!employee || r.employee_id === employee)
    && (!department || r.department_id === department)
    && (!status || r.status === status)
    && (!exceptionsOnly || needsAttention(r)))
}

// A day someone should look at: an exception, an unexplained absence, a gap, lateness or leaving early.
export const needsAttention = (r) => (r.exceptions || []).length > 0 || r.status === 'absent' || r.status === 'incomplete'
  || Number(r.late_minutes) > 0 || Number(r.early_departure_minutes) > 0

export function summariseDays(rows) {
  const s = { days: 0, present: 0, absent: 0, incomplete: 0, on_leave: 0, late: 0, worked: 0, overtime: 0, exceptions: 0 }
  for (const r of rows || []) {
    s.days += 1
    if (r.status === 'present') s.present += 1
    if (r.status === 'absent') s.absent += 1
    if (r.status === 'incomplete') s.incomplete += 1
    if (r.status === 'on_leave') s.on_leave += 1
    if (Number(r.late_minutes) > 0) s.late += 1
    s.worked += Number(r.worked_minutes) || 0
    s.overtime += Number(r.overtime_minutes) || 0
    s.exceptions += (r.exceptions || []).length
  }
  return s
}

export const exceptionLabels = (r) => (r.exceptions || []).map((x) => ATTENDANCE_EXCEPTIONS[x] || x)

// Shift form checks. Overnight shifts (end before start) are allowed: the day calculation carries them past midnight.
export function shiftProblems(f) {
  const p = {}
  if (!String(f.name || '').trim()) p.name = 'Name the shift'
  if (!/^\d{2}:\d{2}/.test(String(f.start_time || ''))) p.start_time = 'Enter the start time'
  if (!/^\d{2}:\d{2}/.test(String(f.end_time || ''))) p.end_time = 'Enter the end time'
  if (!p.start_time && !p.end_time && String(f.start_time).slice(0, 5) === String(f.end_time).slice(0, 5)) p.end_time = 'The shift must not start and end at the same time'
  const brk = Number(f.unpaid_break_minutes)
  if (!(brk >= 0 && brk <= 240)) p.unpaid_break_minutes = 'Between 0 and 240 minutes'
  if (f.grace_minutes !== '' && f.grace_minutes != null && !(Number(f.grace_minutes) >= 0 && Number(f.grace_minutes) <= 240)) p.grace_minutes = 'Between 0 and 240 minutes'
  if (!Array.isArray(f.working_days) || f.working_days.length === 0) p.working_days = 'Choose at least one working day'
  return p
}
export const isOvernight = (s) => String(s.end_time).slice(0, 5) < String(s.start_time).slice(0, 5)
export const shiftHours = (s) => `${String(s.start_time).slice(0, 5)}–${String(s.end_time).slice(0, 5)}${isOvernight(s) ? ' (next day)' : ''}`

export function locationProblems(f) {
  const p = {}
  if (!String(f.name || '').trim()) p.name = 'Name the location'
  const lat = f.latitude === '' || f.latitude == null ? null : Number(f.latitude)
  const lng = f.longitude === '' || f.longitude == null ? null : Number(f.longitude)
  if ((lat == null) !== (lng == null)) p.longitude = 'Give both latitude and longitude, or neither'
  if (lat != null && !(lat >= -90 && lat <= 90)) p.latitude = 'Between -90 and 90'
  if (lng != null && !(lng >= -180 && lng <= 180)) p.longitude = 'Between -180 and 180'
  const r = Number(f.radius_m)
  if (!(r >= 25 && r <= 5000)) p.radius_m = 'Between 25 and 5000 metres'
  return p
}

// The browser's position for a clocking, or null when it is not available. Never blocks a clocking on its own:
// the database decides whether a missing position is allowed (require_location) and records the verification.
export function currentPosition(geo = typeof navigator === 'undefined' ? null : navigator.geolocation, timeout = 10000) {
  if (!geo) return Promise.resolve(null)
  return new Promise((resolve) => {
    geo.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout, maximumAge: 30000 },
    )
  })
}
