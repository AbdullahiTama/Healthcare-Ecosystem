// How a CareHub login (a `staff` row, managed on the Staff page) and an employee record (HR) relate, for the screens
// that show both: Staff, HR and Attendance. The only link is `employees.staff_id` (hr_link_staff, carehub_20270328):
// a login is linked to at most one employee, and an employee to at most one login. Pure functions, no network. They
// only decide what to show; the database decides who may read or change either side.
import { EMPLOYEE_STATUS, formatDate } from './hrService'

// Whether a role may read the business's employee records: the owner level or any HR or attendance switch. This
// mirrors `hr_can_any` (the employees read policy). Without it the database returns no employees, so a screen must
// not read "no record" into an empty list.
export function canSeeEmployees(caps = {}) {
  return !!(caps.owner || caps.employees || caps.administer || caps.leave || caps.performance || caps.recruitment
    || caps.payroll || caps.attendance || caps.approveAttendance)
}

// "Ada Grace Obi" → first "Ada", last "Grace Obi". One word leaves the last name empty for the person to fill in:
// the employee record needs both, and guessing one would put a wrong name on payslips.
export function splitName(full = '') {
  const words = String(full || '').trim().split(/\s+/).filter(Boolean)
  return { first_name: words[0] || '', last_name: words.slice(1).join(' ') }
}

// The add-employee form, filled in from a login. Everything stays editable in the form. The job title starts from the
// public title or the role name (Pharmacist, Cashier…); the start date is today, never invented from the invitation
// date. Someone already using CareHub is active; someone only invited starts in onboarding.
export function employeeDraftFromStaff(staff = {}, today = '') {
  const role = staff.role && staff.role !== 'Owner' ? staff.role : ''
  return {
    ...splitName(staff.full_name),
    preferred_name: '', employee_number: '',
    work_email: staff.email || '', work_phone: staff.phone || '',
    job_title: staff.public_title || role,
    department_id: '', team_id: '', manager_id: '', employment_type: 'full_time',
    start_date: today, status: staff.status === 'active' ? 'active' : 'onboarding',
    staff_id: staff.id || '',
  }
}

// staff id → the employee record linked to it.
export function employeesByStaff(employees = []) {
  return new Map(employees.filter((e) => e.staff_id).map((e) => [e.staff_id, e]))
}

// What the Staff page says about one person's employee record, and whether the two sides disagree.
//   none            no employee record: they cannot clock in or use My HR
//   left            HR recorded an exit, but the login can still sign in
//   login_off       the login is deactivated, but HR still has them employed
//   linked          both sides agree
export function linkStatus(staff = {}, employee = null) {
  if (!employee) {
    return { kind: 'none', tone: 'gray', label: 'No employee record', detail: 'Cannot clock in or use My HR until they have one.' }
  }
  const status = EMPLOYEE_STATUS[employee.status]?.[0] || employee.status
  if (employee.status === 'exited' && staff.status === 'active') {
    return { kind: 'left', tone: 'amber', label: `Left${employee.end_date ? ` on ${formatDate(employee.end_date)}` : ''}`, detail: 'Their login can still sign in. Deactivate it if they should no longer have access.' }
  }
  if (staff.status === 'inactive' && employee.status !== 'exited') {
    return { kind: 'login_off', tone: 'blue', label: `${employee.job_title} · ${status}`, detail: 'Login deactivated. HR still has them employed: record an exit in HR if they have left.' }
  }
  return { kind: 'linked', tone: EMPLOYEE_STATUS[employee.status]?.[1] || 'gray', label: `${employee.job_title} · ${status}`, detail: '' }
}

// Whether a login should have an employee record: it can work here (active, or invited and about to). The Owner role
// is left out: My HR is not for the owner level, so an owner without a record is not something to fix.
export function needsRecord(staff = {}) {
  return (staff.status === 'active' || staff.status === 'invited') && staff.role !== 'Owner'
}

// Logins that should have an employee record but do not, so they cannot clock in, request leave or see payslips.
export function staffWithoutRecord(staff = [], employees = []) {
  const linked = employeesByStaff(employees)
  return staff.filter((s) => needsRecord(s) && !linked.has(s.id))
}
