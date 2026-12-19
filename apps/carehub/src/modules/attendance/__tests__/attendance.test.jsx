// Attendance (Stage 5, CareHub side): the screen rules, the repository's calls, and the Attendance page with fake
// repositories. The clocking rules, the day calculation (late, early, overtime, absence, overnight shifts) and the
// correction workflow are tested against PostgreSQL in apps/carefind/src/test/carehub-platform/hrAttendance.db.test.js.
import { describe, it, expect, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { mount, byRole, queryByRole, allByRole, byLabel, hasText, click, type, waitFor } from '../../../test/dom'
import {
  zonedInstant, correctionProblems, describeCorrection, filterDays, needsAttention, summariseDays, shiftProblems, locationProblems,
  isOvernight, shiftHours, currentPosition,
} from '../services/attendanceService'
import { createAttendanceRepository } from '../repositories/attendanceRepository'
import { addDays, formatTime, todayIn } from '../../hr/services/hrService'
import Attendance from '../Attendance'
import { theme } from '../../../styles/theme'

describe('workplace time', () => {
  it('turns a wall-clock time at the workplace into the instant stored', () => {
    expect(zonedInstant('2026-12-15', '08:05', 'Africa/Lagos')).toBe('2026-12-15T07:05:00.000Z')
    expect(zonedInstant('2026-12-16', '00:30', 'Africa/Lagos')).toBe('2026-12-15T23:30:00.000Z')
    // a zone with daylight saving: London is UTC+1 in July and UTC+0 in January
    expect(zonedInstant('2026-07-01', '09:00', 'Europe/London')).toBe('2026-07-01T08:00:00.000Z')
    expect(zonedInstant('2026-01-01', '09:00', 'Europe/London')).toBe('2026-01-01T09:00:00.000Z')
    expect(zonedInstant('2026-12-15', '8am', 'Africa/Lagos')).toBeNull()
  })
})

describe('corrections', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  const base = { employee_id: 'e1', work_date: '2026-12-15', kind: 'add', event_type: 'clock_out', event_date: '2026-12-15', time: '17:00', reason: 'Forgot to clock out' }
  it('accepts a complete request', () => {
    expect(correctionProblems({ ...base, instant: '2026-12-15T16:00:00.000Z' }, now)).toEqual({})
  })
  it('refuses a time in the future, a missing entry or no reason', () => {
    expect(correctionProblems({ ...base, instant: '2026-12-17T08:00:00.000Z' }, now).time).toMatch(/future/)
    expect(correctionProblems({ ...base, kind: 'remove', event_date: '', time: '' }, now)).toEqual({ target_event_id: 'Choose the entry' })
    expect(correctionProblems({ ...base, reason: ' ' }, now).reason).toBeTruthy()
    expect(correctionProblems({ ...base, kind: 'add', event_type: '' }, now).event_type).toBeTruthy()
  })
  it('describes each kind of correction in words', () => {
    const t = (iso) => formatTime(iso, 'Africa/Lagos')
    expect(describeCorrection({ kind: 'add', proposed_event_type: 'clock_out', proposed_time: '2026-12-15T16:00:00Z' }, 'Africa/Lagos', formatTime)).toBe(`Add clock out at ${t('2026-12-15T16:00:00Z')}`)
    expect(describeCorrection({ kind: 'remove', original: { event_type: 'clock_in', occurred_at: '2026-12-15T07:00:00Z' } }, 'Africa/Lagos', formatTime)).toBe('Remove clock in at 08:00')
    expect(describeCorrection({ kind: 'change', original: { event_type: 'clock_in', occurred_at: '2026-12-15T07:00:00Z' }, proposed_time: '2026-12-15T06:55:00Z' }, 'Africa/Lagos', formatTime))
      .toBe('Move clock in from 08:00 to 07:55')
  })
})

describe('timesheets', () => {
  const rows = [
    { employee_id: 'e1', department_id: 'd1', status: 'present', worked_minutes: 480, overtime_minutes: 30, late_minutes: 0, exceptions: [] },
    { employee_id: 'e2', department_id: 'd2', status: 'incomplete', worked_minutes: 0, late_minutes: 12, exceptions: ['missing_clock_out'] },
    { employee_id: 'e3', department_id: 'd1', status: 'absent', exceptions: [] },
    { employee_id: 'e4', department_id: 'd1', status: 'on_leave', exceptions: [] },
  ]
  it('finds the days that need attention without changing them', () => {
    expect(rows.filter(needsAttention).map((r) => r.employee_id)).toEqual(['e2', 'e3'])
    expect(filterDays(rows, { exceptionsOnly: true, department: 'd1' }).map((r) => r.employee_id)).toEqual(['e3'])
    expect(filterDays(rows, { status: 'on_leave' }).map((r) => r.employee_id)).toEqual(['e4'])
  })
  it('totals a period', () => {
    expect(summariseDays(rows)).toMatchObject({ days: 4, present: 1, absent: 1, incomplete: 1, on_leave: 1, late: 1, worked: 480, overtime: 30, exceptions: 1 })
  })
})

describe('setup checks', () => {
  const shift = { name: 'Night', start_time: '22:00', end_time: '06:00', unpaid_break_minutes: 30, grace_minutes: '', working_days: [1, 2, 3] }
  it('allows overnight shifts and shows them as such', () => {
    expect(shiftProblems(shift)).toEqual({})
    expect(isOvernight(shift)).toBe(true)
    expect(shiftHours(shift)).toBe('22:00–06:00 (next day)')
  })
  it('refuses a shift with no length, no working days or an impossible break', () => {
    expect(shiftProblems({ ...shift, end_time: '22:00' }).end_time).toBeTruthy()
    expect(shiftProblems({ ...shift, working_days: [] }).working_days).toBeTruthy()
    expect(shiftProblems({ ...shift, unpaid_break_minutes: 300 }).unpaid_break_minutes).toBeTruthy()
  })
  it('needs both coordinates or neither, and a sensible radius', () => {
    expect(locationProblems({ name: 'Ikeja', latitude: '6.6', longitude: '', radius_m: 150 }).longitude).toBeTruthy()
    expect(locationProblems({ name: 'Ikeja', latitude: '', longitude: '', radius_m: 150 })).toEqual({})
    expect(locationProblems({ name: 'Ikeja', latitude: '95', longitude: '3', radius_m: 10 })).toMatchObject({ latitude: expect.any(String), radius_m: expect.any(String) })
  })
})

describe('position', () => {
  it('returns the position, or nothing when it is refused or unavailable', async () => {
    const ok = { getCurrentPosition: (yes) => yes({ coords: { latitude: 6.6, longitude: 3.3, accuracy: 12 } }) }
    const no = { getCurrentPosition: (_yes, fail) => fail(new Error('denied')) }
    expect(await currentPosition(ok)).toEqual({ latitude: 6.6, longitude: 3.3, accuracy: 12 })
    expect(await currentPosition(no)).toBeNull()
    expect(await currentPosition(null)).toBeNull()
  })
})

describe('repository', () => {
  it('never sends the time of a clocking: the server records it', async () => {
    const request = vi.fn().mockResolvedValue([{ id: 'ev1' }])
    const repo = createAttendanceRepository({ request })
    await repo.clock('clock_in', { position: { latitude: 6.6, longitude: 3.3, accuracy: 12.4 }, method: 'mobile' })
    const [path, init] = request.mock.calls[0]
    const body = JSON.parse(init.body)
    expect(path).toBe('rpc/attendance_clock')
    expect(body).toMatchObject({ p_event_type: 'clock_in', p_method: 'mobile', p_latitude: 6.6, p_longitude: 3.3, p_accuracy_m: 12 })
    expect(Object.keys(body)).not.toContain('p_occurred_at')
    expect(body.p_client_time).toEqual(expect.any(String))
  })
  it('requests corrections through the workflow, never by writing events', async () => {
    const request = vi.fn().mockResolvedValue([{ id: 'c1' }])
    const repo = createAttendanceRepository({ request })
    await repo.requestCorrection({ employee_id: 'e1', work_date: '2026-12-15', kind: 'add', event_type: 'clock_out', time: '2026-12-15T16:00:00.000Z', reason: 'Forgot' })
    expect(request.mock.calls[0][0]).toBe('rpc/attendance_request_correction')
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_employee: 'e1', p_work_date: '2026-12-15', p_kind: 'add', p_target_event: null, p_event_type: 'clock_out', p_time: '2026-12-15T16:00:00.000Z', p_reason: 'Forgot' })
    await repo.days('b1', '2026-12-01', '2026-12-31', null)
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ p_business: 'b1', p_from: '2026-12-01', p_to: '2026-12-31', p_employee: null })
    expect(request.mock.calls.some(([p, init]) => p.startsWith('attendance_events') && init?.method === 'POST')).toBe(false)
  })
})

// ── The Attendance page ─────────────────────────────────────────────────────────────────────────────────────────
const BRAND = { id: 'b1', name: 'Kemi Pharmacy', timezone: 'Africa/Lagos' }
const TODAY = todayIn('Africa/Lagos')
const DAY = { employee_id: 'e1', employee_name: 'Ada Obi', department_id: null, work_date: TODAY, shift_name: 'Day', status: 'incomplete', first_in: `${TODAY}T07:10:00Z`,
  last_out: null, worked_minutes: 0, break_minutes: 0, late_minutes: 10, early_departure_minutes: 0, overtime_minutes: 0, exceptions: ['missing_clock_out'] }
const CORRECTION = { id: 'c1', employee_id: 'e1', work_date: TODAY, kind: 'add', proposed_event_type: 'clock_out', proposed_time: `${TODAY}T16:00:00Z`, reason: 'Forgot to clock out', status: 'pending', requested_at: `${TODAY}T17:00:00Z` }

function fakeAtt(over = {}) {
  return {
    days: vi.fn().mockResolvedValue([DAY]),
    corrections: vi.fn().mockResolvedValue([CORRECTION]),
    decideCorrection: vi.fn().mockResolvedValue({ ...CORRECTION, status: 'rejected' }),
    events: vi.fn().mockResolvedValue([]), supersessions: vi.fn().mockResolvedValue([]), myCorrections: vi.fn().mockResolvedValue([]),
    settings: vi.fn().mockResolvedValue(null), locations: vi.fn().mockResolvedValue([]), shifts: vi.fn().mockResolvedValue([]),
    schedules: vi.fn().mockResolvedValue([]), roster: vi.fn().mockResolvedValue([]), devices: vi.fn().mockResolvedValue([]),
    ...over,
  }
}
const fakeHr = () => ({
  employees: { list: vi.fn().mockResolvedValue([{ id: 'e1', first_name: 'Ada', last_name: 'Obi', status: 'active' }]) },
  structure: { departments: vi.fn().mockResolvedValue([]), teams: vi.fn().mockResolvedValue([]) },
  reports: { attendance: vi.fn().mockResolvedValue([]), audit: vi.fn().mockResolvedValue([]) },
})
const renderPage = (props, path = '/dashboard/attendance') => mount(
  <MemoryRouter initialEntries={[path]}><Attendance brand={BRAND} role='Staff' perms={{}} showToast={vi.fn()} hr={fakeHr()} staffRepo={{ getAll: vi.fn().mockResolvedValue([]) }} {...props} /></MemoryRouter>,
)

describe('Attendance page', () => {
  it('turns away a role without attendance permission and loads nothing', async () => {
    const repo = fakeAtt()
    const { host, unmount } = await renderPage({ repo, perms: { canApproveLeave: true } })
    expect(hasText(host, 'No attendance access')).toBe(true)
    expect(repo.days).not.toHaveBeenCalled()
    expect(repo.corrections).not.toHaveBeenCalled()
    await unmount()
  })

  it('shows today with what needs attention', async () => {
    const repo = fakeAtt()
    const { host, unmount } = await renderPage({ repo, perms: { canManageAttendance: true } })
    await waitFor(() => expect(hasText(host, 'Ada Obi')).toBe(true))
    expect(repo.days).toHaveBeenCalledWith('b1', TODAY, TODAY, null)
    expect(hasText(host, 'No clock-out')).toBe(true)
    expect(allByRole(host, 'tab').map((t) => t.textContent)).toEqual(['Today', 'Timesheets', 'Needs attention', 'Corrections', 'Reports', 'Setup'])
    await unmount()
  })

  it('pads its cards like every other module, so nothing touches the card edge', async () => {
    const { host, unmount } = await renderPage({ repo: fakeAtt(), perms: { canManageAttendance: true } })
    const heading = await waitFor(() => byRole(host, 'heading', /^Today,/))
    expect(heading.closest('[style*="border-radius"]').style.padding).toBe(`${theme.layout.panelPadding.default}px`)
    await unmount()
  })

  it('gives an approver the corrections queue, with a count, but not setup', async () => {
    const { host, unmount } = await renderPage({ repo: fakeAtt(), perms: { canApproveAttendance: true } })
    await waitFor(() => expect(byRole(host, 'tab', /Corrections/).textContent).toMatch(/1/))
    expect(queryByRole(host, 'tab', 'Setup')).toBeNull()
    await unmount()
  })

  it('needs a reason to decline a correction, then sends the decision', async () => {
    const repo = fakeAtt()
    const showToast = vi.fn()
    const { host, unmount } = await renderPage({ repo, showToast, perms: { canApproveAttendance: true } }, '/dashboard/attendance?tab=corrections')
    await waitFor(() => expect(hasText(host, 'Forgot to clock out')).toBe(true))
    await click(byRole(host, 'button', 'Review'))
    await click(byRole(document.body, 'button', 'Decline'))
    expect(byRole(document.body, 'alert').textContent).toMatch(/Say why/)
    expect(repo.decideCorrection).not.toHaveBeenCalled()
    await type(byLabel(document.body, 'Note'), 'You were on leave')
    await click(byRole(document.body, 'button', 'Decline'))
    await waitFor(() => expect(repo.decideCorrection).toHaveBeenCalledWith('c1', false, 'You were on leave'))
    expect(showToast).toHaveBeenCalledWith('Correction declined.')
    await unmount()
  })

  it('lets an attendance manager request a correction from a day, without editing the record', async () => {
    const repo = fakeAtt({ requestCorrection: vi.fn().mockResolvedValue({ id: 'c2' }) })
    const { host, unmount } = await renderPage({ repo, perms: { canManageAttendance: true } })
    await waitFor(() => expect(hasText(host, 'Ada Obi')).toBe(true))
    await click(byRole(host, 'button', 'Correct'))
    await type(byLabel(document.body, 'Entry to add'), 'clock_out')
    // A time that is in the past whenever the test runs (a night shift's clock-out entered on the previous day's date
    // would be the same shape): the form refuses a future time, as the database does.
    const YESTERDAY = addDays(TODAY, -1)
    await type(byLabel(document.body, 'Date'), YESTERDAY)
    await type(byLabel(document.body, 'Time'), '18:00')
    await type(byLabel(document.body, 'Reason'), 'Left without clocking out')
    await click(byRole(document.body, 'button', 'Send for approval'))
    await waitFor(() => expect(repo.requestCorrection).toHaveBeenCalled())
    const sent = repo.requestCorrection.mock.calls[0][0]
    expect(sent).toMatchObject({ employee_id: 'e1', work_date: TODAY, kind: 'add', event_type: 'clock_out', reason: 'Left without clocking out' })
    expect(sent.time).toBe(zonedInstant(YESTERDAY, '18:00', 'Africa/Lagos'))
    await unmount()
  })
})
