// The Staff page beside Human Resources (Staff ↔ HR ↔ Attendance, CODE_AUDIT A139): each login's employee record on
// its card, "Add to HR" from a login, the employee record offered right after an invitation, and the links HR sends
// here (?invite=, ?deactivate=). The permission rules themselves are the database's (hr_can_any, hr_link_staff,
// the employees insert policy, api/staff-invitations); these tests check the screen asks for no more and no less.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, byRole, queryByRole, allByRole, byLabel, hasText, click, type, waitFor } from '../../test/dom'

const repo = vi.hoisted(() => ({
  getAll: vi.fn(), getRoles: vi.fn(async () => []), getPendingClaims: vi.fn(async () => []), update: vi.fn(), remove: vi.fn(),
}))
vi.mock('./repositories', () => ({ staffRepository: repo, staffActivityRepository: { get: vi.fn(async () => []) }, ACTIVITY_LIMIT: 1000 }))
const invitations = vi.hoisted(() => ({ invite: vi.fn(), resend: vi.fn() }))
vi.mock('./services/invitations', async (importOriginal) => ({ ...(await importOriginal()), invitationService: invitations }))

import Staff from './Staff.jsx'
import { fakeHrRepository } from '../../test/fakeHr'

const BRAND = { id: 'biz-1', name: 'Mekron Pharmacy', business_type: 'pharmacy', timezone: 'Africa/Lagos' }
const STAFF = [
  { id: 's0', full_name: 'Kemi Owner', email: 'kemi@x.com', role: 'Owner', status: 'active' },
  { id: 's1', full_name: 'Ada Cashier', email: 'ada@x.com', role: 'Cashier', status: 'active' },
  { id: 's2', full_name: 'Ben New', email: 'ben@x.com', phone: '0801', role: 'Pharmacist', status: 'active' },
  { id: 's3', full_name: 'Chi Left', email: 'chi@x.com', role: 'Cashier', status: 'active' },
  { id: 's4', full_name: 'Dee Off', email: 'dee@x.com', role: 'Cashier', status: 'inactive' },
]
const EMPLOYEES = [
  { id: 'e1', first_name: 'Ada', last_name: 'Cashier', job_title: 'Cashier', status: 'active', staff_id: 's1' },
  { id: 'e3', first_name: 'Chi', last_name: 'Left', job_title: 'Cashier', status: 'exited', end_date: '2026-11-30', staff_id: 's3' },
  { id: 'e4', first_name: 'Dee', last_name: 'Off', job_title: 'Cashier', status: 'active', staff_id: 's4' },
  { id: 'e5', first_name: 'Femi', last_name: 'Ola', job_title: 'Driver', status: 'active', work_email: 'femi@x.com', work_phone: '0809', staff_id: null },
]

let page, hr
async function render({ role = 'Owner', perms = {}, path = '/dashboard/staff' } = {}) {
  hr = fakeHrRepository({ employees: EMPLOYEES })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  page = await mount(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={qc}><Staff brand={BRAND} role={role} perms={perms} hr={hr} /></QueryClientProvider>
    </MemoryRouter>,
  )
  await waitFor(() => expect(hasText(page.host, 'Ada Cashier')).toBe(true))
  return page.host
}
const cardOf = (host, name) => [...host.querySelectorAll('[style*="border-radius"]')].reverse().find((el) => el.textContent.includes(name) && el.textContent.includes('Employee record:'))
const dialog = () => document.querySelector('[role="dialog"]')

beforeEach(() => {
  repo.getAll.mockReset().mockResolvedValue(STAFF)
  repo.update.mockReset().mockResolvedValue(null)
  invitations.invite.mockReset().mockResolvedValue({ invitation: { staff_id: 's9', email: 'eve@x.com' }, emailSent: true })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(async () => { await page?.unmount(); document.body.innerHTML = ''; vi.restoreAllMocks() })

describe('Staff ▸ employee records from Human Resources', () => {
  it('shows each login’s employee record, and where the two disagree', async () => {
    const host = await render()
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    expect(hr.employees.list).toHaveBeenCalledWith('biz-1')

    const ada = cardOf(host, 'Ada Cashier')
    expect(ada.textContent).toContain('Cashier · Active')
    expect(byRole(ada, 'link', "Open Ada Cashier's employee record in HR").getAttribute('href')).toBe('/dashboard/hr?tab=employees&employee=e1')

    const ben = cardOf(host, 'Ben New')
    expect(ben.textContent).toContain('No employee record')
    expect(ben.textContent).toContain('Cannot clock in or use My HR')
    expect(byRole(ben, 'button', 'Add Ben New to HR')).toBeTruthy()

    expect(cardOf(host, 'Chi Left').textContent).toMatch(/Left on .*Their login can still sign in/)
    expect(cardOf(host, 'Dee Off').textContent).toContain('Login deactivated. HR still has them employed')
    // The owner level is not for My HR: no "No employee record" nag on the owner's card.
    expect(cardOf(host, 'Kemi Owner')).toBeUndefined()
    expect(queryByRole(host, 'button', 'Add Kemi Owner to HR')).toBeNull()
  })

  it('reads no employee records for a role without an HR or attendance switch, and shows nothing about them', async () => {
    const host = await render({ role: 'Cashier' })
    expect(hr.employees.list).not.toHaveBeenCalled()
    expect(hasText(host, 'Employee record:')).toBe(false)
    expect(queryByRole(host, 'button', /to HR$/)).toBeNull()
  })

  it('lets a leave approver see the records but not add one', async () => {
    const host = await render({ role: 'Supervisor', perms: { canApproveLeave: true } })
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    expect(cardOf(host, 'Ben New').textContent).toContain('No employee record')
    expect(queryByRole(host, 'button', 'Add Ben New to HR')).toBeNull()
  })

  it('says so when the records cannot be loaded, and tries again on request', async () => {
    const failing = fakeHrRepository()
    failing.employees.list.mockRejectedValueOnce(new Error('Failed to fetch'))
    const qc = new QueryClient()
    page = await mount(<MemoryRouter><QueryClientProvider client={qc}><Staff brand={BRAND} role='Owner' perms={{}} hr={failing} /></QueryClientProvider></MemoryRouter>)
    const alert = await waitFor(() => byRole(page.host, 'alert', /Could not load employee records/))
    expect(hasText(page.host, 'Employee record:')).toBe(false)
    await click(byRole(alert, 'button', 'Try again'))
    await waitFor(() => expect(hasText(page.host, 'Employee record:')).toBe(true))
  })

  it('adds a login to HR from its card: the form is filled in from the login and links it', async () => {
    const host = await render({ role: 'Manager', perms: { canManageEmployees: true } })
    await click(await waitFor(() => byRole(host, 'button', 'Add Ben New to HR')))
    expect(dialog().textContent).toContain('Add Ben New to Human Resources')
    expect(byLabel(dialog(), /^First name/).value).toBe('Ben')
    expect(byLabel(dialog(), /^Last name/).value).toBe('New')
    expect(byLabel(dialog(), /^Job title/).value).toBe('Pharmacist')
    expect(byLabel(dialog(), 'Work email').value).toBe('ben@x.com')
    expect(byLabel(dialog(), 'Status').value).toBe('active')
    expect(byLabel(dialog(), 'CareHub login').value).toBe('s2')
    await click(byRole(dialog(), 'button', 'Add employee'))
    await waitFor(() => expect(hr.employees.linkLogin).toHaveBeenCalledWith('e-new', 's2'))
    expect(hr.employees.create).toHaveBeenCalledWith('biz-1', expect.objectContaining({ first_name: 'Ben', last_name: 'New', staff_id: 's2' }))
    await waitFor(() => expect(hasText(document.body, 'Employee added and linked to their login')).toBe(true))
  })

  it('says the record was kept when the login could not be linked', async () => {
    const host = await render({ role: 'Manager', perms: { canManageEmployees: true } })
    hr.employees.linkLogin.mockRejectedValueOnce(new Error('Supabase error (400): That login is already linked to another employee'))
    await click(await waitFor(() => byRole(host, 'button', 'Add Ben New to HR')))
    await click(byRole(dialog(), 'button', 'Add employee'))
    await waitFor(() => expect(hasText(document.body, 'Employee added, but the login was not linked: That login is already linked to another employee')).toBe(true))
  })
})

describe('Staff ▸ Add Staff Member, then their employee record', () => {
  async function invite(host, { toggleOff = false } = {}) {
    await click(byRole(host, 'button', '+ Add Staff Member'))
    await type(byLabel(dialog(), /^Full Name/), 'Eve Nurse')
    await type(byLabel(dialog(), /^Email Address/), 'Eve@x.com')
    const roleSel = byLabel(dialog(), /^Role/)
    await type(roleSel, [...roleSel.options].find((o) => o.value === 'Pharmacist').value)
    if (toggleOff) await click(byRole(dialog(), 'switch', /Add them to Human Resources too/))
    await click(byRole(dialog(), 'button', 'Send Invitation'))
  }

  it('offers the employee record after the invitation, filled in from it and linked to the new login', async () => {
    const host = await render()
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    await invite(host)
    expect(invitations.invite).toHaveBeenCalledWith('biz-1', expect.objectContaining({ fullName: 'Eve Nurse', role: 'Pharmacist' }))
    await waitFor(() => expect(dialog().textContent).toContain('Add Eve Nurse to Human Resources'))
    expect(byLabel(dialog(), 'Work email').value).toBe('eve@x.com')
    expect(byLabel(dialog(), 'Status').value).toBe('onboarding')
    expect(byLabel(dialog(), 'CareHub login').value).toBe('s9')
    expect(hr.employees.create).not.toHaveBeenCalled()
  })

  it('sends only the invitation when the owner turns the offer off', async () => {
    const host = await render()
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    await invite(host, { toggleOff: true })
    await waitFor(() => expect(hasText(document.body, 'Invitation sent.')).toBe(true))
    expect(queryByRole(document.body, 'heading', /to Human Resources$/)).toBeNull()
    expect(dialog()).toBeNull()
  })
})

describe('Staff ▸ links from Human Resources', () => {
  it('?invite= opens Add Staff Member filled in from the employee and links the new login to it', async () => {
    await render({ path: '/dashboard/staff?invite=e5' })
    await waitFor(() => expect(dialog().textContent).toContain('Invite Femi to CareHub'))
    expect(byLabel(dialog(), /^Full Name/).value).toBe('Femi Ola')
    expect(byLabel(dialog(), /^Email Address/).value).toBe('femi@x.com')
    expect(dialog().textContent).toContain('The invitation is linked to their employee record')
    expect(queryByRole(dialog(), 'switch')).toBeNull()
    const roleSel = byLabel(dialog(), /^Role/)
    await type(roleSel, 'Cashier')
    await click(byRole(dialog(), 'button', 'Send Invitation'))
    await waitFor(() => expect(hr.employees.linkLogin).toHaveBeenCalledWith('e5', 's9'))
    await waitFor(() => expect(hasText(document.body, 'It is linked to their employee record in HR.')).toBe(true))
  })

  it('?invite= does nothing for anyone but the owner, and says so for an employee who already has a login', async () => {
    let host = await render({ role: 'Manager', perms: { canManageEmployees: true }, path: '/dashboard/staff?invite=e5' })
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    expect(dialog()).toBeNull()
    await page.unmount(); page = null
    host = await render({ path: '/dashboard/staff?invite=e1' })
    await waitFor(() => expect(hasText(document.body, 'They already have a CareHub login.')).toBe(true))
    expect(dialog()).toBeNull()
  })

  it('?deactivate= opens the usual typed confirmation for that login, never deactivating by itself', async () => {
    await render({ path: '/dashboard/staff?deactivate=s3' })
    await waitFor(() => expect(dialog().textContent).toContain('Deactivate Chi Left?'))
    expect(dialog().textContent).not.toContain('Their employee record in Human Resources is not changed')
    expect(repo.update).not.toHaveBeenCalled()
  })

  it('reminds the owner that deactivating a login leaves the employee record as it is', async () => {
    const host = await render()
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    await click(byRole(cardOf(host, 'Ada Cashier'), 'button', 'Deactivate'))
    expect(dialog().textContent).toContain('Their employee record in Human Resources is not changed')
  })

  it('reminds the owner that removing a login keeps the employee record', async () => {
    const host = await render()
    await waitFor(() => expect(hasText(host, 'Employee record:')).toBe(true))
    await click(byRole(cardOf(host, 'Ada Cashier'), 'button', 'Remove'))
    expect(dialog().textContent).toContain('Their employee record stays in Human Resources, without a login.')
    expect(allByRole(document.body, 'dialog').length).toBe(1)
  })
})
