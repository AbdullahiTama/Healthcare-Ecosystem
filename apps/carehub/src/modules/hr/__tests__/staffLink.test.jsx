// Staff ↔ HR ↔ Attendance (CODE_AUDIT A139): how a CareHub login and an employee record relate (staffLink.js), the
// one way to create a record with its login (employeeRecords.js), and what HR → Employees and Attendance → Today show
// about logins without a record. The Staff page side is in modules/staff/Staff.hr.test.jsx. The database rules
// (hr_can_any, hr_link_staff, the employees insert policy) are tested against PostgreSQL in apps/carefind.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { mount, byRole, queryByRole, byLabel, hasText, click, waitFor } from '../../../test/dom'
import { hrCapabilities } from '../services/hrService'
import { canSeeEmployees, splitName, employeeDraftFromStaff, employeesByStaff, linkStatus, needsRecord, staffWithoutRecord } from '../services/staffLink'
import { createEmployeeRecord, linkEmployeeLogin } from '../services/employeeRecords'
import { fakeHrRepository } from '../../../test/fakeHr'
import HR from '../HR'
import Attendance from '../../attendance/Attendance'

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

describe('who may see employee records', () => {
  it('follows hr_can_any: the owner level or any HR or attendance switch', () => {
    const can = (role, perms) => canSeeEmployees(hrCapabilities(role, perms))
    expect(can('Owner', {})).toBe(true)
    for (const flag of ['canManageEmployees', 'canAdministerHR', 'canApproveLeave', 'canManagePerformance', 'canManageRecruitment',
      'canManagePayroll', 'canManageAttendance', 'canApproveAttendance']) {
      expect(can('Clerk', { [flag]: true })).toBe(true)
    }
    expect(can('Clerk', {})).toBe(false)
    expect(can('Clerk', { canUseSelfService: true })).toBe(false)
  })
})

describe('a login and its employee record', () => {
  it('splits a full name without guessing a missing surname', () => {
    expect(splitName('Ada Grace Obi')).toEqual({ first_name: 'Ada', last_name: 'Grace Obi' })
    expect(splitName('  Bayo  ')).toEqual({ first_name: 'Bayo', last_name: '' })
    expect(splitName(null)).toEqual({ first_name: '', last_name: '' })
  })

  it('fills the add-employee form from a login, starting today, linked to it', () => {
    const draft = employeeDraftFromStaff({ id: 's2', full_name: 'Ben New', email: 'ben@x.com', phone: '0801', role: 'Pharmacist', status: 'active' }, '2026-12-18')
    expect(draft).toMatchObject({ first_name: 'Ben', last_name: 'New', work_email: 'ben@x.com', work_phone: '0801', job_title: 'Pharmacist',
      start_date: '2026-12-18', status: 'active', staff_id: 's2', employment_type: 'full_time' })
    expect(employeeDraftFromStaff({ id: 's3', role: 'Cashier', status: 'invited', public_title: 'Senior cashier' }, '2026-12-18'))
      .toMatchObject({ job_title: 'Senior cashier', status: 'onboarding' })
    // "Owner" is a permission level, not a job title.
    expect(employeeDraftFromStaff({ id: 's1', role: 'Owner', status: 'active' }, '2026-12-18').job_title).toBe('')
  })

  it('says where the login and the record disagree', () => {
    const active = { status: 'active' }
    expect(linkStatus(active, null)).toMatchObject({ kind: 'none', label: 'No employee record' })
    expect(linkStatus(active, { status: 'active', job_title: 'Cashier' })).toMatchObject({ kind: 'linked', label: 'Cashier · Active', detail: '' })
    expect(linkStatus(active, { status: 'exited', job_title: 'Cashier', end_date: '2026-11-30' })).toMatchObject({ kind: 'left', tone: 'amber' })
    expect(linkStatus(active, { status: 'exited', job_title: 'Cashier', end_date: '2026-11-30' }).label).toMatch(/^Left on /)
    expect(linkStatus({ status: 'inactive' }, { status: 'active', job_title: 'Cashier' })).toMatchObject({ kind: 'login_off' })
    expect(linkStatus({ status: 'inactive' }, { status: 'exited', job_title: 'Cashier' })).toMatchObject({ kind: 'linked' })
  })

  it('lists the logins that can work here but have no record, never the owner level', () => {
    const staff = [
      { id: 's0', role: 'Owner', status: 'active' }, { id: 's1', role: 'Cashier', status: 'active' },
      { id: 's2', role: 'Cashier', status: 'invited' }, { id: 's3', role: 'Cashier', status: 'inactive' }, { id: 's4', role: 'Cashier', status: 'active' },
    ]
    const employees = [{ id: 'e4', staff_id: 's4' }, { id: 'e5', staff_id: null }]
    expect(staffWithoutRecord(staff, employees).map((s) => s.id)).toEqual(['s1', 's2'])
    expect([...employeesByStaff(employees).keys()]).toEqual(['s4'])
    expect(needsRecord({ role: 'Owner', status: 'active' })).toBe(false)
    expect(needsRecord({ role: 'Cashier', status: 'inactive' })).toBe(false)
    expect(needsRecord({ role: 'Cashier', status: 'invited' })).toBe(true)
  })
})

describe('creating a record with its login', () => {
  it('creates, then links through hr_link_staff', async () => {
    const repo = fakeHrRepository()
    const { employee, linkError } = await createEmployeeRecord('b1', { first_name: 'Ben', staff_id: 's2' }, repo)
    expect(employee.id).toBe('e-new')
    expect(linkError).toBe('')
    expect(repo.employees.create).toHaveBeenCalledWith('b1', { first_name: 'Ben', staff_id: 's2' })
    expect(repo.employees.linkLogin).toHaveBeenCalledWith('e-new', 's2')
  })

  it('does not link when no login was chosen', async () => {
    const repo = fakeHrRepository()
    await createEmployeeRecord('b1', { first_name: 'Ben', staff_id: '' }, repo)
    expect(repo.employees.linkLogin).not.toHaveBeenCalled()
  })

  it('keeps the record and returns the database’s reason when the link is refused', async () => {
    const repo = fakeHrRepository()
    repo.employees.linkLogin.mockRejectedValueOnce(new Error('Supabase error (400): That login belongs to another business'))
    const { employee, linkError } = await createEmployeeRecord('b1', { first_name: 'Ben', staff_id: 's2' }, repo)
    expect(employee.id).toBe('e-new')
    expect(linkError).toBe('That login belongs to another business')
    expect(console.error).toHaveBeenCalledWith('[hr] login link failed', expect.objectContaining({ employee: 'e-new', staff: 's2' }))
    expect(await linkEmployeeLogin('e1', 's1', repo)).toBe('')
  })
})

// ── HR → Employees ──────────────────────────────────────────────────────────────────────────────────────────────
const BRAND = { id: 'b1', name: 'Kemi Pharmacy', timezone: 'Africa/Lagos' }
const LOGINS = [
  { id: 's0', full_name: 'Kemi Owner', role: 'Owner', status: 'active' },
  { id: 's1', full_name: 'Ada Obi', email: 'ada@x.com', role: 'Pharmacist', status: 'active' },
  { id: 's2', full_name: 'Ben New', email: 'ben@x.com', role: 'Cashier', status: 'invited' },
  { id: 's3', full_name: 'Chi Left', email: 'chi@x.com', role: 'Cashier', status: 'active' },
]
const EMPLOYEES = [
  { id: 'e1', business_id: 'b1', first_name: 'Ada', last_name: 'Obi', job_title: 'Pharmacist', status: 'active', staff_id: 's1' },
  { id: 'e3', business_id: 'b1', first_name: 'Chi', last_name: 'Left', job_title: 'Cashier', status: 'exited', staff_id: 's3' },
  { id: 'e5', business_id: 'b1', first_name: 'Femi', last_name: 'Ola', job_title: 'Driver', status: 'active', staff_id: null },
]
const fakeStaff = (rows = LOGINS) => ({ getAll: vi.fn().mockResolvedValue(rows) })
const renderHR = ({ role = 'Owner', perms = {}, path = '/dashboard/hr', staffRepo = fakeStaff() } = {}) => {
  const repo = fakeHrRepository({ employees: EMPLOYEES })
  return { repo, staffRepo, page: mount(<MemoryRouter initialEntries={[path]}><HR brand={BRAND} role={role} perms={perms} showToast={vi.fn()} repo={repo} staffRepo={staffRepo} /></MemoryRouter>) }
}

describe('HR ▸ Employees with the Staff page', () => {
  it('lists logins without an employee record and adds one, filled in and linked', async () => {
    const { repo, page } = renderHR()
    const { host, unmount } = await page
    const list = await waitFor(() => byRole(host, 'list', 'Logins without an employee record'))
    expect(byRole(host, 'heading', '1 person has a login but no employee record')).toBeTruthy()
    expect(list.textContent).toContain('Ben New')
    expect(list.textContent).toContain('Invited')
    expect(list.textContent).not.toContain('Kemi Owner')
    await click(byRole(list, 'button', 'Add Ben New to HR'))
    const dialog = document.querySelector('[role="dialog"]')
    expect(byLabel(dialog, /^First name/).value).toBe('Ben')
    expect(byLabel(dialog, 'CareHub login').value).toBe('s2')
    // The list's filter behind the dialog has a "Status" field too. Each label must name its own field (CODE_AUDIT A140):
    // the dialog's "Status" label once pointed at the filter, because both took the id "status".
    const status = byLabel(dialog, 'Status')
    expect(dialog.contains(status)).toBe(true)
    expect(status.value).toBe('onboarding')
    expect(byLabel(document.body, 'Status')).not.toBe(status) // the filter's label still names the filter
    await click(byRole(dialog, 'button', 'Add employee'))
    await waitFor(() => expect(repo.employees.linkLogin).toHaveBeenCalledWith('e-new', 's2'))
    await unmount()
  })

  it('reads no logins for a role that cannot manage employees', async () => {
    const { staffRepo, page } = renderHR({ role: 'Supervisor', perms: { canApproveLeave: true } })
    const { host, unmount } = await page
    await waitFor(() => expect(hasText(host, 'Ada Obi')).toBe(true))
    expect(staffRepo.getAll).not.toHaveBeenCalled()
    expect(queryByRole(host, 'list', 'Logins without an employee record')).toBeNull()
    await unmount()
  })

  it('opens the record a Staff link names (?employee=)', async () => {
    const { page } = renderHR({ path: '/dashboard/hr?tab=employees&employee=e5' })
    const { unmount } = await page
    await waitFor(() => expect(hasText(document.body, 'Without a CareHub login they cannot clock in or use My HR.')).toBe(true))
    const invite = byRole(document.body, 'link', 'Invite Femi to CareHub')
    expect(invite.getAttribute('href')).toBe('/dashboard/staff?invite=e5')
    await unmount()
  })

  it('sends only the owner to the Staff page to invite; others are told who can', async () => {
    const { page } = renderHR({ role: 'HR Lead', perms: { canManageEmployees: true }, path: '/dashboard/hr?employee=e5' })
    const { unmount } = await page
    await waitFor(() => expect(hasText(document.body, 'The business owner can invite them from the Staff page.')).toBe(true))
    expect(queryByRole(document.body, 'link', /Invite .* to CareHub/)).toBeNull()
    await unmount()
  })

  it('warns when someone who left can still sign in, and links the owner to the Deactivate confirmation', async () => {
    const { page } = renderHR({ path: '/dashboard/hr?employee=e3' })
    const { unmount } = await page
    const note = await waitFor(() => byRole(document.body, 'status', /They have left, but their CareHub login can still sign in/))
    expect(byRole(note, 'link', 'Deactivate their login').getAttribute('href')).toBe('/dashboard/staff?deactivate=s3')
    await unmount()
  })
})

// ── Attendance → Today ──────────────────────────────────────────────────────────────────────────────────────────
const fakeAtt = () => ({
  days: vi.fn().mockResolvedValue([]), corrections: vi.fn().mockResolvedValue([]), events: vi.fn().mockResolvedValue([]),
  supersessions: vi.fn().mockResolvedValue([]), myCorrections: vi.fn().mockResolvedValue([]), settings: vi.fn().mockResolvedValue(null),
  locations: vi.fn().mockResolvedValue([]), shifts: vi.fn().mockResolvedValue([]), schedules: vi.fn().mockResolvedValue([]),
  roster: vi.fn().mockResolvedValue([]), devices: vi.fn().mockResolvedValue([]),
})
const renderAttendance = ({ perms, staffRepo = fakeStaff() }) => mount(
  <MemoryRouter initialEntries={['/dashboard/attendance']}>
    <Attendance brand={BRAND} role='Staff' perms={perms} showToast={vi.fn()} repo={fakeAtt()} hr={fakeHrRepository({ employees: EMPLOYEES })} staffRepo={staffRepo} />
  </MemoryRouter>,
)

describe('Attendance ▸ Today with the Staff page', () => {
  it('names the logins that cannot clock in because they have no employee record', async () => {
    const { host, unmount } = await renderAttendance({ perms: { canManageAttendance: true } })
    const list = await waitFor(() => byRole(host, 'list', 'Logins without an employee record'))
    expect(list.textContent).toContain('Ben New')
    expect(list.textContent).not.toContain('Ada Obi')
    // Attendance cannot create records: no Add button, and no link to HR without the employees switch.
    expect(queryByRole(list, 'button')).toBeNull()
    expect(queryByRole(host, 'link', 'Add them in HR')).toBeNull()
    await unmount()
  })

  it('links to HR when the role can also manage employees', async () => {
    const { host, unmount } = await renderAttendance({ perms: { canManageAttendance: true, canManageEmployees: true } })
    const link = await waitFor(() => byRole(host, 'link', 'Add them in HR'))
    expect(link.getAttribute('href')).toBe('/dashboard/hr?tab=employees')
    await unmount()
  })

  it('reads no logins for a role without attendance permission', async () => {
    const staffRepo = fakeStaff()
    const { host, unmount } = await renderAttendance({ perms: { canApproveLeave: true }, staffRepo })
    expect(hasText(host, 'No attendance access')).toBe(true)
    expect(staffRepo.getAll).not.toHaveBeenCalled()
    await unmount()
  })

  it('says nothing about logins while they cannot be read', async () => {
    const staffRepo = { getAll: vi.fn().mockRejectedValue(new Error('Failed to fetch')) }
    const { host, unmount } = await renderAttendance({ perms: { canManageAttendance: true }, staffRepo })
    await waitFor(() => expect(staffRepo.getAll).toHaveBeenCalled())
    await waitFor(() => expect(byRole(host, 'heading', /^Today,/)).toBeTruthy())
    expect(queryByRole(host, 'list', 'Logins without an employee record')).toBeNull()
    await unmount()
  })
})
