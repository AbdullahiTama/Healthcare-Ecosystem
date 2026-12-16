// @vitest-environment node
// carehub_20270329_hr_attendance on PGlite: setup permissions, clocking from a phone (server time, location verification,
// impossible sequences refused, double taps harmless), the terminal integration boundary, events that can never be changed,
// corrections with a second person's approval, and the day calculation (lateness, early departure, overtime, absence,
// overnight shifts, exceptions that are shown, never filled in) in the business's time zone.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, BIZ, BRANCH, OWNER, MANAGER, HR, PAYROLL, CASHIER, NURSE, STRANGER, STAFF_ID,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

let h
const E = {}
let DAY, NIGHT, SHOP
const ins = (biz, first, title) =>
  `insert into employees (business_id, first_name, last_name, job_title, start_date, status, employee_number)
   values ('${biz}', '${first}', 'Test', '${title}', '2026-01-05', 'active', '${first.toUpperCase()}-1') returning id`
// an event at a Lagos wall-clock time, recorded as the database would have (bypassing the API, which only records "now")
const at = (emp, type, local) =>
  `insert into attendance_events (business_id, employee_id, event_type, occurred_at, method, verification)
   values ((select business_id from employees where id = '${emp}'), '${emp}', '${type}', timestamp '${local}' at time zone 'Africa/Lagos', 'web', 'none')`
const day = async (who, emp, d) => (await h.as(who, `select * from attendance_day_summary('${BIZ}', '${d}', '${d}', '${emp}')`))[0]

beforeAll(async () => {
  h = await startDatabase(['carehub_20270328_hr_employees.sql', 'carehub_20270329_hr_attendance.sql'].map(migration))
  E.bisi = (await h.as(HR, ins(BIZ, 'Bisi', 'Cashier')))[0].id
  E.ngozi = (await h.as(HR, ins(BIZ, 'Ngozi', 'Nurse')))[0].id
  E.musa = (await h.as(HR, ins(BIZ, 'Musa', 'Store Manager')))[0].id
  await h.as(HR, `select hr_link_staff('${E.bisi}', '${STAFF_ID[CASHIER]}'), hr_link_staff('${E.ngozi}', '${STAFF_ID[NURSE]}'),
                         hr_link_staff('${E.musa}', '${STAFF_ID[MANAGER]}')`)
  await h.as(HR, `select hr_change_assignment('${E.bisi}', 'manager_change', current_date, '{"manager_id": "${E.musa}"}', 'Line manager')`)
  DAY = (await h.as(HR, `insert into attendance_shifts (business_id, name, start_time, end_time, unpaid_break_minutes, grace_minutes)
                         values ('${BIZ}', 'Day', '08:00', '17:00', 60, 10) returning id`))[0].id
  NIGHT = (await h.as(HR, `insert into attendance_shifts (business_id, name, start_time, end_time, working_days)
                           values ('${BIZ}', 'Night', '22:00', '06:00', '{1,2,3,4,5,6,7}') returning id`))[0].id
  SHOP = (await h.as(HR, `insert into attendance_locations (business_id, name, latitude, longitude, radius_m)
                          values ('${BIZ}', 'Allen Avenue shop', 6.6018, 3.3515, 150) returning id`))[0].id
  await h.as(HR, `insert into attendance_schedules (employee_id, shift_id, location_id, effective_from) values
                  ('${E.bisi}', '${DAY}', '${SHOP}', '2026-11-02'), ('${E.ngozi}', '${NIGHT}', '${SHOP}', '2026-11-02')`)
})

describe('setup', () => {
  it('attendance managers set up shifts, locations and schedules; a cashier, a preset Manager and payroll cannot', async () => {
    for (const who of [CASHIER, MANAGER, PAYROLL, STRANGER]) {
      expect(await h.fails(who, `insert into attendance_shifts (business_id, name, start_time, end_time) values ('${BIZ}', 'X', '09:00', '10:00')`)).toMatch(/row-level security/)
    }
    expect(await h.fails(CASHIER, `insert into attendance_schedules (employee_id, shift_id, effective_from) values ('${E.bisi}', '${DAY}', '2026-12-01')`)).toMatch(/row-level security/)
  })

  it('a new schedule ends the previous one, keeping its history; one cannot start before an existing one', async () => {
    const { seen } = await h.scenario(HR, [
      `insert into attendance_schedules (employee_id, shift_id, effective_from) values ('${E.bisi}', '${NIGHT}', '2026-12-01')`,
    ], [`select effective_from::text, effective_to::text from attendance_schedules where employee_id = '${E.bisi}' order by effective_from`])
    expect(seen[0]).toEqual([{ effective_from: '2026-11-02', effective_to: '2026-11-30' }, { effective_from: '2026-12-01', effective_to: null }])
    expect(await h.fails(HR, `insert into attendance_schedules (employee_id, shift_id, effective_from) values ('${E.bisi}', '${NIGHT}', '2026-10-01')`)).toMatch(/already starts/)
  })

  it('rule changes are audited, readable by attendance managers and not by payroll', async () => {
    await h.as(HR, `insert into attendance_settings (business_id, default_grace_minutes) values ('${BIZ}', 10)`)
    await h.as(HR, `update attendance_settings set default_grace_minutes = 15 where business_id = '${BIZ}'`)
    const rows = await h.as(HR, `select before, after from hr_audit_events where entity = 'attendance_settings' and action = 'update'`)
    expect(rows[0]).toMatchObject({ before: { default_grace_minutes: 10 }, after: { default_grace_minutes: 15 } })
    expect(await h.as(PAYROLL, `select id from hr_audit_events where scope = 'attendance'`)).toEqual([])
    await h.as(HR, `update attendance_settings set default_grace_minutes = 10 where business_id = '${BIZ}'`)
  })
})

describe('clocking', () => {
  it('records server time and verifies the position against the work location; a double tap returns the same event', async () => {
    const { out } = await h.scenario(CASHIER, [
      `select id, occurred_at, verification, distance_m, method from attendance_clock('clock_in', 'mobile', 6.6019, 3.3516, 20, 'phone-abc', '2020-01-01')`,
      `select id from attendance_clock('clock_in', 'mobile', 6.6019, 3.3516, 20, 'phone-abc')`,
      `select client_time from attendance_events`,
    ])
    const [ev] = out[0]
    expect(ev).toMatchObject({ verification: 'location_verified', method: 'mobile' })
    expect(Math.abs(new Date(ev.occurred_at) - Date.now())).toBeLessThan(60000)
    expect(out[1][0].id).toBe(ev.id)
    expect(out[2][0].client_time).toBeNull() // an implausible device clock is not kept
  })

  it('marks a position outside the radius, and one without a position as unavailable', async () => {
    const far = await h.scenario(CASHIER, `select verification from attendance_clock('clock_in', 'mobile', 6.45, 3.40, 10)`)
    expect(far.out[0][0].verification).toBe('location_outside')
    const none = await h.scenario(CASHIER, `select verification from attendance_clock('clock_in', 'web')`)
    expect(none.out[0][0].verification).toBe('location_unavailable')
  })

  it('refuses impossible sequences instead of recording them', async () => {
    expect((await h.scenario(NURSE, `select attendance_clock('clock_out', 'web')`)).error).toMatch(/not clocked in/)
    expect((await h.scenario(NURSE, `select attendance_clock('break_end', 'web')`)).error).toMatch(/not on a break/)
  })

  it('refuses a second clock-in while a session is open (not a double tap)', async () => {
    await h.db.exec('begin')
    try {
      await h.db.exec(at(E.ngozi, 'clock_in', '2000-01-01').replace("timestamp '2000-01-01' at time zone 'Africa/Lagos'", "now() - interval '10 minutes'"))
      await h.db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000007","email":"${NURSE}","role":"authenticated"}', true)`)
      await expect(h.db.query(`select attendance_clock('clock_in', 'web')`)).rejects.toThrow(/already clocked in/)
    } finally {
      await h.db.exec('rollback')
    }
  })

  it('requires a position when the business says so, and honours turning phone clocking off', async () => {
    await h.as(HR, `update attendance_settings set require_location = true where business_id = '${BIZ}'`)
    expect((await h.scenario(CASHIER, `select attendance_clock('clock_in', 'web')`)).error).toMatch(/location is required/)
    await h.as(HR, `update attendance_settings set require_location = false, allow_mobile = false where business_id = '${BIZ}'`)
    expect((await h.scenario(CASHIER, `select attendance_clock('clock_in', 'mobile', 6.6, 3.35)`)).error).toMatch(/turned off/)
    await h.as(HR, `update attendance_settings set allow_mobile = true where business_id = '${BIZ}'`)
  })

  it('needs a linked, current employee record: no login link, or a suspension, means no clocking', async () => {
    expect((await h.scenario(OWNER, `select attendance_clock('clock_in', 'web')`)).error).toMatch(/not linked/)
    await h.as(HR, `select hr_change_assignment('${E.ngozi}', 'suspension', current_date, '{}', 'Investigation')`)
    expect((await h.scenario(NURSE, `select attendance_clock('clock_in', 'web')`)).error).toMatch(/not available while your status is suspended/)
    await h.as(HR, `select hr_change_assignment('${E.ngozi}', 'reinstatement', current_date, '{}', 'Investigation closed')`)
    expect((await h.scenario(NURSE, `select event_type from attendance_clock('clock_in', 'web')`)).out[0][0].event_type).toBe('clock_in')
  })

  it('events are permanent: nobody updates or deletes them, and the API cannot insert them directly', async () => {
    await h.as(CASHIER, `select attendance_clock('clock_in', 'web')`)
    expect(await h.fails(OWNER, `update attendance_events set occurred_at = now() - interval '1 hour'`)).toMatch(/permission denied|permanent/)
    expect(await h.fails(HR, `delete from attendance_events`)).toMatch(/permission denied|permanent/)
    expect(await h.fails(CASHIER, `insert into attendance_events (business_id, employee_id, event_type, occurred_at, method, verification)
      values ('${BIZ}', '${E.bisi}', 'clock_out', now(), 'web', 'none')`)).toMatch(/permission denied/)
    await expect(h.db.query(`update attendance_events set method = 'web'`)).rejects.toThrow(/permanent/)
    await h.as(CASHIER, `select attendance_clock('clock_out', 'web')`)
  })

  it('the caller\'s state for the clock screen', async () => {
    const [{ s }] = await h.as(CASHIER, `select attendance_my_status() s`)
    expect(s).toMatchObject({ linked: true, state: 'out', timezone: 'Africa/Lagos', employee_id: E.bisi })
    expect((await h.as(OWNER, `select attendance_my_status() s`))[0].s).toEqual({ linked: false })
  })
})

describe('terminal integration boundary', () => {
  it('only the server integration (service role) may report device events; a resend is harmless', async () => {
    const [dev] = await h.as(HR, `insert into attendance_devices (business_id, name, external_ref, location_id) values ('${BIZ}', 'Front door', 'ZK-001', '${SHOP}') returning id`)
    expect(await h.fails(CASHIER, `select attendance_ingest_device_event('${dev.id}', 'BISI-1', 'clock_in', now(), 'evt-1')`)).toMatch(/permission denied/)
    const a = await h.one(`select id, method, verification from attendance_ingest_device_event('${dev.id}', 'bisi-1', 'clock_in', now() - interval '3 hours', 'evt-1')`)
    const b = await h.one(`select id from attendance_ingest_device_event('${dev.id}', 'bisi-1', 'clock_in', now() - interval '3 hours', 'evt-1')`)
    expect(a).toMatchObject({ method: 'terminal', verification: 'device_reported' })
    expect(b.id).toBe(a.id)
    await expect(h.db.query(`select attendance_ingest_device_event('${dev.id}', 'NOBODY', 'clock_in', now(), 'evt-2')`)).rejects.toThrow(/No current employee/)
    await expect(h.db.query(`select attendance_ingest_device_event('${dev.id}', 'BISI-1', 'clock_in', now() + interval '1 day', 'evt-3')`)).rejects.toThrow(/not plausible/)
  })
})

describe('the day calculation (week of Monday 2 November 2026, Lagos time)', () => {
  beforeAll(async () => {
    // the terminal test left a clock-in 3 hours ago: that is today, outside this week
    await h.db.exec([
      at(E.bisi, 'clock_in', '2026-11-02 08:25'), at(E.bisi, 'break_start', '2026-11-02 12:00'), at(E.bisi, 'break_end', '2026-11-02 12:45'), at(E.bisi, 'clock_out', '2026-11-02 17:30'),
      at(E.bisi, 'clock_in', '2026-11-03 07:58'), at(E.bisi, 'clock_out', '2026-11-03 15:00'),
      at(E.bisi, 'clock_in', '2026-11-04 08:00'), // no clock-out
      at(E.bisi, 'clock_in', '2026-11-05 08:00'), at(E.bisi, 'clock_out', '2026-11-05 17:00'),
      // Friday: nothing
      at(E.ngozi, 'clock_in', '2026-11-02 22:05'), at(E.ngozi, 'clock_out', '2026-11-03 06:10'),
      at(E.ngozi, 'clock_in', '2026-11-03 22:00'), at(E.ngozi, 'clock_in', '2026-11-03 22:01'), at(E.ngozi, 'clock_out', '2026-11-04 06:00'),
    ].join(';'))
  })

  it('late arrival beyond grace, breaks, overtime over the scheduled hours', async () => {
    const mon = await day(HR, E.bisi, '2026-11-02')
    expect(mon).toMatchObject({ shift_name: 'Day', worked_minutes: 500, break_minutes: 45, late_minutes: 25, early_departure_minutes: 0,
      overtime_minutes: 20, status: 'present', exceptions: [] })
    expect(new Date(mon.scheduled_start).toISOString()).toBe('2026-11-02T07:00:00.000Z')
  })

  it('early departure', async () => {
    expect(await day(HR, E.bisi, '2026-11-03')).toMatchObject({ worked_minutes: 422, late_minutes: 0, early_departure_minutes: 120, overtime_minutes: 0, status: 'present' })
  })

  it('a missing clock-out is an exception with no hours, never a guessed end', async () => {
    expect(await day(HR, E.bisi, '2026-11-04')).toMatchObject({ worked_minutes: 0, last_out: null, status: 'incomplete', exceptions: ['missing_clock_out'] })
  })

  it('a scheduled day with nothing is an absence; an unscheduled day is off', async () => {
    expect(await day(HR, E.bisi, '2026-11-06')).toMatchObject({ status: 'absent', worked_minutes: 0 })
    expect(await day(HR, E.bisi, '2026-11-07')).toMatchObject({ status: 'off', shift_name: null })
  })

  it('an overnight shift belongs to the date it starts; a duplicate tap is flagged', async () => {
    expect(await day(HR, E.ngozi, '2026-11-02')).toMatchObject({ shift_name: 'Night', worked_minutes: 485, late_minutes: 0, overtime_minutes: 5, status: 'present' })
    const tue = await day(HR, E.ngozi, '2026-11-03')
    expect(tue).toMatchObject({ worked_minutes: 480, exceptions: ['duplicate_event'] })
  })

  it('a rostered day off overrides the schedule, and the employee is told', async () => {
    const { seen } = await h.scenario(HR, [`insert into attendance_roster (employee_id, work_date, shift_id, note) values ('${E.bisi}', '2026-11-06', null, 'Swapped')`],
      [`select status from attendance_day_summary('${BIZ}', '2026-11-06', '2026-11-06', '${E.bisi}')`,
       `select kind, staff_id from staff_notifications where kind = 'hr_shift_change'`])
    expect(seen[0][0].status).toBe('off')
    expect(seen[1][0]).toEqual({ kind: 'hr_shift_change', staff_id: STAFF_ID[CASHIER] })
  })

  it('who may see it: managers of attendance all; the employee and their line manager theirs; nobody else', async () => {
    expect((await h.as(CASHIER, `select count(*)::int n from attendance_day_summary('${BIZ}', '2026-11-02', '2026-11-06', '${E.bisi}')`))[0].n).toBe(5)
    expect((await h.as(MANAGER, `select count(*)::int n from attendance_day_summary('${BIZ}', '2026-11-02', '2026-11-06', '${E.bisi}')`))[0].n).toBe(5)
    expect(await h.fails(NURSE, `select * from attendance_day_summary('${BIZ}', '2026-11-02', '2026-11-06', '${E.bisi}')`)).toMatch(/not allowed/)
    expect(await h.fails(CASHIER, `select * from attendance_day_summary('${BIZ}', '2026-11-02', '2026-11-06')`)).toMatch(/not allowed/)
    expect(await h.fails(PAYROLL, `select * from attendance_day_summary('${BIZ}', '2026-11-02', '2026-11-06')`)).toMatch(/not allowed/)
    expect((await h.as(NURSE, `select count(*)::int n from attendance_events where employee_id = '${E.bisi}'`))[0].n).toBe(0)
    expect((await h.as(MANAGER, `select count(*)::int n from attendance_events where employee_id = '${E.bisi}'`))[0].n).toBeGreaterThan(0)
    expect((await h.as(STRANGER, `select count(*)::int n from attendance_events`))[0].n).toBe(0)
    expect(await h.fails(HR, `select * from attendance_day_summary('${BIZ}', '2026-01-01', '2026-12-31')`)).toMatch(/93 days/)
  })
})

describe('corrections', () => {
  it('the employee asks; an approver decides; the original stays and the day is recalculated', async () => {
    const [c] = await h.as(CASHIER, `select id, status, original from attendance_request_correction('${E.bisi}', '2026-11-04', 'add', null, 'clock_out',
      timestamp '2026-11-04 17:00' at time zone 'Africa/Lagos', 'Forgot to clock out')`)
    expect(c.status).toBe('pending')
    const asked = await h.as(HR, `select kind from staff_notifications where kind = 'hr_attendance_correction' and staff_id = '${STAFF_ID[HR]}'`)
    expect(asked.length).toBe(1)
    expect(await h.fails(CASHIER, `select attendance_decide_correction('${c.id}', true)`)).toMatch(/not allowed/)
    expect(await h.fails(MANAGER, `select attendance_decide_correction('${c.id}', true)`)).toMatch(/not allowed/)
    await h.as(HR, `select attendance_decide_correction('${c.id}', true, 'Confirmed with the till log')`)
    expect(await day(HR, E.bisi, '2026-11-04')).toMatchObject({ worked_minutes: 540, status: 'present', exceptions: [] })
    expect(await h.fails(HR, `select attendance_decide_correction('${c.id}', false, 'Changed my mind')`)).toMatch(/already decided/)
  })

  it('a changed time supersedes the original event, which is kept as it was', async () => {
    const [ev] = await h.as(HR, `select id from attendance_events where employee_id = '${E.bisi}' and occurred_at = timestamp '2026-11-02 08:25' at time zone 'Africa/Lagos'`)
    const [c] = await h.as(CASHIER, `select id, original ->> 'event_type' as t from attendance_request_correction('${E.bisi}', '2026-11-02', 'change', '${ev.id}', null,
      timestamp '2026-11-02 08:05' at time zone 'Africa/Lagos', 'Clocked late because the phone was off')`)
    expect(c.t).toBe('clock_in')
    await h.as(OWNER, `select attendance_decide_correction('${c.id}', true)`)
    expect((await day(HR, E.bisi, '2026-11-02')).late_minutes).toBe(0)
    expect((await h.one(`select count(*)::int n from attendance_events where id = '${ev.id}'`)).n).toBe(1)
    expect((await h.one(`select correction_id from attendance_event_supersessions where event_id = '${ev.id}'`)).correction_id).toBe(c.id)
    expect(await h.fails(CASHIER, `select attendance_request_correction('${E.bisi}', '2026-11-02', 'remove', '${ev.id}', null, null, 'Again')`)).toMatch(/already corrected/)
  })

  it('nobody approves their own request; a rejection needs a reason; corrections cannot be in the future', async () => {
    const [c] = await h.as(HR, `select id from attendance_request_correction('${E.bisi}', '2026-11-06', 'add', null, 'clock_in', timestamp '2026-11-06 08:00' at time zone 'Africa/Lagos', 'Was at work')`)
    expect(await h.fails(HR, `select attendance_decide_correction('${c.id}', true)`)).toMatch(/Someone else/)
    expect(await h.fails(OWNER, `select attendance_decide_correction('${c.id}', false)`)).toMatch(/Say why/)
    await h.as(OWNER, `select attendance_decide_correction('${c.id}', false, 'No record of this')`)
    expect(await h.fails(CASHIER, `select attendance_request_correction('${E.bisi}', current_date, 'add', null, 'clock_in', now() + interval '1 hour', 'Later')`)).toMatch(/future/)
    expect(await h.fails(NURSE, `select attendance_request_correction('${E.bisi}', '2026-11-02', 'add', null, 'clock_in', now() - interval '1 day', 'Not mine')`)).toMatch(/not allowed/)
  })

  it('corrections cannot be edited through the API', async () => {
    expect(await h.fails(OWNER, `update attendance_corrections set status = 'approved'`)).toMatch(/permission denied/)
  })
})

void BRANCH
