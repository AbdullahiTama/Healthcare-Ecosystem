// HR, attendance and self-service: the pure rules the screens share (labels, formatting, what a role may see, form
// checks, CSV columns). No network here: repositories talk to the database, which makes every decision that matters
// (carehub_20270328 … _20270331). These helpers only decide what to show; hiding something is never the gate.
import { toCsv } from '../../../lib/carefindhubExports'

// ── Capabilities (mirrors hr_can: the owner level, or a role flag set to true) ─────────────────────────────────────
// HR administration implies employee management, leave approval and performance; never payroll, recruitment or
// attendance. The database applies the same rule; this only shapes the screen.
export function hrCapabilities(role, perms = {}) {
  const owner = role === 'Owner'
  const flag = (k) => owner || perms?.[k] === true
  const admin = flag('canAdministerHR')
  return {
    owner,
    administer: admin,
    employees: admin || flag('canManageEmployees'),
    leave: admin || flag('canApproveLeave'),
    performance: admin || flag('canManagePerformance'),
    recruitment: flag('canManageRecruitment'),
    payroll: flag('canManagePayroll'),
    attendance: flag('canManageAttendance'),
    approveAttendance: flag('canApproveAttendance'),
    selfService: !owner && perms?.canUseSelfService !== false,
  }
}

// The HR page's tabs, in order, each with the capability it needs.
export const HR_TABS = [
  ['employees', 'Employees', (c) => c.employees || c.administer || c.leave || c.performance || c.payroll],
  ['structure', 'Departments', (c) => c.employees],
  ['leave', 'Leave', (c) => c.leave || c.administer],
  ['recruitment', 'Recruitment', (c) => c.recruitment],
  ['onboarding', 'Onboarding', (c) => c.employees],
  ['performance', 'Performance', (c) => c.performance],
  ['training', 'Training', (c) => c.employees],
  ['requests', 'Requests', (c) => c.employees],
  ['payroll', 'Payroll', (c) => c.payroll],
  // Reports also carries the audit trail, so every HR permission reaches its own scope of it.
  ['reports', 'Reports', (c) => c.employees || c.leave || c.performance || c.recruitment || c.payroll || c.attendance || c.approveAttendance],
]
export const hrTabsFor = (caps) => HR_TABS.filter(([, , ok]) => ok(caps)).map(([key, label]) => ({ key, label }))

// ── Labels ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const EMPLOYEE_STATUS = { onboarding: ['Onboarding', 'blue'], active: ['Active', 'green'], suspended: ['Suspended', 'amber'], exited: ['Left', 'gray'] }
export const EMPLOYMENT_TYPES = [['full_time', 'Full time'], ['part_time', 'Part time'], ['contract', 'Contract'], ['temporary', 'Temporary'], ['intern', 'Intern'], ['casual', 'Casual']]
export const EXIT_REASONS = [['resignation', 'Resignation'], ['termination', 'Termination'], ['end_of_contract', 'End of contract'], ['retirement', 'Retirement'],
  ['redundancy', 'Redundancy'], ['death', 'Death in service'], ['other', 'Other']]
export const CHANGE_KINDS = { hire: 'Hired', transfer: 'Transfer', role_change: 'Role change', department_change: 'Department change', manager_change: 'New line manager',
  suspension: 'Suspension', reinstatement: 'Reinstatement', activation: 'Activated', exit: 'Left', rehire: 'Rehired' }
export const DOCUMENT_CATEGORIES = [['contract', 'Contract'], ['identity', 'Identity'], ['certificate', 'Certificate'], ['qualification', 'Qualification'], ['reference', 'Reference'],
  ['medical', 'Medical (confidential)'], ['disciplinary', 'Disciplinary (confidential)'], ['payroll', 'Payroll (confidential)'], ['onboarding', 'Onboarding'], ['training', 'Training'], ['other', 'Other']]
export const SELF_DOCUMENT_CATEGORIES = ['identity', 'certificate', 'qualification', 'medical', 'training', 'other']
export const CONFIDENTIAL_CATEGORIES = ['medical', 'disciplinary', 'payroll']
export const LEAVE_STATUS = { pending: ['Waiting', 'amber'], approved: ['Approved', 'green'], rejected: ['Declined', 'red'], cancelled: ['Cancelled', 'gray'] }
export const APPLICANT_STAGES = [['applied', 'Applied'], ['screening', 'Screening'], ['interview', 'Interview'], ['offer', 'Offer'], ['hired', 'Hired'], ['rejected', 'Not taken forward'], ['withdrawn', 'Withdrawn']]
export const VACANCY_STATUS = [['draft', 'Draft'], ['open', 'Open'], ['on_hold', 'On hold'], ['closed', 'Closed'], ['filled', 'Filled']]
export const PAYROLL_STATUS = { draft: ['Draft', 'gray'], calculated: ['Ready for approval', 'blue'], approved: ['Approved', 'green'], paid: ['Paid', 'teal'], cancelled: ['Cancelled', 'gray'] }
export const PAY_BASIS = [['monthly', 'Monthly salary'], ['daily', 'Daily rate'], ['hourly', 'Hourly rate']]
export const PAYROLL_WARNINGS = {
  suspended: 'Suspended during the period', joined_in_period: 'Joined during the period', left_in_period: 'Left during the period',
  incomplete_attendance: 'Attendance has gaps: check the timesheet', negative_net: 'Deductions exceed pay', overtime_without_rate: 'Overtime worked but no overtime rate set',
  hourly_paid_leave_not_included: 'Paid leave is not included for hourly pay: add an adjustment', no_working_days_for_deductions: 'No working days to work out a deduction',
}
export const APPRAISAL_STATUS = { self_review: ['Self review', 'amber'], manager_review: ['Manager review', 'blue'], completed: ['Completed', 'green'], acknowledged: ['Acknowledged', 'teal'] }
export const OBJECTIVE_STATUS = [['open', 'Open'], ['achieved', 'Achieved'], ['partially_achieved', 'Partly achieved'], ['not_achieved', 'Not achieved'], ['cancelled', 'Cancelled']]
export const ACTION_KINDS = [['recognition', 'Recognition'], ['commendation', 'Commendation'], ['verbal_warning', 'Verbal warning'], ['written_warning', 'Written warning'],
  ['final_warning', 'Final warning'], ['improvement_plan', 'Improvement plan'], ['other', 'Other']]
export const PRAISE_KINDS = ['recognition', 'commendation']
export const ATTENDANCE_STATUS = { present: ['Present', 'green'], incomplete: ['Incomplete', 'amber'], absent: ['Absent', 'red'], on_leave: ['On leave', 'blue'], scheduled: ['Scheduled', 'gray'], off: ['Day off', 'gray'] }
export const ATTENDANCE_EXCEPTIONS = {
  missing_clock_out: 'No clock-out', missing_clock_in: 'No clock-in', duplicate_event: 'Repeated tap', break_not_ended: 'Break not ended',
  orphan_break: 'Break without a clock-in', unscheduled_work: 'Worked on a day off',
}
export const VERIFICATION_LABELS = { none: 'Not checked', location_verified: 'At the workplace', location_outside: 'Outside the workplace', location_unavailable: 'Location unavailable',
  device_reported: 'From a terminal', approved_correction: 'Approved correction' }
export const CHANGE_REQUEST_FIELDS = {
  first_name: 'First name', last_name: 'Last name', preferred_name: 'Preferred name', date_of_birth: 'Date of birth', personal_email: 'Personal email',
  personal_phone: 'Personal phone', home_address: 'Home address', emergency_contact_name: 'Emergency contact', emergency_contact_phone: 'Emergency contact phone',
  emergency_contact_relationship: 'Relationship',
}
export const SENSITIVE_FIELDS = ['first_name', 'last_name', 'preferred_name', 'date_of_birth']

export const labelOf = (pairs, value) => (pairs.find(([k]) => k === value) || [null, value || ''])[1]

// One line for a job-history entry: "Job title: Senior pharmacist · Department: Dispensary". `names` resolves ids.
export function describeChanges(changes = {}, names = {}) {
  const parts = []
  const has = (k) => Object.prototype.hasOwnProperty.call(changes, k)
  if (has('business_id')) parts.push(`Location: ${names.business?.(changes.business_id) || 'another location'}`)
  if (has('job_title')) parts.push(`Job title: ${changes.job_title}`)
  if (has('employment_type')) parts.push(`Type: ${labelOf(EMPLOYMENT_TYPES, changes.employment_type)}`)
  if (has('department_id')) parts.push(`Department: ${changes.department_id ? names.department?.(changes.department_id) || 'changed' : 'none'}`)
  if (has('team_id')) parts.push(`Team: ${changes.team_id ? names.team?.(changes.team_id) || 'changed' : 'none'}`)
  if (has('manager_id')) parts.push(`Reports to: ${changes.manager_id ? names.name?.(changes.manager_id) || 'changed' : 'nobody'}`)
  if (has('status')) parts.push(`Status: ${EMPLOYEE_STATUS[changes.status]?.[0] || changes.status}`)
  if (has('start_date') && changes.start_date) parts.push(`Start: ${formatDate(changes.start_date)}`)
  if (has('end_date') && changes.end_date) parts.push(`Last day: ${formatDate(changes.end_date)}`)
  if (has('exit_reason') && changes.exit_reason) parts.push(`Reason: ${labelOf(EXIT_REASONS, changes.exit_reason)}`)
  return parts.join(' · ')
}
export function assignmentState(a) {
  if (a.cancelled_at) return ['Cancelled', 'gray']
  if (a.applied_at) return ['In effect', 'green']
  if (a.apply_error) return ['Could not apply', 'red']
  return ['Scheduled', 'amber']
}
// The HR actions this person may record on this employee (the database checks again).
export function changeKindsFor(caps, status) {
  if (status === 'exited') return []
  const kinds = []
  if (caps.employees) kinds.push(['role_change', 'Role change'], ['department_change', 'Department or team change'], ['manager_change', 'New line manager'], ['transfer', 'Transfer to another location'])
  if (caps.employees && status === 'onboarding') kinds.push(['activation', 'Activate (onboarding complete)'])
  if (caps.administer && (status === 'active' || status === 'onboarding')) kinds.push(['suspension', 'Suspension'])
  if (caps.administer && status === 'suspended') kinds.push(['reinstatement', 'Reinstatement'])
  return kinds
}
// The `changes` object for hr_change_assignment, from the dialog's form: only the keys that kind may change.
export function changesFor(kind, f) {
  const opt = (v) => (v ? v : null)
  if (kind === 'role_change') {
    const c = {}
    if (f.job_title?.trim()) c.job_title = f.job_title.trim()
    if (f.employment_type) c.employment_type = f.employment_type
    return c
  }
  if (kind === 'department_change') {
    const c = { department_id: opt(f.department_id), team_id: opt(f.team_id) }
    if (f.manager_id) c.manager_id = f.manager_id
    return c
  }
  if (kind === 'manager_change') return { manager_id: opt(f.manager_id) }
  if (kind === 'transfer') {
    const c = { business_id: f.business_id || null }
    if (f.job_title?.trim()) c.job_title = f.job_title.trim()
    return c
  }
  return {}
}
export const fullName = (e) => (e ? `${e.first_name || ''} ${e.last_name || ''}`.trim() : '')

// ── Formatting ─────────────────────────────────────────────────────────────────────────────────────────────────
export function formatMinutes(min) {
  const m = Math.max(0, Math.round(Number(min) || 0))
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}
export function formatNaira(kobo, currency = 'NGN') {
  const n = Number(kobo || 0) / 100
  try {
    return new Intl.NumberFormat('en-NG', { style: 'currency', currency, minimumFractionDigits: 2 }).format(n)
  } catch {
    return `${currency} ${n.toFixed(2)}`
  }
}
// Naira typed by a person → whole kobo, or null when it is not an amount.
export function toKobo(naira) {
  const s = String(naira ?? '').replace(/[,\s₦]/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  return Math.round(Number(s) * 100)
}
export function formatTime(value, tz = 'Africa/Lagos') {
  if (!value) return ''
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}
export function formatDate(value) {
  if (!value) return ''
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? new Date(`${value}T12:00:00Z`) : new Date(value)
  return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d)
}
// Today in the business's time zone, as YYYY-MM-DD.
export function todayIn(tz = 'Africa/Lagos', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
export function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
// The range a timesheet view covers: a day, the ISO week (Monday first) or the calendar month of `iso`.
export function viewRange(view, iso) {
  if (view === 'week') {
    const dow = (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7
    const from = addDays(iso, -dow)
    return { from, to: addDays(from, 6) }
  }
  if (view === 'month') {
    const [y, m] = iso.split('-').map(Number)
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return { from: `${iso.slice(0, 7)}-01`, to: `${iso.slice(0, 7)}-${String(last).padStart(2, '0')}` }
  }
  return { from: iso, to: iso }
}

// Database messages arrive as "Supabase error (400): <text>": show only the text, which the functions write for people.
export function hrErrorMessage(e, fallback = 'Something went wrong. Please try again.') {
  const raw = String(e?.message || e || '')
  if (!raw) return fallback
  if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) return 'No connection. Check your internet and try again.'
  if (/does not exist|could not find the function|PGRST20[25]/i.test(raw)) return 'This feature is not switched on yet for your business.'
  const text = raw.replace(/^Supabase error \(\d{3}\):\s*/, '').trim()
  if (/row-level security|permission denied/i.test(text)) return 'You do not have permission to do this.'
  return text || fallback
}
export const isUnavailable = (e) => /does not exist|could not find the function|PGRST20[25]|42P01|42883/i.test(String(e?.message || ''))

// ── Form checks (the database checks again) ────────────────────────────────────────────────────────────────────
export function employeeProblems(f) {
  const p = {}
  if (!f.first_name?.trim()) p.first_name = 'Enter the first name'
  if (!f.last_name?.trim()) p.last_name = 'Enter the last name'
  if (!f.job_title?.trim()) p.job_title = 'Enter the job title'
  if (!f.start_date) p.start_date = 'Choose the start date'
  if (f.work_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.work_email.trim())) p.work_email = 'Check the email address'
  return p
}
export function leaveProblems(f) {
  const p = {}
  if (!f.leave_type_id) p.leave_type_id = 'Choose the type of leave'
  if (!f.start_date) p.start_date = 'Choose the first day'
  if (!f.end_date) p.end_date = 'Choose the last day'
  if (f.start_date && f.end_date && f.end_date < f.start_date) p.end_date = 'The last day is before the first'
  if (f.start_date && f.end_date && f.start_date.slice(0, 4) !== f.end_date.slice(0, 4)) p.end_date = 'Request leave in each year separately'
  return p
}
export const reasonProblem = (s, min = 3) => (String(s || '').trim().length < min ? 'Give a reason' : '')

// ── Exports ────────────────────────────────────────────────────────────────────────────────────────────────────
export function timesheetCsv(rows, tz = 'Africa/Lagos') {
  return toCsv([
    { label: 'Employee', key: 'employee_name' }, { label: 'Date', key: 'work_date' }, { label: 'Shift', key: 'shift_name' },
    { label: 'Status', get: (r) => ATTENDANCE_STATUS[r.status]?.[0] || r.status },
    { label: 'First in', get: (r) => formatTime(r.first_in, tz) }, { label: 'Last out', get: (r) => formatTime(r.last_out, tz) },
    { label: 'Worked (min)', key: 'worked_minutes' }, { label: 'Breaks (min)', key: 'break_minutes' }, { label: 'Late (min)', key: 'late_minutes' },
    { label: 'Left early (min)', key: 'early_departure_minutes' }, { label: 'Overtime (min)', key: 'overtime_minutes' },
    { label: 'Exceptions', get: (r) => (r.exceptions || []).map((x) => ATTENDANCE_EXCEPTIONS[x] || x).join('; ') },
  ], rows)
}
export function payrollCsv(entries) {
  return toCsv([
    { label: 'Employee', key: 'employee_name' }, { label: 'Job title', key: 'job_title' }, { label: 'Pay basis', key: 'pay_basis' },
    { label: 'Days worked', key: 'present_days' }, { label: 'Overtime (min)', key: 'overtime_minutes' }, { label: 'Paid leave days', key: 'paid_leave_days' },
    { label: 'Unpaid leave days', key: 'unpaid_leave_days' }, { label: 'Absent days', key: 'absent_days' },
    { label: 'Gross', get: (r) => (Number(r.gross_kobo) / 100).toFixed(2) }, { label: 'Deductions', get: (r) => (Number(r.deductions_kobo) / 100).toFixed(2) },
    { label: 'Net', get: (r) => (Number(r.net_kobo) / 100).toFixed(2) }, { label: 'Warnings', get: (r) => (r.warnings || []).map((w) => PAYROLL_WARNINGS[w] || w).join('; ') },
  ], entries)
}
export function reportCsv(columns, rows) {
  return toCsv(columns.map(([key, label]) => ({ key, label })), rows)
}
