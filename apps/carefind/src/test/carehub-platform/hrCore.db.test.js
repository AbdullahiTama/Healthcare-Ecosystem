// @vitest-environment node
// carehub_20270330_hr_core on PGlite: leave (days worked out by the server from the schedule and the business's own
// holidays, overlaps refused, balances that cannot be overdrawn even by approving late, no self-approval, line managers
// approve their own team), protected sickness absence, recruitment kept to recruiters, hiring into onboarding, onboarding
// checklists, and leaving / rehiring without losing anything.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, BIZ, OWNER, MANAGER, PUBLISHER, HR, PAYROLL, CASHIER, NURSE, STRANGER, STAFF_ID, json,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

let h
const E = {}
const T = {}
const ins = (first, title, extra = '') =>
  `insert into employees (business_id, first_name, last_name, job_title, start_date, status${extra ? ', employee_number' : ''})
   values ('${BIZ}', '${first}', 'Test', '${title}', '2026-01-05', 'active'${extra ? `, '${extra}'` : ''}) returning id`
const request = (emp, type, from, to, reason = null) =>
  `select * from hr_request_leave('${emp}', '${type}', '${from}', '${to}', ${reason ? `'${reason}'` : 'null'})`
const notes = (staff, kind, about = '') =>
  `select title, body from staff_notifications where staff_id = '${staff}' and kind = '${kind}' and body like '%${about}%' order by created_at`

beforeAll(async () => {
  h = await startDatabase(['carehub_20270328_hr_employees.sql', 'carehub_20270329_hr_attendance.sql', 'carehub_20270330_hr_core.sql'].map(migration))
  // "Store Lead" also recruits and approves ordinary leave: no HR administration, no employee management
  await h.all(`update roles set permissions = permissions || '{"canManageRecruitment": true, "canApproveLeave": true}' where name = 'Store Lead'`)
  E.bisi = (await h.as(HR, ins('Bisi', 'Cashier')))[0].id
  E.ngozi = (await h.as(HR, ins('Ngozi', 'Nurse')))[0].id
  E.musa = (await h.as(HR, ins('Musa', 'Store Manager')))[0].id
  E.temi = (await h.as(HR, ins('Temi', 'Pharmacy Technician')))[0].id // no login
  await h.as(HR, `select hr_link_staff('${E.bisi}', '${STAFF_ID[CASHIER]}'), hr_link_staff('${E.ngozi}', '${STAFF_ID[NURSE]}'),
                         hr_link_staff('${E.musa}', '${STAFF_ID[MANAGER]}')`)
  await h.as(HR, `select hr_change_assignment('${E.bisi}', 'manager_change', current_date, '{"manager_id": "${E.musa}"}', 'Line manager')`)
  T.annual = (await h.as(HR, `insert into hr_leave_types (business_id, name) values ('${BIZ}', 'Annual leave') returning id`))[0].id
  T.sick = (await h.as(HR, `insert into hr_leave_types (business_id, name, is_sickness, requires_document, counts_against_balance)
                            values ('${BIZ}', 'Sick leave', true, true, false) returning id`))[0].id
  T.unpaid = (await h.as(HR, `insert into hr_leave_types (business_id, name, paid, counts_against_balance, unit)
                              values ('${BIZ}', 'Unpaid leave', false, false, 'calendar_days') returning id`))[0].id
  await h.as(HR, `insert into hr_holidays (business_id, holiday_date, name) values ('${BIZ}', '2026-12-25', 'Christmas Day'),
                  ('${BIZ}', '2026-12-28', 'Company closure')`)
  await h.as(HR, `insert into hr_leave_entitlements (employee_id, leave_type_id, year, days) values
                  ('${E.bisi}', '${T.annual}', 2026, 10), ('${E.ngozi}', '${T.annual}', 2026, 15), ('${E.temi}', '${T.annual}', 2026, 15)`)
  // Ngozi works Monday to Wednesday only
  const shift = (await h.as(HR, `insert into attendance_shifts (business_id, name, start_time, end_time, working_days)
                                 values ('${BIZ}', 'Early week', '08:00', '16:00', '{1,2,3}') returning id`))[0].id
  await h.as(HR, `insert into attendance_schedules (employee_id, shift_id, effective_from) values ('${E.ngozi}', '${shift}', '2026-11-02'),
                  ('${E.temi}', '${shift}', '2026-11-02')`)
})

describe('leave settings', () => {
  it('are kept by HR administration; the business can read them; other businesses cannot', async () => {
    expect(await h.fails(MANAGER, `insert into hr_leave_types (business_id, name) values ('${BIZ}', 'Study leave')`)).toMatch(/row-level security/)
    expect(await h.fails(PUBLISHER, `insert into hr_holidays (business_id, holiday_date, name) values ('${BIZ}', '2026-10-01', 'Holiday')`)).toMatch(/row-level security/)
    expect((await h.as(CASHIER, `select name from hr_leave_types order by name`)).map((r) => r.name)).toEqual(['Annual leave', 'Sick leave', 'Unpaid leave'])
    expect(await h.as(STRANGER, `select * from hr_leave_types`)).toEqual([])
    // nothing is assumed: no leave type or public holiday is created for the business
    expect(Number((await h.one(`select count(*) as n from hr_holidays`)).n)).toBe(2)
  })

  it('entitlements are set by HR administration and read by the employee, approvers and the line manager only', async () => {
    expect(await h.fails(MANAGER, `insert into hr_leave_entitlements (employee_id, leave_type_id, year, days) values ('${E.musa}', '${T.annual}', 2026, 40)`))
      .toMatch(/row-level security/)
    expect(await h.as(CASHIER, `select days from hr_leave_entitlements`)).toEqual([{ days: '10.00' }])
    expect((await h.as(MANAGER, `select employee_id from hr_leave_entitlements`)).map((r) => r.employee_id)).toEqual([E.bisi])
    expect(await h.as(NURSE, `select days from hr_leave_entitlements where employee_id = '${E.bisi}'`)).toEqual([])
  })

  it('a sickness type cannot be un-flagged once leave has been taken under it', async () => {
    const r = await h.scenario(HR, [`select hr_request_leave('${E.temi}', '${T.sick}', '2026-03-02', '2026-03-02', 'Fever')`,
      `update hr_leave_types set is_sickness = false where id = '${T.sick}'`])
    expect(r.error).toMatch(/create a new type/)
  })
})

describe('requesting leave', () => {
  it('counts working days from the schedule, or Monday to Friday, less the business holidays', async () => {
    // Bisi has no schedule: 21-29 Dec is 7 weekdays, two of them holidays
    const a = await h.scenario(CASHIER, request(E.bisi, T.annual, '2026-12-21', '2026-12-29'))
    expect(a.out[0][0]).toMatchObject({ days: '5.00', status: 'pending', employee_id: E.bisi })
    // Ngozi works Mon-Wed: 2-8 Nov holds three of her working days
    const b = await h.scenario(NURSE, request(E.ngozi, T.annual, '2026-11-02', '2026-11-08'))
    expect(b.out[0][0].days).toBe('3.00')
    // calendar days for a calendar-day type
    const c = await h.scenario(CASHIER, request(E.bisi, T.unpaid, '2026-12-21', '2026-12-29'))
    expect(c.out[0][0].days).toBe('9.00')
    expect((await h.scenario(NURSE, request(E.ngozi, T.annual, '2026-11-05', '2026-11-08'))).error).toMatch(/no working days/)
  })

  it('refuses overlaps, leave across two years and an employee requesting for someone else', async () => {
    const r = await h.scenario(CASHIER, [request(E.bisi, T.annual, '2026-06-01', '2026-06-03'), request(E.bisi, T.unpaid, '2026-06-03', '2026-06-04')])
    expect(r.error).toMatch(/overlaps/)
    expect((await h.scenario(CASHIER, request(E.bisi, T.annual, '2026-12-30', '2027-01-04'))).error).toMatch(/two requests/)
    expect((await h.scenario(CASHIER, request(E.ngozi, T.annual, '2026-06-01', '2026-06-01'))).error).toMatch(/not allowed/)
    expect((await h.scenario(STRANGER, request(E.bisi, T.annual, '2026-06-01', '2026-06-01'))).error).toMatch(/not allowed/)
    expect((await h.scenario(CASHIER, request(E.bisi, T.annual, '2025-12-01', '2025-12-01'))).error).toMatch(/before the employee did/)
  })

  it('never lets the balance be overdrawn: pending requests hold their days', async () => {
    // 10 days: 8 pending leaves 2
    const r = await h.scenario(CASHIER, [request(E.bisi, T.annual, '2026-07-06', '2026-07-15'), request(E.bisi, T.annual, '2026-08-03', '2026-08-05')])
    expect(r.error).toMatch(/Not enough Annual leave left: 3(\.00)? day\(s\) requested, 2(\.00)? available/)
    const ok = await h.scenario(CASHIER, [request(E.bisi, T.annual, '2026-07-06', '2026-07-15'), request(E.bisi, T.annual, '2026-08-03', '2026-08-04'),
      `select hr_leave_balances('${E.bisi}', 2026) as b`])
    expect(ok.out[2][0].b.find((x) => x.name === 'Annual leave')).toMatchObject({ entitlement: 10, used: 0, pending: 10, remaining: 10 })
  })

  it('cannot be written or changed directly, even by HR', async () => {
    expect(await h.fails(HR, `insert into hr_leave_requests (business_id, employee_id, leave_type_id, start_date, end_date, days, requested_by)
      values ('${BIZ}', '${E.bisi}', '${T.annual}', '2026-05-04', '2026-05-04', 1, gen_random_uuid())`)).toMatch(/permission denied|through its actions/)
    const r = await h.scenario(CASHIER, request(E.bisi, T.annual, '2026-05-04', '2026-05-04'))
    expect(r.error).toBeUndefined()
    const id = (await h.as(CASHIER, request(E.bisi, T.annual, '2026-05-04', '2026-05-04')))[0].id
    expect(await h.fails(HR, `update hr_leave_requests set days = 0.5 where id = '${id}'`)).toMatch(/permission denied|through its actions/)
    await h.as(CASHIER, `select hr_cancel_leave('${id}')`)
  })

  it('tells the line manager and leave approvers, not the whole business', async () => {
    const r = await h.scenario(CASHIER, request(E.bisi, T.annual, '2026-09-07', '2026-09-08'),
      [MANAGER, PUBLISHER, HR, NURSE, PAYROLL].map((who) => notes(STAFF_ID[who], 'hr_leave_request', '07 Sep')))
    expect(r.seen[0][0].title).toBe('Leave request from your team')
    expect(r.seen[1]).toHaveLength(1)
    expect(r.seen[2]).toHaveLength(1)
    expect(r.seen[3]).toEqual([])
    expect(r.seen[4]).toEqual([])
  })
})

describe('deciding leave', () => {
  it('the line manager approves their team; nobody approves their own; a decline needs a reason', async () => {
    const id = (await h.as(CASHIER, request(E.bisi, T.annual, '2026-10-05', '2026-10-06')))[0].id
    expect(await h.fails(CASHIER, `select hr_decide_leave('${id}', true)`)).toMatch(/not allowed/)
    expect(await h.fails(NURSE, `select hr_decide_leave('${id}', true)`)).toMatch(/not allowed/)
    expect(await h.fails(PAYROLL, `select hr_decide_leave('${id}', true)`)).toMatch(/not allowed/)
    expect(await h.fails(MANAGER, `select hr_decide_leave('${id}', false)`)).toMatch(/reason for declining/)
    const r = await h.scenario(MANAGER, `select status, decided_by from hr_decide_leave('${id}', true)`, [notes(STAFF_ID[CASHIER], 'hr_leave_decision', '05 Oct')])
    expect(r.out[0][0].status).toBe('approved')
    expect(r.seen[0][0].title).toBe('Leave approved')
    // a line manager has no authority over someone else's team
    const own = (await h.as(NURSE, request(E.ngozi, T.annual, '2026-10-05', '2026-10-06')))[0].id
    expect(await h.fails(MANAGER, `select hr_decide_leave('${own}', true)`)).toMatch(/not allowed/)
    await h.as(PUBLISHER, `select hr_decide_leave('${own}', false, 'Stocktake week')`)
    expect(await h.fails(HR, `select hr_decide_leave('${own}', true)`)).toMatch(/already decided/)
    expect((await h.one(`select status from hr_leave_requests where id = '${id}'`)).status).toBe('pending')
    await h.as(CASHIER, `select hr_cancel_leave('${id}')`)
  })

  it('checks the balance again when approving, so a lowered entitlement cannot be overdrawn', async () => {
    const id = (await h.as(NURSE, request(E.ngozi, T.annual, '2026-11-09', '2026-11-18')))[0].id // Mon-Wed twice: 6 days
    const r = await h.scenario(HR, [`update hr_leave_entitlements set days = 5 where employee_id = '${E.ngozi}' and leave_type_id = '${T.annual}'`,
      `select hr_decide_leave('${id}', true)`])
    expect(r.error).toMatch(/Not enough Annual leave left to approve this: 5(\.00)? day/)
    const ok = await h.scenario(HR, [`select status from hr_decide_leave('${id}', true)`, `select hr_leave_balances('${E.ngozi}', 2026) as b`])
    expect(ok.out[1][0].b.find((x) => x.name === 'Annual leave')).toMatchObject({ entitlement: 15, used: 6, pending: 0, remaining: 9 })
    await h.as(NURSE, `select hr_cancel_leave('${id}')`)
  })

  it('approved leave shows in attendance as on leave instead of absent, and cancelling it gives the days back', async () => {
    const id = (await h.as(NURSE, request(E.ngozi, T.annual, '2026-11-23', '2026-11-24')))[0].id
    const day = `select status from attendance_day_summary('${BIZ}', '2026-11-23', '2026-11-23', '${E.ngozi}')`
    expect((await h.as(HR, day))[0].status).toBe('absent')
    await h.as(HR, `select hr_decide_leave('${id}', true)`)
    expect((await h.as(HR, day))[0].status).toBe('on_leave')
    expect(await h.fails(HR, `select hr_cancel_leave('${id}')`)).toMatch(/reason for cancelling approved leave/)
    await h.as(HR, `select hr_cancel_leave('${id}', 'Shift cover needed')`)
    expect((await h.as(HR, day))[0].status).toBe('absent')
    const b = (await h.as(NURSE, `select hr_leave_balances('${E.ngozi}', 2026) as b`))[0].b
    expect(b.find((x) => x.name === 'Annual leave')).toMatchObject({ used: 0, remaining: 15 })
    // a closed request stays closed
    expect(await h.fails(HR, `select hr_cancel_leave('${id}', 'Again')`)).toMatch(/already closed/)
  })

  it('an employee cancels their own leave until it starts; after that HR does', async () => {
    const past = (await h.as(CASHIER, request(E.bisi, T.unpaid, '2026-02-02', '2026-02-02')))[0].id
    await h.as(MANAGER, `select hr_decide_leave('${past}', true)`)
    expect(await h.fails(CASHIER, `select hr_cancel_leave('${past}', 'Changed my mind')`)).toMatch(/Ask HR/)
    expect((await h.scenario(HR, `select status from hr_cancel_leave('${past}', 'Recorded in error')`)).out[0][0].status).toBe('cancelled')
  })
})

describe('sickness absence is protected', () => {
  let sick
  beforeAll(async () => {
    sick = (await h.as(CASHIER, request(E.bisi, T.sick, '2026-03-09', '2026-03-10', 'Malaria, doctor advised rest')))[0].id
  })

  it('is seen by the employee and HR administration only, not the line manager or a leave approver', async () => {
    expect((await h.as(CASHIER, `select reason from hr_leave_requests where id = '${sick}'`))[0].reason).toMatch(/Malaria/)
    expect((await h.as(HR, `select reason from hr_leave_requests where id = '${sick}'`))[0].reason).toMatch(/Malaria/)
    expect(await h.as(MANAGER, `select * from hr_leave_requests where id = '${sick}'`)).toEqual([])
    expect(await h.as(PUBLISHER, `select * from hr_leave_requests where id = '${sick}'`)).toEqual([])
    expect(await h.as(MANAGER, `select * from hr_audit_events where scope = 'leave'`)).toEqual([])
    expect((await h.as(OWNER, `select count(*)::int as n from hr_leave_requests where id = '${sick}'`))[0].n).toBe(1)
    // the request notified HR administration, never the line manager
    expect(await h.all(`select * from staff_notifications where staff_id = '${STAFF_ID[MANAGER]}' and title like 'Sickness%'`)).toEqual([])
    expect(await h.all(`select * from staff_notifications where staff_id = '${STAFF_ID[HR]}' and title like 'Sickness%'`)).toHaveLength(1)
    // balances: the manager does not see the sickness type at all
    const b = (await h.as(MANAGER, `select hr_leave_balances('${E.bisi}', 2026) as b`))[0].b
    expect(b.map((x) => x.name)).toEqual(['Annual leave', 'Unpaid leave'])
  })

  it('is decided by HR administration only, and needs its supporting document', async () => {
    expect(await h.fails(MANAGER, `select hr_decide_leave('${sick}', true)`)).toMatch(/not allowed/)
    expect(await h.fails(PUBLISHER, `select hr_decide_leave('${sick}', true)`)).toMatch(/not allowed/)
    expect(await h.fails(HR, `select hr_decide_leave('${sick}', true)`)).toMatch(/supporting document/)
    const doc = (await h.as(CASHIER, `insert into employee_documents (employee_id, category, title, storage_path, mime_type, size_bytes)
      values ('${E.bisi}', 'medical', 'Doctor''s note', '${BIZ}/${E.bisi}/sick-note.pdf', 'application/pdf', 2048) returning id, confidential`))[0]
    expect(doc.confidential).toBe(true)
    expect(await h.fails(NURSE, `select hr_attach_leave_document('${sick}', '${doc.id}')`)).toMatch(/not found/)
    await h.as(CASHIER, `select hr_attach_leave_document('${sick}', '${doc.id}')`)
    expect((await h.as(HR, `select status from hr_decide_leave('${sick}', true)`))[0].status).toBe('approved')
  })

  it('appears to the team as "On leave", without the type', async () => {
    const team = await h.as(MANAGER, `select employee_id, label from hr_team_absence('${BIZ}', '2026-03-01', '2026-03-31')`)
    expect(team).toEqual([{ employee_id: E.bisi, label: 'On leave' }])
    expect((await h.as(HR, `select label from hr_team_absence('${BIZ}', '2026-03-01', '2026-03-31')`))[0].label).toBe('Sick leave')
    expect((await h.as(CASHIER, `select label from hr_team_absence('${BIZ}', '2026-03-01', '2026-03-31')`))[0].label).toBe('Sick leave')
    expect(await h.as(NURSE, `select * from hr_team_absence('${BIZ}', '2026-03-01', '2026-03-31')`)).toEqual([])
    expect(await h.as(STRANGER, `select * from hr_team_absence('${BIZ}', '2026-03-01', '2026-03-31')`)).toEqual([])
  })
})

describe('recruitment', () => {
  let vacancy, ada, ben
  beforeAll(async () => {
    vacancy = (await h.as(HR, `insert into hr_vacancies (business_id, title, openings, status, description)
                               values ('${BIZ}', 'Pharmacy Technician', 1, 'open', 'Dispensary support') returning id`))[0].id
    ada = (await h.as(HR, `insert into hr_applicants (vacancy_id, full_name, email, phone, source, cv_path)
                           values ('${vacancy}', 'Ada Nwosu', 'ada.nwosu@mail.ng', '08031112222', 'referral', '${BIZ}/recruitment/ada/cv.pdf')
                           returning id, business_id`))[0]
    ben = (await h.as(PUBLISHER, `insert into hr_applicants (vacancy_id, full_name) values ('${vacancy}', 'Ben Okoro') returning id`))[0].id
  })

  it('is seen and run by recruiters only, not HR-adjacent roles or managers', async () => {
    expect(ada.business_id).toBe(BIZ)
    for (const who of [MANAGER, PAYROLL, CASHIER, STRANGER]) {
      expect(await h.as(who, `select * from hr_vacancies`)).toEqual([])
      expect(await h.as(who, `select * from hr_applicants`)).toEqual([])
    }
    expect(await h.fails(MANAGER, `insert into hr_vacancies (business_id, title) values ('${BIZ}', 'Cleaner')`)).toMatch(/row-level security/)
    expect((await h.as(PUBLISHER, `select count(*)::int as n from hr_applicants`))[0].n).toBe(2)
    expect(await h.fails(HR, `insert into hr_applicants (vacancy_id, full_name, cv_path) values ('${vacancy}', 'Cy', 'elsewhere/cv.pdf')`))
      .toMatch(/folder/)
    expect(await h.fails(HR, `insert into hr_applicants (vacancy_id, full_name, stage) values ('${vacancy}', 'Cy', 'offer')`)).toMatch(/starts at applied/)
  })

  it('moves stages through actions that keep the history; rejection needs a reason', async () => {
    expect(await h.fails(HR, `update hr_applicants set stage = 'offer' where id = '${ada.id}'`)).toMatch(/recruitment actions/)
    await h.as(HR, `select hr_move_applicant('${ada.id}', 'interview')`)
    await h.as(HR, `select hr_add_applicant_note('${ada.id}', 'interview', 'Strong on stock control', 4, '2026-12-01 10:00+01')`)
    expect(await h.fails(MANAGER, `select hr_move_applicant('${ada.id}', 'offer')`)).toMatch(/not allowed/)
    expect(await h.fails(PUBLISHER, `select hr_move_applicant('${ben}', 'rejected')`)).toMatch(/why the applicant/)
    await h.as(PUBLISHER, `select hr_move_applicant('${ben}', 'rejected', 'Not enough experience')`)
    expect(await h.fails(HR, `select hr_move_applicant('${ada.id}', 'hired')`)).toMatch(/hire/)
    expect(await h.fails(HR, `insert into hr_applicant_events (applicant_id, business_id, kind) values ('${ada.id}', '${BIZ}', 'note')`))
      .toMatch(/permission denied|recruitment actions/)
    expect(await h.fails(HR, `delete from hr_applicants where id = '${ben}'`)).toMatch(/permission denied|closed, not deleted/)
    const events = await h.as(HR, `select kind, from_stage, to_stage, rating from hr_applicant_events where applicant_id = '${ada.id}' order by created_at`)
    expect(events).toEqual([{ kind: 'stage_change', from_stage: 'applied', to_stage: 'interview', rating: null },
      { kind: 'interview', from_stage: null, to_stage: null, rating: 4 }])
    expect((await h.as(HR, `select count(*)::int as n from hr_audit_events where scope = 'recruitment'`))[0].n).toBeGreaterThan(3)
    expect(await h.as(MANAGER, `select * from hr_audit_events where scope = 'recruitment'`)).toEqual([])
  })

  it('hiring needs recruitment and employee permissions, and creates an employee in onboarding', async () => {
    expect(await h.fails(PUBLISHER, `select hr_hire_applicant('${ada.id}', '2027-01-04')`)).toMatch(/both recruitment and employee/)
    expect(await h.fails(HR, `select hr_hire_applicant('${ben}', '2027-01-04')`)).toMatch(/cannot be hired from rejected/)
    E.ada = (await h.as(HR, `select hr_hire_applicant('${ada.id}', '2027-01-04') as id`))[0].id
    const emp = await h.one(`select first_name, last_name, job_title, status, start_date::text, work_email from employees where id = '${E.ada}'`)
    expect(emp).toEqual({ first_name: 'Ada', last_name: 'Nwosu', job_title: 'Pharmacy Technician', status: 'onboarding', start_date: '2027-01-04', work_email: null })
    expect(await h.one(`select personal_email, personal_phone from employee_private_details where employee_id = '${E.ada}'`))
      .toEqual({ personal_email: 'ada.nwosu@mail.ng', personal_phone: '08031112222' })
    expect(await h.one(`select stage, employee_id from hr_applicants where id = '${ada.id}'`)).toEqual({ stage: 'hired', employee_id: E.ada })
    expect((await h.one(`select status from hr_vacancies where id = '${vacancy}'`)).status).toBe('filled')
    expect((await h.one(`select kind from employee_assignments where employee_id = '${E.ada}'`)).kind).toBe('hire')
    expect(await h.fails(HR, `select hr_hire_applicant('${ada.id}', '2027-01-04')`)).toMatch(/cannot be hired from hired/)
  })
})

describe('onboarding', () => {
  let template
  it('checklists are validated and kept by employee managers', async () => {
    expect(await h.fails(HR, `insert into hr_onboarding_templates (business_id, name, items) values ('${BIZ}', 'Bad', ${json([{ title: 'x' }])})`))
      .toMatch(/Each checklist item/)
    expect(await h.fails(HR, `insert into hr_onboarding_templates (business_id, name, items) values ('${BIZ}', 'Bad', ${json([{ title: 'Sign', due_days: 'soon' }])})`))
      .toMatch(/Each checklist item/)
    expect(await h.fails(MANAGER, `insert into hr_onboarding_templates (business_id, name) values ('${BIZ}', 'Mine')`)).toMatch(/row-level security/)
    template = (await h.as(HR, `insert into hr_onboarding_templates (business_id, name, items) values ('${BIZ}', 'New dispensary staff', ${json([
      { title: 'Read the dispensing policy', kind: 'policy', due_days: 0 },
      { title: 'Orientation with the pharmacist', kind: 'orientation', due_days: 2 },
      { title: 'Upload ID', kind: 'document' },
      { title: 'CareHub login', kind: 'account', due_days: -3 },
    ])}) returning id`))[0].id
    expect(await h.as(CASHIER, `select * from hr_onboarding_templates`)).toEqual([])
  })

  it('turns a checklist into tasks due relative to the start date; linking a login completes the account task', async () => {
    expect(await h.fails(MANAGER, `select hr_start_onboarding('${E.ada}', '${template}')`)).toMatch(/not allowed/)
    expect((await h.as(HR, `select hr_start_onboarding('${E.ada}', '${template}') as n`))[0].n).toBe(4)
    const tasks = await h.as(HR, `select title, kind, due_date::text, status from hr_onboarding_tasks where employee_id = '${E.ada}' order by due_date, title`)
    expect(tasks).toEqual([
      { title: 'CareHub login', kind: 'account', due_date: '2027-01-01', status: 'pending' },
      { title: 'Read the dispensing policy', kind: 'policy', due_date: '2027-01-04', status: 'pending' },
      { title: 'Upload ID', kind: 'document', due_date: '2027-01-04', status: 'pending' },
      { title: 'Orientation with the pharmacist', kind: 'orientation', due_date: '2027-01-06', status: 'pending' },
    ])
    // the login comes from the normal staff invitation; HR only links it
    await h.as(HR, `select hr_link_staff('${E.ada}', '${STAFF_ID[PUBLISHER]}')`)
    expect((await h.one(`select status, completed_by from hr_onboarding_tasks where employee_id = '${E.ada}' and kind = 'account'`)).status).toBe('done')
  })

  it('the new employee acknowledges their own policy tasks; HR completes the rest; tasks are never deleted', async () => {
    const policy = (await h.one(`select id from hr_onboarding_tasks where employee_id = '${E.ada}' and kind = 'policy'`)).id
    const orientation = (await h.one(`select id from hr_onboarding_tasks where employee_id = '${E.ada}' and kind = 'orientation'`)).id
    expect((await h.as(PUBLISHER, `select title from hr_onboarding_tasks order by title`)).length).toBe(4)
    expect(await h.fails(CASHIER, `select hr_complete_my_onboarding_task('${policy}')`)).toMatch(/not found/)
    expect(await h.fails(PUBLISHER, `select hr_complete_my_onboarding_task('${orientation}')`)).toMatch(/HR completes/)
    await h.as(PUBLISHER, `select hr_complete_my_onboarding_task('${policy}', 'Read and understood')`)
    expect(await h.one(`select status, note from hr_onboarding_tasks where id = '${policy}'`)).toEqual({ status: 'done', note: 'Read and understood' })
    await h.as(PUBLISHER, `update hr_onboarding_tasks set status = 'done' where id = '${orientation}'`) // RLS: no row to change
    expect((await h.one(`select status from hr_onboarding_tasks where id = '${orientation}'`)).status).toBe('pending')
    await h.as(HR, `update hr_onboarding_tasks set status = 'done' where id = '${orientation}'`)
    expect((await h.one(`select completed_by from hr_onboarding_tasks where id = '${orientation}'`)).completed_by).toBeTruthy()
    expect(await h.fails(HR, `delete from hr_onboarding_tasks where id = '${orientation}'`)).toMatch(/permission denied|skipped, not deleted/)
    // activation is the existing job-history change
    const r = await h.scenario(HR, `select hr_change_assignment('${E.ada}', 'activation', current_date, '{}', 'Onboarding complete') as r`,
      [`select status from employees where id = '${E.ada}'`])
    expect(r.seen[0][0].status).toBe('active')
  })
})

describe('leaving and rehiring', () => {
  it('only HR administration records an exit, with a reason and a note', async () => {
    expect(await h.fails(MANAGER, `select hr_offboard_employee('${E.temi}', '2026-11-30', 'resignation', 'Moving to Abuja')`)).toMatch(/not allowed/)
    expect(await h.fails(HR, `select hr_offboard_employee('${E.temi}', '2026-11-30', 'fired', 'Moving')`)).toMatch(/reason for leaving/)
    expect(await h.fails(HR, `select hr_offboard_employee('${E.temi}', '2026-11-30', 'resignation', '')`)).toMatch(/note is required/)
    expect(await h.fails(HR, `select hr_offboard_employee('${E.temi}', '2025-11-30', 'resignation', 'Moving')`)).toMatch(/on or after the start date/)
  })

  it('keeps the record and history, ends the schedule and cancels leave after the last day, and leaves the login to staff management', async () => {
    const before = (await h.as(NURSE, request(E.ngozi, T.annual, '2026-11-30', '2026-12-01')))[0].id
    await h.as(HR, `select hr_decide_leave('${before}', true)`)
    const after = (await h.as(NURSE, request(E.ngozi, T.annual, '2026-12-07', '2026-12-08')))[0].id
    await h.as(HR, `select hr_decide_leave('${after}', true)`)
    const pending = (await h.as(NURSE, request(E.ngozi, T.annual, '2026-11-25', '2026-11-25')))[0].id
    const r = await h.scenario(HR, `select hr_offboard_employee('${E.ngozi}', '2026-12-02', 'resignation', 'Relocating') as r`, [
      `select status, end_date::text, exit_reason, staff_id from employees where id = '${E.ngozi}'`,
      `select effective_to::text from attendance_schedules where employee_id = '${E.ngozi}'`,
      `select id, status from hr_leave_requests where id in ('${before}', '${after}', '${pending}') order by start_date`,
      `select status from staff where id = '${STAFF_ID[NURSE]}'`,
      `select kind from employee_assignments where employee_id = '${E.ngozi}' and kind = 'exit'`,
      `select count(*)::int as n from attendance_day_summary('${BIZ}', '2026-11-30', '2026-12-31', '${E.ngozi}')`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.out[0][0].r).toMatchObject({ applied: true, login_active: true })
    expect(r.seen[0][0]).toEqual({ status: 'exited', end_date: '2026-12-02', exit_reason: 'resignation', staff_id: STAFF_ID[NURSE] })
    expect(r.seen[1][0].effective_to).toBe('2026-12-02')
    expect(r.seen[2]).toEqual([{ id: pending, status: 'cancelled' }, { id: before, status: 'approved' }, { id: after, status: 'cancelled' }])
    expect(r.seen[3][0].status).toBe('active') // HR reports it; the Staff module deactivates it
    expect(r.seen[4]).toHaveLength(1)
    expect(r.seen[5][0].n).toBe(3) // attendance stops at the last day
  })

  it('a future exit waits for its date, and only one can be scheduled', async () => {
    const r = await h.scenario(HR, [`select hr_offboard_employee('${E.temi}', '2099-01-31', 'retirement', 'Retiring') as r`,
      `select hr_offboard_employee('${E.temi}', '2099-02-28', 'retirement', 'Retiring')`])
    expect(r.error).toMatch(/already scheduled/)
    const ok = await h.scenario(HR, `select hr_offboard_employee('${E.temi}', '2099-01-31', 'retirement', 'Retiring') as r`,
      [`select status from employees where id = '${E.temi}'`])
    expect(ok.out[0][0].r).toMatchObject({ applied: false, login_active: false })
    expect(ok.seen[0][0].status).toBe('active')
  })

  it('rehiring starts after the last day, returns the person to onboarding and keeps the earlier history', async () => {
    await h.as(HR, `select hr_offboard_employee('${E.temi}', '2026-11-30', 'end_of_contract', 'Contract ended')`)
    expect(await h.fails(MANAGER, `select hr_rehire_employee('${E.temi}', '2027-02-01', null, 'Returning')`)).toMatch(/not allowed/)
    expect(await h.fails(HR, `select hr_rehire_employee('${E.temi}', '2026-11-15', null, 'Returning')`)).toMatch(/after the last working day/)
    expect(await h.fails(HR, `select hr_change_assignment('${E.temi}', 'role_change', current_date, '{"job_title": "x"}', 'Promotion')`)).toMatch(/Rehire them first/)
    expect(await h.fails(HR, `select hr_request_leave('${E.temi}', '${T.annual}', '2026-12-07', '2026-12-07')`)).toMatch(/status is exited/)
    await h.as(HR, `select hr_rehire_employee('${E.temi}', '2027-02-01', 'Senior Technician', 'Returning after contract break')`)
    expect(await h.one(`select status, start_date::text, end_date, exit_reason, job_title from employees where id = '${E.temi}'`))
      .toEqual({ status: 'onboarding', start_date: '2027-02-01', end_date: null, exit_reason: null, job_title: 'Senior Technician' })
    const history = await h.all(`select kind, previous ->> 'status' as was from employee_assignments where employee_id = '${E.temi}' order by recorded_at`)
    expect(history.map((x) => x.kind)).toEqual(['hire', 'exit', 'rehire'])
    expect(history[2].was).toBe('exited')
    expect(await h.fails(HR, `delete from employees where id = '${E.temi}'`)).toMatch(/permission denied|never deleted/)
  })
})
