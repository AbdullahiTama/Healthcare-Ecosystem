// My HR (Stage 7 self-service, CareHub side) with fake repositories. What a person may see of themselves and of
// their reports is decided by the database (hr*.db.test.js in apps/carefind); these tests cover the page: who gets
// it, the unlinked state, clocking, and the line-manager tab.
import { describe, it, expect, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { mount, byRole, queryByRole, allByRole, hasText, click, waitFor } from '../../../test/dom'
import { changedValues } from '../components/MyProfile'
import MyHR from '../MyHR'

const TODAY = '2026-12-16'
const ME = { id: 'e1', business_id: 'b1', first_name: 'Ada', last_name: 'Obi', job_title: 'Pharmacist', status: 'active', manager_id: 'e9', start_date: '2025-01-06' }
const STATUS = { linked: true, employee_id: 'e1', business_id: 'b1', status: 'active', timezone: 'Africa/Lagos', state: 'out', since: null, today: TODAY, events: [],
  shift: { name: 'Day', start_time: '08:00:00', end_time: '17:00:00' }, require_location: false, allow_mobile: true }

function fakes({ status = STATUS, everyone = [ME, { id: 'e9', business_id: 'b1', first_name: 'Bola', last_name: 'Ade', status: 'active' }] } = {}) {
  let current = { ...status }
  const att = {
    myStatus: vi.fn(async () => current),
    clock: vi.fn(async (type) => { current = { ...current, state: type === 'clock_in' ? 'in' : 'out', since: `${TODAY}T07:02:00Z`, events: [{ id: 'ev1', event_type: type, occurred_at: `${TODAY}T07:02:00Z`, verification: 'none' }] }; return { id: 'ev1', occurred_at: `${TODAY}T07:02:00Z`, verification: 'none' } }),
    days: vi.fn().mockResolvedValue([]), myCorrections: vi.fn().mockResolvedValue([]),
  }
  const hr = {
    employees: { get: vi.fn().mockResolvedValue(ME), list: vi.fn().mockResolvedValue(everyone) },
    structure: { departments: vi.fn().mockResolvedValue([]), teams: vi.fn().mockResolvedValue([]) },
  }
  return { att, hr, payroll: { myPayslips: vi.fn().mockResolvedValue([]), payslip: vi.fn() } }
}
const renderMyHR = (props, path = '/dashboard/my-hr') => mount(
  <MemoryRouter initialEntries={[path]}><MyHR role='Pharmacist' perms={{}} showToast={vi.fn()} {...props} /></MemoryRouter>,
)

describe('My HR', () => {
  it('is not for the owner', async () => {
    const f = fakes()
    const { host, unmount } = await renderMyHR({ ...f, role: 'Owner' })
    expect(hasText(host, 'My HR is for employees')).toBe(true)
    expect(f.att.myStatus).not.toHaveBeenCalled()
    await unmount()
  })

  it('respects a role with self-service turned off', async () => {
    const f = fakes()
    const { host, unmount } = await renderMyHR({ ...f, perms: { canUseSelfService: false } })
    expect(hasText(host, 'Self-service is turned off')).toBe(true)
    expect(f.att.myStatus).not.toHaveBeenCalled()
    await unmount()
  })

  it('explains when the login has no employee record', async () => {
    const f = fakes({ status: { linked: false } })
    const { host, unmount } = await renderMyHR(f)
    await waitFor(() => expect(hasText(host, 'No employee record linked')).toBe(true))
    expect(f.hr.employees.get).not.toHaveBeenCalled()
    await unmount()
  })

  it('clocks in at the server’s time and shows the new state', async () => {
    const f = fakes()
    const showToast = vi.fn()
    const { host, unmount } = await renderMyHR({ ...f, showToast })
    await waitFor(() => expect(hasText(host, 'Not clocked in')).toBe(true))
    expect(hasText(host, 'Today’s shift')).toBe(true)
    await click(byRole(host, 'button', 'Clock in'))
    await waitFor(() => expect(f.att.clock).toHaveBeenCalledWith('clock_in', { position: null, method: 'web' }))
    await waitFor(() => expect(hasText(host, 'Clocked in')).toBe(true))
    expect(byRole(host, 'button', 'Clock out')).toBeTruthy()
    expect(showToast.mock.calls[0][0]).toMatch(/^Clock in recorded at 08:02/)
    await unmount()
  })

  it('does not send a clocking without a location when the business requires one', async () => {
    const f = fakes({ status: { ...STATUS, require_location: true } })
    const { host, unmount } = await renderMyHR(f)
    await waitFor(() => expect(hasText(host, 'Not clocked in')).toBe(true))
    await click(byRole(host, 'button', 'Clock in'))
    await waitFor(() => expect(byRole(host, 'alert').textContent).toMatch(/location is needed/))
    expect(f.att.clock).not.toHaveBeenCalled()
    await unmount()
  })

  it('points to the terminal when phone clocking is off', async () => {
    const f = fakes({ status: { ...STATUS, allow_mobile: false } })
    const { host, unmount } = await renderMyHR(f)
    await waitFor(() => expect(hasText(host, 'Use the clocking terminal')).toBe(true))
    expect(queryByRole(host, 'button', 'Clock in')).toBeNull()
    await unmount()
  })

  it('shows My team only to someone with reports', async () => {
    const plain = await renderMyHR(fakes())
    await waitFor(() => expect(allByRole(plain.host, 'tab').length).toBeGreaterThan(0))
    expect(queryByRole(plain.host, 'tab', 'My team')).toBeNull()
    await plain.unmount()

    const manager = await renderMyHR(fakes({ everyone: [ME, { id: 'e2', business_id: 'b1', first_name: 'Chidi', last_name: 'Eze', status: 'active', manager_id: 'e1' }] }))
    await waitFor(() => expect(byRole(manager.host, 'tab', 'My team')).toBeTruthy())
    await manager.unmount()
  })
})

describe('profile changes', () => {
  it('sends only what changed, trimmed, and clears a field with null', () => {
    const current = { personal_phone: '0803', home_address: '1 Marina', emergency_contact_name: 'Bola' }
    const form = { personal_phone: ' 0803 ', home_address: '2 Broad St', emergency_contact_name: '' }
    expect(changedValues(form, current, ['personal_phone', 'home_address', 'emergency_contact_name'])).toEqual({ home_address: '2 Broad St', emergency_contact_name: null })
    expect(changedValues(current, current, Object.keys(current))).toEqual({})
  })
})
