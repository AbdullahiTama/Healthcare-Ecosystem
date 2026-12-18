// HR (Stages 4, 6 and 7, CareHub side): the screen rules in hrService, the repositories' calls (with an injected
// request, so no network), and the HR page and reports with fake repositories. The database rules themselves
// (permissions, row level security, sickness privacy, payroll confidentiality) are tested against PostgreSQL in
// apps/carefind/src/test/carehub-platform/hr*.db.test.js.
import { describe, it, expect, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { mount, byRole, queryByRole, allByRole, hasText, click, waitFor } from '../../../test/dom'
import {
  hrCapabilities, hrTabsFor, describeChanges, changesFor, changeKindsFor, toKobo, formatNaira, viewRange, addDays, todayIn, hrErrorMessage,
  isUnavailable, formatMinutes, reportCsv, employeeProblems, leaveProblems, payrollCsv,
} from '../services/hrService'
import { createHrRepository, fileProblem, HR_BUCKET } from '../repositories/hrRepository'
import { createPayrollRepository } from '../repositories/payrollRepository'
import { filterEmployees } from '../components/EmployeesPanel'
import { templateProblems } from '../components/OnboardingPanel'
import { changedFields } from '../components/ReportsPanel'
import Payslip from '../components/Payslip'
import HR from '../HR'
import { theme } from '../../../styles/theme'

const BRAND = { id: 'b1', name: 'Kemi Pharmacy', timezone: 'Africa/Lagos' }

describe('capabilities', () => {
  it('gives the owner everything except self-service', () => {
    const c = hrCapabilities('Owner', {})
    expect(c).toMatchObject({ administer: true, employees: true, leave: true, performance: true, payroll: true, recruitment: true, attendance: true, approveAttendance: true, selfService: false })
  })
  it('lets HR administration imply employees, leave and performance, but never payroll, recruitment or attendance', () => {
    const c = hrCapabilities('HR Lead', { canAdministerHR: true })
    expect(c).toMatchObject({ administer: true, employees: true, leave: true, performance: true, payroll: false, recruitment: false, attendance: false, approveAttendance: false })
    expect(hrTabsFor(c).map((t) => t.key)).not.toContain('payroll')
    expect(hrTabsFor(c).map((t) => t.key)).not.toContain('recruitment')
  })
  it('accepts only a JSON true, as the database does', () => {
    expect(hrCapabilities('Clerk', { canManagePayroll: 'true', canApproveLeave: 1 })).toMatchObject({ payroll: false, leave: false })
  })
  it('keeps self-service on unless the role turns it off', () => {
    expect(hrCapabilities('Clerk', {}).selfService).toBe(true)
    expect(hrCapabilities('Clerk', { canUseSelfService: false }).selfService).toBe(false)
  })
  it('shows each permission only its own tabs', () => {
    const keys = (perms) => hrTabsFor(hrCapabilities('Staff', perms)).map((t) => t.key)
    expect(keys({})).toEqual([])
    expect(keys({ canManagePayroll: true })).toEqual(['employees', 'payroll', 'reports'])
    expect(keys({ canManageRecruitment: true })).toEqual(['recruitment', 'reports'])
    expect(keys({ canApproveLeave: true })).toEqual(['employees', 'leave', 'reports'])
    expect(keys({ canManageEmployees: true })).toEqual(['employees', 'structure', 'onboarding', 'training', 'requests', 'reports'])
  })
})

describe('job changes', () => {
  it('describes a change in words, resolving ids', () => {
    const names = { department: () => 'Dispensary', name: () => 'Ada Obi', business: () => 'Ikeja branch' }
    expect(describeChanges({ job_title: 'Senior pharmacist', department_id: 'd1', manager_id: 'e2' }, names))
      .toBe('Job title: Senior pharmacist · Department: Dispensary · Reports to: Ada Obi')
    expect(describeChanges({ business_id: 'b2', manager_id: null }, names)).toBe('Location: Ikeja branch · Reports to: nobody')
  })
  it('sends only the keys each kind of change may touch', () => {
    expect(changesFor('role_change', { job_title: ' Lead ', employment_type: '', department_id: 'd1' })).toEqual({ job_title: 'Lead' })
    expect(changesFor('department_change', { department_id: 'd1', team_id: '', manager_id: '' })).toEqual({ department_id: 'd1', team_id: null })
    expect(changesFor('manager_change', { manager_id: '' })).toEqual({ manager_id: null })
    expect(changesFor('transfer', { business_id: 'b2', job_title: '' })).toEqual({ business_id: 'b2' })
    expect(changesFor('suspension', { job_title: 'x' })).toEqual({})
  })
  it('offers suspension only to HR administration and nothing for someone who has left', () => {
    const managers = hrCapabilities('Staff', { canManageEmployees: true })
    expect(changeKindsFor(managers, 'active').map(([k]) => k)).not.toContain('suspension')
    expect(changeKindsFor(hrCapabilities('Staff', { canAdministerHR: true }), 'active').map(([k]) => k)).toContain('suspension')
    expect(changeKindsFor(hrCapabilities('Owner'), 'exited')).toEqual([])
    expect(changeKindsFor(managers, 'onboarding').map(([k]) => k)).toContain('activation')
  })
})

describe('formatting and checks', () => {
  it('turns typed naira into whole kobo and refuses anything else', () => {
    expect(toKobo('150,000.50')).toBe(15000050)
    expect(toKobo('₦ 2 500')).toBe(250000)
    for (const bad of ['', 'abc', '-5', '1.234', '1e5']) expect(toKobo(bad)).toBeNull()
    expect(formatNaira(15000050)).toMatch(/150,000\.50/)
  })
  it('works out day, week (Monday first) and month ranges', () => {
    expect(viewRange('day', '2026-12-16')).toEqual({ from: '2026-12-16', to: '2026-12-16' })
    expect(viewRange('week', '2026-12-16')).toEqual({ from: '2026-12-14', to: '2026-12-20' })
    expect(viewRange('week', '2026-12-20')).toEqual({ from: '2026-12-14', to: '2026-12-20' })
    expect(viewRange('month', '2024-02-10')).toEqual({ from: '2024-02-01', to: '2024-02-29' })
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
  it('reads today in the business time zone', () => {
    // 23:30 UTC on the 15th is 00:30 on the 16th in Lagos
    expect(todayIn('Africa/Lagos', new Date('2026-12-15T23:30:00Z'))).toBe('2026-12-16')
  })
  it('shows the database message without its wrapper, and plain words for permissions and outages', () => {
    expect(hrErrorMessage(new Error('Supabase error (400): Give a reason for declining'))).toBe('Give a reason for declining')
    expect(hrErrorMessage(new Error('Supabase error (403): new row violates row-level security policy'))).toBe('You do not have permission to do this.')
    expect(hrErrorMessage(new TypeError('Failed to fetch'))).toMatch(/No connection/)
    expect(isUnavailable(new Error('Supabase error (404): Could not find the function public.hr_payslip'))).toBe(true)
    expect(formatMinutes(125)).toBe('2h 05m')
  })
  it('checks employee and leave forms before sending', () => {
    expect(Object.keys(employeeProblems({}))).toEqual(['first_name', 'last_name', 'job_title', 'start_date'])
    expect(employeeProblems({ first_name: 'A', last_name: 'B', job_title: 'C', start_date: '2026-01-01', work_email: 'nope' })).toEqual({ work_email: 'Check the email address' })
    expect(leaveProblems({ leave_type_id: 't', start_date: '2026-12-20', end_date: '2026-12-18' }).end_date).toMatch(/before/)
    expect(leaveProblems({ leave_type_id: 't', start_date: '2026-12-30', end_date: '2027-01-02' }).end_date).toMatch(/each year/)
  })
  it('filters employees by text, status and department', () => {
    const list = [
      { id: '1', first_name: 'Ada', last_name: 'Obi', job_title: 'Pharmacist', status: 'active', department_id: 'd1' },
      { id: '2', first_name: 'Bayo', last_name: 'Ade', job_title: 'Cashier', status: 'exited', department_id: 'd2' },
    ]
    expect(filterEmployees(list, {}).map((e) => e.id)).toEqual(['1'])
    expect(filterEmployees(list, { status: 'all', q: 'cash' }).map((e) => e.id)).toEqual(['2'])
    expect(filterEmployees(list, { status: 'all', department: 'd1' }).map((e) => e.id)).toEqual(['1'])
  })
  it('checks onboarding checklists', () => {
    expect(templateProblems([])).toBeTruthy()
    expect(templateProblems([{ title: 'Sign contract', kind: 'document', due_days: 3 }])).toBeFalsy()
  })
  it('exports CSV with a header row and escapes commas', () => {
    const csv = reportCsv([['name', 'Name'], ['n', 'People']], [{ name: 'Ikeja, Lagos', n: 3 }])
    expect(csv.split(/\r?\n/)[0]).toBe('Name,People')
    expect(csv).toContain('"Ikeja, Lagos",3')
    expect(payrollCsv([{ employee_name: 'Ada', gross_kobo: 1000000, deductions_kobo: 0, net_kobo: 1000000, warnings: ['negative_net'] }])).toContain('10000.00')
  })
  it('lists the fields an audit event changed, without values', () => {
    expect(changedFields({ job_title: 'A', updated_at: 1 }, { job_title: 'B', updated_at: 2 })).toEqual(['job_title'])
    expect(changedFields(null, { a: 1 })).toEqual([])
  })
})

describe('repositories', () => {
  it('calls the HR functions with the parameter names the migrations define', async () => {
    const request = vi.fn().mockResolvedValue([{ id: 'x' }])
    const repo = createHrRepository({ request, upload: vi.fn(), sign: vi.fn() })
    await repo.leave.decide('r1', false, 'Short staffed')
    expect(request).toHaveBeenLastCalledWith('rpc/hr_decide_leave', { method: 'POST', body: JSON.stringify({ p_request: 'r1', p_approve: false, p_reason: 'Short staffed' }) })
    await repo.employees.change('e1', 'role_change', '2027-01-01', { job_title: 'Lead' }, 'Promotion')
    expect(request.mock.calls.at(-1)[0]).toBe('rpc/hr_change_assignment')
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toMatchObject({ p_employee: 'e1', p_kind: 'role_change', p_changes: { job_title: 'Lead' } })
    await repo.reports.headcount('b1', '2026-12-16', true)
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toEqual({ p_business: 'b1', p_as_of: '2026-12-16', p_include_branches: true })
    await repo.changes.request('e1', { personal_phone: '0803' }, null)
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toEqual({ p_employee: 'e1', p_changes: { personal_phone: '0803' }, p_reason: null })
  })
  it('uploads documents to the private HR bucket under the business and employee, and opens them by a short-lived link', async () => {
    const request = vi.fn().mockResolvedValue([{ id: 'd1' }])
    const upload = vi.fn().mockResolvedValue({})
    const sign = vi.fn().mockResolvedValue('https://signed')
    const repo = createHrRepository({ request, upload, sign })
    const file = new File(['x'], 'My Contract (final).pdf', { type: 'application/pdf' })
    await repo.documents.add({ businessId: 'b1', employeeId: 'e1', file, category: 'contract', title: ' Contract ' })
    const [bucket, path] = upload.mock.calls[0]
    expect(bucket).toBe(HR_BUCKET)
    expect(path).toMatch(/^b1\/e1\/.+-my-contract-final-.pdf$/)
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ employee_id: 'e1', storage_path: path, title: 'Contract' })
    expect(await repo.documents.open({ storage_path: path })).toBe('https://signed')
    expect(sign).toHaveBeenCalledWith(HR_BUCKET, path, 300)
  })
  it('refuses unsupported or oversized files before uploading', async () => {
    expect(fileProblem(new File(['x'], 'a.exe', { type: 'application/x-msdownload' }))).toMatch(/PDF/)
    expect(fileProblem({ type: 'application/pdf', size: 11 * 1024 * 1024 })).toMatch(/10 MB/)
    const upload = vi.fn()
    const repo = createHrRepository({ request: vi.fn(), upload, sign: vi.fn() })
    await expect(repo.documents.add({ businessId: 'b1', employeeId: 'e1', file: new File(['x'], 'a.txt', { type: 'text/plain' }), category: 'other', title: 'x' })).rejects.toThrow(/PDF/)
    expect(upload).not.toHaveBeenCalled()
  })
  it('never lets the structure helpers touch another table', () => {
    const repo = createHrRepository({ request: vi.fn(), upload: vi.fn(), sign: vi.fn() })
    expect(() => repo.structure.setActive('employees', 'x', false)).toThrow(/Unknown/)
  })
  it('reads payslips only through the self-service functions', async () => {
    const request = vi.fn().mockResolvedValue([])
    const payroll = createPayrollRepository({ request })
    await payroll.myPayslips()
    await payroll.payslip('x1')
    expect(request.mock.calls.map((c) => c[0])).toEqual(['rpc/hr_my_payslips', 'rpc/hr_payslip'])
    await payroll.setCompensation('e1', { effective_from: '2027-01-01', pay_basis: 'monthly', base_kobo: 25000000, reason: 'Annual review' })
    expect(JSON.parse(request.mock.calls.at(-1)[1].body)).toMatchObject({ p_employee: 'e1', p_base_kobo: 25000000, p_lines: [], p_overtime_hourly_kobo: null })
  })
})

describe('payslip', () => {
  it('shows earnings, the business’s own deductions and net pay', async () => {
    const slip = {
      business_name: 'Kemi Pharmacy', employee_name: 'Ada Obi', currency: 'NGN', period: { name: 'December 2026', start_date: '2026-12-01', end_date: '2026-12-31' },
      lines: [{ label: 'Basic pay', kind: 'earning', amount_kobo: 25000000 }, { label: 'Staff loan', kind: 'deduction', amount_kobo: 2000000 }],
      gross_kobo: 25000000, deductions_kobo: 2000000, net_kobo: 23000000,
    }
    const { host, unmount } = await mount(<Payslip slip={slip} printable={false} />)
    expect(hasText(host, 'Basic pay')).toBe(true)
    expect(hasText(host, 'Staff loan')).toBe(true)
    expect(host.textContent).toMatch(/230,000\.00/)
    expect(queryByRole(host, 'button', 'Print')).toBeNull()
    await unmount()
  })
})

// ── The HR page ─────────────────────────────────────────────────────────────────────────────────────────────────
function fakeRepo(over = {}) {
  const list = (rows = []) => vi.fn().mockResolvedValue(rows)
  return {
    employees: { list: list([{ id: 'e1', business_id: 'b1', first_name: 'Ada', last_name: 'Obi', job_title: 'Pharmacist', status: 'active' }]) },
    structure: { departments: list(), teams: list() },
    leave: { types: list([{ id: 't1', name: 'Annual leave', active: true }]), requests: list(), entitlements: list(), holidays: list(), absence: list() },
    reports: {
      headcount: list([{ business_id: 'b1', business_name: 'Kemi Pharmacy', department: 'Dispensary', employment_type: 'full_time', status: 'active', headcount: 4 }]),
      turnover: vi.fn().mockResolvedValue({ opening_headcount: 4, closing_headcount: 5, starters: 2, leavers: 1, leavers_by_reason: { resignation: 1 }, turnover_percent: 22.2 }),
      leave: list([{ leave_type: 'Annual leave', is_sickness: false, requests: 3, approved_days: '7', pending_requests: 1, employees: 2 }]),
      attendance: list(), audit: list(),
    },
    ...over,
  }
}
const renderHR = (props, path = '/dashboard/hr') => mount(
  <MemoryRouter initialEntries={[path]}><HR brand={BRAND} role='Staff' perms={{}} showToast={vi.fn()} staffRepo={{ getAll: vi.fn().mockResolvedValue([]) }} {...props} /></MemoryRouter>,
)

describe('HR page', () => {
  it('says so when the role has no HR permission, and loads nothing', async () => {
    const repo = fakeRepo()
    const { host, unmount } = await renderHR({ repo })
    expect(hasText(host, 'No HR access')).toBe(true)
    expect(repo.employees.list).not.toHaveBeenCalled()
    await unmount()
  })

  it('pads its cards like every other module, so nothing touches the card edge', async () => {
    const { host, unmount } = await renderHR({ repo: fakeRepo(), perms: { canApproveLeave: true } })
    const heading = await waitFor(() => byRole(host, 'heading', 'Employees'))
    // The shared Card has no padding of its own: the HR section card must add the shared panel padding.
    expect(heading.closest('[style*="border-radius"]').style.padding).toBe(`${theme.layout.panelPadding.default}px`)
    await unmount()
  })

  it('shows a leave approver only leave, employees and reports, never payroll', async () => {
    const { host, unmount } = await renderHR({ repo: fakeRepo(), perms: { canApproveLeave: true } })
    expect(allByRole(host, 'tab').map((t) => t.textContent)).toEqual(['Employees', 'Leave', 'Reports'])
    expect(queryByRole(host, 'tab', 'Payroll')).toBeNull()
    await unmount()
  })

  it('opens the tab named in the link and runs only the reports the role may see', async () => {
    const repo = fakeRepo()
    const { host, unmount } = await renderHR({ repo, perms: { canApproveLeave: true } }, '/dashboard/hr?tab=reports')
    expect(byRole(host, 'tab', 'Reports').getAttribute('aria-selected')).toBe('true')
    expect(queryByRole(host, 'heading', 'Headcount')).toBeNull()
    expect(queryByRole(host, 'heading', 'Starters, leavers and turnover')).toBeNull()
    await click(byRole(host, 'button', 'Run report'))
    await waitFor(() => expect(hasText(host, 'Annual leave')).toBe(true))
    const today = todayIn('Africa/Lagos')
    expect(repo.reports.leave).toHaveBeenCalledWith('b1', `${today.slice(0, 4)}-01-01`, today)
    expect(repo.reports.headcount).not.toHaveBeenCalled()
    await unmount()
  })

  it('gives HR administration headcount, turnover and the audit trail', async () => {
    const repo = fakeRepo()
    const { host, unmount } = await renderHR({ repo, perms: { canAdministerHR: true } }, '/dashboard/hr?tab=reports')
    expect(byRole(host, 'heading', 'Headcount')).toBeTruthy()
    expect(byRole(host, 'heading', 'Audit trail')).toBeTruthy()
    const [headcountRun, turnoverRun] = allByRole(host, 'button', 'Run report')
    await click(headcountRun)
    await waitFor(() => expect(hasText(host, '4 people on')).toBe(true))
    await click(turnoverRun)
    await waitFor(() => expect(hasText(host, '22.2%')).toBe(true))
    expect(hasText(host, 'Resignation 1')).toBe(true)
    await unmount()
  })

  it('shows the database’s refusal instead of a result', async () => {
    const repo = fakeRepo()
    repo.reports.leave = vi.fn().mockRejectedValue(new Error('Supabase error (400): Choose a period of up to one year'))
    const { host, unmount } = await renderHR({ repo, perms: { canApproveLeave: true } }, '/dashboard/hr?tab=reports')
    await click(byRole(host, 'button', 'Run report'))
    await waitFor(() => expect(byRole(host, 'alert').textContent).toBe('Choose a period of up to one year'))
    await unmount()
  })
})
